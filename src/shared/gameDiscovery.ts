import type { AddonId, AppEntry, NewAppEntry, NewLaunchMethod } from './types'

/**
 * Read-only local game discovery.
 *
 * Candidates are only produced after the exact game executable (and, where
 * required, its `_Data` marker, `config.ini`, official launcher or nested game
 * binary) was found in a registered, common or discovered volume location.
 * Nothing here describes update
 * availability: a detected game can still be unsupported / not updatable, and
 * that decision stays with the update page. Region/Biz validation also stays in
 * the update module, which must refuse an install from another region.
 */
export type GameDiscoverySource = 'registry' | 'common-path' | 'third-party' | 'volume'

/** How the app starts by default; may differ from the verified game binary. */
export interface GameDiscoveryLaunch {
  targetPath: string
  arguments: string
  workingDirectory: string
  runAsAdmin: boolean
}

export interface GameDiscoveryCandidate {
  game: AddonId
  /** Display name of the add-on (原神 / 崩坏：星穹铁道 / 绝区零 / 明日方舟 / …). */
  name: string
  /**
   * Directory that contains the verified install. For most games this is the
   * game root; for a third-party launcher it is that launcher's install root.
   */
  installDirectory: string
  /**
   * Verified launch entry. This is usually the game executable, but for a
   * launcher-based game it may be the launcher's `.bat`/`.exe` entry.
   */
  executablePath: string
  executableName: string
  /** Known install marker(s), for example `YuanShen_Data` or `Endfield_Data + config.ini`. */
  marker: string
  /** Identity read from the actual client configuration, when available. */
  edition?: string
  /** A verified client whose separate launcher could not be associated safely. */
  missingLauncher?: string
  /** Installed version when the discovery rule can read one without executing anything. */
  version?: string | null
  source: GameDiscoverySource
  /** True when an existing app already points at this directory/executable. */
  alreadyAdded: boolean
  /**
   * Default legal launch. Omitted by older callers and then falls back to the
   * verified executable; launcher-based games (Endfield/Identity V) always
   * provide it. NTE also provides it, but for its verified nested game binary
   * rather than the launcher used only for detection/registration.
   */
  launch?: GameDiscoveryLaunch
  /** User-facing name of a distinct official launcher, e.g. 鹰角启动器. */
  launchName?: string
  /** Real game process names to watch; never the official launcher. */
  monitorProcessNames?: string[]
  /**
   * The launcher and the game can live in different directories (Identity V's
   * idv-login is one example). When true, `installDirectory` is the launcher
   * directory and must never become the app's game directory. The real game
   * root is an optional process-monitoring hint; adding, launching and updating
   * the launcher do not require it.
   */
  requiresGameDirectory?: boolean
  /**
   * Real game root that was verified independently from the launcher (for
   * example a validated registry hint). It is still only a suggestion; the
   * user may keep, replace or omit it before `apps:add`.
   */
  suggestedGameDirectory?: string | null
  /**
   * Existing screenshot folder discovered from the official layout. Discovery
   * only displays this suggestion; the player may opt in when adding, but the
   * main process re-derives and verifies the directory instead of trusting this
   * renderer-visible path.
   */
  suggestedScreenshotDirectory?: string | null
}

export type GameDiscoveryMode = 'quick' | 'deep'

export interface ExtensionGameCandidate extends Omit<GameDiscoveryCandidate, 'game' | 'source'> {
  game: 'extension'
  source: 'registry' | 'selected-folder'
  ticket: string
  owner: string
  monitorPath: string
}

export type ReviewGameCandidate = GameDiscoveryCandidate | ExtensionGameCandidate

export interface GameDiscoveryResult {
  /** Manual review only. Tickets are private to the requesting window/session. */
  extensionCandidates?: ExtensionGameCandidate[]
  /** Missing in results saved by older releases. Only deep scans enumerate volumes. */
  mode?: GameDiscoveryMode
  candidates: GameDiscoveryCandidate[]
  /** Non-fatal problems, e.g. the registry could not be read. */
  warnings: string[]
  scannedAt: string
  coverage?: GameDiscoveryCoverage
}

export interface GameDiscoveryCoverage {
  complete: boolean
  roots: string[]
  /** Physical volume access paths whose directory enumeration finished with no unreadable paths. */
  completedRoots?: string[]
  issues: { path: string; reason: string }[]
  issueCount: number
}

