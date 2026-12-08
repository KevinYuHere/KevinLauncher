import { isGameDiscoveryResult, type GameDiscoveryResult } from './gameDiscovery'
import {
  isUpgradeMigrationTask,
  type ReleaseOperationId,
  type ReleaseOperationPhase,
  type UpgradeMigrationTask
} from './upgradeMigration'
// ReleaseOperationPhase remains part of the public operation contract; it does
// not include the settled `skipped` checkpoint.
import { compareVersions, isSemVerVersion } from './version'

/**
 * Stable one-time migration batches and their per-task activation windows.
 *
 * Unlike the legacy `upgrade-migration-<version>.json` ledgers, the identity of
 * a batch and of each task never changes with the running application version.
 * The descriptor registry decides *when each task* is owed; the main-process
 * service stores completion and checkpoints against these stable ids.
 *
 * A task is bounded by an inclusive destination-version window by default:
 * `start` is the first eligible running build, `end` is the last one, and an
 * omitted `end` means "never expires". `startExclusive` is the explicit
 * strictly-newer form used by the 3.1 introduction (>3.0.0). Bounds are
 * compared with the project's SemVer comparison, so pre-releases order below
 * their stable release.
 *
 * Two entry forms are intentional:
 *
 * - `first-eligible-use` applies to any running version in the window, with or
 *   without an upgrade receipt (clean installs included);
 * - `upgrade` applies only when a durable receipt proves a real upgrade whose
 *   target is in the window (and whose source satisfies the optional source
 *   range).
 *
 * Once a task has actually started, its durable checkpoint is evidence of
 * activation. It resumes even when a later build is outside the task window;
 * completed and skipped tasks stay settled and are never reopened.
 *
 * New batches/tasks are added here and handled by the compiled operation
 * handlers. Adding a version-specific ledger is no longer required for a
 * one-time introduction that must span versions.
 */

export const ONE_TIME_STATE_SCHEMA = 1

/** The introduction is owed to every build strictly newer than 3.0.0. */
export const INTRODUCTION_AFTER = '3.0.0'
/** Inclusive start paired with `startExclusive` for the introduction. */
export const INTRODUCTION_START = INTRODUCTION_AFTER

/**
 * Inclusive destination-version window shared by every one-time task.
 *
 * The window is empty (and therefore never eligible) when the resolved start
 * is after the resolved end, when both bounds are the same build and either
 * side is exclusive, or when a bound is not valid SemVer.
 */
export interface OneTimeVersionWindow {
  /** Inclusive lower bound of the eligible running/destination version. */
  start?: string
  /** Exclude `start` itself: only builds strictly newer than it are eligible. */
  startExclusive?: boolean
  /** Inclusive upper bound; omitted means the task never expires. */
  end?: string
  /** Exclude `end` itself: only builds strictly older than it are eligible. */
  endExclusive?: boolean
}

export interface OneTimeFirstEligibleUse extends OneTimeVersionWindow {
  kind: 'first-eligible-use'
  /** Legacy alias for `start` plus an exclusive lower bound. */
  after?: string
  /** Legacy alias for `end` plus an exclusive upper bound. */
  before?: string
}

export interface OneTimeUpgradeRange extends OneTimeVersionWindow {
  kind: 'upgrade'
  /** Inclusive lower bound of the upgrade source version. */
  sourceStart?: string
  /** Exclude `sourceStart` itself. */
  sourceStartExclusive?: boolean
  /** Inclusive upper bound of the upgrade source version; omitted = endless. */
  sourceEnd?: string
  /** Exclude `sourceEnd` itself. */
  sourceEndExclusive?: boolean
  /** Legacy inclusive destination lower bound. */
  targetAtLeast?: string
  /** Legacy exclusive destination upper bound. */
  targetBefore?: string
  /** Legacy inclusive source lower bound. */
  sourceAtLeast?: string
  /** Legacy exclusive source upper bound. */
  sourceBefore?: string
}

export type OneTimePredicate = OneTimeFirstEligibleUse | OneTimeUpgradeRange

export interface OneTimeTaskDescriptor extends OneTimeVersionWindow {
  operation: ReleaseOperationId
  /**
   * Complete per-task entry rule and version window. When present it wins over
   * the direct window fields below.
   */
  when?: OneTimePredicate
  /** Legacy exclusive lower-bound alias for a direct task window. */
  after?: string
  /** Legacy exclusive upper-bound alias for a direct task window. */
  before?: string
}

