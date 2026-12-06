import { app } from 'electron'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_KEVIN_HUD, selectHudSkin } from '@shared/kevinHud'
import type { GameDiscoveryResult } from '@shared/gameDiscovery'
import { isRetiredOfficialPack } from '@shared/officialExtensions'
import {
  isUpgradeMigrationJournal,
  isStableMigrationVersion,
  isUpgradeMigrationSingleReason,
  normalizeUpgradeMigrationPolicy,
  plannedOperations, releaseOperations, type ReleaseOperation, type ReleaseOperationId,
  UPGRADE_MIGRATION_MAX_ATTEMPTS,
  UPGRADE_MIGRATION_SCHEMA,
  type UpgradeMigrationCurrent,
  type UpgradeMigrationJournal,
  type UpgradeMigrationPolicy,
  type UpgradeMigrationSingleReason,
  type UpgradeMigrationState,
  type UpgradeMigrationTask
} from '@shared/upgradeMigration'
import { acceptsMigrationVersion, compareVersions, isSemVerVersion, migrationRelease } from '@shared/version'
import { themeParameterKey } from '@shared/themePack'
import requiredMigration from '../../../resources/release-migrations/3.1.0.json'
import { clearUpgradeSource, readUpgradeSource, recoverLegacyHotUpgrade, type UpgradeSource } from './appActivation'
import { AppStore } from './appStore'
import { currentAppVersion } from './appVersion'
import { loadJsonSafe, writeFileAtomic } from './atomicFile'
import { openJsonStore } from './jsonStore'
import { log } from './logger'
import {
  applyLocalWallpapers,
  applySingleDecisions,
  buildWallpaperTasks,
  persistWallpaperLayers,
  persistWallpaperSingle,
  reconcileWallpapers
} from './upgradeWallpaperTasks'
import { loadReleaseUpgradePolicy } from './themePolicy'
import { scanInstalledGames } from './installedGameScan'
import { knownPicturesDirectories } from './gameScreenshots'
import { applyReleaseMigrationTheme } from './themeRegistry'
import { repairLegacyNoSubjectWallpapers } from './wallpaperMigrationRepair'
import { validateWallpaperPngLayers } from './wallpaperLayers'

/** Exact recipe the 3.1.1 patch builds on; it is the only compiled baseline. */
const BASELINE_MIGRATION_VERSION = '3.1.0'

/** The two game modules the 3.1.0 introduction adds to a returning profile. */
const BASELINE_GAME_ADDONS = ['identityv', 'petitplanet'] as const

/**
 * Admit a bundled plan only for an eligible build and a proven upgrade.
 * Persist each compiled operation before publishing its progress to the UI.
 */

const MAX_ERRORS = 8

interface ActiveMigration {
  dataDir: string
  /** The running application build. A resumed journal may target an older build. */
  appVersion: string
  journal: UpgradeMigrationJournal
  current: UpgradeMigrationCurrent | null
  background: Map<ReleaseOperationId,AbortController>
}

let active: ActiveMigration | null = null
let preparation: Promise<UpgradeMigrationState> | undefined
let queue = Promise.resolve()
const listeners = new Set<(state: UpgradeMigrationState) => void>()
export function stopUpgradeBackground(): void {
  for (const controller of active?.background.values() ?? []) controller.abort()
  active?.background.clear()
}
export function onUpgradeMigrationChanged(listener: (state: UpgradeMigrationState) => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function serial<T>(action: () => Promise<T>): Promise<T> {
  const next = queue.then(action).catch(error => {
    // The disk journal and config are the recovery point after any failed
    // write. Never report tentative in-memory mutations as completed work.
    stopUpgradeBackground()
    active = null
    throw error
  })
  queue = next.then(
    () => undefined,
    () => undefined
  )
  return next
}

function now(): string {
  return new Date().toISOString()
}

function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 2000)
}

const JOURNAL_NAME = /^upgrade-migration-(.+)\.json$/

function journalFile(dataDir: string, target: string): string {
  // One exact-target ledger per batch. The file name is the operation target,
  // which can be older than the running application after a continuation.
  return join(dataDir, `upgrade-migration-${target}.json`)
}

function isInactive(): UpgradeMigrationState {
  return {
    active: false,
    phase: 'inactive',
    target: null,
    from: null,
    total: 0,
    done: 0,
    failed: 0,
    skipped: 0,
    pending: 0,
    percent: 0,
    current: null,
    message: '无需升级迁移',
    errors: [],
    fatalError: null,
    canRetry: false,
    canFinish: false,
    updatedAt: null
  }
}

function publicState(migration: ActiveMigration): UpgradeMigrationState {
  const journal = migration.journal
  const total = journal.tasks.length
  const done = journal.tasks.filter((task) => task.outcome === 'done').length
  const failed = journal.tasks.filter((task) => task.outcome === 'failed').length
  const skipped = journal.tasks.filter((task) => task.outcome === 'skipped').length
  const queued = journal.tasks.filter((task) => task.outcome === 'pending').length
  const running = journal.tasks.filter((task) => task.outcome === 'running').length
  const pending = queued + running
  const complete = journal.phase === 'complete'
  const operations = journal.operations ?? []
  const operation = operations.find(op => !releaseOperations[op.id].background && op.phase !== 'done')
  const activeNow = !!operation || !!journal.fatalError
  const percent = total ? Math.min(100, Math.round(((done + skipped) / total) * 100)) : 0
  const errors = [
    ...(journal.fatalError ? [journal.fatalError] : []),
    ...journal.tasks.map((task) => task.error).filter((error): error is string => !!error)
  ].filter((error, index, all) => all.indexOf(error) === index).slice(0, MAX_ERRORS)
  const waiting = journal.tasks.find(
    (task) => (task.outcome === 'pending' || task.outcome === 'running') && !task.local
  )
  const current = complete
    ? null
    : migration.current ??
      (waiting
        ? { appName: waiting.appName, wallpaperName: waiting.wallpaperName, stage: '等待处理' }
        : null)

  let message: string
  if (complete) {
    if (journal.fatalError) message = '升级未完成：' + journal.fatalError
    else if (skipped > 0) message = `升级完成，${skipped} 张壁纸未能处理`
    else message = '升级完成'
  } else if (journal.fatalError) {
    message = '升级未完成：' + journal.fatalError
  } else if (operation && (operation.phase === 'pending' || operation.id !== 'wallpapers')) {
    message = operation.message || releaseOperations[operation.id].name
  } else if (pending > 0) {
    message = '正在迁移壁纸…'
  } else if (failed > 0) {
    message = `${failed} 张壁纸需要重试`
  } else {
    message = '正在完成升级…'
  }

  return {
    active: activeNow,
    phase: complete ? 'complete' : 'running',
    // The UI reports the batch target, not the build that happens to continue it.
    target: journal.target,
    from: journal.from,
    total,
    done,
    failed,
    skipped,
    pending,
    percent,
    current: operation?.id === 'wallpapers' ? current : null,
    operation: operation?.id,
    operations: structuredClone(operations),
    message,
    errors,
    fatalError: journal.fatalError,
    canRetry: !complete && (failed > 0 || journal.fatalError !== null),
    canFinish: !complete && pending === 0 && failed > 0 && !journal.fatalError,
    updatedAt: journal.updatedAt
  }
}

