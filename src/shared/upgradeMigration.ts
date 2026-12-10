import { acceptsMigrationVersion, compareVersions, isSemVerVersion, migrationRelease } from './version'
import { themeId } from './themeChoice'
import { THEME_SWEEP_DIRECTIONS, type ThemeSweepDirection } from './themePack'
import { isGameDiscoveryResult, type GameDiscoveryResult } from './gameDiscovery'

/**
 * Declarative operations and progress for one **exact** launcher batch.
 *
 * A new batch may target `3.1.0-beta.4` even when an earlier Beta already
 * completed the shared 3.1 introduction: the recipe and journal are versioned
 * independently, so history is preserved and a restart of the same version
 * never repeats the batch. Only a real older installation (proved by
 * `upgrade-source.json`) may start it.
 *
 * `target` below is the batch/operation target, not the running application
 * version. A later build in the same release may continue the newest incomplete
 * ledger from its predecessor, so finishing beta.4's wallpapers under beta.5
 * does not start a second batch or rewrite the old settings.
 *
 * A schema-3 patch recipe may name an earlier exact stable recipe in
 * `baseline`. Its manifest then only carries the patch's own operations; the
 * compiled baseline supplies the appearance/wallpaper definitions. Journals
 * always store the resolved policy, never the dependency-only manifest.
 */

export const UPGRADE_MIGRATION_SCHEMA = 1
export const UPGRADE_MIGRATION_MAX_ATTEMPTS = 3

/** Only these compiled operations can be named by an exact-release manifest. */
export const releaseOperations = {
  appearance: { name: '应用升级外观', background: false },
  wallpapers: { name: '迁移壁纸', background: false },
  // The quick lookup stays on the loading screen so its verified candidates
  // can be reviewed immediately; it must not finish invisibly in the background.
  'discover-games': { name: '查找本机游戏', background: false },
  // Carried by the patch recipe after the 3.1.0 introduction. It only repairs
  // legacy icons of already imported games; discovery remains the existing
  // manual confirmation flow.
  'repair-game-icons': { name: '修复游戏图标', background: false }
} as const
export type ReleaseOperationId = keyof typeof releaseOperations
export type ReleaseOperationPhase = 'pending' | 'running' | 'done' | 'failed' | 'deferred'
export interface ReleaseOperation {
  id: ReleaseOperationId
  phase: ReleaseOperationPhase
  attempts: number
  message: string
  result?: GameDiscoveryResult
  reviewed?: boolean
  initialized?: boolean
}
export function plannedOperations(policy: UpgradeMigrationPolicy): ReleaseOperationId[] {
  return policy.operations ?? [
    ...(policy.appearance ? ['appearance' as const] : []),
    ...(policy.wallpapers ? ['wallpapers' as const] : [])
  ]
}

export type UpgradeMigrationWallpaperKind = 'video' | 'image'
export type UpgradeMigrationOutcome = 'pending' | 'running' | 'done' | 'failed' | 'skipped'
export type UpgradeMigrationPhase = 'running' | 'complete'

/**
 * Local subject recognition completed but produced no usable cutout. This is a
 * normal result (one-layer depth), not a failure: only corruption, model
 * crashes, timeouts and storage errors may be retried or skipped by the user.
 */
export type UpgradeMigrationSingleReason = 'no-subject' | 'subject-fills-frame'
export function isUpgradeMigrationSingleReason(value: unknown): value is UpgradeMigrationSingleReason {
  return value === 'no-subject' || value === 'subject-fills-frame'
}

/**
 * Exact error text persisted by 3.1.0-beta.4/beta.5 when recognition proved
 * there was no cuttable subject. Matching the whole string (never a substring)
 * is the evidence used to repair those already-skipped records once.
 */
export const LEGACY_NO_SUBJECT_MESSAGES = [
  '未能识别出壁纸主体，可能画面过于模糊',
  '壁纸主体占满画面，无法生成双层'
] as const
export function legacyNoSubjectReason(value: unknown): UpgradeMigrationSingleReason | null {
  if (value === LEGACY_NO_SUBJECT_MESSAGES[0]) return 'no-subject'
  if (value === LEGACY_NO_SUBJECT_MESSAGES[1]) return 'subject-fills-frame'
  return null
}

export type UpgradeMigrationDirection = ThemeSweepDirection
export interface UpgradeMigrationAppearance {
  themeId: string
  clickWork: string
  launchWork: string
  hudSkin: string
  /** Launcher scene ambience, for example the built-in hacker pack's code rain. */
  sceneAtmosphere?: string
  /** Launcher page transition rain axis; overrides a Beta's saved direction. */
  pageTransitionDirection?: UpgradeMigrationDirection
  /** Per-app launch transition rain axis; overrides a Beta's saved direction. */
  launchTransitionDirection?: UpgradeMigrationDirection
}