export interface OneTimeBatchDescriptor {
  /** Stable identity; never includes the running version. */
  id: string
  /** Stable task keys in execution order. */
  tasks: readonly OneTimeTaskDescriptor[]
  /** Default predicate for tasks that do not declare their own `when`. */
  when?: OneTimePredicate
}

export interface OneTimeEligibilityContext {
  appVersion: string
  source: { from: string; to: string } | null
}

const INTRODUCTION: OneTimePredicate = {
  kind: 'first-eligible-use',
  start: INTRODUCTION_START,
  startExclusive: true
}

/**
 * The compiled registry.
 *
 * The introduction is the batch that runs from a first eligible use. Every
 * task carries its own window even when the batch default is the same, so a
 * later build can add an independently bounded task without replaying the
 * settled rows. The historical icon repair is also admitted on first eligible
 * use from 3.1.1, with no end bound. On a clean profile the repair handler
 * finds no previously imported legacy entry and simply completes without
 * touching anything; a completed/skipped record keeps it settled forever.
 */
export const ONE_TIME_BATCHES: readonly OneTimeBatchDescriptor[] = [
  {
    id: 'introduction-3.1',
    when: INTRODUCTION,
    tasks: [
      { operation: 'discover-games', when: INTRODUCTION },
      { operation: 'appearance', when: INTRODUCTION },
      { operation: 'wallpapers', when: INTRODUCTION }
    ]
  },
  {
    id: 'icon-repair-3.1.1',
    when: { kind: 'first-eligible-use', start: '3.1.1' },
    tasks: [{
      operation: 'repair-game-icons',
      when: { kind: 'first-eligible-use', start: '3.1.1' }
    }]
  }
]

export function oneTimeBatch(id: string): OneTimeBatchDescriptor | undefined {
  return ONE_TIME_BATCHES.find(batch => batch.id === id)
}

/** The stable batch that owns a compiled operation. */
export function oneTimeBatchForOperation(
  operation: ReleaseOperationId
): OneTimeBatchDescriptor | undefined {
  return ONE_TIME_BATCHES.find(batch => batch.tasks.some(task => task.operation === operation))
}

interface VersionBound {
  version: string
  exclusive: boolean
}

interface LegacyDestinationBounds {
  after?: string
  before?: string
  targetAtLeast?: string
  targetBefore?: string
}

const OMITTED = Symbol('omitted')

function lowerBound(
  window: OneTimeVersionWindow & LegacyDestinationBounds
): VersionBound | null {
  if (window.start !== undefined) {
    if (window.after !== undefined && window.after !== window.start) return null
    if (window.targetAtLeast !== undefined && window.targetAtLeast !== window.start) return null
    return {
      version: window.start,
      exclusive: window.startExclusive === true || window.after !== undefined
    }
  }
  if (window.after !== undefined) {
    if (window.targetAtLeast !== undefined && window.targetAtLeast !== window.after) return null
    return { version: window.after, exclusive: true }
  }
  if (window.targetAtLeast !== undefined) {
    return { version: window.targetAtLeast, exclusive: false }
  }
  // A task must have a real start. An omitted lower bound would include 3.0.0
  // and every older build, which is exactly the "restart from zero" behaviour
  // this registry forbids.
  return null
}

function upperBound(
  window: OneTimeVersionWindow & LegacyDestinationBounds
): VersionBound | typeof OMITTED | null {
  if (window.end !== undefined) {
    if (window.before !== undefined && window.before !== window.end) return null
    if (window.targetBefore !== undefined && window.targetBefore !== window.end) return null
    return {
      version: window.end,
      exclusive: window.endExclusive ?? window.before !== undefined
    }
  }
  if (window.before !== undefined) {
    if (window.targetBefore !== undefined && window.targetBefore !== window.before) return null
    return { version: window.before, exclusive: true }
  }
  if (window.targetBefore !== undefined) {
    return { version: window.targetBefore, exclusive: true }
  }
  return OMITTED
}

function boundAllows(version: string, bound: VersionBound, lower: boolean): boolean {
  if (!isSemVerVersion(bound.version)) return false
  const order = compareVersions(version, bound.version)
  if (lower) return bound.exclusive ? order > 0 : order >= 0
  return bound.exclusive ? order < 0 : order <= 0
}

/**
 * Whether a resolved destination window allows `version`.
 *
 * Both bounds are inclusive unless the matching exclusive flag is set. An
 * omitted end is endless. Invalid, inverted and empty windows never match.
 */