async function writeJournal(migration: ActiveMigration): Promise<void> {
  migration.journal.updatedAt = now()
  await writeFileAtomic(journalFile(migration.dataDir, migration.journal.target), JSON.stringify(migration.journal, null, 2))
  if (listeners.size) {
    const state = publicState(migration)
    for (const listener of listeners) listener(state)
  }
}

/**
 * Preserve unreadable and unknown journal formats in place.
 */
async function readJournal(dataDir: string, version: string): Promise<
  { status: 'ok'; journal: UpgradeMigrationJournal } |
  { status: 'none' } |
  { status: 'unreadable' }
> {
  const file = journalFile(dataDir, version)
  const result = await openJsonStore<unknown>(file, () => null, '升级迁移记录')
  if (!result.writable) return { status: 'unreadable' }
  if (result.status === 'ok') {
    if (isUpgradeMigrationJournal(result.data)) return { status: 'ok', journal: result.data }
    log('upgradeMigration: unsupported progress format retained at ' + file)
    return { status: 'unreadable' }
  }
  return { status: 'none' }
}

/**
 * A journal may outlive the build that started it. Continue the newest valid
 * ledger from the same release only while it is still incomplete; a newer
 * complete ledger is authoritative history and suppresses older leftovers.
 * The file name must equal its declared target, and only regular files are
 * read, so a stray/corrupt/renamed JSON file can never be adopted.
 */