export interface UpgradeMigrationWallpaperPolicy {
  video: 'single'
  image: 'smart'
}

export interface UpgradeMigrationPolicy {
  schema: 1 | 2 | 3
  /** Exact target version. Schema 3 batches never share a stable alias. */
  version: string
  /** Legacy schema-2 only: first Beta admitted to the release ledger. */
  firstBeta?: number
  /**
   * Schema-2 shared revision: do not replay for upgrades whose source is at or
   * after this build. A completed exact Beta batch therefore does not repeat in
   * the stable release or a later Beta, while a direct 2.x/3.0 jump still runs.
   */
  replayFrom?: string
  appearance: UpgradeMigrationAppearance | null
  wallpapers: UpgradeMigrationWallpaperPolicy | null
  operations?: ReleaseOperationId[]
  /**
   * Schema-3 recipe dependency. A patch recipe names the earlier exact stable
   * recipe whose compiled appearance/wallpaper definitions it inherits, so the
   * 3.1.1 follow-up does not duplicate the signed 3.1.0 batch.
   */
  baseline?: string
}

export interface UpgradeMigrationTask {
  id: string
  appId: string
  appName: string
  wallpaperId: string
  wallpaperName: string
  /** Stored file name inside `<userData>/bg` (never an absolute path). */
  file: string
  kind: UpgradeMigrationWallpaperKind
  /** Videos and reusable existing layer sets are settled in the main process. */
  local: boolean
  /**
   * Durable "recognized, but no cuttable subject" decision. Written before the
   * config change so a crash between config and journal can settle the same
   * wallpaper as one-layer depth without running the model again.
   */
  singleReason?: UpgradeMigrationSingleReason
  outcome: UpgradeMigrationOutcome
  attempts: number
  error: string | null
  completedAt: string | null
}

export interface UpgradeMigrationJournal {
  schema: typeof UPGRADE_MIGRATION_SCHEMA
  target: string
  from: string
  source: 'hot' | 'install'
  createdAt: string
  updatedAt: string
  phase: UpgradeMigrationPhase
  appearanceDone: boolean
  fatalError: string | null
  policy: UpgradeMigrationPolicy
  tasks: UpgradeMigrationTask[]
  operations?: ReleaseOperation[]
}

export interface UpgradeMigrationCurrent {
  appName: string
  wallpaperName: string
  stage: string
}

/** Renderer-facing snapshot; never exposes user paths or policy internals. */
export interface UpgradeMigrationState {
  active: boolean
  phase: 'inactive' | UpgradeMigrationPhase
  target: string | null
  from: string | null
  total: number
  done: number
  failed: number
  skipped: number
  pending: number
  percent: number
  current: UpgradeMigrationCurrent | null
  message: string
  errors: string[]
  fatalError: string | null
  canRetry: boolean
  canFinish: boolean
  updatedAt: string | null
  operations?: ReleaseOperation[]
  operation?: ReleaseOperationId
}

export interface UpgradeMigrationLayers {
  layers: Uint8Array[]
  bottom: boolean
}

/** Explicit renderer result: generated layers or a normal one-layer decision. */
export type UpgradeWallpaperProcessResult =
  | ({ kind: 'layers' } & UpgradeMigrationLayers)
  | { kind: 'single'; reason: UpgradeMigrationSingleReason }

export interface UpgradeMigrationApi {
  upgradeMigrationAdvance(): Promise<UpgradeMigrationState>
  upgradeMigrationAction(action: ReleaseOperationId, command: 'retry' | 'defer' | 'reviewed' | 'skip'): Promise<UpgradeMigrationState>
  onUpgradeMigrationChanged(callback: (state: UpgradeMigrationState) => void): () => void
  /** Snapshot of the one-time migration; `active` means the loading screen owns startup. */
  upgradeMigrationStatus(): Promise<UpgradeMigrationState>
  /** Next image that needs its local model pass, or `null` when none is left. */
  upgradeMigrationNext(): Promise<UpgradeMigrationTask | null>
  /** Re-queue an item left `running` by a reloaded/crashed renderer. */
  upgradeMigrationRelease(): Promise<UpgradeMigrationState>
  /** Persist generated front/background/mask layers and advance the journal. */
  upgradeMigrationComplete(
    taskId: string,
    layers: Uint8Array[],
    bottom: boolean
  ): Promise<UpgradeMigrationState>
  /** Record a failed image so it can be retried without losing the queue position. */
  upgradeMigrationFailed(taskId: string, error: string): Promise<UpgradeMigrationState>
  /** Persist an explicit no-cutout recognition as one-layer depth and finish the item. */
  upgradeMigrationSingle(taskId: string, reason: UpgradeMigrationSingleReason): Promise<UpgradeMigrationState>
  /** Reset failed items after a transient problem and re-apply local decisions. */
  upgradeMigrationRetry(): Promise<UpgradeMigrationState>
  /** Leave the loading screen with an explicit, persisted warning for failed items. */
  upgradeMigrationFinish(): Promise<UpgradeMigrationState>
}

