import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { promises as fs, watch, type FSWatcher } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { zipSync } from 'fflate'
import {
  EMPTY_THEME_CHOICE,
  THEME_VISUAL_PROTOCOL_VERSION,
  themeParameterKey,
  type ThemeChoice,
  type ThemeChoiceEdit,
  type ThemePack,
  type ThemeRegistrySnapshot,
  type ThemeSweepDirection
} from '@shared/themePack'
import { parameterStorageScope, validThemeParameterValue } from '@shared/themeParameters'
import type { ModuleData } from '@shared/themeModules'
import { isRetiredOfficialPack, isReservedPackId, OFFICIAL_CLASSICS, OFFICIAL_KEVIN_HUD, OFFICIAL_QINGLAN, OFFICIAL_SIGNAL_DECK, RETIRED_SIGNAL_DECK_PARAMETERS } from '@shared/officialExtensions'
import { applyThemeChoiceEdit, clickParameterScope, retireRemovedOfficialChoices, selectUniformTheme, themeId, validateChoice } from '@shared/themeChoice'
import { hasLauncherAppearance } from '@shared/themePack'
import { AppStore } from './appStore'
import { PlayTimeStore } from './playTimeStore'
import { writeFileAtomic } from './atomicFile'
import { openJsonStore } from './jsonStore'
import { currentAppVersion } from './appVersion'
import { compareVersions } from '@shared/version'
import { readThemeArchive } from './settingsBackupArchive'
import { compileTheme, safeThemePath } from './themePackage'
import { runPowerShell } from './powershell'
import { openMediaDirectory } from './mediaFiles'
import { updateHudTheme } from './themeHudSkin'
import { moduleDataFile, readModuleStore } from './themeModuleState'
import classicsPath from '../../../theme-sdk/official.classics.kltheme?asset'
import hudPath from '../../../theme-sdk/official.kevinhud.kltheme?asset'
import signalDeckPath from '../../../theme-sdk/creators.signal-deck.kltheme?asset'
import qinglanPath from '../../../theme-sdk/official.qinglan.kltheme?asset'

type Loaded = { pack: ThemePack; files: Map<string, Buffer> }
const cached = new Map<string, { path: string; stamp: string; loaded: Loaded }>()
const development = new Map<string, { loaded: Loaded; watcher: FSWatcher; close: () => void }>()
const messages = new Map<string, string>()
let safe = false,
  started = false,
  queue = Promise.resolve()