export function oneTimeWindowAllows(
  window: OneTimeVersionWindow & LegacyDestinationBounds,
  version: string
): boolean {
  if (!window || typeof window !== 'object') return false
  if (!isSemVerVersion(version)) return false
  const start = lowerBound(window)
  const end = upperBound(window)
  if (!start || end === null) return false
  if (!isSemVerVersion(start.version)) return false
  if (end !== OMITTED) {
    if (!isSemVerVersion(end.version)) return false
    const order = compareVersions(start.version, end.version)
    if (order > 0) return false
    if (order === 0 && (start.exclusive || end.exclusive)) return false
  }
  if (!boundAllows(version, start, true)) return false
  if (end !== OMITTED && !boundAllows(version, end, false)) return false
  return true
}

interface SourceBound {
  version: string
  exclusive: boolean
}

function sourceLowerBound(predicate: OneTimeUpgradeRange): SourceBound | null | false {
  if (predicate.sourceStart !== undefined) {
    if (predicate.sourceAtLeast !== undefined &&
        predicate.sourceAtLeast !== predicate.sourceStart) return false
    return {
      version: predicate.sourceStart,
      exclusive: predicate.sourceStartExclusive === true
    }
  }
  if (predicate.sourceAtLeast !== undefined) {
    return { version: predicate.sourceAtLeast, exclusive: false }
  }
  return null
}

function sourceUpperBound(
  predicate: OneTimeUpgradeRange
): SourceBound | typeof OMITTED | null | false {
  if (predicate.sourceEnd !== undefined) {
    if (predicate.sourceBefore !== undefined &&
        predicate.sourceBefore !== predicate.sourceEnd) return false
    return {
      version: predicate.sourceEnd,
      exclusive: predicate.sourceEndExclusive ?? predicate.sourceBefore !== undefined
    }
  }
  if (predicate.sourceBefore !== undefined) {
    return { version: predicate.sourceBefore, exclusive: true }
  }
  return OMITTED
}

function sourceWindowAllows(
  predicate: OneTimeUpgradeRange,
  source: string
): boolean {
  if (!isSemVerVersion(source)) return false
  const start = sourceLowerBound(predicate)
  const end = sourceUpperBound(predicate)
  if (start === false || end === false || end === null) return false
  if (start) {
    if (!isSemVerVersion(start.version)) return false
    if (!boundAllows(source, start, true)) return false
  }
  if (end !== OMITTED && end !== null) {
    if (!isSemVerVersion(end.version)) return false
    if (!boundAllows(source, end, false)) return false
  }
  if (start && end !== OMITTED && end !== null) {
    const order = compareVersions(start.version, end.version)
    if (order > 0) return false
    if (order === 0 && (start.exclusive || end.exclusive)) return false
  }
  return true
}

/**
 * Whether a predicate is eligible for this exact running build/receipt.
 *
 * `first-eligible-use` does not require an upgrade receipt. `upgrade` requires
 * a receipt targeting exactly this build and a real older source; the optional
 * source range is checked against that source version.
 */
export function oneTimePredicateAllows(
  predicate: OneTimePredicate,
  context: OneTimeEligibilityContext
): boolean {
  if (!predicate || typeof predicate !== 'object') return false
  if (predicate.kind !== 'first-eligible-use' && predicate.kind !== 'upgrade') return false
  if (!context || !isSemVerVersion(context.appVersion)) return false
  if (!oneTimeWindowAllows(predicate, context.appVersion)) return false
  if (predicate.kind === 'first-eligible-use') return true
  const source = context.source
  if (!source || source.to !== context.appVersion ||
      !isSemVerVersion(source.from) ||
      compareVersions(source.from, source.to) >= 0) {
    return false
  }
  return sourceWindowAllows(predicate, source.from)
}

/** Evaluate one task, using the batch predicate only as its default. */
export function oneTimeTaskAllows(
  batch: OneTimeBatchDescriptor,
  task: OneTimeTaskDescriptor,
  context: OneTimeEligibilityContext
): boolean {
  const predicate = taskPredicate(batch, task)
  return !!predicate && oneTimePredicateAllows(predicate, context)
}

/**
 * Resolve a task predicate. A full `when` wins; otherwise direct window fields
 * override the batch default (so a task can share the batch's entry kind but
 * have its own start/end). A task with neither uses the batch default.
 */