/** The stable version identifies the release's shared migration ledger. */
export function isStableMigrationVersion(value: unknown): value is string {
  return isSemVerVersion(value) && !value.split('+')[0].includes('-')
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function workId(value: unknown): string | null {
  return typeof value === 'string' && themeId(value) ? value : null
}

function sweepDirection(value: unknown): value is UpgradeMigrationDirection {
  return typeof value === 'string' && (THEME_SWEEP_DIRECTIONS as readonly string[]).includes(value)
}

/**
 * Normalise a bundled `upgrade-migration.json`. Unknown extra fields are
 * ignored, but an invalid target/work id or an empty action list rejects the
 * whole file: a broken policy must never half-apply.
 */
export function normalizeUpgradeMigrationPolicy(raw: unknown): UpgradeMigrationPolicy | null {
  if (!record(raw)) return null
  if (raw.schema !== undefined && raw.schema !== 1 && raw.schema !== 2 && raw.schema !== 3) return null
  const version = typeof raw.version === 'string' ? raw.version.trim() : ''
  const schema = raw.schema === undefined ? 1 : raw.schema
  // Schema 3 identifies one exact batch (Beta included). Legacy schema 1/2
  // policies use a stable release and may admit Betas via `firstBeta`.
  if (!(schema === 3 ? isSemVerVersion(version) : isStableMigrationVersion(version))) return null
  const firstBeta = raw.firstBeta
  if (firstBeta !== undefined && (schema !== 2 || typeof firstBeta !== 'number' ||
      !Number.isSafeInteger(firstBeta) || firstBeta < 1)) return null
  const replayFrom = raw.replayFrom
  if (replayFrom !== undefined && (schema !== 2 || !isSemVerVersion(replayFrom) ||
      migrationRelease(replayFrom) !== version)) return null
  const baseline = raw.baseline
  if (baseline !== undefined && (schema !== 3 || !isStableMigrationVersion(baseline) ||
      compareVersions(baseline, version) >= 0)) return null

  let appearance: UpgradeMigrationAppearance | null = null
  if (raw.appearance !== undefined && raw.appearance !== null) {
    if (!record(raw.appearance)) return null
    const id = workId(raw.appearance.themeId)
    if (!id) return null
    const clickWork = raw.appearance.clickWork === undefined ? id : workId(raw.appearance.clickWork)
    const launchWork = raw.appearance.launchWork === undefined ? id : workId(raw.appearance.launchWork)
    const hudSkin = raw.appearance.hudSkin === undefined ? id : workId(raw.appearance.hudSkin)
    if (!clickWork || !launchWork || !hudSkin) return null
    const sceneAtmosphere = raw.appearance.sceneAtmosphere === undefined
      ? undefined
      : workId(raw.appearance.sceneAtmosphere)
    if (raw.appearance.sceneAtmosphere !== undefined && !sceneAtmosphere) return null
    const pageTransitionDirection = raw.appearance.pageTransitionDirection
    if (pageTransitionDirection !== undefined && !sweepDirection(pageTransitionDirection)) return null
    const launchTransitionDirection = raw.appearance.launchTransitionDirection
    if (launchTransitionDirection !== undefined && !sweepDirection(launchTransitionDirection)) return null
    appearance = {
      themeId: id,
      clickWork,
      launchWork,
      hudSkin,
      ...(sceneAtmosphere ? { sceneAtmosphere } : {}),
      ...(pageTransitionDirection === undefined ? {} : { pageTransitionDirection }),
      ...(launchTransitionDirection === undefined ? {} : { launchTransitionDirection })
    }
  }

  let wallpapers: UpgradeMigrationWallpaperPolicy | null = null
  if (raw.wallpapers !== undefined && raw.wallpapers !== null) {
    if (!record(raw.wallpapers)) return null
    if (raw.wallpapers.video !== 'single' || raw.wallpapers.image !== 'smart') return null
    wallpapers = { video: 'single', image: 'smart' }
  }

  if (schema === 2 || schema === 3) {
    const ops = raw.operations
    if (!Array.isArray(ops) || !ops.length || new Set(ops).size !== ops.length ||
      !ops.every((id): id is ReleaseOperationId => typeof id === 'string' && Object.hasOwn(releaseOperations,id)) ||
      ops.includes('appearance') !== !!appearance || ops.includes('wallpapers') !== !!wallpapers) return null
    return {schema,version,appearance,wallpapers,operations:ops,
      ...(firstBeta === undefined ? {} : {firstBeta}),
      ...(replayFrom === undefined ? {} : {replayFrom}),
      ...(baseline === undefined ? {} : {baseline})}
  }
  if (!appearance && !wallpapers) return null
  return { schema: UPGRADE_MIGRATION_SCHEMA, version, appearance, wallpapers }
}

function mediaFileName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 260 &&
    !/[\\/:*?"<>|]/.test(value) && value !== '.' && value !== '..'
}

function taskOutcome(value: unknown): value is UpgradeMigrationOutcome {
  return value === 'pending' || value === 'running' || value === 'done' || value === 'failed' || value === 'skipped'
}

export function isUpgradeMigrationTask(value: unknown): value is UpgradeMigrationTask {
  if (!record(value)) return false
  return typeof value.id === 'string' && value.id.length > 0 && value.id.length <= 200 &&
    typeof value.appId === 'string' && value.appId.length > 0 && value.appId.length <= 200 &&
    typeof value.appName === 'string' && value.appName.length <= 500 &&
    typeof value.wallpaperId === 'string' && value.wallpaperId.length > 0 && value.wallpaperId.length <= 200 &&
    typeof value.wallpaperName === 'string' && value.wallpaperName.length <= 500 &&
    mediaFileName(value.file) &&
    (value.kind === 'video' || value.kind === 'image') &&
    typeof value.local === 'boolean' &&
    (value.singleReason === undefined ||
      value.kind === 'image' && isUpgradeMigrationSingleReason(value.singleReason)) &&
    taskOutcome(value.outcome) &&
    Number.isSafeInteger(value.attempts) && (value.attempts as number) >= 0 &&
    (value.error === null || (typeof value.error === 'string' && value.error.length <= 2000)) &&
    (value.completedAt === null || typeof value.completedAt === 'string')
}

/** Validate a journal read from disk; an unknown future schema is not assumed safe. */
export function isUpgradeMigrationJournal(value: unknown): value is UpgradeMigrationJournal {
  if (!record(value)) return false
  if (value.schema !== UPGRADE_MIGRATION_SCHEMA) return false
  if (!isSemVerVersion(value.target)) return false
  if (!isSemVerVersion(value.from) || compareVersions(value.from,value.target) >= 0) return false
  if (value.source !== 'hot' && value.source !== 'install') return false
  if (typeof value.createdAt !== 'string' || typeof value.updatedAt !== 'string') return false
  if (value.phase !== 'running' && value.phase !== 'complete') return false
  if (typeof value.appearanceDone !== 'boolean') return false
  if (value.fatalError !== null && (typeof value.fatalError !== 'string' || value.fatalError.length > 4000)) return false
  const policy = normalizeUpgradeMigrationPolicy(value.policy)
  if (!policy || !(policy.version === value.target ||
      policy.schema === 2 && acceptsMigrationVersion(value.target, policy.version, policy.firstBeta))) return false
  // A journal always stores the resolved recipe. A dependency-only manifest
  // (missing the inherited definitions) is not a valid durable progress record.
  if (policy.baseline && (
    !policy.appearance || !policy.wallpapers ||
    !['discover-games', 'appearance', 'wallpapers'].every(id =>
      policy.operations?.includes(id as ReleaseOperationId))
  )) return false
  if (value.operations !== undefined) {
    const ids = plannedOperations(policy)
    if (!Array.isArray(value.operations) || value.operations.length !== ids.length ||
      !value.operations.every((op,index) => record(op) && op.id === ids[index] &&
        ['pending','running','done','failed','deferred'].includes(String(op.phase)) &&
        Number.isSafeInteger(op.attempts) && Number(op.attempts) >= 0 && typeof op.message === 'string' &&
        (value.phase !== 'complete' || op.phase === 'done') &&
        (op.reviewed === undefined || typeof op.reviewed === 'boolean') &&
        (op.initialized === undefined || typeof op.initialized === 'boolean') &&
        (op.result === undefined || isGameDiscoveryResult(op.result)))) return false
  }
  if (!Array.isArray(value.tasks) || value.tasks.length > 20_000) return false
  const ids = new Set<string>()
  for (const task of value.tasks) {
    if (!isUpgradeMigrationTask(task) || ids.has(task.id)) return false
    ids.add(task.id)
  }
  return true
}
