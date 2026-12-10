import { promises as fs } from 'fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'path'
import type { AddonId } from '@shared/types'
import {
  isGameDiscoveryCandidateAlreadyAdded,
  normalizeGamePath,
  type GameDiscoveryCandidate,
  type GameDiscoveryExistingApp,
  type GameDiscoveryLaunch,
  type GameDiscoveryResult,
  type GameDiscoverySource
} from '@shared/gameDiscovery'
import { isFileSystemRoot } from './directoryPath'
import { ADDONS } from '../addons/registry'
import { readGameRegistryCandidates, type RegistryGameCandidate } from './gameRegistry'
import { runPowerShell } from './powershell'
import {
  findIdentityVInstallation,
  looksLikeIdentityVInstallation,
  readIdentityVInstalledVersion,
  type IdentityVInstallOptions
} from '../update/identityVInstall'
import { inspectEndfieldInstallation } from '../update/endfieldPaths'
import { ARKNIGHTS_EXECUTABLE, ARKNIGHTS_DATA_DIRECTORY } from '../update/arknightsPaths'
import type { VolumeFileHint } from './gameVolumeIndex'

/** An explicit default entry; a launcher may live above the verified game files. */
interface GameLaunchRule {
  /** File path relative to the inspected directory (or searched upwards). */
  file: readonly string[]
  /**
   * Search the immediate parent and up to three further parents. Used when the
   * official launcher is installed above a versioned game folder.
   */
  searchParents?: boolean
  arguments: string
  name: string
}

interface GameScreenshotRule {
  /** Relative to the verified game directory (e.g. Petit Planet `PhotoAlbum`). */
  gameDirectory?: readonly string[]
  /** Relative to the user's Pictures folder (e.g. `ENDFIELD`). */
  pictures?: readonly string[]
}

interface GameSpec {
  id: AddonId
  name: string
  /** Exact executable path relative to the inspected directory. */
  executable: readonly string[]
  /** Every required path (file or directory) relative to the inspected directory. */
  requirements: readonly (readonly string[])[]
  /** At least one of these paths must exist (e.g. `config.ini` in two known places). */
  configFiles?: readonly (readonly string[])[]
  /** Human-readable verification summary shown by the confirmation UI. */
  marker: string
  /** Fixed, short folders under Program Files (never a disk-wide search). */
  commonBases: readonly (readonly string[])[]
  /** Fixed sub-folders that some installers use under the selected root. */
  subdirectories: readonly (readonly string[])[]
  /**
   * Additional fixed layouts that are only accepted under a confirmed official
   * launcher root (e.g. Hypergryph Launcher `games/Arknights`).
   */
  launcherSubdirectories?: readonly (readonly string[])[]
  /**
   * Omitted means the verified executable is the legal default launch, with
   * its own directory as the working directory.
   */
  launch?: GameLaunchRule
  screenshot?: GameScreenshotRule
}

/**
 * Exact layouts only. A folder is accepted only when the executable *and*
 * every required marker/launcher file exists at these names; there is no
 * filename globbing or "first exe in a folder" fallback.
 *
 * Endfield is launched through the official Hypergryph Launcher (the game
 * rejects a direct start), so its default launch is the parent Launcher.exe
 * while `gameDirectory` stays the verified `Endfield Game` folder.
 *
 * NTE keeps its install root (where the official launcher and Patcher SDK live)
 * as the app game directory and update root. The default launch is the verified
 * nested game binary `HTGame.exe`, not `NTELauncher.exe`: the launcher remains
 * the registration/detection marker only. The nested binary's own folder is the
 * working directory so a launch is never anchored at a parent of that binary.
 *
 * Identity V uses idv-login, a separate third-party launcher. Its own install
 * root is discovered from the installer flag/fixed roots, but that root is not
 * the game and must never be used as the process-monitor root. The candidate
 * asks for the real game root (`dwrg.exe`) separately.
 */
const GAME_SPECS: readonly GameSpec[] = [
  {
    id: 'genshin',
    name: '原神',
    executable: ['YuanShen.exe'],
    requirements: [['YuanShen_Data']],
    marker: 'YuanShen_Data',
    commonBases: [['Genshin Impact'], ['原神']],
    subdirectories: [[], ['Genshin Impact Game']]
  },
  {
    id: 'starrail',
    name: '崩坏：星穹铁道',
    executable: ['StarRail.exe'],
    requirements: [['StarRail_Data']],
    marker: 'StarRail_Data',
    commonBases: [['Star Rail'], ['崩坏：星穹铁道']],
    subdirectories: [[], ['Game'], ['StarRailGame']]
  },
  {
    id: 'zzz',
    name: '绝区零',
    executable: ['ZenlessZoneZero.exe'],
    requirements: [['ZenlessZoneZero_Data']],
    marker: 'ZenlessZoneZero_Data',
    commonBases: [['ZenlessZoneZero Game'], ['Zenless Zone Zero'], ['绝区零']],
    subdirectories: [[], ['Game']]
  },
  {
    id: 'arknights',
    name: '明日方舟',
    executable: [ARKNIGHTS_EXECUTABLE],
    requirements: [[ARKNIGHTS_DATA_DIRECTORY]],
    marker: 'Arknights_Data',
    commonBases: [['Arknights'], ['明日方舟'], ['Hypergryph', 'Arknights']],
    subdirectories: [[], ['Arknights Game']],
    // Confirmed layout under the shared official launcher root. Arknights
    // still launches its own executable directly; this only adds a base.
    launcherSubdirectories: [['games', 'Arknights']]
  },
  {
    // CN HoYoPlay layout only. The global installation folder has a space
    // (`Petit Planet Game`) and is intentionally not matched; update code
    // additionally validates `game_biz=hyg_cn`.
    id: 'petitplanet',
    name: '星布谷地',
    executable: ['PetitPlanet.exe'],
    requirements: [['PetitPlanet_Data']],
    marker: 'PetitPlanet_Data',
    commonBases: [['星布谷地'], ['PetitPlanet'], ['PetitPlanet Game'], ['miHoYo', '星布谷地']],
    subdirectories: [[], ['PetitPlanet Game']],
    screenshot: { gameDirectory: ['PhotoAlbum'] }
  },
  {
    id: 'endfield',
    name: '明日方舟：终末地',
    executable: ['Endfield.exe'],
    requirements: [['Endfield_Data']],
    configFiles: [['Endfield_Data', 'config.ini'], ['config.ini']],
    marker: 'Endfield_Data + config.ini',
    commonBases: [
      ['Hypergryph Launcher'],
      ['GRYPHLINK'],
      ['Hypergryph'],
      ['鹰角网络'],
      ['Endfield'],
      ['EndField'],
      ['Arknights Endfield'],
      ['明日方舟：终末地']
    ],
    subdirectories: [
      [],
      ['games', 'EndField Game'],
      ['games', 'Endfield Game'],
      ['games', 'EndField'],
      ['games', 'Endfield'],
      ['EndField Game'],
      ['Endfield Game'],
      ['Game']
    ],
    launch: {
      file: ['Launcher.exe'],
      searchParents: true,
      arguments: '--game=Endfield --reason=4',
      name: '鹰角启动器'
    },
    screenshot: { pictures: ['ENDFIELD'] }
  },
  {
    id: 'nte',
    name: '异环',
    executable: ['Client', 'WindowsNoEditor', 'HT', 'Binaries', 'Win64', 'HTGame.exe'],
    requirements: [['NTELauncher.exe']],
    marker: 'NTELauncher.exe + HTGame.exe',
    commonBases: [
      ['NTE'],
      ['异环'],
      ['Neverness to Everness'],
      ['NevernessToEverness'],
      ['PerfectWorld', 'NTE'],
      ['完美世界', '异环']
    ],
    // NTELauncher.exe is required above as the detection/registration marker,
    // but it is not the launch target: new entries start the verified game
    // binary directly with no arguments and its folder as the working directory.
    subdirectories: [[]],
    screenshot: { pictures: ['NevernessToEverness'] }
  }
]