function taskPredicate(
  batch: OneTimeBatchDescriptor,
  task: OneTimeTaskDescriptor
): OneTimePredicate | undefined {
  if (task.when) return task.when
  const hasDirectWindow = task.start !== undefined ||
    task.startExclusive !== undefined ||
    task.end !== undefined ||
    task.endExclusive !== undefined ||
    task.after !== undefined ||
    task.before !== undefined
  if (!hasDirectWindow) return batch.when
  if (!batch.when) {
    return {
      kind: 'first-eligible-use',
      start: task.start,
      startExclusive: task.startExclusive,
      end: task.end,
      endExclusive: task.endExclusive,
      after: task.after,
      before: task.before
    }
  }

  const overridesStart = task.start !== undefined || task.after !== undefined
  const overridesEnd = task.end !== undefined || task.before !== undefined
  const baseAfter = batch.when.kind === 'first-eligible-use' ? batch.when.after : undefined
  const baseBefore = batch.when.kind === 'first-eligible-use' ? batch.when.before : undefined
  const merged = {
    ...batch.when,
    start: task.start ?? (task.after !== undefined ? undefined : batch.when.start),
    startExclusive: task.startExclusive ??
      (task.after !== undefined ? true : batch.when.startExclusive),
    end: task.end ?? (task.before !== undefined ? undefined : batch.when.end),
    endExclusive: task.endExclusive ??
      (task.before !== undefined ? true : batch.when.endExclusive),
    after: task.after ?? (task.start !== undefined ? undefined : baseAfter),
    before: task.before ?? (task.end !== undefined ? undefined : baseBefore)
  } as OneTimePredicate
  if (merged.kind === 'upgrade') {
    if (overridesStart) delete merged.targetAtLeast
    if (overridesEnd) delete merged.targetBefore
  }
  return merged
}

/**
 * The tasks owed by a batch for this exact context.
 *
 * Eligibility is deliberately per task. Tasks in one batch may start and end
 * at different builds; a task that is not due yet is simply absent and is
 * never recorded as done. A completed eligible subset therefore cannot
 * suppress work that becomes eligible later.
 */
export function eligibleTasks(
  batch: OneTimeBatchDescriptor,
  context: OneTimeEligibilityContext
): OneTimeTaskDescriptor[] {
  return batch.tasks.filter(task => oneTimeTaskAllows(batch, task, context))
}

/** `skipped` is a settled task checkpoint, not a public operation phase. */
export type OneTimeTaskPhase = ReleaseOperationPhase | 'skipped'

export interface OneTimeTaskRecord {
  phase: OneTimeTaskPhase
  attempts: number
  message: string
  /**
   * Durable first-activation marker. It proves that a task was actually
   * admitted even when it is still `pending` with zero attempts, so a later
   * build outside the activation window can resume it without restarting.
   */
  activatedAt?: string
  /** Discovery checkpoint: the verified scan result awaiting review. */
  result?: GameDiscoveryResult
  /** Discovery checkpoint: a user (or an attributable legacy ledger) reviewed it. */
  reviewed?: boolean
  /** Wallpaper checkpoint: the item list has been built from the config. */
  initialized?: boolean
  /** Wallpaper per-item checkpoints. */
  tasks?: UpgradeMigrationTask[]
  completedAt: string | null
}

export interface OneTimeBatchRecord {
  /** First running version that owed the batch. Never used as completion evidence. */
  startedBy: string
  startedAt: string
  completedBy: string | null
  completedAt: string | null
  tasks: Record<string, OneTimeTaskRecord>
}

export interface OneTimeLastRun {
  version: string
  from: string | null
  completedAt: string
  batches: string[]
}

export interface OneTimeMigrationStore {
  schema: typeof ONE_TIME_STATE_SCHEMA
  batches: Record<string, OneTimeBatchRecord>
  /**
   * The most recently completed run under this exact running version, used only
   * to keep the existing "upgrade complete" startup snapshot. It is never
   * treated as proof that a task ran.
   */
  lastRun?: OneTimeLastRun
  /** Run-level blocking error; cleared by an explicit retry/restart. */
  fatalError?: string | null
  updatedAt?: string
}

export function emptyOneTimeStore(): OneTimeMigrationStore {
  return { schema: ONE_TIME_STATE_SCHEMA, batches: {} }
}

export function oneTimeTaskSettled(record: OneTimeTaskRecord | undefined): boolean {
  return record?.phase === 'done' || record?.phase === 'skipped'
}

