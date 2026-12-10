import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import {
  oneTimeBatchForOperation,
  type OneTimeTaskRecord
} from '@shared/oneTimeMigrations'
import {
  isUpgradeMigrationJournal,
  plannedOperations,
  UPGRADE_MIGRATION_MAX_ATTEMPTS,
  type ReleaseOperation,
  type ReleaseOperationId,
  type UpgradeMigrationJournal,
  type UpgradeMigrationTask
} from '@shared/upgradeMigration'
import { compareVersions, isSemVerVersion } from '@shared/version'
import { loadJsonSafe } from './atomicFile'
import { log } from './logger'

/**
 * Translate genuine legacy `upgrade-migration-<version>.json` ledgers into the
 * stable batch/task ids.
 *
 * Only work the ledger actually owns is attributable:
 *
 * - a journal without a `baseline` owns the introduction operations it planned;
 * - a patch journal with a `baseline` only owns its *local* operations. The
 *   inherited discovery/appearance/wallpaper rows in such a journal were often
 *   marked done from the installed version or from another ledger, so they are
 *   not evidence on their own.
 *
 * A completed ledger is coverage; a running ledger seeds resumable checkpoints.
 * An installed version by itself is never coverage.
 */

const JOURNAL_NAME = /^upgrade-migration-(.+)\.json$/
const INTRODUCTION_OPERATIONS: readonly ReleaseOperationId[] =
  ['discover-games', 'appearance', 'wallpapers']

export interface LegacyTaskEvidence {
  record: OneTimeTaskRecord
  /** Ledger target that supplied the checkpoint. */
  target: string
  updatedAt: string
}

export interface LegacyEvidence {
  completed: Map<string, Set<ReleaseOperationId>>
  partial: Map<string, Map<ReleaseOperationId, LegacyTaskEvidence>>
  /** Best-effort metadata for a newly attributed batch. */
  startedBy: Map<string, string>
  completedAt: Map<string, string>
  journals: UpgradeMigrationJournal[]
}

function emptyEvidence(): LegacyEvidence {
  return {
    completed: new Map(),
    partial: new Map(),
    startedBy: new Map(),
    completedAt: new Map(),
    journals: []
  }
}

function attributableOperations(journal: UpgradeMigrationJournal): ReleaseOperationId[] {
  const planned = journal.policy.operations ?? plannedOperations(journal.policy)
  if (!journal.policy.baseline) {
    return planned.filter(id => INTRODUCTION_OPERATIONS.includes(id))
  }
  // A patch manifest inherits the introduction rows from its baseline. Some
  // were synthesized as `done` merely because the source already covered them;
  // others really ran (a direct 3.0 -> 3.1.2 jump). Keep only rows that carry
  // observable work, and leave the rest to the first-use batch.
  return planned.filter(id =>
    !INTRODUCTION_OPERATIONS.includes(id) || inheritedEvidence(journal, id))
}

/**
 * A baseline row is evidence only when the old service actually executed it.
 *
 * Synthetic coverage rows are `done` with attempts 1, an empty message and no
 * result/task list. Real rows keep the operation name written before the work,
 * a verified discovery result or explicit skip message, and either per-item
 * wallpaper outcomes or the execute message for an empty queue. An unsettled
 * row in a running journal is a real partial checkpoint.
 */
function inheritedEvidence(journal: UpgradeMigrationJournal, id: ReleaseOperationId): boolean {
  const op = operation(journal, id)
  if (!op) return false
  if (op.phase !== 'done') {
    return journal.phase === 'running' && operationHasProgress(journal, id, op)
  }
  const message = op.message.trim().length > 0
  if (id === 'discover-games') return !!op.result || message
  if (id === 'appearance') return message
  if (id === 'wallpapers') return message || journal.tasks.length > 0
  return true
}