const globalGenshinSpec: GameSpec = {
  ...GAME_SPECS[0], executable: ['GenshinImpact.exe'], requirements: [['GenshinImpact_Data']],
  marker: 'GenshinImpact_Data'
}
const clientSpecs = [...GAME_SPECS, globalGenshinSpec]

const MAX_LAUNCHER_PARENTS = 3
const HYPERGRYPH_LAUNCHER_EXE = 'Launcher.exe'
const MAX_IDENTITY_V_MARKER_BYTES = 64 * 1024
const IDENTITY_V_GAME_MARKER = '.idv-login-installation.json'
// The normal `--open-ui` entry needs these exact files. `looksLike...` also
// rejects a directory that merely has a `src` folder.
const IDENTITY_V_REQUIRED_FILES: readonly (readonly string[])[] = [
  ['点我启动工具.bat'],
  ['python-embed', 'python.exe'],
  ['src', 'main.pyc']
]
// The CN client's fixed installer folder. This is the only additional name
// tried at a drive root, so the quick check never becomes a disk walk.
const IDENTITY_V_QUICK_FOLDER = 'dwrg'
const FIXED_DRIVE_CACHE_MS = 5 * 60_000

/** Catalog-owned process defaults keep discovery and manual binding consistent. */
const MONITOR_PROCESS_NAMES = new Map<AddonId, readonly string[]>(
  ADDONS.map(({ id, defaultMonitorProcessNames }) => [id, defaultMonitorProcessNames])
)

export interface GameRegistryReader {
  readCandidates(): Promise<readonly RegistryGameCandidate[]>
}

export interface GameDiscoveryOptions {
  addonId?: AddonId
  signal?: AbortSignal
  /** Current app list, used only to mark/avoid duplicates. */
  existingApps?: readonly GameDiscoveryExistingApp[]
  registry?: GameRegistryReader
  /**
   * Usually `process.env`; injectable so tests never touch the real user disk.
   * Passing it also isolates the idv-login lookup: only the supplied
   * ProgramData/Public/LocalAppData are consulted, never the literal D:/C:
   * installer roots or the real process environment.
   */
  environment?: NodeJS.ProcessEnv
  /**
   * Explicit idv-login lookup settings. `false` disables that lookup. Tests
   * should pass an isolated ProgramData and `includeDefaultDirectories: false`
   * so the real `%ProgramData%\idv-login\install_root.flag` is never read.
   */
  identityVInstall?: IdentityVInstallOptions | false
  /**
   * Fixed roots whose `dwrg` child is checked for Identity V's real game
   * directory. Production omits this and uses the fixed local drives; tests
   * inject a temporary root so no real disk is touched.
   */
  identityVDriveRoots?: readonly string[]
  now?: () => Date
  /**
   * Pictures roots in preference order, normally Electron's `app.getPath('pictures')`.
   * The literal `%USERPROFILE%\Pictures` is appended as a fallback. Tests inject
   * temporary roots so the real user folders are never inspected.
   */
  picturesDirectories?: readonly string[]
}

/** Inputs for re-checking one game's known screenshot folder outside a scan. */
export interface GameScreenshotSuggestionOptions {
  environment?: NodeJS.ProcessEnv
  picturesDirectories?: readonly string[]
}

const defaultRegistry: GameRegistryReader = {
  readCandidates: readGameRegistryCandidates
}

/**
 * Validate a path from the registry or a common-location list. Only an
 * absolute, local, non-root directory is accepted. UNC/device paths are
 * rejected so a scan cannot leave this machine or open a device namespace.
 */