async function readNewestPriorJournal(
  dataDir: string,
  appVersion: string
): Promise<UpgradeMigrationJournal | null> {
  const release = migrationRelease(appVersion)
  if (!release) return null
  let names: string[]
  try {
    names = await fs.readdir(dataDir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  let newest: string | null = null
  for (const name of names) {
    const match = JOURNAL_NAME.exec(name)
    if (!match) continue
    const target = match[1]
    if (!isSemVerVersion(target) || compareVersions(target, appVersion) >= 0 ||
        migrationRelease(target) !== release) continue
    if (!newest || compareVersions(target, newest) > 0) newest = target
  }
  if (!newest) return null
  const file = journalFile(dataDir, newest)
  try {
    if (!(await fs.lstat(file)).isFile()) return null
  } catch {
    return null
  }
  const result = await loadJsonSafe<unknown>(file)
  if (result.status !== 'ok' || !isUpgradeMigrationJournal(result.value) ||
      result.value.target !== newest) return null
  return result.value
}

/**
 * Find the newest valid ledger from the current patch lineage that is older
 * than the running build and no newer than the actual upgrade source. This
 * deliberately spans releases: while 3.1.2 runs, a 3.1.1 or 3.1.1-beta.2
 * ledger is the only durable evidence that an earlier one-time batch actually
 * completed. The exact 3.1.0 baseline is included as well, so a single lookup
 * can decide whether to resume unfinished work or only reuse finished work.
 */
async function readNewestPriorBatchJournal(
  dataDir: string,
  appVersion: string,
  floor: string,
  ceiling: string
): Promise<UpgradeMigrationJournal | null> {
  let names: string[]
  try {
    names = await fs.readdir(dataDir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  let newest: string | null = null
  for (const name of names) {
    const match = JOURNAL_NAME.exec(name)
    if (!match) continue
    const target = match[1]
    if (!isSemVerVersion(target) || compareVersions(target, appVersion) >= 0 ||
        compareVersions(target, floor) < 0 ||
        compareVersions(target, ceiling) > 0) continue
    if (!newest || compareVersions(target, newest) > 0) newest = target
  }
  if (!newest) return null
  const file = journalFile(dataDir, newest)
  try {
    if (!(await fs.lstat(file)).isFile()) return null
  } catch {
    return null
  }
  const result = await loadJsonSafe<unknown>(file)
  if (result.status !== 'ok' || !isUpgradeMigrationJournal(result.value) ||
      result.value.target !== newest) return null
  return result.value
}

async function findContinuableJournal(
  dataDir: string,
  appVersion: string,
  source: UpgradeSource | null
): Promise<UpgradeMigrationJournal | null> {
  // A stable release starts its own exact ledger even when the previous Beta
  // left a completed or partially running one. Beta per-item decisions are not
  // evidence for the stable batch; only the exact stable ledger may resume.
  if (isStableMigrationVersion(appVersion)) return null
  // A receipt for another target means a rollback/failed update; never revive
  // leftover work against a build it does not belong to.
  if (source && source.to !== appVersion) return null
  const prior = await readNewestPriorJournal(dataDir, appVersion)
  if (!prior || prior.phase !== 'running') return null
  let policy: UpgradeMigrationPolicy | null = null
  try {
    policy = await loadPolicy(appVersion)
  } catch (error) {
    // A broken current policy only matters when a real upgrade receipt exists.
    if (source) throw error
    log('upgradeMigration: could not inspect the current policy for continuation: ' + messageOf(error))
  }
  // Older than the shared recipe's coverage boundary is history, not work.
  if (policy?.schema === 2 && policy.replayFrom &&
      compareVersions(prior.target, policy.replayFrom) < 0) return null
  // A ledger from a build newer than the version we actually upgraded from
  // belongs to a rolled-back/tampered install and must not run here.
  if (source?.to === appVersion && compareVersions(prior.target, source.from) > 0) {
    log(`upgradeMigration: ${prior.target} batch is newer than upgrade source ${source.from}; not continued`)
    return null
  }
  return prior
}

let compiledBaseline: UpgradeMigrationPolicy | undefined

/** The statically imported 3.1.0 recipe is the only baseline dependency. */
function compiledBaselinePolicy(): UpgradeMigrationPolicy {
  if (!compiledBaseline) {
    const policy = normalizeUpgradeMigrationPolicy(requiredMigration)
    if (!policy || policy.version !== BASELINE_MIGRATION_VERSION ||
        !policy.appearance || !policy.wallpapers) {
      throw new Error('内置 3.1.0 升级迁移策略无效')
    }
    compiledBaseline = policy
  }
  return compiledBaseline
}

/**
 * Resolve a patch recipe against its exact baseline. Only the signed 3.1.0
 * introduction is inherited; the patch manifest itself stays small and never
 * repeats the theme or depth definitions.
 */
function resolvePolicyBaseline(policy: UpgradeMigrationPolicy): UpgradeMigrationPolicy {
  if (!policy.baseline) return policy
  const baseline = compiledBaselinePolicy()
  if (policy.baseline !== baseline.version) {
    throw new Error(`升级迁移策略依赖的 ${policy.baseline} 不是内置 3.1.0 批次`)
  }
  const inherited = plannedOperations(baseline)
  const local = policy.operations ?? []
  return {
    ...policy,
    appearance: policy.appearance ?? baseline.appearance,
    wallpapers: policy.wallpapers ?? baseline.wallpapers,
    operations: [...inherited, ...local.filter(id => !inherited.includes(id))]
  }
}

/**
 * Read the exact baseline ledger by name. A journal next to a real 3.1.x
 * receipt is either unfinished work to resume or completed evidence; a ledger
 * newer than the actual upgrade source is never trusted.
 */
async function readBaselineJournal(
  dataDir: string,
  policy: UpgradeMigrationPolicy,
  source: UpgradeSource
): Promise<UpgradeMigrationJournal | null> {
  const target = policy.baseline
  if (!target) return null
  const stored = await readJournal(dataDir, target)
  if (stored.status === 'unreadable') throw new Error('无法读取升级进度，请重试')
  if (stored.status !== 'ok' || stored.journal.target !== target) return null
  if (compareVersions(stored.journal.target, source.from) > 0) {
    log(`upgradeMigration: ${target} baseline is newer than upgrade source ${source.from}; ignored`)
    return null
  }
  return stored.journal
}

/** Operations that an older ledger actually recorded as finished. */
function provenOperations(
  journals: readonly (UpgradeMigrationJournal | null)[]
): Set<ReleaseOperationId> {
  const done = new Set<ReleaseOperationId>()
  for (const journal of journals) {
    for (const operation of journal?.operations ?? []) {
      if (operation.phase === 'done') done.add(operation.id)
    }
  }
  return done
}

/**
 * Decide which inherited baseline operations a patch batch must not replay.
 *
 * A completed exact baseline journal is authoritative. Otherwise only an
 * operation that an older ledger actually recorded as `done` is covered; a
 * greater Beta number alone never proves the introduction ran. A stable 3.1.x
 * source keeps the established one-time-choice behaviour, so appearance/depth
 * preferences are not forced again, and discovery still uses its explicit
 * evidence (a reviewed prior ledger or both introduced games).
 */
async function baselineCatchUp(
  journal: UpgradeMigrationJournal,
  baseline: UpgradeMigrationJournal | null,
  evidence: readonly (UpgradeMigrationJournal | null)[] = []
): Promise<OperationCatchUp | undefined> {
  const inherited = plannedOperations(compiledBaselinePolicy())
  if (!journal.policy.baseline) return undefined
  const done = new Set<ReleaseOperationId>()
  if (baseline?.phase === 'complete') {
    for (const id of inherited) done.add(id)
  } else {
    for (const id of provenOperations([baseline, ...evidence])) {
      if (inherited.includes(id)) done.add(id)
    }
    // A stable source keeps the existing one-time-choice behaviour: the
    // introduction already had its chance, so appearance and depth are not
    // forced again. Beta sources must prove this with ledger evidence.
    if (isStableMigrationVersion(journal.from) &&
        compareVersions(journal.from, BASELINE_MIGRATION_VERSION) >= 0) {
      done.add('appearance')
      done.add('wallpapers')
    }
    // Discovery is owed once per profile. A completed earlier batch already
    // ran and reviewed it; otherwise only an explicit import of both introduced
    // games proves it. Unrelated entries never suppress it, and the shared scan
    // filters out entries that are already present. A genuine pre-3.1.0 source
    // keeps its full one-time introduction.
    if (!done.has('discover-games') &&
        compareVersions(journal.from, BASELINE_MIGRATION_VERSION) >= 0) {
      const addons = new Set((await AppStore.load()).apps.map(entry => entry.addonId))
      if (BASELINE_GAME_ADDONS.every(addonId => addons.has(addonId))) done.add('discover-games')
    }
  }
  if (!done.size) return undefined
  log(`upgradeMigration: ${journal.target} baseline already covered ${[...done].join(', ')}`)
  return { done: [...done], discoveryReviewed: done.has('discover-games') }
}

async function loadPolicy(version: string): Promise<UpgradeMigrationPolicy | null> {
  const file = join(process.resourcesPath, `app-${version}`, 'upgrade-migration.json')
  let raw: string
  try {
    raw = await fs.readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new Error(`无法读取升级迁移策略（${messageOf(error)}）`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`升级迁移策略不是有效 JSON（${messageOf(error)}）`)
  }
  const policy = normalizeUpgradeMigrationPolicy(parsed)
  if (!policy) throw new Error('升级迁移策略内容无效')
  // The stable 3.1.0 introduction is one exact three-operation batch. A stale
  // shared/schema-2 file or a partly rewritten recipe must be repaired, never
  // allowed to silently skip discovery, appearance or wallpaper depth.
  if (version === '3.1.0' &&
      (policy.schema !== 3 || policy.version !== version || policy.baseline ||
        !['discover-games', 'appearance', 'wallpapers'].every(id =>
          policy.operations?.includes(id as ReleaseOperationId)))) {
    throw new Error('3.1.0 升级迁移策略必须是独立三项完整批次')
  }
  // An exact schema-3 policy belongs to one batch. The legacy schema-2 shared
  // revision is admitted only for its stable core and Betas from firstBeta on.
  // A stale file from another core still never applies.
  const shared = policy.schema === 2 && acceptsMigrationVersion(version, policy.version, policy.firstBeta)
  if (policy.version !== version && !shared) {
    log(`upgradeMigration: policy targets ${policy.version}; running ${version} — ignored`)
    return null
  }
  return resolvePolicyBaseline(policy)
}

function createJournal(
  version: string,
  source: { from: string; source: 'hot' | 'install' },
  policy: UpgradeMigrationPolicy
): UpgradeMigrationJournal {
  const at = now()
  return {
    schema: UPGRADE_MIGRATION_SCHEMA,
    target: version,
    from: source.from,
    source: source.source,
    createdAt: at,
    updatedAt: at,
    phase: 'running',
    appearanceDone: false,
    fatalError: null,
    policy,
    tasks: []
  }
}

async function applyAppearance(migration: ActiveMigration): Promise<void> {
  const appearance = migration.journal.policy.appearance
  if (!appearance || isRetiredOfficialPack(appearance.themeId)) {
    // A legacy beta.4/beta.5 journal may still name the retired pack. Retiring
    // it must not install or force any replacement theme; the saved choice is
    // sanitized separately to the user's next valid selection.
    migration.journal.appearanceDone = true
    return
  }
  await applyReleaseMigrationTheme(
    appearance.themeId,
    appearance.clickWork,
    appearance.pageTransitionDirection
  )
  const launchDirection = appearance.launchTransitionDirection
  const launchDirectionKey = launchDirection
    ? themeParameterKey(appearance.launchWork, 'transition.launch', 'direction')
    : null
  await AppStore.mutate((draft) => {
    const current = draft.launcher ?? {}
    const next = { ...current, themeAreas: {}, themeLocks: {} }
    delete next.legacyClickWork
    if (appearance.sceneAtmosphere) next.sceneAtmosphere = appearance.sceneAtmosphere
    draft.launcher = next
    const at = now()
    for (const entry of draft.apps) {
      // The launcher-wide click/hold and scene selection supersede the old
      // per-app theme pointers. User materials, colours, legacy pointers and
      // all other preferences stay exactly as they were.
      entry.launchWork = appearance.launchWork
      entry.launchEffect = 'none'
      if (launchDirectionKey) {
        entry.themeWorkParams = {
          ...entry.themeWorkParams,
          [launchDirectionKey]: launchDirection!
        }
      }
      // selectHudSkin keeps the user's enabled/disabled state and every other
      // HUD setting; it only points the HUD at the current built-in skin.
      entry.kevinHud = selectHudSkin(entry.kevinHud ?? DEFAULT_KEVIN_HUD, appearance.hudSkin)
      entry.updatedAt = at
    }
  })
  migration.journal.appearanceDone = true
}

interface OperationCatchUp {
  /** Inherited baseline work that is already covered for this profile. */
  done: readonly ReleaseOperationId[]
  /** The reused discovery ledger already produced and reviewed its result. */
  discoveryReviewed?: boolean
}

function coverOperations(
  catchUp: OperationCatchUp | undefined,
  ids: readonly ReleaseOperationId[]
): OperationCatchUp | undefined {
  if (!ids.length && catchUp) return catchUp
  if (!ids.length) return undefined
  const done = new Set(catchUp?.done ?? [])
  for (const id of ids) done.add(id)
  return {
    done: [...done],
    discoveryReviewed: catchUp?.discoveryReviewed === true || done.has('discover-games')
  }
}

/** A completed patch ledger proves its icon repair already ran. */
function completedIconRepair(journal: UpgradeMigrationJournal | null): boolean {
  return journal?.phase === 'complete' &&
    journal.operations?.some(op => op.id === 'repair-game-icons' && op.phase === 'done') === true
}

function initialOperations(
  journal: UpgradeMigrationJournal,
  legacy = false,
  catchUp?: OperationCatchUp
): ReleaseOperation[] {
  const covered = new Set(catchUp?.done ?? [])
  // The legacy checkpoint flag stays truthful even when the patch journal
  // inherits a completed appearance instead of applying it itself.
  if (covered.has('appearance')) journal.appearanceDone = true
  return plannedOperations(journal.policy).map(id => {
    const inherited = covered.has(id)
    const finished = inherited || legacy && (id === 'appearance' && journal.appearanceDone ||
      id === 'wallpapers' && journal.phase === 'complete')
    return { id, phase: finished ? 'done' : 'pending', attempts: finished ? 1 : 0, message: '',
      ...(id === 'discover-games' ? { reviewed: finished || catchUp?.discoveryReviewed === true } : {}),
      ...(id === 'wallpapers' && (legacy || finished) ? { initialized: true } : {}) }
  })
}

type TaskExecution = 'done' | 'renderer' | {
  /** `running` means the result is ready and the user must review it. */
  phase: 'running' | 'done' | 'failed'
  message: string
  result: GameDiscoveryResult
}
interface ExecutionContext {
  migration: ActiveMigration
  operation: ReleaseOperation
  signal: AbortSignal
  report(message: string, partial?: GameDiscoveryResult): Promise<void>
}

// Release JSON can only select one of these compiled handlers. New operations
// share the same admission, checkpoint, retry, progress and completion logic.
const handlers: Record<ReleaseOperationId, (ctx: ExecutionContext) => Promise<TaskExecution>> = {
  async appearance({migration}) {
    await applyAppearance(migration)
    return 'done'
  },
  async wallpapers({migration, operation}) {
    const {journal} = migration
    const config = await AppStore.load()
    if (!operation.initialized) {
      journal.tasks = await buildWallpaperTasks(config)
      operation.initialized = true
      await writeJournal(migration)
    }
    // A crash after a one-layer config write but before its journal result is
    // settled from the durable reason; never re-run subject detection for it.
    await applySingleDecisions(journal.tasks)
    await reconcileWallpapers(journal.tasks,config)
    await applyLocalWallpapers(journal.tasks)
    return journal.tasks.every(t => t.outcome === 'done' || t.outcome === 'skipped') ? 'done' : 'renderer'
  },
  async 'discover-games'({operation, signal, report}) {
    const existingApps = (await AppStore.load()).apps
    await report('正在核对系统安装记录和常见安装路径')
    const result = await scanInstalledGames({
      mode: 'quick', signal, existingApps, picturesDirectories: knownPicturesDirectories(),
      // Retry bypasses a cached registry read; the normal pass may reuse it.
      refresh: operation.attempts > 1
    })
    const available = result.candidates.filter(candidate => !candidate.alreadyAdded).length
    if (!available) {
      return {phase:'done', message:'快速查找完成，没有需要导入的游戏', result}
    }
    return {
      phase: 'running',
      message: `快速查找发现 ${available} 个可导入的游戏，请勾选后添加，或跳过本次导入`,
      result
    }
  },
  async 'repair-game-icons'({operation}) {
    // Loaded lazily so unrelated migration paths (and their tests) never touch
    // the icon assets. The service only repairs provable legacy defaults.
    const { repairLegacyDiscoveredGameIcons } = await import('./discoveredGameIcons')
    const repaired = await repairLegacyDiscoveredGameIcons()
    operation.message = repaired > 0
      ? `已修复 ${repaired} 个游戏图标或进程监控`
      : '无需修复游戏图标或进程监控'
    log(`upgradeMigration: ${operation.message}`)
    return 'done'
  }
}

function isCurrent(migration: ActiveMigration) {
  return active === migration && app.getPath('userData') === migration.dataDir &&
    currentAppVersion() === migration.appVersion
}

async function retireReceipt(migration: ActiveMigration) {
  // A release introduction has its own visible-window acknowledgement. Leave
  // its receipt in place across restarts until the renderer actually shows it.
  const source = await readUpgradeSource(migration.dataDir)
  if (source?.to !== migration.appVersion) return
  const policy = await loadReleaseUpgradePolicy(migration.appVersion)
  if (policy.status === 'none') await clearUpgradeSource(migration.dataDir)
}

/**
 * Finishing an adopted older batch must not hide a brand-new exact recipe for
 * the running build. Start that independent batch before the upgrade receipt is
 * retired. A shared schema-2 recipe is already covered by the completed batch
 * and is never replayed this way.
 */
async function startCurrentIndependentBatch(completed: ActiveMigration): Promise<boolean> {
  const {dataDir, appVersion, journal} = completed
  if (journal.target === appVersion) return false
  const stored = await readJournal(dataDir, appVersion)
  if (stored.status === 'unreadable') throw new Error('无法读取升级进度，请重试')
  if (stored.status === 'ok') return false
  const source = await readUpgradeSource(dataDir)
  if (!source || source.to !== appVersion || compareVersions(source.from, appVersion) >= 0) return false
  const policy = await loadPolicy(appVersion)
  if (!policy || policy.schema !== 3) return false
  const next = createJournal(appVersion, source, policy)
  const baseline = policy.baseline && journal.target === policy.baseline ? journal : null
  // The batch that just finished is itself evidence for inherited one-time work
  // even when it was not the exact 3.1.0 baseline (for example a resumed
  // 3.1.1-beta.2 ledger). Never replay work its operations already completed.
  const inherited = await baselineCatchUp(next, baseline, [journal])
  next.operations = initialOperations(next, false, coverOperations(
    inherited,
    completedIconRepair(journal) ? ['repair-game-icons'] : []
  ))
  const resumed: ActiveMigration = {
    dataDir, appVersion, journal: next, current: null, background: new Map()
  }
  active = resumed
  await writeJournal(resumed)
  await converge(resumed)
  return true
}

async function settle(migration: ActiveMigration) {
  const {journal} = migration
  if (journal.phase === 'complete' || !journal.operations?.every(op => op.phase === 'done')) return
  journal.phase = 'complete'
  migration.current = null
  await writeJournal(migration)
  if (await startCurrentIndependentBatch(migration)) return
  await retireReceipt(migration)
}

function runBackground(migration: ActiveMigration, operation: ReleaseOperation) {
  const controller = new AbortController()
  migration.background.set(operation.id,controller)
  const allowed = () => !controller.signal.aborted && isCurrent(migration) && migration.background.get(operation.id) === controller
  const report = (message: string, partial?: GameDiscoveryResult) => serial(async () => {
    if (!allowed()) return
    operation.message = message
    if (partial) operation.result = partial
    await writeJournal(migration)
  })
  void handlers[operation.id]({migration,operation,signal:controller.signal,report}).then(result =>
    serial(async () => {
      if (!allowed()) return
      if (typeof result === 'object') Object.assign(operation, result)
      else operation.phase = result === 'done' ? 'done' : 'failed'
      migration.background.delete(operation.id)
      await writeJournal(migration)
      await converge(migration)
    }), error => serial(async () => {
      if (!allowed()) return
      operation.phase = 'failed'
      operation.message = messageOf(error)
      migration.background.delete(operation.id)
      await writeJournal(migration)
    })).catch(error => log('升级后台任务：' + messageOf(error)))
}

async function converge(migration: ActiveMigration, one = false): Promise<void> {
  const {journal} = migration
  if (journal.phase === 'complete') return
  for (const op of journal.operations!) {
    if (op.phase === 'done') continue
    const background = releaseOperations[op.id].background
    if (op.phase === 'deferred' || op.phase === 'failed' || op.phase === 'running' && background) {
      if (!background) return
      continue
    }
    if (op.phase === 'running') return // The renderer owns the outstanding items.
    op.phase = 'running'
    op.attempts++
    op.message = releaseOperations[op.id].name
    await writeJournal(migration)
    if (background) {
      runBackground(migration,op)
      continue
    }
    let outcome: TaskExecution
    try {
      outcome = await handlers[op.id]({migration,operation:op,signal:new AbortController().signal,
        report: async message => { op.message = message; await writeJournal(migration) }})
    } catch (error) {
      op.phase = 'failed'
      op.message = releaseOperations[op.id].name + '失败：' + messageOf(error)
      journal.fatalError = op.message
      await writeJournal(migration)
      return
    }
    if (typeof outcome === 'object') Object.assign(op, outcome)
    else if (outcome === 'done') op.phase = 'done'
    // 'renderer' keeps the operation running while the loading screen processes
    // its queue; it is not a failure.
    await writeJournal(migration)
    if (typeof outcome === 'object' && outcome.phase === 'running') break
    if (outcome === 'renderer' || one && journal.operations!.some(next =>
      !releaseOperations[next.id].background && next.phase !== 'done')) break
  }
  await settle(migration)
}

async function finalize(migration: ActiveMigration) {
  const op = migration.journal.operations?.find(entry => entry.id === 'wallpapers')
  if (!op || op.phase !== 'running' || migration.journal.tasks.some(task => task.outcome !== 'done' && task.outcome !== 'skipped')) return
  op.phase = 'done'
  await writeJournal(migration)
  await converge(migration)
}

async function runPrepare(initializeOnly: boolean): Promise<UpgradeMigrationState> {
  const dataDir = app.getPath('userData')
  const appVersion = currentAppVersion()
  if (active && !isCurrent(active)) {
    stopUpgradeBackground()
    active = null
  }
  if (active) return publicState(active)
  if (!app.isPackaged) return isInactive()
  // A completed beta.4/beta.5 batch may have skipped an image solely because
  // recognition found no cuttable subject. Settle those exact records once as
  // one-layer depth; unrelated failures, later edits and other data stay put.
  try {
    const repaired = await repairLegacyNoSubjectWallpapers(dataDir, appVersion)
    if (repaired) log(`upgradeMigration: repaired ${repaired} legacy no-subject wallpaper(s) as single-depth`)
  } catch (error) {
    log('upgradeMigration: could not repair legacy no-subject wallpapers: ' + messageOf(error))
  }
  const stored = await readJournal(dataDir, appVersion)
  if (stored.status === 'unreadable') throw new Error('无法读取升级进度，请重试')
  const source = await readUpgradeSource(dataDir) ?? await recoverLegacyHotUpgrade(dataDir, appVersion)
  // The running build's own ledger always wins, so an unfinished independent
  // recipe is never skipped in favour of an older batch. Only when this build
  // has no ledger do we continue the newest incomplete ledger from the same
  // release (for example beta.4's 5/7 wallpapers while beta.5 runs).
  let journal = stored.status === 'ok' && stored.journal.target === appVersion ? stored.journal : null
  let resumedPrior = false
  let dirty = false
  let currentPolicy: UpgradeMigrationPolicy | null = null
  let baselineJournal: UpgradeMigrationJournal | null = null
  let priorBatch: UpgradeMigrationJournal | null = null
  if (!journal) {
    const prior = await findContinuableJournal(dataDir, appVersion, source)
    if (prior) {
      journal = prior
      resumedPrior = true
      log(`upgradeMigration: continuing unfinished ${prior.target} batch while running ${appVersion}`)
    }
  }
  const eligible = !!source && source.to === appVersion && compareVersions(source.from, appVersion) < 0
  if (!journal && eligible && source) {
    // Load the running build's recipe before deciding whether this is a patch
    // follow-up, so the signed 3.1.0 ledger can be resumed or reused.
    currentPolicy = await loadPolicy(appVersion)
    if (currentPolicy?.baseline) {
      // A patch release may follow a prior patch whose target is not in the
      // same `migrationRelease`: 3.1.2 can follow 3.1.1 or 3.1.1-beta.2. Only
      // that exact lineage (at or after the inherited baseline and no newer
      // than the actual upgrade source) may prove or resume the work.
      priorBatch = await readNewestPriorBatchJournal(
        dataDir, appVersion, currentPolicy.baseline, source.from
      )
      if (priorBatch?.phase === 'running') {
        journal = priorBatch
        resumedPrior = true
        log(`upgradeMigration: continuing unfinished ${priorBatch.target} patch batch while running ${appVersion}`)
      }
      if (!journal) {
        // Reuse the already-read exact baseline instead of loading it twice.
        baselineJournal = priorBatch?.target === currentPolicy.baseline
          ? priorBatch
          : await readBaselineJournal(dataDir, currentPolicy, source)
        // Resume the exact baseline only while it is still the newest batch. A
        // completed later patch ledger is authoritative; a stale running
        // baseline must not overtake it and replay one-time work.
        if (baselineJournal?.phase === 'running' &&
            (!priorBatch || priorBatch.target === baselineJournal.target)) {
          journal = baselineJournal
          resumedPrior = true
          log(`upgradeMigration: resuming unfinished ${baselineJournal.target} baseline under ${appVersion}`)
        }
      }
    }
  }
  if (!journal) {
    if (!eligible || !source) return isInactive()
    const policy = currentPolicy ?? await loadPolicy(appVersion)
    if (!policy) {
      if (appVersion === requiredMigration.version) {
        throw new Error(`当前安装缺少 ${appVersion} 升级策略，请使用同版本完整安装包修复`)
      }
      return isInactive()
    }
    // A shared 3.1 revision may be carried by the stable release and later
    // Betas for direct 2.x/3.0 jumps, but an upgrade already sourced from the
    // exact batch (or a later build) must not replay it.
    if (policy.schema === 2 && policy.replayFrom &&
        compareVersions(source.from, policy.replayFrom) >= 0) {
      log(`upgradeMigration: shared revision ${policy.version} already covered ${source.from}; not replayed`)
      return isInactive()
    }
    journal = createJournal(appVersion,source,policy)
    const inherited = await baselineCatchUp(
      journal,
      baselineJournal,
      priorBatch ? [priorBatch] : []
    )
    journal.operations = initialOperations(journal, false, coverOperations(
      inherited,
      completedIconRepair(priorBatch) ? ['repair-game-icons'] : []
    ))
    dirty = true
  } else if (!journal.operations) {
    // A resumed ledger keeps its saved policy and progress. An exact current
    // ledger may load this build's recipe as before.
    if (resumedPrior) {
      journal.operations = initialOperations(journal,true)
    } else {
      const plan = await loadPolicy(appVersion)
      if (!plan) return isInactive()
      journal.policy = plan
      journal.operations = initialOperations(journal,true)
    }
    if (journal.operations.some(op => op.phase !== 'done')) journal.phase = 'running'
    dirty = true
  } else if (journal.phase === 'complete') {
    active = {dataDir,appVersion,journal,current:null,background:new Map()}
    await retireReceipt(active)
    return publicState(active)
  }
  active = {dataDir,appVersion,journal,current:null,background:new Map()}
  for (const op of journal.operations) {
    const background = releaseOperations[op.id].background
    if (op.phase === 'failed') {
      op.phase = 'pending'
      dirty = true
    } else if (op.phase === 'running') {
      // A scan result already handed to the renderer must stay visible for
      // confirmation. An interrupted scan/inline step is safe to retry.
      if (background || !op.result) {
        op.phase = 'pending'
        dirty = true
      }
    }
  }
  if (journal.fatalError !== null) {
    journal.fatalError = null
    dirty = true
  }
  for (const task of journal.tasks) {
    if (task.outcome === 'running' || task.outcome === 'failed' && task.attempts < UPGRADE_MIGRATION_MAX_ATTEMPTS) {
      task.outcome = 'pending'
      task.error = null
      dirty = true
    }
  }
  // A durable no-cutout reason outlives a crash. Settle it before the loading
  // screen can claim the item again; finish the operation if this was the last
  // wallpaper so startup cannot sit on an empty running queue.
  const wallpaperOperation = journal.operations.find((op) => op.id === 'wallpapers')
  if (wallpaperOperation && wallpaperOperation.phase !== 'done' && await applySingleDecisions(journal.tasks)) {
    dirty = true
  }
  // Resetting interrupted `running` work is one durable write. A repeated
  // startup with nothing to recover does not rewrite the ledger.
  if (dirty) await writeJournal(active)
  if (wallpaperOperation?.phase === 'running' &&
      journal.tasks.every((task) => task.outcome === 'done' || task.outcome === 'skipped')) {
    await finalize(active)
  }
  if (!initializeOnly || !publicState(active).active) await converge(active)
  return publicState(active)
}

export function prepareUpgradeMigration(initializeOnly = false): Promise<UpgradeMigrationState> {
  if (preparation) return preparation
  preparation = serial(() => runPrepare(initializeOnly)).catch(error => {
    const message = '升级准备失败：' + messageOf(error)
    log(message)
    return { ...isInactive(), active: true, phase: 'running' as const, target: currentAppVersion(),
      fatalError: message, message, canRetry: true, errors: [message] }
  }).finally(() => { preparation = undefined })
  return preparation
}

export async function upgradeMigrationAdvance(): Promise<UpgradeMigrationState> {
  const migration = await ensureActive()
  if (!migration) return upgradeMigrationStatus()
  return serial(async () => {
    await converge(migration,true)
    return publicState(migration)
  })
}

export async function upgradeMigrationAction(
  id: ReleaseOperationId,
  command: 'retry' | 'defer' | 'reviewed' | 'skip'
): Promise<UpgradeMigrationState> {
  const migration = await ensureActive()
  if (!migration) throw Error('没有进行中的升级任务')
  return serial(async () => {
    const op = migration.journal.operations?.find(entry => entry.id === id)
    if (!op) throw Error('升级任务不存在')
    const background = releaseOperations[op.id].background
    const reviewable = op.id === 'discover-games' &&
      (op.phase === 'running' && !!op.result || op.phase === 'done')
    if (command === 'reviewed' && (background && op.phase === 'done' || reviewable)) {
      op.reviewed = true
      op.phase = 'done'
      op.message = op.id === 'discover-games'
        ? '游戏查找结果已核对，未勾选的游戏不会自动添加'
        : op.message
    } else if (command === 'skip' && op.id === 'discover-games' && op.phase !== 'done') {
      op.reviewed = true
      op.phase = 'done'
      op.message = '已跳过本次游戏导入'
    } else if (command === 'defer' && background && op.phase !== 'done') {
      migration.background.get(id)?.abort()
      migration.background.delete(id)
      op.phase = 'deferred'
      op.message = releaseOperations[id].name + '已暂停，可在启动器设置中继续'
    } else if (command === 'retry' && (op.phase === 'failed' || op.phase === 'deferred')) {
      op.phase = 'pending'
      op.message = ''
      if (op.id === 'discover-games') op.result = undefined
      migration.journal.fatalError = null
    } else throw Error('升级任务状态已改变')
    // A reviewed/skipped lookup resolves the failure that previously blocked
    // the loading screen. Do not leave a stale fatal banner behind.
    if (command === 'reviewed' || command === 'skip') migration.journal.fatalError = null
    await writeJournal(migration)
    await converge(migration)
    return publicState(migration)
  })
}

async function ensureActive(): Promise<ActiveMigration | null> {
  if (!active || !isCurrent(active)) await prepareUpgradeMigration()
  return active
}

export async function upgradeMigrationStatus(): Promise<UpgradeMigrationState> {
  return prepareUpgradeMigration()
}

export async function upgradeMigrationNext(): Promise<UpgradeMigrationTask | null> {
  const migration = await ensureActive()
  if (!migration) return null
  return serial(async () => {
    if (!migration.journal.operations?.some(op => op.id === 'wallpapers' && op.phase === 'running')) return null
    // Exactly one wallpaper is in flight. A second caller must wait for the
    // current result instead of starting a parallel model/worker pass.
    if (migration.journal.tasks.some((task) => task.outcome === 'running')) return null
    for (const task of migration.journal.tasks) {
      if (task.outcome !== 'pending' || task.local) continue
      if (task.attempts >= UPGRADE_MIGRATION_MAX_ATTEMPTS) {
        task.outcome = 'failed'
        task.error = '多次处理失败，已暂停重试'
        await writeJournal(migration)
        continue
      }
      const previousAttempts = task.attempts
      const previousOutcome = task.outcome
      task.attempts += 1
      task.outcome = 'running'
      task.error = null
      migration.current = { appName: task.appName, wallpaperName: task.wallpaperName, stage: '准备处理' }
      try {
        await writeJournal(migration)
      } catch (error) {
        task.attempts = previousAttempts
        task.outcome = previousOutcome
        migration.current = null
        throw error
      }
      return { ...task }
    }
    return null
  })
}

/**
 * A renderer reload/crash leaves its dispatched item in `running` while the
 * main process lives on. The fresh loading screen calls this once so the item
 * can be processed again; the already-counted attempt still bounds crash loops.
 */
export async function upgradeMigrationRelease(): Promise<UpgradeMigrationState> {
  const migration = await ensureActive()
  if (!migration) return isInactive()
  return serial(async () => {
    if (migration.journal.phase === 'complete') return publicState(migration)
    let changed = false
    for (const task of migration.journal.tasks) {
      if (task.outcome !== 'running') continue
      task.outcome = 'pending'
      changed = true
    }
    migration.current = null
    if (changed) await writeJournal(migration)
    return publicState(migration)
  })
}

export async function upgradeMigrationComplete(
  taskId: string,
  layers: Uint8Array[],
  bottom: boolean
): Promise<UpgradeMigrationState> {
  if (typeof taskId !== 'string' || typeof bottom !== 'boolean') throw new Error('升级壁纸结果无效')
  const buffers = validateWallpaperPngLayers(layers)
  const migration = await ensureActive()
  if (!migration) throw new Error('没有进行中的升级迁移')
  return serial(async () => {
    const task = migration.journal.tasks.find((item) => item.id === taskId)
    if (!task) throw new Error('升级壁纸任务不存在')
    if (task.outcome === 'done') return publicState(migration)
    if (task.outcome !== 'running') throw new Error('这个壁纸任务未在处理')
    if (task.local || task.kind !== 'image') throw new Error('这个壁纸不需要生成图层')
    await persistWallpaperLayers(task, buffers, bottom)
    task.outcome = 'done'
    task.error = null
    task.completedAt = now()
    migration.current = null
    await writeJournal(migration)
    await finalize(migration)
    return publicState(migration)
  })
}

export async function upgradeMigrationSingle(
  taskId: string,
  reason: UpgradeMigrationSingleReason
): Promise<UpgradeMigrationState> {
  if (typeof taskId !== 'string' || !isUpgradeMigrationSingleReason(reason)) {
    throw new Error('升级壁纸结果无效')
  }
  const migration = await ensureActive()
  if (!migration) throw new Error('没有进行中的升级迁移')
  return serial(async () => {
    const task = migration.journal.tasks.find((item) => item.id === taskId)
    if (!task) throw new Error('升级壁纸任务不存在')
    if (task.outcome === 'done') return publicState(migration)
    if (task.outcome !== 'running') throw new Error('这个壁纸任务未在处理')
    if (task.local || task.kind !== 'image') throw new Error('这个壁纸不需要单层主体结果')
    // Write the decision before the config. If the process dies between the
    // two writes, startup settles the same item from this journal field.
    task.singleReason = reason
    await writeJournal(migration)
    await persistWallpaperSingle(task)
    task.outcome = 'done'
    task.error = null
    task.completedAt = now()
    migration.current = null
    await writeJournal(migration)
    log(`upgradeMigration: ${task.appName} / ${task.wallpaperName} has no cuttable subject (${reason}); using single-depth`)
    await finalize(migration)
    return publicState(migration)
  })
}

export async function upgradeMigrationFailed(
  taskId: string,
  error: string
): Promise<UpgradeMigrationState> {
  const migration = await ensureActive()
  if (!migration) return isInactive()
  return serial(async () => {
    const task = migration.journal.tasks.find((item) => item.id === taskId)
    if (!task || task.outcome === 'done') return publicState(migration)
    if (task.outcome === 'failed' || task.outcome === 'skipped') return publicState(migration)
    task.outcome = 'failed'
    task.error = (typeof error === 'string' && error.trim() ? error : '壁纸处理失败').slice(0, 2000)
    migration.current = null
    await writeJournal(migration)
    log(`upgradeMigration: ${task.appName} / ${task.wallpaperName} failed: ${task.error}`)
    return publicState(migration)
  })
}

export async function upgradeMigrationRetry(): Promise<UpgradeMigrationState> {
  if (!active) return prepareUpgradeMigration()
  const migration = active
  return serial(async () => {
    if (migration.journal.phase === 'complete') return publicState(migration)
    for (const task of migration.journal.tasks) {
      if (task.outcome !== 'failed') continue
      task.outcome = 'pending'
      task.attempts = 0
      task.error = null
      task.completedAt = null
    }
    const op = migration.journal.operations?.find(entry =>
      !releaseOperations[entry.id].background && (entry.phase === 'failed' || entry.phase === 'deferred'))
    if (op) {
      op.phase = 'pending'
      op.message = ''
      if (op.id === 'discover-games') op.result = undefined
    }
    migration.journal.fatalError = null
    await writeJournal(migration)
    await converge(migration)
    return publicState(migration)
  })
}

export async function upgradeMigrationFinish(): Promise<UpgradeMigrationState> {
  const migration = await ensureActive()
  if (!migration) return isInactive()
  return serial(async () => {
    if (migration.journal.phase === 'complete') return publicState(migration)
    if (migration.journal.fatalError) throw new Error('升级设置尚未保存，请重试')
    if (migration.journal.tasks.some(
      (task) => task.outcome === 'pending' || task.outcome === 'running'
    )) {
      throw new Error('仍有壁纸等待处理')
    }
    const at = now()
    let skipped = 0
    for (const task of migration.journal.tasks) {
      if (task.outcome !== 'failed') continue
      task.outcome = 'skipped'
      task.completedAt = at
      skipped++
    }
    migration.current = null
    await writeJournal(migration)
    await finalize(migration)
    log(`upgradeMigration: finished with ${skipped} skipped wallpaper(s)`)
    return publicState(migration)
  })
}