/**
 * A persisted row that proves the historical service actually touched this
 * task. `activatedAt` is the durable marker for an admitted but not-yet-run
 * task; all other fields are checkpoints written before/while work ran.
 */
export function oneTimeTaskHasProgress(record: OneTimeTaskRecord | undefined): boolean {
  if (!record) return false
  return record.phase !== 'pending' ||
    record.attempts > 0 ||
    (record.message ?? '').trim().length > 0 ||
    !!record.activatedAt ||
    !!record.result ||
    record.reviewed === true ||
    record.initialized === true ||
    !!record.tasks?.length
}

/**
 * Tasks that should be admitted now: currently eligible unstarted tasks plus
 * started-but-unsettled tasks whose window has already closed. Settled tasks
 * are never returned, so a rebuilt registry can never reopen them.
 */
export function activeOneTimeTasks(
  batch: OneTimeBatchDescriptor,
  records: Readonly<Record<string, OneTimeTaskRecord | undefined>>,
  context: OneTimeEligibilityContext
): OneTimeTaskDescriptor[] {
  return batch.tasks.filter(task => {
    const record = records?.[task.operation]
    if (oneTimeTaskSettled(record)) return false
    if (oneTimeTaskHasProgress(record)) return true
    return oneTimeTaskAllows(batch, task, context)
  })
}

const PHASES: readonly OneTimeTaskPhase[] =
  ['pending', 'running', 'done', 'failed', 'deferred', 'skipped']

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function timestamp(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 80
}

function validTaskRecord(value: unknown): value is OneTimeTaskRecord {
  if (!record(value)) return false
  if (!PHASES.includes(value.phase as OneTimeTaskPhase)) return false
  if (!Number.isSafeInteger(value.attempts) || (value.attempts as number) < 0) return false
  if (typeof value.message !== 'string' || value.message.length > 2000) return false
  if (value.activatedAt !== undefined && !timestamp(value.activatedAt)) return false
  if (value.result !== undefined && !isGameDiscoveryResult(value.result)) return false
  if (value.reviewed !== undefined && typeof value.reviewed !== 'boolean') return false
  if (value.initialized !== undefined && typeof value.initialized !== 'boolean') return false
  if (value.tasks !== undefined) {
    if (!Array.isArray(value.tasks) || value.tasks.length > 20_000) return false
    const ids = new Set<string>()
    for (const task of value.tasks) {
      if (!isUpgradeMigrationTask(task) || ids.has(task.id)) return false
      ids.add(task.id)
    }
  }
  return value.completedAt === null || timestamp(value.completedAt)
}

function validBatchRecord(value: unknown): value is OneTimeBatchRecord {
  if (!record(value)) return false
  if (!isSemVerVersion(value.startedBy) || !timestamp(value.startedAt)) return false
  if (value.completedBy !== null &&
      (!isSemVerVersion(value.completedBy) || !timestamp(value.completedAt))) return false
  if (value.completedAt !== null && !timestamp(value.completedAt)) return false
  if (!record(value.tasks)) return false
  for (const [key, task] of Object.entries(value.tasks)) {
    if (!key || key.length > 120 || !validTaskRecord(task)) return false
  }
  return true
}

/** Validate the durable store; unknown schemas are never assumed safe. */
export function isOneTimeMigrationStore(value: unknown): value is OneTimeMigrationStore {
  if (!record(value) || value.schema !== ONE_TIME_STATE_SCHEMA) return false
  if (!record(value.batches)) return false
  const batchIds = Object.keys(value.batches)
  if (batchIds.length > 100) return false
  for (const [id, batch] of Object.entries(value.batches)) {
    if (!id || id.length > 120 || !validBatchRecord(batch)) return false
  }
  if (value.lastRun !== undefined) {
    const run = value.lastRun
    if (!record(run) || !isSemVerVersion(run.version) || !timestamp(run.completedAt) ||
        (run.from !== null && !isSemVerVersion(run.from)) ||
        !Array.isArray(run.batches) || run.batches.length > 100 ||
        !run.batches.every(id => typeof id === 'string' && !!oneTimeBatch(id))) return false
  }
  if (value.fatalError !== undefined &&
      (value.fatalError !== null &&
        (typeof value.fatalError !== 'string' || value.fatalError.length > 4000))) return false
  if (value.updatedAt !== undefined && !timestamp(value.updatedAt)) return false
  return true
}