export function resolveLocalGamePath(raw: string): string | null {
  let value = raw.trim()
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    value = value.slice(1, -1).trim()
  }
  if (!value || value.length > 32_767 || value.includes('\0')) return null
  if (/^[\\/]{2}/.test(value)) return null
  if (/[*?"<>|]/.test(value)) return null
  if (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(value)) return null
  if (!isAbsolute(value)) return null
  const resolved = resolve(value)
  if (isFileSystemRoot(resolved)) return null
  return resolved
}

async function statSafe(path: string) {
  try {
    return await fs.stat(path)
  } catch {
    return null
  }
}

/**
 * Search only a few real parents for the official launcher. Starting at the
 * parent keeps a file named `Launcher.exe` inside the game folder from being
 * mistaken for the launcher itself.
 */
async function findUpwardFile(start: string, parts: readonly string[]): Promise<string | null> {
  let directory = start
  for (let depth = 0; depth <= MAX_LAUNCHER_PARENTS; depth += 1) {
    const candidate = join(directory, ...parts)
    if ((await statSafe(candidate))?.isFile()) return candidate
    const parent = dirname(directory)
    if (parent === directory || !isAbsolute(parent) || isFileSystemRoot(parent)) break
    directory = parent
  }
  return null
}

/**
 * Confirmed official Hypergryph launcher roots from the exact uninstall entry.
 * The registry row only nominates a root; both the directory and its
 * `Launcher.exe` must exist. No parent, sibling or disk-wide search is used.
 */
async function confirmedOfficialLauncherRoots(
  rows: readonly RegistryGameCandidate[]
): Promise<string[]> {
  const roots = new Map<string, string>()
  for (const row of rows) {
    if (row.game !== 'endfield' || row.launcher !== 'hypergryph') continue
    const root = resolveLocalGamePath(row.path)
    if (!root) continue
    const key = normalizeGamePath(root)
    if (roots.has(key)) continue
    if (!(await statSafe(root))?.isDirectory()) continue
    if (!(await statSafe(join(root, HYPERGRYPH_LAUNCHER_EXE)))?.isFile()) continue
    roots.set(key, root)
  }
  return [...roots.values()]
}

function userPictures(environment: NodeJS.ProcessEnv): string | null {
  const profile = environment.USERPROFILE?.trim() || environment.HOME?.trim()
  if (!profile) return null
  return resolveLocalGamePath(join(profile, 'Pictures'))
}

/**
 * Pictures roots in preference order. Electron's known folder comes first so a
 * redirected Windows Pictures folder works; the literal profile Pictures folder
 * remains a fallback for installations where Electron cannot report it.
 */
function picturesRoots(
  directories: readonly string[] | undefined,
  environment: NodeJS.ProcessEnv
): string[] {
  const roots = new Map<string, string>()
  const add = (value: string | null | undefined): void => {
    if (!value) return
    const path = resolveLocalGamePath(value)
    if (!path) return
    const key = normalizeGamePath(path)
    if (!roots.has(key)) roots.set(key, path)
  }
  for (const directory of directories ?? []) add(directory)
  add(userPictures(environment))
  return [...roots.values()]
}

function isChildPath(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target))
  return rel !== '' && rel !== '..' &&
    !rel.startsWith('../') && !rel.startsWith('..\\') && !isAbsolute(rel)
}

function isSameOrChildPath(root: string, target: string): boolean {
  return normalizeGamePath(root) === normalizeGamePath(target) || isChildPath(root, target)
}

/**
 * Accept only a real directory below `root`. Junctions, symlinks and reparse
 * points anywhere from the trusted root down are rejected, and the resolved
 * target must stay inside the resolved root so a link cannot redirect a scan.
 */
async function isRealDirectoryWithin(root: string, target: string): Promise<boolean> {
  if (!isChildPath(root, target)) return false
  const rootKey = normalizeGamePath(root)
  try {
    let current = target
    for (;;) {
      const info = await fs.lstat(current)
      if (!info.isDirectory() || info.isSymbolicLink()) return false
      if (normalizeGamePath(current) === rootKey) break
      const parent = dirname(current)
      if (parent === current) return false
      current = parent
    }
    return isChildPath(await fs.realpath(root), await fs.realpath(target))
  } catch {
    return false
  }
}

async function verifyGameLayout(spec: GameSpec, directory: string): Promise<boolean> {
  const executablePath = join(directory, ...spec.executable)
  if (!(await statSafe(executablePath))?.isFile()) return false
  for (const parts of spec.requirements) {
    const stat = await statSafe(join(directory, ...parts))
    if (parts.at(-1)?.endsWith('_Data') ? !stat?.isDirectory() : !stat?.isFile()) return false
  }
  if (spec.configFiles) {
    let found = false
    for (const parts of spec.configFiles) {
      if ((await statSafe(join(directory, ...parts)))?.isFile()) {
        found = true
        break
      }
    }
    if (!found) return false
  }
  return true
}

/**
 * Re-check a manually bound game before offering its known screenshot folder.
 * Only the three newly added games have a rule; a wrong game id, a missing
 * marker or an arbitrary directory never produces a suggestion.
 */
export async function verifyGameDirectory(
  game: AddonId,
  rawDirectory: string
): Promise<string | null> {
  if (typeof rawDirectory !== 'string') return null
  const spec = GAME_SPECS.find((candidate) => candidate.id === game)
  const directory = resolveLocalGamePath(rawDirectory)
  if (!spec || !directory || !(await verifyGameLayout(spec, directory))) return null
  return directory
}

interface ScreenshotCandidate {
  root: string
  path: string
}

function screenshotCandidates(
  spec: GameSpec,
  directory: string,
  pictures: readonly string[]
): ScreenshotCandidate[] {
  const candidates: ScreenshotCandidate[] = []
  if (spec.screenshot?.gameDirectory) {
    candidates.push({
      root: directory,
      path: join(directory, ...spec.screenshot.gameDirectory)
    })
  }
  if (spec.screenshot?.pictures) {
    for (const root of pictures) {
      candidates.push({
        root,
        path: join(root, ...spec.screenshot.pictures)
      })
    }
  }
  return candidates
}

async function screenshotSuggestion(
  spec: GameSpec,
  directory: string,
  pictures: readonly string[]
): Promise<string | null> {
  for (const candidate of screenshotCandidates(spec, directory, pictures)) {
    const path = resolveLocalGamePath(candidate.path)
    if (!path) continue
    if (await isRealDirectoryWithin(candidate.root, path)) return path
  }
  return null
}

/**
 * Resolve one verified game's known screenshot folder without a scan. The
 * caller supplies the current Pictures roots (normally Electron's known folder)
 * so no disk-wide search or image read is needed.
 */
export async function resolveGameScreenshotSuggestion(
  game: AddonId,
  rawGameDirectory: string,
  options: GameScreenshotSuggestionOptions = {}
): Promise<string | null> {
  if (typeof rawGameDirectory !== 'string') return null
  const spec = GAME_SPECS.find((candidate) => candidate.id === game)
  if (!spec?.screenshot) return null
  const directory = resolveLocalGamePath(rawGameDirectory)
  if (!directory || !(await verifyGameLayout(spec, directory))) return null
  return screenshotSuggestion(
    spec,
    directory,
    picturesRoots(options.picturesDirectories, options.environment ?? process.env)
  )
}