/** A planned-but-never-started row is not evidence of partial work. */
function operationHasProgress(
  journal: UpgradeMigrationJournal,
  id: ReleaseOperationId,
  op: ReleaseOperation
): boolean {
  return op.phase !== 'pending' ||
    op.attempts > 0 ||
    op.message.trim().length > 0 ||
    !!op.result ||
    op.reviewed === true ||
    op.initialized === true ||
    id === 'wallpapers' && journal.tasks.length > 0
}

function operation(journal: UpgradeMigrationJournal, id: ReleaseOperationId):
  ReleaseOperation | undefined {
  return journal.operations?.find(op => op.id === id)
}

function completedProof(journal: UpgradeMigrationJournal, id: ReleaseOperationId): boolean {
  const op = operation(journal, id)
  if (!journal.operations) {
    // Legacy ledgers from before the operation list only persisted the two
    // explicit flags. They may prove appearance and a fully completed depth
    // pass, never discovery.
    if (journal.phase !== 'complete') return false
    if (id === 'appearance') return journal.appearanceDone === true
    if (id === 'wallpapers') return journal.policy.wallpapers !== null
    return false
  }
  if (!op || op.phase !== 'done') return false
  if (id === 'discover-games') {
    // A real scan leaves a result even when the old service did not set the
    // reviewed flag. Synthetic patch rows are filtered before this point.
    return op.reviewed === true || !!op.result
  }
  if (id === 'appearance') return journal.appearanceDone === true
  if (id === 'wallpapers') {
    // A crash can leave the item queue settled while the ledger phase is still
    // `running`. The individual item outcomes are the finer durable proof.
    const settled = journal.tasks.every(task =>
      task.outcome === 'done' || task.outcome === 'skipped')
    return (op.initialized === true || journal.tasks.length > 0) &&
      (journal.phase === 'complete' || settled)
  }
  return true
}

function cloneTasks(tasks: readonly UpgradeMigrationTask[]): UpgradeMigrationTask[] {
  return tasks.map(task => {
    const copy = structuredClone(task)
    if (copy.outcome === 'running' ||
        copy.outcome === 'failed' && copy.attempts < UPGRADE_MIGRATION_MAX_ATTEMPTS) {
      copy.outcome = 'pending'
      copy.error = null
    }
    return copy
  })
}

function partialRecord(
  journal: UpgradeMigrationJournal,
  id: ReleaseOperationId
): OneTimeTaskRecord | null {
  const op = operation(journal, id)
  const now: OneTimeTaskRecord = {
    phase: 'pending',
    attempts: op?.attempts ?? 0,
    message: op?.message ?? '',
    completedAt: null
  }
  if (id === 'discover-games') {
    if (!op) return null
    if (op.phase === 'done' && op.reviewed === true) return null
    if (op.result) {
      return {
        ...now,
        phase: 'running',
        result: op.result,
        reviewed: op.reviewed === true
      }
    }
    return now
  }
  if (id === 'appearance') {
    if (!op) return journal.appearanceDone ? null : now
    if (op.phase === 'done') return null
    return now
  }
  if (id === 'wallpapers') {
    if (!op) {
      const tasks = cloneTasks(journal.tasks)
      return tasks.length
        ? { ...now, phase: 'running', initialized: true, tasks }
        : now
    }
    if (op.phase === 'done') return null
    const tasks = cloneTasks(journal.tasks)
    return {
      ...now,
      phase: 'running',
      initialized: op.initialized === true || tasks.length > 0,
      tasks
    }
  }
  if (!op || op.phase === 'done') return null
  return now
}

function recordCompleted(
  evidence: LegacyEvidence,
  operationId: ReleaseOperationId,
  journal: UpgradeMigrationJournal
): void {
  const batch = oneTimeBatchForOperation(operationId)
  if (!batch) return
  const set = evidence.completed.get(batch.id) ?? new Set<ReleaseOperationId>()
  set.add(operationId)
  evidence.completed.set(batch.id, set)
  const previous = evidence.completedAt.get(batch.id) ?? ''
  if (journal.updatedAt > previous) evidence.completedAt.set(batch.id, journal.updatedAt)
  evidence.startedBy.set(batch.id, journal.target)
}