export interface GameDiscoveryProgress {
  phase: 'quick' | 'volumes'
  root?: string
  directories: number
  candidates: GameDiscoveryCandidate[]
}

export interface GameDiscoveryRequest {
  /** Defaults to registered installs and fixed paths. Volume enumeration is opt-in. */
  mode?: GameDiscoveryMode
  addonId?: AddonId
  refresh?: boolean
  requestId?: string
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

/**
 * Validate a discovery result persisted by a journal/receipt before trusting
 * its paths or candidate list. Unknown future fields are ignored; a malformed
 * candidate or coverage record rejects the whole saved result.
 */
export function isGameDiscoveryResult(value: unknown): value is GameDiscoveryResult {
  if (!record(value) || (value.mode !== undefined && value.mode !== 'quick' && value.mode !== 'deep') ||
      typeof value.scannedAt !== 'string' || !strings(value.warnings) ||
      !Array.isArray(value.candidates)) return false
  if (!value.candidates.every(candidate => record(candidate) &&
    ['name','game','installDirectory','executablePath','executableName','marker','source'].every(key =>
      typeof candidate[key] === 'string') && typeof candidate.alreadyAdded === 'boolean' &&
    ['edition','missingLauncher','version','launchName','suggestedGameDirectory','suggestedScreenshotDirectory'].every(key =>
      candidate[key] == null || typeof candidate[key] === 'string') &&
    (candidate.monitorProcessNames === undefined || strings(candidate.monitorProcessNames)) &&
    (candidate.launch === undefined || record(candidate.launch) && typeof candidate.launch.targetPath === 'string' &&
      typeof candidate.launch.workingDirectory === 'string' && typeof candidate.launch.arguments === 'string' &&
      typeof candidate.launch.runAsAdmin === 'boolean'))) return false
  const coverage = value.coverage
  return coverage === undefined || record(coverage) && typeof coverage.complete === 'boolean' &&
    strings(coverage.roots) && (coverage.completedRoots === undefined || strings(coverage.completedRoots)) &&
    Number.isSafeInteger(coverage.issueCount) && Number(coverage.issueCount) >= 0 &&
    Array.isArray(coverage.issues) && coverage.issues.every(issue =>
      record(issue) && typeof issue.path === 'string' && typeof issue.reason === 'string')
}

/** Game discovery methods merged into `KevinApi` and exposed by preload. */
export interface GameDiscoveryApi {
  chooseExtensionGameRoot(): Promise<GameDiscoveryResult | null>
  importExtensionGame(ticket: string, useScreenshot: boolean): Promise<AppEntry | null>
  gameDiscoveryScan(options?: GameDiscoveryRequest): Promise<GameDiscoveryResult>
  gameDiscoveryCancel(requestId: string): Promise<void>
  onGameDiscoveryProgress(callback: (id: string, progress: GameDiscoveryProgress) => void): () => void
}

/** Minimal shape used for duplicate detection (a real `AppEntry` fits). */
export interface GameDiscoveryExistingApp {
  gameDirectory?: string | null
  launchMethods?: readonly { targetPath?: string | null }[]
}

/**
 * Case/separator-insensitive identity for Windows paths. Shared with the
 * renderer so the confirmation list and the main-process scan agree on what
 * "already added" means.
 */
export function normalizeGamePath(value: string | null | undefined): string {
  if (!value) return ''
  let path = value.trim().replace(/\//g, '\\')
  if (/^\\\\\?\\UNC\\/i.test(path)) path = `\\\\${path.slice(8)}`
  else if (/^\\\\\?\\/i.test(path)) path = path.slice(4)
  while (path.length > 3 && path.endsWith('\\')) path = path.slice(0, -1)
  return path.toLowerCase()
}

/** Whether an app already points at the candidate's install directory, exe or launcher. */
export function isGameDiscoveryCandidateAlreadyAdded(
  candidate: Pick<GameDiscoveryCandidate, 'installDirectory' | 'executablePath'> & {
    launch?: { targetPath?: string | null }
    suggestedGameDirectory?: string | null
  },
  apps: readonly GameDiscoveryExistingApp[]
): boolean {
  const installDirectory = normalizeGamePath(candidate.installDirectory)
  const executablePath = normalizeGamePath(candidate.executablePath)
  const launchTarget = normalizeGamePath(candidate.launch?.targetPath)
  const suggestedGameDirectory = normalizeGamePath(candidate.suggestedGameDirectory)
  if (!installDirectory || !executablePath) return false
  return apps.some((app) => {
    const appDirectory = normalizeGamePath(app.gameDirectory)
    if (appDirectory === installDirectory) return true
    // An app may already use the real game root while its launcher lives
    // elsewhere. Treat that as the same game rather than importing it twice.
    if (suggestedGameDirectory !== '' && appDirectory === suggestedGameDirectory) return true
    return (app.launchMethods ?? []).some((method) => {
      const target = normalizeGamePath(method.targetPath)
      return target === executablePath || (!appDirectory && launchTarget !== '' && target === launchTarget)
    })
  })
}

/** Optional per-add values that discovery cannot derive from the launcher alone. */
export interface GameDiscoveryAddOptions {
  /**
   * Real game root for a candidate whose launcher directory differs from the
   * game. It becomes the app's `gameDirectory` and the process-monitor root.
   * Omit it to add the app without timing; the launcher directory is never
   * substituted for it.
   */
  gameDirectory?: string | null
  /**
   * The player explicitly opted in to the verified screenshot folder shown in
   * discovery. The main process derives and re-checks the path again on add;
   * this option never carries a path from the renderer.
   */
  useScreenshotSuggestion?: boolean
}

/**
 * Build the payload for the existing `apps:add` command. Discovery never adds
 * anything itself: the renderer calls this only after the user checked the
 * candidate and confirmed the import.
 *
 * `gameDirectory` is the verified game folder while the launch target may be a
 * launcher from its parent directory; the two are intentionally independent.
 *
 * When `requiresGameDirectory` is set, the launcher directory is never used as
 * the game directory. The caller may omit the real game root: both the game
 * directory and the watched process list then stay empty instead of binding
 * `installDirectory`, which would let a same-name launcher process be counted
 * as the game. The verified game root remains an optional monitoring hint.
 */
export function discoveredGameToNewApp(
  candidate: GameDiscoveryCandidate,
  options: GameDiscoveryAddOptions = {}
): NewAppEntry {
  const launch = candidate.launch ?? {
    targetPath: candidate.missingLauncher ? '' : candidate.executablePath,
    arguments: '',
    workingDirectory: candidate.missingLauncher ? '' : candidate.installDirectory,
    runAsAdmin: true
  }
  const method: NewLaunchMethod = {
    targetPath: launch.targetPath,
    arguments: launch.arguments,
    workingDirectory: launch.workingDirectory,
    runAsAdmin: launch.runAsAdmin
  }
  if (candidate.launchName) method.name = candidate.launchName
  const chosenGameDirectory = options.gameDirectory?.trim() ||
    candidate.suggestedGameDirectory?.trim() ||
    ''
  // Never accept the launcher copy (or its ancestor/descendant) as the game
  // root, even if a caller bypasses the discovery UI's path check. For a
  // launcher-based candidate the safe fallback is no monitored directory.
  const install = normalizeGamePath(candidate.installDirectory)
  const chosen = normalizeGamePath(chosenGameDirectory)
  const chosenOverlapsLauncher = !!chosen && candidate.requiresGameDirectory === true && (
    chosen === install ||
    chosen.startsWith(`${install}\\`) ||
    install.startsWith(`${chosen}\\`)
  )
  const gameDirectory = chosenGameDirectory && !chosenOverlapsLauncher
    ? chosenGameDirectory
    : candidate.requiresGameDirectory ? null : candidate.installDirectory
  const monitorProcessNames = candidate.requiresGameDirectory
    ? (gameDirectory && candidate.monitorProcessNames?.length ? [...candidate.monitorProcessNames] : [])
    : candidate.monitorProcessNames?.length
      ? [...candidate.monitorProcessNames]
      : [candidate.executableName]
  return {
    name: candidate.name,
    addonId: candidate.game,
    gameDirectory,
    ...(options.useScreenshotSuggestion === true && candidate.suggestedScreenshotDirectory
      ? { useSuggestedScreenshotDirectory: true }
      : {}),
    launchMethods: [method],
    monitorProcessNames
  }
}