async function resolveLaunch(
  spec: GameSpec,
  directory: string,
  executablePath: string,
  officialLauncherRoot?: string
): Promise<{ launch: GameDiscoveryLaunch; launchName?: string } | null> {
  const rule = spec.launch
  if (!rule) {
    return {
      launch: {
        targetPath: executablePath,
        arguments: '',
        // A nested game binary (NTE's HTGame.exe) needs its own folder; for
        // every other verified layout this is the same install directory.
        workingDirectory: dirname(executablePath),
        runAsAdmin: true
      }
    }
  }
  let target: string | null
  if (officialLauncherRoot) {
    // Use only the launcher file at the root that the registry explicitly
    // named. Looking upwards here could bind an unrelated same-name file.
    const candidate = join(officialLauncherRoot, ...rule.file)
    target = (await statSafe(candidate))?.isFile() ? candidate : null
  } else if (rule.searchParents) {
    target = await findUpwardFile(dirname(directory), rule.file)
  } else {
    const candidate = join(directory, ...rule.file)
    target = (await statSafe(candidate))?.isFile() ? candidate : null
  }
  if (!target) return null
  return {
    launch: {
      targetPath: target,
      arguments: rule.arguments,
      workingDirectory: dirname(target),
      runAsAdmin: true
    },
    launchName: rule.name
  }
}

interface FoundGame {
  directory: string
  executablePath: string
  executableName: string
  marker: string
  launch: GameDiscoveryLaunch
  launchName?: string
  suggestedScreenshotDirectory: string | null
}

async function inspectDirectory(
  spec: GameSpec,
  rawDirectory: string,
  pictures: readonly string[],
  officialLauncherRoot?: string,
  indexed = false
): Promise<FoundGame | null> {
  // An enumerated mount root may itself contain the game. Registry strings do
  // not get this exception, and the update service still validates write targets.
  const directory = indexed && isAbsolute(rawDirectory) && isFileSystemRoot(rawDirectory)
    ? resolve(rawDirectory) : resolveLocalGamePath(rawDirectory)
  if (!directory || !(await verifyGameLayout(spec, directory))) return null

  const executablePath = join(directory, ...spec.executable)
  const launch = await resolveLaunch(spec, directory, executablePath, officialLauncherRoot)
  if (!launch) return null
  return {
    directory,
    executablePath,
    executableName: basename(executablePath),
    marker: spec.marker,
    launch: launch.launch,
    launchName: launch.launchName,
    suggestedScreenshotDirectory: await screenshotSuggestion(spec, directory, pictures)
  }
}

/** Inspect a root and only its fixed, known sub-folders. */
async function inspectRoot(
  spec: GameSpec,
  rawRoot: string,
  pictures: readonly string[],
  officialLauncherRoot?: string,
  checkedRoots?: Set<string>
) {
  const root = resolveLocalGamePath(rawRoot)
  if (!root) return null
  const key = normalizeGamePath(root)
  if (checkedRoots?.has(key)) return null
  checkedRoots?.add(key)
  if (!(await statSafe(root))?.isDirectory()) return null
  for (const parts of spec.subdirectories) {
    const directory = join(root, ...parts)
    const found = await inspectDirectory(spec, directory, pictures, officialLauncherRoot)
    if (found) return found
  }
  return null
}

/**
 * From a confirmed official launcher root, inspect only the known relative
 * game folders (including layouts that are valid only under that root). The
 * launcher root itself is deliberately not accepted: a launcher being
 * installed says nothing about which game is installed there.
 */
async function inspectLauncherRoot(
  spec: GameSpec,
  launcherRoot: string,
  pictures: readonly string[]
): Promise<FoundGame | null> {
  const directories = new Set(
    [...spec.subdirectories, ...(spec.launcherSubdirectories ?? [])]
      .filter((parts) => parts.length > 0)
      .map((parts) => join(launcherRoot, ...parts))
  )
  for (const directory of directories) {
    const found = await inspectDirectory(spec, directory, pictures, launcherRoot)
    if (found) return found
  }
  return null
}

function commonRoots(spec: GameSpec, environment: NodeJS.ProcessEnv): string[] {
  const programRoots = [
    environment.ProgramFiles,
    environment['ProgramFiles(x86)'],
    environment.ProgramW6432
  ].filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
  const roots = new Set<string>()
  for (const programRoot of programRoots) {
    const base = resolveLocalGamePath(programRoot)
    if (!base) continue
    for (const parts of spec.commonBases) {
      const candidate = join(base, ...parts)
      const resolved = resolveLocalGamePath(candidate)
      if (resolved) roots.add(resolved)
    }
  }
  return [...roots]
}

/**
 * Resolve the idv-login lookup options.
 *
 * Production calls without `environment`, so the reusable installer module
 * checks the real `%ProgramData%` flag and the fixed D:/C:/Public Documents
 * locations. An explicitly injected environment is an isolated machine view
 * used by tests: keep its ProgramData/Public/LocalAppData defaults, but mark
 * the platform non-Windows so the module does not probe the literal D:/C:
 * roots of the real machine.
 */
function identityVLookup(options: GameDiscoveryOptions): IdentityVInstallOptions | null {
  const configured = options.identityVInstall
  if (configured === false) return null
  if (configured) {
    const env = configured.env ?? options.environment ?? process.env
    // An explicitly supplied environment is isolated by default. Callers that
    // want its ProgramData/Public/LocalAppData defaults can opt in explicitly.
    const includeDefaultDirectories = configured.includeDefaultDirectories ??
      (configured.env === undefined && options.environment === undefined)
    return {
      ...configured,
      env,
      platform: configured.platform ?? process.platform,
      includeDefaultDirectories
    }
  }
  if (options.environment) {
    // Do not fall back to C:\ProgramData when the isolated environment does
    // not define ProgramData; that would read the real install_root.flag.
    if (!options.environment.ProgramData?.trim()) return null
    return {
      env: options.environment,
      platform: 'linux',
      includeDefaultDirectories: true
    }
  }
  return { env: process.env, platform: process.platform }
}

/**
 * Verify a real Identity V game root. The idv-login marker is installation
 * metadata (not an account/token store) and lets us avoid treating an arbitrary
 * unrelated `dwrg.exe` elsewhere as this game. We only read `path` and
 * `startup_path`; no other field is retained or logged.
 */