function recordPartial(
  evidence: LegacyEvidence,
  operationId: ReleaseOperationId,
  journal: UpgradeMigrationJournal,
  record: OneTimeTaskRecord
): void {
  const batch = oneTimeBatchForOperation(operationId)
  if (!batch) return
  const tasks = evidence.partial.get(batch.id) ?? new Map<ReleaseOperationId, LegacyTaskEvidence>()
  const previous = tasks.get(operationId)
  // The newest target/ledger wins, but a completed proof always outranks a
  // partial one later.
  if (!previous ||
      compareVersions(journal.target, previous.target) > 0 ||
      compareVersions(journal.target, previous.target) === 0 && journal.updatedAt > previous.updatedAt) {
    tasks.set(operationId, { record, target: journal.target, updatedAt: journal.updatedAt })
  }
  evidence.partial.set(batch.id, tasks)
  evidence.startedBy.set(batch.id, journal.target)
}

/**
 * Read every relevant legacy ledger.
 *
 * A candidate that exists but cannot be parsed/validated blocks the migration
 * (retryable error) instead of being treated as absent: the file may be the
 * only copy of partially completed work.
 */
export async function readLegacyMigrationEvidence(
  dataDir: string,
  appVersion: string,
  source: { from: string; to: string } | null
): Promise<LegacyEvidence> {
  let names: string[]
  try {
    names = await fs.readdir(dataDir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyEvidence()
    throw error
  }

  const candidates: UpgradeMigrationJournal[] = []
  for (const name of names) {
    const match = JOURNAL_NAME.exec(name)
    if (!match) continue
    const target = match[1]
    if (!isSemVerVersion(target) || compareVersions(target, appVersion) > 0) continue
    // The introduction cannot have run on or before 3.0.0, and the old ledgers
    // from that era are not attributable to either stable batch.
    if (compareVersions(target, '3.0.0') <= 0) continue
    // A ledger from a build newer than the version actually upgraded from is a
    // rollback/tamper leftover. The running build's own ledger is legitimate
    // even though its target is newer than the receipt source.
    if (source && target !== appVersion && compareVersions(target, source.from) > 0) {
      log(`oneTimeMigration: ignoring ${target} ledger newer than upgrade source ${source.from}`)
      continue
    }
    const file = join(dataDir, name)
    try {
      if (!(await fs.lstat(file)).isFile()) {
        // A directory/file with the exact ledger name could be the only copy of
        // interrupted work. Refuse and retry instead of pretending it is absent.
        throw new Error(`升级迁移记录 ${name} 不可读，请重试`)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw error
    }
    const result = await loadJsonSafe<unknown>(file)
    if (result.status === 'read-error') {
      throw new Error('无法读取升级迁移记录，请重试', { cause: result.error })
    }
    if (result.status === 'parse-error' || result.status !== 'ok' ||
        !isUpgradeMigrationJournal(result.value) || result.value.target !== target) {
      throw new Error(`升级迁移记录 ${name} 无法识别，已保留原文件`)
    }
    candidates.push(result.value)
  }

  candidates.sort((left, right) =>
    compareVersions(left.target, right.target) || left.updatedAt.localeCompare(right.updatedAt))

  const evidence = emptyEvidence()
  for (const journal of candidates) {
    evidence.journals.push(journal)
    const owned = attributableOperations(journal)
    for (const id of owned) {
      if (completedProof(journal, id)) {
        recordCompleted(evidence, id, journal)
        continue
      }
      if (journal.phase !== 'running') continue
      const op = operation(journal, id)
      if (op && !operationHasProgress(journal, id, op)) continue
      const partial = partialRecord(journal, id)
      if (partial) recordPartial(evidence, id, journal, partial)
    }
  }
  return evidence
}
