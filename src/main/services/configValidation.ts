import {
  DEFAULT_GLASS_APPEARANCE,
  DEFAULT_WALLPAPER_SETTINGS,
  HOME_MODULES,
  isNativeLaunchEffect,
  MATERIAL_DEFAULTS,
  type AppEntry,
  type LauncherSettings,
  type LinkedLaunch,
  type UiPrefs
} from '@shared/types'
import { isSpecialAreaId, isSpecialThemeId } from '@shared/specialTheme'
import { isAppWorkParameters, isMaterialWorkId, themeId } from '@shared/themeChoice'
import { isRetiredOfficialPack } from '@shared/officialExtensions'
import { isSceneAtmosphereId } from '@shared/sceneAtmosphere'
import { isParallaxSettings, isWallpaperDepth } from '@shared/parallax'
import { DataError } from '@shared/dataErrors'
import { isMediaFilename } from '@shared/mediaReferences'
import { isProfileExecutable } from '@shared/extensionGames'
import { normalizeLauncherFontFamily } from '@shared/launcherFonts'
import { isKevinHudConfig, normalizeKevinHudConfig } from '@shared/kevinHud'
import { ADDON_IDS } from '../addons/registry'
import { validPlan } from '@shared/drawPlan'
import { parseAccountKey } from '@shared/drawAccounts'
import { validDailyCard } from '@shared/dailyBoard'
import { canBook, validReservation } from '@shared/updateAgenda'
import type { UpdateBooking } from '@shared/types'
import { CURRENT_VERSION, migrateConfig } from './appMigrations'

export interface LauncherConfig {
  version: number
  apps: AppEntry[]
  archivedApps?: AppEntry[]
  updateQueue?: UpdateBooking[]
  linkedLaunches?: LinkedLaunch[]
  ui?: Partial<UiPrefs>
  launcher?: Partial<LauncherSettings>
}

export class ConfigValidationError extends DataError {
  constructor(code: 'INVALID_CONFIG' | 'UNSUPPORTED_CONFIG', message: string) {
    super(code, message)
  }
}

type Check = (value: unknown) => boolean
type RecordValue = Record<string, unknown>
export const isObject = (value: unknown): value is RecordValue =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const string: Check = (v) => typeof v === 'string'
const boolean: Check = (v) => typeof v === 'boolean'
const id: Check = (v) => typeof v === 'string' && /^[\w-]+$/.test(v)
const date: Check = (v) => typeof v === 'string' && Number.isFinite(Date.parse(v))
const range = (min: number, max: number): Check =>
  (v) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max
const oneOf = (...values: string[]): Check => (v) => typeof v === 'string' && values.includes(v)
const nullable = (check: Check): Check => (v) => v === null || check(v)
const list = (check: Check): Check => (v) => Array.isArray(v) && v.every(check)
const fields = (value: unknown, rules: Record<string, Check>, required: string[] = []): value is RecordValue =>
  isObject(value) && required.every((key) => Object.hasOwn(value, key)) &&
  Object.entries(rules).every(([key, check]) => !Object.hasOwn(value, key) || check(value[key]))