const bundledPaths = new Map([
  [OFFICIAL_CLASSICS, classicsPath], [OFFICIAL_KEVIN_HUD, hudPath],
  [OFFICIAL_SIGNAL_DECK, signalDeckPath], [OFFICIAL_QINGLAN, qinglanPath]
])
const bundled = new Map<string, Promise<Loaded>>()
type ThemeRegistryListener = (library: ThemeRegistrySnapshot, modules?: ModuleData) => void | Promise<void>
const listeners = new Set<ThemeRegistryListener>()
export function onThemeRegistryLoaded(listener: ThemeRegistryListener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const root = () => app.getPath('userData')
const packs = () => join(root(), 'theme-packs')
const choiceFile = () => join(root(), 'theme-choice.json')
const marker = () => join(root(), 'theme-session.json')
export function serialTheme<T>(action: () => Promise<T>) {
  const result = queue.then(action)
  queue = result.then(
    () => undefined,
    () => undefined
  )
  return result
}
function load(files: Map<string, Buffer>, version = currentAppVersion()): Loaded {
  return { files, pack: compileTheme(files, version, randomUUID()) }
}
/** Protocol present in this payload even when its checkout or local build carries an older product version. */
function payloadThemeVersion() {
  const version = currentAppVersion()
  const protocol = THEME_VISUAL_PROTOCOL_VERSION
  return compareVersions(version, protocol) < 0 ? protocol : version
}
async function readPack(path: string) {
  const stat = await fs.lstat(path)
  if (!stat.isFile() || stat.size > 30 * 1024 * 1024) throw Error('扩展文件无效或超过 30 MiB')
  const stamp = stat.size + '/' + stat.mtimeMs + '/' + stat.ino
  const old = cached.get(path)
  if (old?.stamp === stamp) return old.loaded
  const loaded = load(await readThemeArchive(path))
  if (basename(path, '.kltheme') !== loaded.pack.manifest.id || isReservedPackId(loaded.pack.manifest.id))
    throw Error('扩展包标识和文件不匹配')
  cached.set(path, { path, stamp, loaded })
  return loaded
}
async function builtIn(id: string, path: string) {
  let pending = bundled.get(id)
  if (!pending) {
    pending = readThemeArchive(path).then(files => {
      const item = load(files, payloadThemeVersion())
      if (item.pack.manifest.id !== id) throw Error('随包扩展标识与发行资源不匹配：' + id)
      if (id === OFFICIAL_KEVIN_HUD && item.pack.manifest.hostModule !== 'kevinHud') throw Error('KEVIN HUD 缺少宿主模块声明')
      item.pack.source = 'bundled'
      return item
    }).catch(error => {
      bundled.delete(id)
      throw error
    })
    bundled.set(id, pending)
  }
  return pending
}
async function all() {
  const entries = new Map<string,Loaded>()
  for (const [id, path] of bundledPaths) {
    try {
      entries.set(id, await builtIn(id, path))
      messages.delete(id)
    } catch (error) { messages.set(id, String(error)) }
  }
  if (safe) return entries
  await openMediaDirectory(packs(), true)
  const names = await fs.readdir(packs())
  const paths = new Set(names.map(name => join(packs(), name)))
  for (const path of cached.keys()) if (!paths.has(path)) cached.delete(path)
  for (const name of messages.keys()) if (name.endsWith('.kltheme') && !paths.has(join(packs(), name))) messages.delete(name)
  for (const name of names) {
    if (!name.endsWith('.kltheme') || !themeId(basename(name, '.kltheme'))) continue
    const id = basename(name, '.kltheme')
    // Retired official packs stay on disk for old launchers and backups, but
    // this build never loads or advertises them. Match the exact legacy ID.
    if (isRetiredOfficialPack(id)) {
      messages.delete(name)
      messages.delete(id)
      continue
    }
    // Existing user imports may have this now-bundled ID. Keep the file for
    // older launchers and backups, but only the versioned payload supplies the pack.
    if (bundledPaths.has(id)) continue
    try {
      const loaded = await readPack(join(packs(), name))
      const loadedId = loaded.pack.manifest.id
      entries.set(loadedId, loaded)
      messages.delete(name)
    } catch (error) {
      cached.delete(join(packs(), name))
      messages.set(name, String(error))
    }
  }
  for (const [id, dev] of development) entries.set(id, dev.loaded)
  return entries
}

let markerWritable = false,
  armed = false
function customChoice(choice: ThemeChoice) {
  return [
    choice.global,
    choice.click,
    ...Object.values(choice.scopes).flatMap(s=>Object.values(s)),
    ...Object.values(choice.areas)
  ].some((v) => !!v && themeId(v.split('/')[0]) && !isReservedPackId(v.split('/')[0]) && !choice.disabled.includes(v.split('/')[0]))
}
async function armThemeSession() {
  if (!markerWritable || safe || armed) return
  await writeFileAtomic(marker(), JSON.stringify({ crashes: 1 }))
  armed = true
}
export async function beginThemeSession() {
  if (started) return
  started = true
  const old = await openJsonStore(marker(), () => ({ crashes: 0 }), '外观恢复记录')
  if (!old.writable) {
    safe = true
    return
  }
  markerWritable = true
  const state = await openJsonStore(choiceFile(), () => structuredClone(EMPTY_THEME_CHOICE), '主题选择')
  if (!state.writable) {
    safe = true
    return
  }
  let custom = false
  try {
    custom = customChoice(validateChoice(state.data))
  } catch {
    safe = true
    return
  }
  const pointer = state.data.click ?? state.data.hold
  const selected =
    state.data.global ||
    (pointer && pointer !== 'off' && pointer !== 'default') ||
    Object.keys(state.data.areas ?? {}).length ||
    Object.keys(state.data.scopes ?? {}).length
  // Installed extensions can render home modules and page patches without a selected visual theme.
  const installed = (await fs.readdir(packs()).catch(() => [] as string[])).some(name =>
    name.endsWith('.kltheme') && themeId(basename(name, '.kltheme')) && !isReservedPackId(basename(name, '.kltheme')) &&
    !state.data.disabled.includes(basename(name, '.kltheme')))
  if (!selected && !installed) return
  custom ||= installed
  const crashed = Number.isSafeInteger(old.data?.crashes) ? old.data.crashes : 0
  const shift =
    process.platform === 'win32' &&
    (await runPowerShell(
      'Add-Type -AssemblyName PresentationCore; [System.Windows.Input.Keyboard]::IsKeyDown([System.Windows.Input.Key]::LeftShift) -or [System.Windows.Input.Keyboard]::IsKeyDown([System.Windows.Input.Key]::RightShift)',
      { timeout: 3000, systemOnly: true }
    ).then(
      (v) => v.trim() === 'True',
      () => false
    ))
  safe = shift || (custom && crashed >= 2)
  armed = custom && !safe
  await writeFileAtomic(marker(), JSON.stringify({ crashes: armed ? crashed + 1 : 0 }))
}
export async function finishThemeSession() {
  for (const item of development.values()) item.close()
  development.clear()
  if (markerWritable) await writeFileAtomic(marker(), JSON.stringify({ crashes: 0 }))
}

// Installed beta versions stored pointer preferences on each app. Select one
// coherent profile once, retaining app order as the tiebreaker for play time.
async function importLauncherClick(choice: ThemeChoice): Promise<ThemeChoice> {
  if (choice.click != null) return choice
  const config = await AppStore.load()
  if (config.launcher?.legacyClickWork) return applyThemeChoiceEdit(choice, {click: config.launcher.legacyClickWork})
  const candidates = config.apps.filter(entry => entry.clickWork != null ||
    Object.keys(entry.themeWorkParams ?? {}).some(key => clickParameterScope(key.split('/')[1])))
  let source = candidates[0]
  if (candidates.length > 1) {
    const usage = new PlayTimeStore()
    // A missing or unavailable usage history leaves list order as the tiebreaker.
    const totals = await usage.load().then(() => usage.totalsMap(), () => ({} as Record<string, number>))
    for (const entry of candidates) if ((totals[entry.id] ?? 0) > (totals[source.id] ?? 0)) source = entry
  }
  const params = Object.fromEntries(Object.entries(source?.themeWorkParams ?? {})
    .filter(([key]) => clickParameterScope(key.split('/')[1])))
  const oldScope = Object.values(choice.scopes).find(scope => scope.click || scope.hold)
  return applyThemeChoiceEdit(choice, {click: source?.clickWork ?? oldScope?.click ?? oldScope?.hold ?? 'off', params})
}

export async function snapshot(): Promise<ThemeRegistrySnapshot> {
  const state = await openJsonStore(choiceFile(), () => structuredClone(EMPTY_THEME_CHOICE), '主题选择')
  const loaded = await all()
  let choice: ThemeChoice
  try {
    choice = validateChoice(state.data)
  } catch (error) {
    safe = true
    choice = structuredClone(EMPTY_THEME_CHOICE)
    messages.set('choice', '已保留无法解析的主题选择。' + String(error))
  }
  // Only exact retired official owners are cleared. A different user pack, its
  // selections and every unrelated parameter remain untouched.
  const fallbackTheme = [...loaded.values()]
    .map((item) => item.pack)
    .find((pack) => !choice.disabled.includes(pack.manifest.id) && hasLauncherAppearance(pack))
    ?.manifest.id ?? null
  const retired = retireRemovedOfficialChoices(choice, fallbackTheme)
  if (retired.changed) {
    choice = retired.choice
    if (state.writable) {
      await writeFileAtomic(choiceFile(), JSON.stringify(choice))
      messages.set('retiredPack', '旧官方扩展已下架，外观选择已回到仍可用的项目。')
    } else {
      messages.set('retiredPack', '旧官方扩展已下架；主题设置暂时无法写入，本次使用可用项目。')
    }
  }
  if (!safe && state.writable && choice.click == null) {
    try {
      const migrated = await importLauncherClick(choice)
      await writeFileAtomic(choiceFile(), JSON.stringify(migrated))
      choice = migrated
      messages.delete('clickMigration')
    } catch (error) {
      messages.set('clickMigration', '暂未能迁移旧版点击特效。' + String(error))
    }
  } else if (choice.click != null) {
    messages.delete('clickMigration')
  }
  const quarantined = safe
    ? (await fs.readdir(packs()).catch(() => [] as string[]))
        .filter((n) => n.endsWith('.kltheme'))
        .map((n) => basename(n, '.kltheme'))
        .filter((n) => themeId(n) && !isReservedPackId(n))
    : []
  const stateView = {
    choice: safe ? {...structuredClone(EMPTY_THEME_CHOICE), disabled: choice.disabled} : choice,
    packs: [...loaded.values()].filter(v => !safe || v.pack.source === 'bundled').map(v => v.pack),
    safe,
    quarantined,
    warnings: [...messages.values()]
  }
  let moduleState: ModuleData | undefined
  try {
    const modules = await readModuleStore(moduleDataFile(root()))
    if (!state.writable || !modules.writable) throw Error('扩展设置暂时无法读取')
    if (modules.data.disabledPacks.length && !safe) {
      // Commit the union first. A retry after either write retains every disabled package.
      choice.disabled = [...new Set([...choice.disabled, ...modules.data.disabledPacks])]
      if (choice.disabled.length > 256) throw Error('旧版停用列表超出可保存范围')
      await writeFileAtomic(choiceFile(), JSON.stringify(choice))
      await writeFileAtomic(moduleDataFile(root()), JSON.stringify({...modules.data, disabledPacks: []}))
    }
    moduleState = modules.data
    updateHudTheme(stateView, moduleState)
    messages.delete('hudModules')
  } catch (error) {
    stateView.safe = true
    stateView.packs = stateView.packs.filter(p => p.source === 'bundled')
    updateHudTheme({packs: [], safe: true})
    messages.set('hudModules', '无法读取扩展配置。' + String(error))
  }
  stateView.warnings = [...messages.values()]
  for (const listener of listeners) await listener(stateView, moduleState)
  return stateView
}
export async function validateInstalledThemeParams(
  params: NonNullable<ThemeChoiceEdit['params']>,
  layer?: 'app'
): Promise<void> {
  const changes = Object.entries(params).filter(([,value]) => value !== null)
  if (!changes.length) return
  const installed = await all()
  for (const [key, value] of changes) {
    // Accepted only so pre-beta.9 Signal Deck choices keep loading; the launch
    // runtime is fixed to the vertical rain sweep, so this value is inert.
    if (RETIRED_SIGNAL_DECK_PARAMETERS.has(key)) continue
    const [owner, scope, id] = key.split('/')
    const parameter = installed.get(owner)?.pack.parameters.find(p => p.scope === scope && p.id === id)
    if (!parameter || !validThemeParameterValue(parameter, value)) throw Error('主题参数超出声明范围：' + id)
    if (layer === 'app') {
      // HUD parameters have their own per-app store; keeping them out of
      // themeWorkParams prevents two writable sources for one visible value.
      if (parameter.scope === 'hud') throw Error('HUD 参数由 HUD 设置管理：' + id)
      if (parameterStorageScope(parameter) !== 'app') throw Error('参数不属于应用作用域：' + id)
    }
  }
}
export async function chooseTheme(value: ThemeChoiceEdit) {
  if (value?.enable) {
    // Migrate legacy module switches before editing the canonical enabled state.
    const current = await snapshot()
    const id = value.enable.id
    if (!current.packs.some(p => p.manifest.id === id) && !current.quarantined?.includes(id)) throw Error('扩展包未安装')
    if (messages.has('hudModules')) throw Error('扩展设置暂时无法读取')
  }
  const old = await openJsonStore(choiceFile(), () => structuredClone(EMPTY_THEME_CHOICE), '主题选择')
  if (!old.writable) throw Error('主题设置暂时无法读取，请稍后重试')
  const recovering = safe && messages.has('choice')
  const base = recovering ? structuredClone(EMPTY_THEME_CHOICE) : await importLauncherClick(validateChoice(old.data))
  const chosen = applyThemeChoiceEdit(base, value)
  if (value.params) await validateInstalledThemeParams(value.params)
  if (recovering) {
    await writeFileAtomic(choiceFile() + '.recovery-' + Date.now(), JSON.stringify(old.data))
    messages.delete('choice')
  }
  if (customChoice(chosen)) await armThemeSession()
  await writeFileAtomic(choiceFile(), JSON.stringify(chosen))
  return snapshot()
}
/**
 * One-time release migration: make `id` the uniform launcher theme.
 *
 * Legacy per-slot selections (global material/ambience/effects) and the 27-area
 * mix are cleared so an older mix cannot keep overriding the new theme. The
 * selected pack's own parameter values are intentionally kept; later public
 * settings changes remain untouched because this writes exactly once. An
 * explicit page-transition direction is written only when the release recipe
 * demands one, defeating a Beta's saved sweep axis without touching other
 * parameters.
 */
export function applyReleaseMigrationTheme(
  id: string,
  clickWork: string,
  pageTransitionDirection?: ThemeSweepDirection
): Promise<void> {
  // Serialize with theme edits/snapshots: the choice and module files must be
  // observed as one coherent migration, not halfway through a reload.
  return serialTheme(() => applyReleaseMigrationThemeUnlocked(id, clickWork, pageTransitionDirection))
}

async function applyReleaseMigrationThemeUnlocked(
  id: string,
  clickWork: string,
  pageTransitionDirection?: ThemeSweepDirection
): Promise<void> {
  if (!themeId(id)) throw new Error('升级主题标识无效')
  const loaded = await all()
  const pack = loaded.get(id)
  if (!pack) throw new Error('升级主题暂不可用：' + id)
  const state = await openJsonStore(choiceFile(), () => structuredClone(EMPTY_THEME_CHOICE), '主题选择')
  if (!state.writable) throw new Error('主题设置暂时无法读取，请稍后重试')
  const modules = await readModuleStore(moduleDataFile(root()))
  if (!modules.writable) throw new Error('扩展设置暂时无法读取，请稍后重试')
  const current = await importLauncherClick(validateChoice(state.data))
  const next = selectUniformTheme(current, id, clickWork)
  if (pageTransitionDirection) {
    next.params[themeParameterKey(id, 'transition.page', 'direction')] = pageTransitionDirection
  }
  const moduleData: ModuleData = structuredClone(modules.data)
  moduleData.disabledPacks = moduleData.disabledPacks.filter((packId) => packId !== id && packId !== clickWork)
  // Keep a retry after either write idempotent: both stores are atomic, and a
  // crash between them re-applies the same values on the next startup.
  await writeFileAtomic(choiceFile(), JSON.stringify(next))
  await writeFileAtomic(moduleDataFile(root()), JSON.stringify(moduleData))
}

export async function storeTheme(loaded: Loaded) {
  const id = loaded.pack.manifest.id
  if (isReservedPackId(id)) throw Error('此标识保留给随启动器提供的扩展包')
  await openMediaDirectory(packs(), true)
  // Write only the validated bytes; never reopen an external source to install it.
  const out = join(packs(), id + '.kltheme')
  await armThemeSession()
  await writeFileAtomic(out, Buffer.from(zipTheme(loaded.files)))
  cached.delete(out)
}
export function zipTheme(files: Map<string, Buffer>) {
  return zipSync(Object.fromEntries(files), { level: 6, mtime: new Date(2020, 0, 1) })
}
export async function installThemeFile(path: string) {
  if (extname(path).toLowerCase() !== '.kltheme') throw Error('请选择 .kltheme 扩展包')
  await storeTheme(load(await readThemeArchive(path)))
  return snapshot()
}
export async function uninstallTheme(id: string) {
  if (!themeId(id) || isReservedPackId(id)) throw Error('内置扩展包无法卸载')
  development.get(id)?.close()
  development.delete(id)
  const file = join(packs(), id + '.kltheme')
  await openMediaDirectory(packs(), true)
  await fs.rm(file, { force: true })
  cached.delete(file)
  messages.delete(id)
  messages.delete(id + '.kltheme')
  return snapshot()
}
export async function exportTheme(id: string) {
  const item = (await all()).get(id)
  if (!item) throw Error('扩展包不存在')
  return zipTheme(item.files)
}
export async function serveThemeAsset(id: string, name: string) {
  if (!themeId(id) || !safeThemePath(name)) return new Response(null, { status: 404 })
  const bundledPath = bundledPaths.get(id)
  const item =
    bundledPath
      ? await builtIn(id, bundledPath)
      : safe
        ? undefined
        : (development.get(id)?.loaded ?? cached.get(join(packs(), id + '.kltheme'))?.loaded)
  if (!item?.pack.assetNames.includes(name)) return new Response(null, { status: 404 })
  const svg = item.pack.svg[name],
    data = svg ? Buffer.from(svg) : item.files.get(name)
  if (!data) return new Response(null, { status: 404 })
  const mime = svg
    ? 'image/svg+xml'
    : name.endsWith('.png')
      ? 'image/png'
      : name.endsWith('.webp')
        ? 'image/webp'
        : 'image/jpeg'
  return new Response(new Uint8Array(data), {
    headers: {
      'Content-Type': mime,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'none'; sandbox",
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-cache'
    }
  })
}
export async function developTheme(folder: string, notify: () => void) {
  async function loadFolder() {
    const files = new Map<string, Buffer>()
    let total = 0,
      entries = 0
    async function walk(dir: string, prefix: string) {
      if (!(await fs.lstat(dir)).isDirectory()) throw Error('扩展包目录不可通过链接读取')
      for (const item of await fs.readdir(dir, { withFileTypes: true })) {
        const name = prefix + item.name,
          path = join(dir, item.name)
        if (++entries > 256 || !isMediaComponent(item.name) || item.isSymbolicLink())
          throw Error('扩展包目录包含无效文件')
        if (item.isDirectory()) {
          if (prefix.split('/').length > 8) throw Error('扩展包目录过深')
          await walk(path, name + '/')
          continue
        }
        if (!item.isFile() || !safeThemePath(name)) throw Error('不支持的扩展文件 ' + name)
        const size = (await fs.lstat(path)).size
        total += size
        if (total > 30 * 1024 * 1024) throw Error('扩展包目录过大')
        files.set(name, await fs.readFile(path))
      }
    }
    await walk(folder, '')
    return load(files, app.isPackaged ? currentAppVersion() : payloadThemeVersion())
  }
  const loaded = await loadFolder(),
    id = loaded.pack.manifest.id
  if (isReservedPackId(id)) throw Error('请为开发中的扩展包选择自己的标识')
  let version = 0,
    timer: ReturnType<typeof setTimeout> | undefined
  const watcher = watch(folder, { recursive: true }, () => {
    clearTimeout(timer)
    const rev = ++version
    timer = setTimeout(() => {
      void loadFolder()
        .then((next) => {
          if (rev !== version) return
          if (next.pack.manifest.id !== id) throw Error('开发期间更改了扩展包标识，请重新选择目录')
          development.get(id)!.loaded = next
          messages.delete(id)
          notify()
        })
        .catch((error) => {
          if (rev === version) {
            messages.set(id, String(error))
            notify()
          }
        })
    }, 80)
  })
  watcher.on('error', (error) => {
    if (development.get(id)?.watcher !== watcher) return
    messages.set(id, String(error))
    notify()
  })
  // Keep the previous folder live until the replacement watcher is ready.
  development.get(id)?.close()
  development.set(id, {
    loaded,
    watcher,
    close: () => {
      version++
      watcher.close()
      clearTimeout(timer)
    }
  })
  messages.delete(id)
  return snapshot()
}
function isMediaComponent(name: string) {
  return name !== '.' && name !== '..' && !name.startsWith('.') && !/[\\/:]/.test(name)
}