export async function identityVGameRoot(
  rawDirectory: string | null | undefined
): Promise<string | null> {
  const root = resolveLocalGamePath(rawDirectory ?? '')
  if (!root) return null
  const executable = join(root, 'dwrg.exe')
  if (!(await statSafe(executable))?.isFile()) return null
  const markerPath = join(root, IDENTITY_V_GAME_MARKER)
  const marker = await statSafe(markerPath)
  if (!marker?.isFile() || marker.size > MAX_IDENTITY_V_MARKER_BYTES) return null
  try {
    const value: unknown = JSON.parse((await fs.readFile(markerPath)).toString('utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    const record = value as Record<string, unknown>
    if (typeof record.path !== 'string' || record.path.length > 32_767 || record.path.includes('\0')) return null
    if (!isAbsolute(record.path)) return null
    // Compare physical files, not spellings: a junction/short-name alias is
    // still the same installation and must not count as a second candidate.
    const [executableReal, markerReal] = await Promise.all([
      fs.realpath(executable),
      fs.realpath(resolve(record.path))
    ])
    if (normalizeGamePath(executableReal) !== normalizeGamePath(markerReal)) return null
    if (record.startup_path !== undefined && record.startup_path !== 'dwrg.exe') return null
    return root
  } catch {
    return null
  }
}

/** Accept an absolute local directory, including a drive root used by the quick check. */
function identityVQuickRoot(raw: string): string | null {
  const value = raw.trim()
  if (!value || value.length > 32_767 || value.includes('\0')) return null
  if (/^[\\/]{2}/.test(value)) return null
  if (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(value)) return null
  if (!isAbsolute(value)) return null
  return resolve(value)
}

let fixedDriveCache: { at: number; roots: readonly string[] } | undefined

/**
 * Only fixed, ready Windows drives. This is one bounded system query; the
 * caller then checks the single known `dwrg` child at each drive root. It is
 * never a directory walk.
 */
async function fixedWindowsDriveRoots(signal?: AbortSignal): Promise<string[]> {
  if (process.platform !== 'win32') return []
  if (fixedDriveCache && Date.now() - fixedDriveCache.at < FIXED_DRIVE_CACHE_MS) {
    return [...fixedDriveCache.roots]
  }
  const output = await runPowerShell(String.raw`
$ErrorActionPreference = 'Stop'
$roots = New-Object 'System.Collections.Generic.List[string]'
foreach ($drive in [IO.DriveInfo]::GetDrives()) {
  if ($drive.DriveType -eq 'Fixed' -and $drive.IsReady) { $roots.Add($drive.Name) }
}
$roots.ToArray() -join [Environment]::NewLine
`, { systemOnly: true, signal, timeout: 5_000, maxBuffer: 16 * 1024 })
  const roots = output.split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^[a-z]:\\$/i.test(line))
    .map((line) => identityVQuickRoot(line))
    .filter((line): line is string => line !== null)
  const unique = [...new Map(roots.map((root) => [normalizeGamePath(root), root])).values()]
    .sort((left, right) => normalizeGamePath(left).localeCompare(normalizeGamePath(right)))
  if (unique.length) fixedDriveCache = { at: Date.now(), roots: unique }
  return unique
}

/**
 * Fixed `\dwrg` folders for the quick scan. Tests inject roots; an injected
 * environment is an isolated machine view and never triggers real disk access.
 */
async function identityVQuickGameRoots(options: GameDiscoveryOptions): Promise<string[]> {
  if (options.identityVInstall === false) return []
  if (options.identityVDriveRoots) {
    return options.identityVDriveRoots
      .map((root) => identityVQuickRoot(root))
      .filter((root): root is string => root !== null)
      .map((root) => join(root, IDENTITY_V_QUICK_FOLDER))
  }
  if (options.environment !== undefined) return []
  if (options.identityVInstall && options.identityVInstall.env !== undefined) return []
  try {
    const roots = await fixedWindowsDriveRoots(options.signal)
    return roots.map((root) => join(root, IDENTITY_V_QUICK_FOLDER))
  } catch {
    // A transient drive-query failure must not hide the launcher or fail the scan.
    return []
  }
}

/**
 * Fixed-drive bodies for the indexed verifier. Discovery already verified
 * these roots, but only a single suggested root survives on its candidate.
 * Re-running the same bounded (cached for five minutes) `<drive>:\dwrg`
 * lookup lets the verifier see the complete set, so one registered body
 * cannot hide a distinct fixed-drive body and several fixed-only bodies stay
 * available for manual binding.
 */
async function identityVQuickBodyHints(
  options: GameDiscoveryOptions
): Promise<(VolumeFileHint & { source?: GameDiscoverySource })[]> {
  if (options.addonId && options.addonId !== 'identityv') return []
  const roots = await identityVQuickGameRoots(options)
  return roots.map((directory) => ({ filename: 'dwrg.exe', directory, source: 'common-path' }))
}

/**
 * Verify every nominated directory and collapse physical aliases. Identity V
 * may have a normal client and a separate trial client; in that case no
 * arbitrary root is suggested and the user chooses the body explicitly.
 */
async function verifiedIdentityVGameRoots(
  rows: readonly RegistryGameCandidate[],
  extraDirectories: readonly string[]
): Promise<string[]> {
  const unique = new Map<string, string>()
  for (const raw of [...rows.map((row) => row.path), ...extraDirectories]) {
    const root = await identityVGameRoot(raw)
    if (!root) continue
    const real = await fs.realpath(root).catch(() => root)
    const key = normalizeGamePath(real)
    if (!unique.has(key)) unique.set(key, root)
  }
  return [...unique.values()]
}

/**
 * Build the Identity V candidate from the verified idv-login installation.
 * The launcher's directory is intentionally kept separate from the real game
 * root. That root is only an optional play-time hint: adding the discovered
 * tool never requires it, and omitting it must not fall back to the launcher
 * directory or watch a same-name process in the wrong folder.
 */
async function identityVCandidate(
  options: GameDiscoveryOptions,
  gameRootRows: readonly RegistryGameCandidate[],
  existingApps: readonly GameDiscoveryExistingApp[],
  verifiedRoot?: string,
  extraGameRoots: readonly string[] = []
): Promise<GameDiscoveryCandidate | null> {
  const lookup = identityVLookup(options)
  const installation = verifiedRoot
    ? { directory: verifiedRoot, version: await readIdentityVInstalledVersion(verifiedRoot) }
    : lookup ? await findIdentityVInstallation(null, lookup) : null
  if (!installation) return null
  const root = installation.directory
  for (const parts of IDENTITY_V_REQUIRED_FILES) {
    if (!(await statSafe(join(root, ...parts)))?.isFile()) return null
  }
  if (!await looksLikeIdentityVInstallation(root)) return null
  const verifiedGameRoots = await verifiedIdentityVGameRoots(gameRootRows, extraGameRoots)
  // More than one physical client is ambiguous: leave the optional body empty
  // instead of silently picking one. The launcher candidate itself is still
  // usable, and the user can bind the intended body explicitly.
  const suggestedGameDirectory = verifiedGameRoots.length === 1 ? verifiedGameRoots[0] : null
  const launch: GameDiscoveryLaunch = {
    targetPath: join(root, '点我启动工具.bat'),
    arguments: '--open-ui',
    workingDirectory: root,
    runAsAdmin: true
  }
  const base = {
    game: 'identityv' as const,
    name: '第五人格',
    installDirectory: root,
    executablePath: launch.targetPath,
    executableName: '点我启动工具.bat',
    marker: '点我启动工具.bat + python-embed/python.exe + src/main.pyc',
    version: installation.version,
    source: 'third-party' as const,
    launch,
    requiresGameDirectory: true,
    suggestedGameDirectory
  }
  return {
    ...base,
    launchName: 'IDV Login',
    monitorProcessNames: [...(MONITOR_PROCESS_NAMES.get('identityv') ?? ['dwrg.exe'])],
    alreadyAdded: isGameDiscoveryCandidateAlreadyAdded(base, existingApps)
  }
}

/**
 * The exact official launcher may only be attached to a confirmed mainland
 * official client. The update module already distinguishes official/Bilibili
 * from the installed launcher files; reuse that evidence rather than guessing
 * from a directory name.
 */
async function confirmedOfficialEndfieldGame(directory: string): Promise<boolean> {
  try {
    return (await inspectEndfieldInstallation(directory)).channel === 'official'
  } catch {
    return false
  }
}

/**
 * Fixed public evidence used for this rule (observed 2026-12-02; no upstream
 * code, data or assets copied):
 * - https://customer-service.hypergryph.com/app/endfield/question/ART177649315709249426294301
 *   (official support: the launcher's game settings can reveal the game root)
 * - https://github.com/MaaEnd/MaaEnd/issues/6457
 *   (public CN behavior report for `games/EndField Game`)
 *
 * Endfield's three physical layouts:
 *
 * - The game is under the exact registered official launcher root. Only the
 *   known relative game folders are inspected, and only the `Launcher.exe` at
 *   that root is used.
 * - The game is in a separately registered location, while the official
 *   launcher lives elsewhere. The launcher is associated only when exactly one
 *   official launcher root is registered, or when the game lies inside one of
 *   several registered roots. An external game must also prove the official
 *   client channel. Otherwise no candidate is produced rather than guessing
 *   between launchers/channels.
 * - No official launcher is registered at all. Only an exact registered
 *   `<...>\Hypergryph Launcher\games\EndField Game` row is accepted, using the
 *   correctly named `Launcher.exe` in its trusted ancestor and proving the
 *   official client channel. Sibling or cross-tree launchers are not used.
 *
 * A launcher row is never treated as a game path, and a registry game row is
 * only accepted together with a confirmed official launcher. A same-name
 * `Launcher.exe` found by guesswork is never attached.
 */
async function endfieldCandidates(
  spec: GameSpec,
  rows: readonly RegistryGameCandidate[],
  launcherRoots: readonly string[],
  pictures: readonly string[],
  existingApps: readonly GameDiscoveryExistingApp[],
  checkLauncherLayouts = true
): Promise<GameDiscoveryCandidate[]> {
  const found: FoundGame[] = []
  if (launcherRoots.length === 0) {
    // No verified launcher registration. Keep only the exact standard official
    // layout whose trusted ancestor already carries the official launcher:
    // `<...>\Hypergryph Launcher\games\EndField Game`. The registered row must
    // be that game folder itself; siblings and other parents are never searched.
    for (const row of rows) {
      const root = resolveLocalGamePath(row.path)
      if (!root) continue
      if (normalizeGamePath(basename(root)) !== normalizeGamePath('EndField Game')) continue
      if (normalizeGamePath(basename(dirname(root))) !== 'games') continue
      const launcherRoot = dirname(dirname(root))
      if (normalizeGamePath(basename(launcherRoot)) !== normalizeGamePath('Hypergryph Launcher')) continue
      if (!(await statSafe(launcherRoot))?.isDirectory()) continue
      if (!(await statSafe(join(launcherRoot, HYPERGRYPH_LAUNCHER_EXE)))?.isFile()) continue
      const game = await inspectDirectory(spec, root, pictures, launcherRoot)
      if (!game) continue
      if (!(await confirmedOfficialEndfieldGame(game.directory))) continue
      found.push(game)
    }
    return found.map((game) => toCandidate(spec, game, 'registry', existingApps))
  }

  // Exact registered launcher roots: known game folders only, never the root.
  if (checkLauncherLayouts) {
    for (const launcherRoot of launcherRoots) {
      const game = await inspectLauncherRoot(spec, launcherRoot, pictures)
      if (game) found.push(game)
    }
  }

  for (const row of rows) {
    const root = resolveLocalGamePath(row.path)
    if (!root) continue
    const containing = launcherRoots.filter((launcherRoot) => isSameOrChildPath(launcherRoot, root))
    let officialLauncherRoot: string | undefined
    let externalOfficialClient = false
    if (containing.length === 1) {
      officialLauncherRoot = containing[0]
    } else if (containing.length === 0 && launcherRoots.length === 1) {
      // The registered game location is outside the launcher tree. Use the
      // only confirmed official launcher instead of searching for a same-name
      // executable around the game.
      officialLauncherRoot = launcherRoots[0]
      externalOfficialClient = true
    } else {
      // Multiple launchers or a nested/ambiguous tree: do not guess.
      continue
    }
    const game = await inspectRoot(spec, row.path, pictures, officialLauncherRoot)
    if (!game) continue
    if (externalOfficialClient && !(await confirmedOfficialEndfieldGame(game.directory))) continue
    found.push(game)
  }

  return found.map((game) => toCandidate(spec, game, 'registry', existingApps))
}

function toCandidate(
  spec: GameSpec,
  found: FoundGame,
  source: GameDiscoverySource,
  existingApps: readonly GameDiscoveryExistingApp[]
): GameDiscoveryCandidate {
  const base = {
    game: spec.id,
    name: spec.name,
    installDirectory: found.directory,
    executablePath: found.executablePath,
    executableName: found.executableName,
    marker: found.marker,
    source
  }
  return {
    ...base,
    launch: { ...found.launch },
    launchName: found.launchName,
    monitorProcessNames: spec === globalGenshinSpec ? [found.executableName] :
      [...(MONITOR_PROCESS_NAMES.get(spec.id) ?? [found.executableName])],
    suggestedScreenshotDirectory: found.suggestedScreenshotDirectory,
    alreadyAdded: isGameDiscoveryCandidateAlreadyAdded(base, existingApps)
  }
}

/**
 * User-triggered scan of the eight locally discoverable clients.
 *
 * Only fixed registry keys / uninstall entries, idv-login's installer flag,
 * a few fixed folders and the single `<drive>:\\dwrg` Identity V folder are
 * read. Paths are never executed; each candidate must contain the expected
 * exact executable and every required marker. The
 * official/third-party launcher is used where the game cannot legally be
 * started directly. Results are de-duplicated and annotate existing apps so
 * the confirmation UI cannot create duplicates.
 */
export async function discoverGames(options: GameDiscoveryOptions = {}): Promise<GameDiscoveryResult> {
  const existingApps = options.existingApps ?? []
  const registry = options.registry ?? defaultRegistry
  const environment = options.environment ?? process.env
  const pictures = picturesRoots(options.picturesDirectories, environment)
  const now = options.now ?? (() => new Date())
  const wantsIdentityV = !options.addonId || options.addonId === 'identityv'
  // Run the bounded fixed-drive lookup alongside the registry query. It only
  // checks `<drive>:\dwrg`; arbitrary volume paths remain a deep-scan feature.
  const identityVGameRootsPromise = wantsIdentityV
    ? identityVQuickGameRoots(options)
    : Promise.resolve<string[]>([])

  const warnings: string[] = []
  let registryRows: readonly RegistryGameCandidate[] = []
  try {
    const loaded = await registry.readCandidates()
    registryRows = Array.isArray(loaded) ? loaded : []
  } catch {
    warnings.push('无法读取本机游戏登记，已仅检查常见安装路径')
  }

  const rowsByGame = new Map<AddonId, RegistryGameCandidate[]>()
  const launcherRows: RegistryGameCandidate[] = []
  for (const row of registryRows) {
    if (!row || typeof row.game !== 'string' || typeof row.path !== 'string') continue
    if (row.launcher !== undefined) {
      if (row.launcher === 'hypergryph' && row.game === 'endfield') launcherRows.push(row)
      continue
    }
    const rows = rowsByGame.get(row.game) ?? []
    rows.push(row)
    rowsByGame.set(row.game, rows)
  }
  const officialLaunchers = !options.addonId || options.addonId === 'arknights' || options.addonId === 'endfield'
    ? await confirmedOfficialLauncherRoots(launcherRows) : []

  const candidates: GameDiscoveryCandidate[] = []
  const seen = new Set<string>()
  const add = (candidate: GameDiscoveryCandidate): boolean => {
    const key = `${candidate.game}\0${normalizeGamePath(candidate.installDirectory)}`
    if (seen.has(key)) return false
    seen.add(key)
    candidates.push(candidate)
    return true
  }

  for (const spec of clientSpecs) {
    options.signal?.throwIfAborted()
    if (options.addonId && spec.id !== options.addonId) continue
    const checkedRoots = new Set<string>()
    if (spec.id === 'endfield') {
      // Endfield has a registered launcher that is not itself a game. Handle
      // its registry rows together with the confirmed launcher roots; the
      // ordinary same-tree loop would incorrectly bind an unrelated
      // `Launcher.exe` near a separately registered game directory.
      for (const candidate of await endfieldCandidates(
        spec,
        rowsByGame.get('endfield') ?? [],
        officialLaunchers,
        pictures,
        existingApps
      )) {
        add(candidate)
      }
    } else {
      for (const row of rowsByGame.get(spec.id) ?? []) {
        const found = await inspectRoot(spec, row.path, pictures, undefined, checkedRoots)
        if (found) add(toCandidate(spec, found, 'registry', existingApps))
      }
      // The official Hypergryph launcher root is shared by both games. It is
      // only a discovery base here: the existing Arknights layout must still
      // verify `Arknights.exe` + `Arknights_Data`, and its launch stays the
      // verified executable rather than the launcher's Endfield entry.
      if (spec.id === 'arknights') {
        for (const launcherRoot of officialLaunchers) {
          const found = await inspectLauncherRoot(spec, launcherRoot, pictures)
          if (found) add(toCandidate(spec, found, 'registry', existingApps))
        }
      }
    }
    for (const root of commonRoots(spec, environment)) {
      const found = await inspectRoot(spec, root, pictures, undefined, checkedRoots)
      if (found) add(toCandidate(spec, found, 'common-path', existingApps))
    }
  }

  try {
    const extraGameRoots = await identityVGameRootsPromise
    const identityV = wantsIdentityV
      ? await identityVCandidate(
        options,
        rowsByGame.get('identityv') ?? [],
        existingApps,
        undefined,
        extraGameRoots
      )
      : null
    if (identityV) add(identityV)
  } catch {
    warnings.push('无法检查 IDV Login 安装，已跳过第五人格')
  }

  return {
    candidates,
    warnings,
    scannedAt: now().toISOString()
  }
}

const filenameSpecs = new Map(clientSpecs.map(spec => [
  (spec.id === 'nte' ? 'NTELauncher.exe' : spec.executable[0]).toLowerCase(), spec
]))
const idvTool = '点我启动工具.bat'
export const gameDiscoveryFilenames: ReadonlySet<string> = new Set([...filenameSpecs.keys(), idvTool, 'dwrg.exe'])

async function hoyoEdition(candidate: GameDiscoveryCandidate): Promise<string | undefined> {
  const families: Partial<Record<AddonId, string>> = {
    genshin: 'hk4e', starrail: 'hkrpg', zzz: 'nap', petitplanet: 'hyg'
  }
  const family = families[candidate.game]
  if (!family) return undefined
  const file = join(candidate.installDirectory, 'config.ini')
  const info = await fs.lstat(file).catch(() => null)
  if (info?.isFile() && info.size <= 64 * 1024) {
    const ini = await fs.readFile(file, 'utf8').catch(() => '')
    const biz = /^\s*game_biz\s*=\s*([\w-]+)\s*$/im.exec(ini)?.[1].toLowerCase()
    const channel = /^\s*channel\s*=\s*(\d+)\s*$/im.exec(ini)?.[1]
    if (biz) {
      const region = biz === family + '_cn' ? '国服' : biz === family + '_global' ? '国际服' : biz
      return channel && channel !== '1' ? `${region} · 渠道 ${channel}` : region
    }
  }
  if (candidate.game === 'genshin') return candidate.executableName.toLowerCase() === 'genshinimpact.exe' ? '国际服' : '国服'
  return undefined
}

function clientWithoutLauncher(game: AddonId, name: string, root: string, exe: string,
  marker: string, missingLauncher: string): GameDiscoveryCandidate {
  return { game, name, installDirectory: root, executablePath: join(root, exe), executableName: exe,
    marker, missingLauncher, source: 'volume', alreadyAdded: false, monitorProcessNames: [exe] }
}

/** Merge physical filename hits with quick results, verifying candidates again even on cache hits. */
export async function verifyIndexedGames(
  quick: readonly GameDiscoveryCandidate[], hints: readonly VolumeFileHint[],
  registered: readonly RegistryGameCandidate[], options: GameDiscoveryOptions
): Promise<GameDiscoveryCandidate[]> {
  const pictures = picturesRoots(options.picturesDirectories, options.environment ?? process.env)
  // These two clients can be installed separately from their required launcher.
  // A registered client remains discoverable for manual binding when the launcher is absent.
  const registeredHints: (VolumeFileHint & { source?: GameDiscoverySource })[] = []
  for (const row of registered) {
    if (row.launcher || (options.addonId && row.game !== options.addonId)) continue
    if (row.game !== 'endfield' && row.game !== 'identityv') continue
    const root = resolveLocalGamePath(row.path)
    if (root) registeredHints.push({ filename: row.game === 'endfield' ? 'endfield.exe' : 'dwrg.exe', directory: root, source: 'registry' })
  }
  // Quick discovery verifies fixed-drive bodies before this re-verifier runs;
  // keep them in the same hint set so ambiguity is judged on the full picture.
  const clientHints = registeredHints.concat(await identityVQuickBodyHints(options), hints)
  const launchers = clientHints.some(hint => hint.filename === 'endfield.exe') &&
    (!options.addonId || options.addonId === 'endfield') ? await confirmedOfficialLauncherRoots(registered) : []
  const candidates = quick.map(candidate => ({ ...candidate }))
  const idvGames = new Map<string, GameDiscoverySource>()
  const checked = new Set(quick.map(item => item.executableName.toLowerCase() + '\0' + normalizeGamePath(item.installDirectory)))
  for (const hint of clientHints) {
    options.signal?.throwIfAborted()
    const key = hint.filename + '\0' + normalizeGamePath(hint.directory)
    if (checked.has(key)) continue
    checked.add(key)
    const source = hint.source ?? 'volume'
    if (hint.filename === idvTool || hint.filename === 'dwrg.exe') {
      if (options.addonId && options.addonId !== 'identityv') continue
      if (hint.filename === idvTool) {
        const tool = await identityVCandidate(options, [], [], hint.directory)
        if (tool) candidates.push(tool)
      } else {
        const root = await identityVGameRoot(hint.directory)
        if (root) idvGames.set(root, source)
      }
      continue
    }
    const spec = filenameSpecs.get(hint.filename)
    if (!spec || (options.addonId && options.addonId !== spec.id)) continue
    if (spec.id === 'endfield') {
      const row = { game: spec.id, path: hint.directory }
      const found = await endfieldCandidates(spec, [row], launchers, pictures, [], false)
      const candidate = found.find(item => normalizeGamePath(item.installDirectory) === normalizeGamePath(hint.directory))
      if (candidate) candidates.push({ ...candidate, source })
      else if (await verifyGameLayout(spec, hint.directory)) {
        candidates.push({ ...clientWithoutLauncher(spec.id, spec.name, hint.directory, spec.executable[0],
          spec.marker, '已找到游戏文件，请手动选择对应的启动器'), source,
          suggestedScreenshotDirectory: await screenshotSuggestion(spec, hint.directory, pictures) })
      }
      continue
    }
    const found = await inspectDirectory(spec, hint.directory, pictures, undefined, true)
    if (!found) continue
    const candidate = toCandidate(spec, found, 'volume', [])
    candidates.push(candidate)
  }
  // A separate idv-login install cannot be associated with a particular one of several clients.
  const toolsFound = candidates.filter(item => item.game === 'identityv' && item.requiresGameDirectory)
  for (const item of toolsFound) if (item.suggestedGameDirectory && !idvGames.has(item.suggestedGameDirectory)) {
    idvGames.set(item.suggestedGameDirectory, 'registry')
  }
  const realIdvGames = new Map<string,string>()
  for (const directory of idvGames.keys()) {
    const real = await fs.realpath(directory).catch(() => null)
    // Keep the first spelling, as discovery does: registered rows precede the
    // fixed-drive hints, so a junction alias is not replaced by its target.
    if (real && !realIdvGames.has(normalizeGamePath(real))) {
      realIdvGames.set(normalizeGamePath(real), directory)
    }
  }
  if (realIdvGames.size === 1 && toolsFound.length) {
    for (const tool of toolsFound) tool.suggestedGameDirectory = [...realIdvGames.values()][0]
  } else {
    for (const tool of toolsFound) tool.suggestedGameDirectory = null
    for (const root of realIdvGames.values()) {
      candidates.push({ ...clientWithoutLauncher('identityv', '第五人格', root, 'dwrg.exe',
        'dwrg.exe + .idv-login-installation.json', '可手动绑定此客户端使用的 IDV Login 启动入口'), source: idvGames.get(root)! })
    }
  }
  const seen = new Set<string>()
  const results: GameDiscoveryCandidate[] = []
  const appDirectories = new Set<string>()
  for (const app of options.existingApps ?? []) {
    if (!app.gameDirectory) continue
    const stat = await fs.stat(app.gameDirectory, {bigint:true}).catch(() => null)
    if (stat?.ino) appDirectories.add(`${stat.dev}/${stat.ino}`)
  }
  for (const candidate of candidates) {
    options.signal?.throwIfAborted()
    // Volume aliases and junctions can spell one installation several ways.
    const stat = await fs.stat(candidate.installDirectory, { bigint:true }).catch(() => null)
    if (!stat?.isDirectory()) continue
    const key = candidate.game + '/' + (stat.ino ? `${stat.dev}/${stat.ino}` :
      normalizeGamePath(await fs.realpath(candidate.installDirectory)))
    if (seen.has(key)) continue
    seen.add(key)
    const item = { ...candidate, alreadyAdded: appDirectories.has(`${stat.dev}/${stat.ino}`) ||
      isGameDiscoveryCandidateAlreadyAdded(candidate, options.existingApps ?? []) }
    if (item.game === 'endfield') {
      const installation = await inspectEndfieldInstallation(item.installDirectory).catch(() => null)
      if (installation) {
        item.edition = installation.channel === 'bilibili' ? 'B 服' : '官服'
        item.version = installation.localVersion
      }
    } else item.edition = await hoyoEdition(item)
    results.push(item)
  }
  return results
}