const glassFields: Record<string, Check> = {
  work: nullable(isMaterialWorkId),
  brightness: range(0, 100), opacity: range(0, 100), material: oneOf(...Object.keys(MATERIAL_DEFAULTS)),
  blur: range(0, 60), saturation: range(50, 200), grain: range(0, 100),
  refraction: range(0, 200), panelRefraction: range(0, 200), edgeWidth: range(4, 100),
  highlight: range(0, 100), highlightAngle: range(0, 360), dispersion: range(0, 100)
}
const launchFields: Record<string, Check> = {
  id, name: string, targetPath: string, arguments: string, workingDirectory: string, runAsAdmin: boolean
}
const method: Check = (v) => fields(v, launchFields, ['id', 'name', 'targetPath'])
const linked: Check = (v) => fields(v, { ...launchFields, showInGamesRow: boolean }, ['id', 'name', 'targetPath'])
const wallpaper: Check = (v) => fields(v, { id, name: string, file: isMediaFilename, depth: isWallpaperDepth }, ['id', 'file', 'name'])
const themeAreas: Check = (v) => isObject(v) && Object.entries(v).every(
  ([area, theme]) => typeof theme === 'string' && (!isSpecialAreaId(area) || isSpecialThemeId(theme))
)
const minute: Check = v => Number.isInteger(v) && range(0, 1439)(v)
const launcher: Check = (v) => fields(v, {
  dailyCenter: boolean, dynamicHome: boolean,
  reminderOptions: v => fields(v, {
    paused: boolean, quiet: boolean, from: minute, until: minute, deferPlaying: boolean, showNames: boolean, toast: boolean
  }, ['paused', 'quiet', 'from', 'until', 'deferPlaying', 'showNames', 'toast']) && isObject(v) && v.from !== v.until,
  iconFile: nullable(isMediaFilename),
  fontFamily: nullable(string),
  fontFamilyEn: nullable(string),
  fontFamilyZh: nullable(string),
  closeAction: oneOf('close', 'tray'),
  afterLaunch: oneOf('none', 'minimize', 'tray', 'close'), autoStart: oneOf('off', 'window', 'tray'),
  sidebarMaterial: boolean, updateChannel: oneOf('stable', 'beta'),
  sceneAtmosphere: isSceneAtmosphereId,
  downloadLimitMbps: range(0, Number.MAX_SAFE_INTEGER), themePolicyVersion: nullable(string),
  themePolicyApplied: list(string), featureIntroApplied: list(string),
  themeAreas, themeLocks: themeAreas, legacyClickWork: isSpecialThemeId
})
const homeModule: Check = (v) => fields(v, {
  visible: boolean, draggable: boolean, x: nullable(range(0, 1)), y: nullable(range(0, 1))
})
const appFields: Record<string, Check> = {
  archivedAt: date,
  dailyCards: list(validDailyCard),
  savedPhotos: list(v => fields(v, { file: isMediaFilename, name: string, mtimeMs: range(0, 8.64e15),
    size: range(0, Number.MAX_SAFE_INTEGER) }, ['file', 'name', 'mtimeMs', 'size'])),
  drawPlans: list(v => fields(v, { account: key => !!parseAccountKey(key), plan: validPlan }, ['account', 'plan'])),
  dailyReminder: v => fields(v, {
    enabled: boolean, at: minute, reset: minute, urgent: boolean,
    lead: value => minute(value) && value !== 0, since: range(0, Number.MAX_SAFE_INTEGER)
  }, ['enabled', 'at', 'reset', 'urgent', 'lead', 'since']),
  extensionGame: v => fields(v, {pack: themeId, profile: id, installDirectory: string, launchExecutable: isProfileExecutable, monitorExecutable: isProfileExecutable},
    ['pack','profile','installDirectory','launchExecutable','monitorExecutable']),
  id, name: string, moduleLabel: nullable(string), launchMethods: list(method), defaultLaunchMethodId: id,
  gameDirectory: nullable(string), screenshotDirectory: nullable(string),
  environmentVariables: (v) => isObject(v) && Object.values(v).every(string),
  addonId: nullable(oneOf(...ADDON_IDS)), iconFile: nullable(isMediaFilename),
  wallpapers: list(wallpaper), wallpaperSettings: (v) => fields(v, {
    strategy: oneOf('loop', 'random'), trigger: oneOf('launcherStart', 'appSwitch', 'appLaunch', 'interval'),
      intervalMinutes: range(1, 1440), parallax: isParallaxSettings
  }),
  wallpaperIndex: (v) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0,
  themeColor: nullable((v) => typeof v === 'string' && /^#[a-f\d]{6}$/i.test(v)),
  glass: (v) => fields(v, glassFields), autoTheme: boolean,
  backgroundBlur: range(0, 60), backgroundDim: range(0, 100), monitorProcessNames: list(string),
  gachaShowSecond: boolean, linkedLaunchIds: list(id), defaultLinkedLaunchId: nullable(id),
  homeModules: (v) => isObject(v) && HOME_MODULES.every(({ id: key }) => !Object.hasOwn(v, key) || homeModule(v[key])),
  launchEffect: isNativeLaunchEffect,
  launchWork: nullable(v => themeId(v) || isNativeLaunchEffect(v)),
  themeWorkParams: isAppWorkParameters,
  clickWork: nullable(v => themeId(v) || v === 'off' || v === 'starsnow' || v === 'mitia'),
  ambienceWork: nullable(v => themeId(v) || v === 'off'),
  kevinHud: isKevinHudConfig,
  createdAt: date, updatedAt: date,
  targetPath: string, arguments: string, workingDirectory: string,
  backgroundFile: nullable(isMediaFilename), runAsAdmin: boolean
}

const invalid = (): never => { throw new ConfigValidationError('INVALID_CONFIG', '配置格式或引用关系无效') }
const unique = (ids: string[]): boolean => new Set(ids).size === ids.length

export function validateLauncherConfig(value: unknown): asserts value is LauncherConfig {
  if (!isObject(value)) return invalid()
  if (typeof value.version === 'number' && Number.isSafeInteger(value.version) && value.version > CURRENT_VERSION) {
    throw new ConfigValidationError('UNSUPPORTED_CONFIG', '配置由较新版启动器写入，请使用兼容版本')
  }
  if (!fields(value, {
    version: (v) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1,
    apps: list((entry) => fields(entry, appFields, ['id', 'name']) && !entry.archivedAt),
    archivedApps: list((entry) => fields(entry, appFields, ['id', 'name', 'archivedAt'])),
    updateQueue: list(v => fields(v, {
      token: id, game: oneOf(...ADDON_IDS), directory: string, hold: string
    }, ['token', 'game', 'directory']) && validReservation(v) && canBook((v as unknown as UpdateBooking).game)),
    linkedLaunches: list(linked), ui: (v) => fields(v, { gamesRowHidden: boolean }), launcher
  }, ['apps'])) return invalid()
  const config = value as unknown as LauncherConfig
  const linkedIds = (config.linkedLaunches ?? []).map(({ id }) => id)
  const library = [...config.apps, ...(config.archivedApps ?? [])]
  if (config.updateQueue && (!unique(config.updateQueue.map(x => x.appId)) ||
    !unique(config.updateQueue.map(x => x.token)))) return invalid()
  if (!unique(library.map(({ id }) => id)) || !unique(linkedIds)) return invalid()
  for (const entry of library) {
    const methods = entry.launchMethods?.map(({ id }) => id)
    const wallpapers = entry.wallpapers?.map(({ id }) => id)
    const assigned = entry.linkedLaunchIds ?? []
    if ((methods && (!methods.length || !unique(methods))) ||
      (entry.defaultLaunchMethodId !== undefined && !methods?.includes(entry.defaultLaunchMethodId)) ||
      (wallpapers && !unique(wallpapers)) ||
      (entry.wallpaperIndex !== undefined && entry.wallpaperIndex >= Math.max(1, wallpapers?.length ?? 0)) ||
      !unique(assigned) || assigned.some((key) => !linkedIds.includes(key)) ||
      (entry.defaultLinkedLaunchId != null && !assigned.includes(entry.defaultLinkedLaunchId))) return invalid()
  }
}

/**
 * HUD fields are normalized before schema validation so even a malformed
 * historical `kevinHud` object becomes a safe default instead of invalidating
 * the whole launcher config. The HUD is optional and needs no version bump, so
 * config versions and existing upgrade markers stay untouched. The input is
 * cloned, never rewritten in place.
 */
function normalizeAppHudFields(value: unknown): unknown {
  if (!isObject(value) || !Array.isArray(value.apps)) return value
  const config = structuredClone(value) as RecordValue & { apps: unknown[] }
  config.apps = config.apps.map((entry) => isObject(entry)
    ? {
        ...entry,
        kevinHud: normalizeKevinHudConfig(
          Object.hasOwn(entry, 'kevinHud') ? entry.kevinHud : undefined
        )
      }
    : entry)
  return config
}

/**
 * Retire saved selections that belong to exact removed official packs.
 *
 * The old official package is no longer loaded. Every field below is reset to
 * an already-valid local option (native launch, no click effect, default HUD,
 * no custom work), while the user's own packs, app list, wallpaper batches,
 * fonts, sources and every unrelated setting stay byte-for-byte intact. An
 * owner is compared as a whole ID, never by prefix.
 */
export function retireRemovedOfficialSettings(config: LauncherConfig): boolean {
  let changed = false
  const retiredOwner = (value: unknown): boolean =>
    typeof value === 'string' && isRetiredOfficialPack(value.split('/')[0])
  const retireParams = (params: Record<string, unknown> | undefined): boolean => {
    if (!params) return false
    let removed = false
    for (const key of Object.keys(params)) {
      if (!isRetiredOfficialPack(key.split('/')[0])) continue
      delete params[key]
      removed = true
    }
    return removed
  }
  for (const entry of config.apps) {
    if (retiredOwner(entry.launchWork)) {
      // Removing the stale work selection lets the app keep its already-valid
      // native launch effect instead of forcing another extension or "none".
      delete entry.launchWork
      changed = true
    }
    if (retiredOwner(entry.clickWork)) {
      entry.clickWork = 'off'
      changed = true
    }
    if (retiredOwner(entry.ambienceWork)) {
      delete entry.ambienceWork
      changed = true
    }
    if (entry.glass?.work && retiredOwner(entry.glass.work)) {
      delete entry.glass.work
      changed = true
    }
    if (retireParams(entry.themeWorkParams as Record<string, unknown> | undefined)) changed = true
    if (entry.kevinHud?.skin && isRetiredOfficialPack(entry.kevinHud.skin)) {
      delete entry.kevinHud.skin
      changed = true
    }
  }
  if (config.launcher) {
    for (const key of ['themeAreas', 'themeLocks'] as const) {
      const map = config.launcher[key]
      if (!map) continue
      for (const [area, id] of Object.entries(map)) {
        if (!isRetiredOfficialPack(id)) continue
        delete map[area as keyof typeof map]
        changed = true
      }
    }
    if (isRetiredOfficialPack(config.launcher.legacyClickWork)) {
      delete config.launcher.legacyClickWork
      changed = true
    }
    if (isRetiredOfficialPack(config.launcher.sceneAtmosphere)) {
      config.launcher.sceneAtmosphere = 'none'
      changed = true
    }
  }
  return changed
}

/** Materialize fields omitted by supported older configs without discarding unknown data. */
export function normalizeLauncherConfig(value: unknown): LauncherConfig {
  const normalized = normalizeAppHudFields(value)
  validateLauncherConfig(normalized)
  const config = normalized
  config.version ??= 1
  migrateConfig(config)
  config.linkedLaunches ??= []
  for (const linked of config.linkedLaunches) {
    linked.arguments ??= ''
    linked.workingDirectory ??= ''
    linked.runAsAdmin ??= true
    linked.showInGamesRow ??= true
  }
  const epoch = '1970-01-01T00:00:00.000Z'
  for (const entry of [...config.apps, ...(config.archivedApps ?? [])]) {
    entry.launchMethods ??= [{ id: entry.id, name: '默认', targetPath: '', arguments: '', workingDirectory: '', runAsAdmin: true }]
    for (const method of entry.launchMethods) {
      method.arguments ??= ''
      method.workingDirectory ??= ''
      method.runAsAdmin ??= true
    }
    entry.defaultLaunchMethodId ??= entry.launchMethods[0].id
    entry.moduleLabel ??= null
    entry.gameDirectory ??= null
    entry.screenshotDirectory ??= null
    entry.environmentVariables ??= {}
    entry.addonId ??= null
    entry.iconFile ??= null
    entry.wallpapers ??= []
    entry.wallpaperSettings = { ...DEFAULT_WALLPAPER_SETTINGS, ...entry.wallpaperSettings }
    entry.wallpaperIndex ??= 0
    entry.themeColor ??= null
    entry.glass = { ...DEFAULT_GLASS_APPEARANCE, ...entry.glass }
    entry.autoTheme ??= entry.themeColor === null
    entry.backgroundBlur ??= 0
    entry.backgroundDim ??= 25
    entry.monitorProcessNames ??= []
    entry.gachaShowSecond ??= true
    entry.linkedLaunchIds ??= []
    if (entry.defaultLinkedLaunchId === undefined) entry.defaultLinkedLaunchId = entry.linkedLaunchIds[0] ?? null
    entry.launchEffect ??= 'none'
    entry.createdAt ??= epoch
    entry.updatedAt ??= entry.createdAt
  }
  if (config.launcher) {
    const previous = config.launcher.themeAreas?.clickEffect
    if (previous) {
      config.launcher.legacyClickWork ??= previous
      delete config.launcher.themeAreas!.clickEffect
    }
    // Missing means the default stable channel. An invalid saved value is left
    // untouched so the schema validation above rejects it without data loss.
    if (!Object.hasOwn(config.launcher, 'updateChannel')) config.launcher.updateChannel = 'stable'
    // Scene ambience is launcher-wide and defaults to none. An upgrade must not
    // infer snow from an old app/theme ambience choice.
    config.launcher.sceneAtmosphere ??= 'none'
    // Older configs/backups carry one `fontFamily`; map it to both independent
    // choices. An explicit per-script `null` is kept and means system default.
    const legacyFont = normalizeLauncherFontFamily(config.launcher.fontFamily)
    if (!Object.hasOwn(config.launcher, 'fontFamilyEn')) config.launcher.fontFamilyEn = legacyFont
    if (!Object.hasOwn(config.launcher, 'fontFamilyZh')) config.launcher.fontFamilyZh = legacyFont
  }
  validateLauncherConfig(config)
  return config
}
