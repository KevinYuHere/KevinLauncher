import { app } from 'electron'
import { join } from 'node:path'
import {
  isGameDiscoveryCandidateAlreadyAdded,
  type GameDiscoveryResult
} from '@shared/gameDiscovery'
import { DEFAULT_KEVIN_HUD, selectHudSkin } from '@shared/kevinHud'
import {
  activeOneTimeTasks,
  emptyOneTimeStore,
  isOneTimeMigrationStore,
  oneTimeBatch,
  ONE_TIME_BATCHES,
  oneTimeTaskSettled,
  type OneTimeBatchDescriptor,
  type OneTimeBatchRecord,
  type OneTimeEligibilityContext,
  type OneTimeMigrationStore,
  type OneTimeTaskDescriptor,
  type OneTimeTaskRecord
} from '@shared/oneTimeMigrations'
import { isRetiredOfficialPack } from '@shared/officialExtensions'
import { themeParameterKey } from '@shared/themePack'
import {
  isUpgradeMigrationSingleReason,
  normalizeUpgradeMigrationPolicy,
  releaseOperations,
  UPGRADE_MIGRATION_MAX_ATTEMPTS,
  type ReleaseOperation,
  type ReleaseOperationId,
  type ReleaseOperationPhase,
  type UpgradeMigrationCurrent,
  type UpgradeMigrationPolicy,
  type UpgradeMigrationSingleReason,
  type UpgradeMigrationState,
  type UpgradeMigrationTask
} from '@shared/upgradeMigration'
import { compareVersions } from '@shared/version'
import requiredMigration from '../../../resources/release-migrations/3.1.0.json'
import {
  clearUpgradeSource,
  readUpgradeSource,
  recoverLegacyHotUpgrade
} from './appActivation'
import { AppStore } from './appStore'
import { currentAppVersion } from './appVersion'
import { loadJsonSafe, writeFileAtomic } from './atomicFile'
import { adoptDiscoveryForMigration, settleDiscoveryFromMigration } from './bootDiscovery'
import { log } from './logger'
import {
  applyLocalWallpapers,
  applySingleDecisions,
  buildWallpaperTasks,
  persistWallpaperLayers,
  persistWallpaperSingle,
  reconcileWallpapers
} from './upgradeWallpaperTasks'
import { validateWallpaperPngLayers } from './wallpaperLayers'
import { repairLegacyNoSubjectWallpapers } from './wallpaperMigrationRepair'
import {
  readLegacyMigrationEvidence,
  type LegacyEvidence
} from './oneTimeLegacyEvidence'
import { applyReleaseMigrationTheme } from './themeRegistry'
import { loadReleaseUpgradePolicy } from './themePolicy'

/**
 * Stable one-time migration service.
 *
 * Completion is stored by stable batch/task identity in
 * `<userData>/one-time-migrations.json`, not by the running application
 * version. The legacy `upgrade-migration-<version>.json` ledgers are read once
 * as attributable evidence (completed coverage / partial checkpoints), but a
 * build being installed is never treated as proof that a task ran.
 *
 * The public state and every renderer-facing queue call keep the previous
 * `UpgradeMigrationState` / `UpgradeMigrationApi` contract.
 */

const STORE_FILE = 'one-time-migrations.json'
const MAX_ERRORS = 8
const BASELINE_MIGRATION_VERSION = '3.1.0'
const INTRODUCTION_OPERATIONS: readonly ReleaseOperationId[] =
  ['discover-games', 'appearance', 'wallpapers']

interface ActiveBatch {
  descriptor: OneTimeBatchDescriptor
  tasks: OneTimeTaskDescriptor[]
}

interface ActiveMigration {
  dataDir: string
  appVersion: string
  store: OneTimeMigrationStore
  batches: ActiveBatch[]
  from: string | null
  current: UpgradeMigrationCurrent | null
  background: Map<ReleaseOperationId, AbortController>
}

let active: ActiveMigration | null = null
let preparation: Promise<UpgradeMigrationState> | undefined
let queue = Promise.resolve()
const listeners = new Set<(state: UpgradeMigrationState) => void>()

export function stopUpgradeBackground(): void {
  for (const controller of active?.background.values() ?? []) controller.abort()
  active?.background.clear()
}
export function onUpgradeMigrationChanged(
  listener: (state: UpgradeMigrationState) => void
): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function serial<T>(action: () => Promise<T>): Promise<T> {
  const next = queue.then(action).catch(error => {
    // The disk journal and store are the recovery point after any failed write.
    // Never report tentative in-memory mutations as completed work.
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

function introductionDiscoverySettled(store: OneTimeMigrationStore): boolean {
  const record = store.batches['introduction-3.1']?.tasks['discover-games']
  return record?.phase === 'done' || record?.phase === 'skipped'
}

function operationFromRecord(
  id: ReleaseOperationId,
  record: OneTimeTaskRecord | undefined,
  batchComplete: boolean
): ReleaseOperation {
  const phase: ReleaseOperationPhase = batchComplete || record?.phase === 'skipped'
    ? 'done'
    : record?.phase ?? 'pending'
  return {
    id,
    phase,
    attempts: record?.attempts ?? 0,
    message: record?.message ?? '',
    ...(id === 'discover-games'
      ? {
          reviewed: record?.reviewed === true,
          ...(record?.result ? { result: record.result } : {})
        }
      : {}),
    ...(id === 'wallpapers' ? { initialized: record?.initialized === true } : {})
  }
}

function publicState(migration: ActiveMigration): UpgradeMigrationState {
  const operations: ReleaseOperation[] = []
  let tasks: UpgradeMigrationTask[] = []
  for (const batch of migration.batches) {
    const batchRecord = migration.store.batches[batch.descriptor.id]
    const complete = !!batchRecord?.completedAt
    for (const task of batch.tasks) {
      const record = batchRecord?.tasks[task.operation]
      operations.push(operationFromRecord(task.operation, record, complete))
      if (task.operation === 'wallpapers' && record?.tasks) tasks = record.tasks
    }
  }
  const total = tasks.length
  const done = tasks.filter(task => task.outcome === 'done').length
  const failed = tasks.filter(task => task.outcome === 'failed').length
  const skipped = tasks.filter(task => task.outcome === 'skipped').length
  const pendingTasks = tasks.filter(
    task => task.outcome === 'pending' || task.outcome === 'running'
  ).length
  const pending = pendingTasks
  const complete = operations.length > 0 && operations.every(op => op.phase === 'done')
  const fatalError = migration.store.fatalError ?? null
  const operation = operations.find(op => op.phase !== 'done')
  const activeNow = !complete && (!!operation || !!fatalError)
  const percent = total ? Math.min(100, Math.round(((done + skipped) / total) * 100)) : 0
  const errors = [
    ...(fatalError ? [fatalError] : []),
    ...tasks.map(task => task.error).filter((error): error is string => !!error)
  ].filter((error, index, all) => all.indexOf(error) === index).slice(0, MAX_ERRORS)
  const waiting = tasks.find(
    task => (task.outcome === 'pending' || task.outcome === 'running') && !task.local
  )
  const current = complete
    ? null
    : migration.current ??
      (waiting
        ? { appName: waiting.appName, wallpaperName: waiting.wallpaperName, stage: '等待处理' }
        : null)

  let message: string
  if (complete) {
    if (fatalError) message = '升级未完成：' + fatalError
    else if (skipped > 0) message = `升级完成，${skipped} 张壁纸未能处理`
    else message = '升级完成'
  } else if (fatalError) {
    message = '升级未完成：' + fatalError
  } else if (operation && operation.id !== 'wallpapers') {
    const record = taskRecord(migration, operation.id)
    message = record?.message || operation.message || releaseOperations[operation.id].name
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
    target: migration.appVersion,
    from: migration.from,
    total,
    done,
    failed,
    skipped,
    pending,
    percent,
    current: operation?.id === 'wallpapers' ? current : null,
    operation: operation?.id,
    operations,
    message,
    errors,
    fatalError,
    canRetry: !complete && (failed > 0 || fatalError !== null),
    canFinish: !complete && pending === 0 && failed > 0 && fatalError === null,
    updatedAt: migration.store.updatedAt ?? null
  }
}

function taskRecord(
  migration: ActiveMigration,
  id: ReleaseOperationId
): OneTimeTaskRecord | undefined {
  for (const batch of migration.batches) {
    if (!batch.tasks.some(task => task.operation === id)) continue
    return migration.store.batches[batch.descriptor.id]?.tasks[id]
  }
  return undefined
}

function batchRecord(
  migration: ActiveMigration,
  id: ReleaseOperationId
): { batch: ActiveBatch; record: OneTimeBatchRecord } | null {
  for (const batch of migration.batches) {
    if (!batch.tasks.some(task => task.operation === id)) continue
    const record = migration.store.batches[batch.descriptor.id]
    return record ? { batch, record } : null
  }
  return null
}

async function persist(migration: ActiveMigration): Promise<void> {
  migration.store.updatedAt = now()
  await writeFileAtomic(
    join(migration.dataDir, STORE_FILE),
    JSON.stringify(migration.store, null, 2)
  )
  if (listeners.size) {
    const state = publicState(migration)
    for (const listener of listeners) listener(state)
  }
}

async function readStore(dataDir: string): Promise<OneTimeMigrationStore> {
  const file = join(dataDir, STORE_FILE)
  const result = await loadJsonSafe<unknown>(file)
  if (result.status === 'missing') return emptyOneTimeStore()
  if (result.status !== 'ok') {
    // Preserve the file. Treating a read/parse failure as an empty store could
    // replay the introduction over a profile whose checkpoints are only here.
    throw new Error('无法读取一次性迁移记录，请重试')
  }
  if (!isOneTimeMigrationStore(result.value)) {
    throw new Error('一次性迁移记录格式未知，已保留原文件')
  }
  return result.value
}

function ensureBatchMeta(
  store: OneTimeMigrationStore,
  descriptor: OneTimeBatchDescriptor,
  appVersion: string,
  startedBy = appVersion
): OneTimeBatchRecord {
  const existing = store.batches[descriptor.id]
  if (existing) return existing
  const at = now()
  const batch: OneTimeBatchRecord = {
    startedBy,
    startedAt: at,
    completedBy: null,
    completedAt: null,
    tasks: {}
  }
  store.batches[descriptor.id] = batch
  return batch
}

function ensureTaskRecord(
  batch: OneTimeBatchRecord,
  id: ReleaseOperationId
): OneTimeTaskRecord {
  const existing = batch.tasks[id]
  if (existing) return existing
  const record: OneTimeTaskRecord = {
    phase: 'pending',
    attempts: 0,
    message: '',
    completedAt: null
  }
  batch.tasks[id] = record
  return record
}

function allSettled(records: readonly (OneTimeTaskRecord | undefined)[]): boolean {
  return records.length > 0 && records.every(record =>
    record?.phase === 'done' || record?.phase === 'skipped')
}

function allWallpapersSettled(tasks: readonly UpgradeMigrationTask[]): boolean {
  // An empty profile has no wallpaper work; that is a settled introduction.
  return tasks.every(task => task.outcome === 'done' || task.outcome === 'skipped')
}

/** Batch completion always requires every task this registry currently owns. */
function settledTasks(
  descriptor: OneTimeBatchDescriptor,
  batch: OneTimeBatchRecord
): boolean {
  return allSettled(descriptor.tasks.map(task => batch.tasks[task.operation]))
}

function markBatchComplete(
  descriptor: OneTimeBatchDescriptor,
  batch: OneTimeBatchRecord,
  appVersion: string,
  at = now()
): boolean {
  if (!settledTasks(descriptor, batch)) return false
  if (batch.completedAt) return false
  batch.completedAt = at
  batch.completedBy = appVersion
  return true
}

/**
 * Apply attributable legacy evidence. Completed ledgers are coverage; partial
 * ledgers seed checkpoints only when the stable store has no record for that
 * batch yet (a store record is newer and owns the live queue).
 */
function applyEvidence(
  store: OneTimeMigrationStore,
  evidence: LegacyEvidence,
  appVersion: string
): boolean {
  let changed = false
  for (const descriptor of ONE_TIME_BATCHES) {
    const completed = evidence.completed.get(descriptor.id)
    const partial = evidence.partial.get(descriptor.id)
    if (!completed?.size && !partial?.size) continue
    const hadBatch = Object.hasOwn(store.batches, descriptor.id)
    const batch = ensureBatchMeta(
      store,
      descriptor,
      appVersion,
      evidence.startedBy.get(descriptor.id) ?? appVersion
    )
    if (!hadBatch) changed = true
    for (const id of completed ?? []) {
      if (!descriptor.tasks.some(task => task.operation === id)) continue
      const record = ensureTaskRecord(batch, id)
      if (record.phase !== 'done' && record.phase !== 'skipped') {
        record.phase = 'done'
        record.attempts = Math.max(1, record.attempts)
        record.message = '已由历史升级记录完成'
        record.completedAt = evidence.completedAt.get(descriptor.id) ?? now()
        if (id === 'discover-games') record.reviewed = true
        if (id === 'wallpapers') record.initialized = true
        changed = true
      }
    }
    if (!hadBatch && partial) {
      for (const [id, item] of partial) {
        if (!descriptor.tasks.some(task => task.operation === id)) continue
        const record = ensureTaskRecord(batch, id)
        if (record.phase === 'done' || record.phase === 'skipped') continue
        Object.assign(record, item.record)
        changed = true
      }
    }
    if (markBatchComplete(
      descriptor,
      batch,
      appVersion,
      evidence.completedAt.get(descriptor.id) ?? now()
    )) changed = true
  }
  return changed
}

function completedSnapshot(
  dataDir: string,
  appVersion: string,
  store: OneTimeMigrationStore
): UpgradeMigrationState | null {
  const run = store.lastRun
  if (!run || run.version !== appVersion) return null
  const batches: ActiveBatch[] = []
  for (const id of run.batches) {
    const descriptor = oneTimeBatch(id)
    const record = store.batches[id]
    if (!descriptor || !record?.completedAt) continue
    // Only record tasks with a durable row. A descriptor task that was never
    // owed must not appear as a forever-pending step in the snapshot.
    const tasks = descriptor.tasks.filter(task => !!record.tasks[task.operation])
    if (tasks.length) batches.push({ descriptor, tasks })
  }
  if (!batches.length) return null
  return publicState({
    dataDir,
    appVersion,
    store,
    batches,
    from: run.from,
    current: null,
    background: new Map()
  })
}

async function retireReceipt(migration: ActiveMigration): Promise<void> {
  // A release introduction has its own visible-window acknowledgement. Leave
  // its receipt in place across restarts until the renderer actually shows it.
  try {
    const source = await readUpgradeSource(migration.dataDir)
    if (source?.to !== migration.appVersion) return
    const policy = await loadReleaseUpgradePolicy(migration.appVersion)
    if (policy.status === 'none') await clearUpgradeSource(migration.dataDir)
  } catch (error) {
    log('upgradeMigration: could not retire the upgrade receipt: ' + messageOf(error))
  }
}

let compiledBaseline: UpgradeMigrationPolicy | undefined

/** The bundled 3.1.0 recipe remains the compiled introduction definition. */
function compiledBaselinePolicy(): UpgradeMigrationPolicy {
  if (!compiledBaseline) {
    const policy = normalizeUpgradeMigrationPolicy(requiredMigration)
    if (!policy || policy.version !== BASELINE_MIGRATION_VERSION ||
        !policy.appearance || !policy.wallpapers ||
        !INTRODUCTION_OPERATIONS.every(id => policy.operations?.includes(id))) {
      throw new Error('内置 3.1.0 升级迁移策略无效')
    }
    compiledBaseline = policy
  }
  return compiledBaseline
}

async function applyAppearance(record: OneTimeTaskRecord): Promise<void> {
  const appearance = compiledBaselinePolicy().appearance
  if (!appearance || isRetiredOfficialPack(appearance.themeId)) {
    // A retired pack must not be installed or replaced; the saved choice is
    // sanitized separately to the user's next valid selection.
    record.completedAt = now()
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
  record.completedAt = now()
}

function wallpaperItems(record: OneTimeTaskRecord): UpgradeMigrationTask[] {
  return record.tasks ?? []
}

/** Reconcile durable wallpaper work after a restart without reprocessing it. */
async function resumeWallpapers(record: OneTimeTaskRecord): Promise<void> {
  if (!record.initialized) return
  const tasks = wallpaperItems(record)
  for (const task of tasks) {
    if (task.outcome === 'running' ||
        task.outcome === 'failed' && task.attempts < UPGRADE_MIGRATION_MAX_ATTEMPTS) {
      task.outcome = 'pending'
      task.error = null
    }
  }
  const config = await AppStore.load()
  await applySingleDecisions(tasks)
  await reconcileWallpapers(tasks, config)
  await applyLocalWallpapers(tasks)
  if (allWallpapersSettled(tasks)) {
    record.phase = 'done'
    record.completedAt = record.completedAt ?? now()
  }
}

async function finalizeWallpapers(migration: ActiveMigration, record: OneTimeTaskRecord): Promise<void> {
  const tasks = wallpaperItems(record)
  if (!allWallpapersSettled(tasks)) return
  if (record.phase !== 'done') {
    record.phase = 'done'
    record.completedAt = record.completedAt ?? now()
  }
  await persist(migration)
  await converge(migration)
}

async function settle(migration: ActiveMigration): Promise<void> {
  const complete = migration.batches.every(batch => {
    const record = migration.store.batches[batch.descriptor.id]
    return !!record && settledTasks(batch.descriptor, record)
  })
  if (!complete) return
  const at = now()
  let changed = false
  for (const batch of migration.batches) {
    const record = migration.store.batches[batch.descriptor.id]
    if (!record?.completedAt) {
      record.completedAt = at
      record.completedBy = migration.appVersion
      changed = true
    }
  }
  migration.store.fatalError = null
  migration.store.lastRun = {
    version: migration.appVersion,
    from: migration.from,
    completedAt: at,
    batches: migration.batches.map(batch => batch.descriptor.id)
  }
  migration.current = null
  if (changed || migration.store.updatedAt !== at) await persist(migration)
  await retireReceipt(migration)
}

type TaskExecution = 'done' | 'renderer' | {
  phase: 'running' | 'done' | 'failed'
  message: string
  result?: GameDiscoveryResult
}

interface ExecutionContext {
  migration: ActiveMigration
  operation: ReleaseOperationId
  record: OneTimeTaskRecord
  signal: AbortSignal
  report(message: string, result?: GameDiscoveryResult): Promise<void>
}

async function runDiscovery(
  context: ExecutionContext
): Promise<TaskExecution> {
  const { signal, record, report } = context
  await report('正在核对系统安装记录和常见安装路径')
  const adoption = await adoptDiscoveryForMigration()
  if (signal.aborted) return 'renderer'
  if (adoption.kind === 'reviewed') {
    record.reviewed = true
    return { phase: 'done', message: '游戏查找已在此前完成' }
  }
  if (adoption.kind === 'result' && adoption.reviewed) {
    record.reviewed = true
    return { phase: 'done', message: '游戏查找结果已核对', result: adoption.result }
  }
  if (adoption.kind === 'failed') throw new Error(adoption.error)
  const result = adoption.result
  const existingApps = (await AppStore.load()).apps
  // Use the same path/marker test as the review UI so the operation never
  // auto-completes while a selectable candidate is still on screen.
  const available = result.candidates.filter(candidate =>
    !candidate.alreadyAdded &&
    !isGameDiscoveryCandidateAlreadyAdded(candidate, existingApps)
  ).length
  if (!available) {
    await settleDiscoveryFromMigration(true)
    record.reviewed = true
    return { phase: 'done', message: '快速查找完成，没有需要导入的游戏', result }
  }
  return {
    phase: 'running',
    message: `快速查找发现 ${available} 个可导入的游戏，请勾选后添加，或跳过本次导入`,
    result
  }
}

async function runWallpapers(
  context: ExecutionContext
): Promise<TaskExecution> {
  const { migration, record } = context
  if (!record.initialized) {
    const config = await AppStore.load()
    record.tasks = await buildWallpaperTasks(config)
    record.initialized = true
    await persist(migration)
  }
  // A crash after a one-layer config write but before its store result is
  // settled from the durable reason; never re-run subject detection for it.
  await resumeWallpapers(record)
  await persist(migration)
  const tasks = wallpaperItems(record)
  return allWallpapersSettled(tasks) ? 'done' : 'renderer'
}

// Release JSON used to select one of these compiled handlers; the stable
// registry now decides the batches, while these remain the only implementations.
const handlers: Record<ReleaseOperationId, (ctx: ExecutionContext) => Promise<TaskExecution>> = {
  async appearance({ record }) {
    await applyAppearance(record)
    return 'done'
  },
  async wallpapers(context) {
    return runWallpapers(context)
  },
  async 'discover-games'(context) {
    return runDiscovery(context)
  },
  async 'repair-game-icons'({ record }) {
    const { repairLegacyDiscoveredGameIcons } = await import('./discoveredGameIcons')
    const repaired = await repairLegacyDiscoveredGameIcons()
    record.message = repaired > 0
      ? `已修复 ${repaired} 个游戏图标或进程监控`
      : '无需修复游戏图标或进程监控'
    log(`upgradeMigration: ${record.message}`)
    return 'done'
  }
}

function isCurrent(migration: ActiveMigration): boolean {
  return active === migration &&
    app.getPath('userData') === migration.dataDir &&
    currentAppVersion() === migration.appVersion
}

function applyOutcome(record: OneTimeTaskRecord, outcome: TaskExecution): void {
  if (typeof outcome === 'object') {
    record.phase = outcome.phase
    record.message = outcome.message
    if (outcome.result) record.result = outcome.result
    if (outcome.phase === 'done') record.completedAt = now()
    return
  }
  if (outcome === 'done') {
    record.phase = 'done'
    record.completedAt = now()
  } else {
    record.phase = 'running'
  }
}

function runBackground(
  migration: ActiveMigration,
  operation: ReleaseOperationId,
  record: OneTimeTaskRecord
): void {
  const controller = new AbortController()
  migration.background.set(operation, controller)
  const allowed = () =>
    !controller.signal.aborted && isCurrent(migration) &&
    migration.background.get(operation) === controller
  const report = (message: string, result?: GameDiscoveryResult) =>
    serial(async () => {
      if (!allowed()) return
      record.message = message
      if (result) record.result = result
      await persist(migration)
    })
  void handlers[operation]({
    migration,
    operation,
    record,
    signal: controller.signal,
    report
  }).then(outcome => serial(async () => {
    if (!allowed()) return
    if (typeof outcome === 'object' && outcome.phase === 'failed') {
      record.phase = 'failed'
      record.message = outcome.message
      migration.store.fatalError = outcome.message
    } else {
      applyOutcome(record, outcome)
    }
    migration.background.delete(operation)
    await persist(migration)
    await converge(migration)
  }), error => serial(async () => {
    if (!allowed()) return
    record.phase = 'failed'
    record.message = messageOf(error)
    migration.store.fatalError = record.message
    migration.background.delete(operation)
    await persist(migration)
  })).catch(error => log('升级后台任务：' + messageOf(error)))
}

async function converge(migration: ActiveMigration, one = false): Promise<void> {
  if (migration.store.fatalError) return
  for (const batch of migration.batches) {
    const batchRecord = migration.store.batches[batch.descriptor.id]
    if (!batchRecord || batchRecord.completedAt) continue
    for (const task of batch.tasks) {
      const record = batchRecord.tasks[task.operation] ?? ensureTaskRecord(batchRecord, task.operation)
      if (record.phase === 'done' || record.phase === 'skipped') continue
      const background = releaseOperations[task.operation].background
      if (record.phase === 'deferred' || record.phase === 'failed') {
        if (!background) return
        continue
      }
      if (record.phase === 'running') {
        // A running discovery with a result owns the manual review; a running
        // wallpaper queue owns the renderer's per-item pump. An interrupted
        // inline step was reset to pending during preparation.
        return
      }
      record.phase = 'running'
      record.attempts++
      record.message = releaseOperations[task.operation].name
      if (task.operation === 'discover-games') record.completedAt = null
      await persist(migration)
      if (background) {
        runBackground(migration, task.operation, record)
        continue
      }
      let outcome: TaskExecution
      try {
        outcome = await handlers[task.operation]({
          migration,
          operation: task.operation,
          record,
          signal: new AbortController().signal,
          report: async (message, result) => {
            record.message = message
            if (result) record.result = result
            await persist(migration)
          }
        })
      } catch (error) {
        record.phase = 'failed'
        record.message = releaseOperations[task.operation].name + '失败：' + messageOf(error)
        migration.store.fatalError = record.message
        await persist(migration)
        return
      }
      applyOutcome(record, outcome)
      record.message = record.message || releaseOperations[task.operation].name
      await persist(migration)
      if (record.phase === 'running') break
      if (one && migration.batches.some(batchItem =>
        batchItem.tasks.some(taskItem => {
          const next = migration.store.batches[batchItem.descriptor.id]?.tasks[taskItem.operation]
          return next?.phase !== 'done' && next?.phase !== 'skipped'
        }))) break
    }
  }
  await settle(migration)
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
    if (repaired) {
      log(`upgradeMigration: repaired ${repaired} legacy no-subject wallpaper(s) as single-depth`)
    }
  } catch (error) {
    log('upgradeMigration: could not repair legacy no-subject wallpapers: ' + messageOf(error))
  }

  const source = await readUpgradeSource(dataDir) ?? await recoverLegacyHotUpgrade(dataDir, appVersion)
  const receipt = source && source.to === appVersion && compareVersions(source.from, appVersion) < 0
    ? source
    : null
  const context: OneTimeEligibilityContext = { appVersion, source: receipt }
  const store = await readStore(dataDir)
  const evidence = await readLegacyMigrationEvidence(dataDir, appVersion, receipt)
  let changed = applyEvidence(store, evidence, appVersion)

  const selected: ActiveBatch[] = []
  for (const descriptor of ONE_TIME_BATCHES) {
    const batchRecord = store.batches[descriptor.id]
    if (batchRecord && settledTasks(descriptor, batchRecord)) {
      if (!batchRecord.completedAt && markBatchComplete(descriptor, batchRecord, appVersion)) {
        changed = true
      }
      continue
    }
    if (batchRecord?.completedAt) {
      // A newer registry added an independently bounded task to a batch that
      // was complete under its older descriptor. Settled rows stay settled;
      // only the stale batch marker is cleared so the new task can be admitted
      // at its own start instead of being treated as globally done.
      batchRecord.completedAt = null
      batchRecord.completedBy = null
      changed = true
    }
    // Each task owns its window. A task that is not due yet is absent; a task
    // that already started is resumed from its durable row even when a later
    // build is outside that window. Settled rows never return.
    const activeTasks = activeOneTimeTasks(descriptor, batchRecord?.tasks ?? {}, context)
    if (!activeTasks.length) continue
    const batch = ensureBatchMeta(store, descriptor, appVersion)
    for (const task of activeTasks) {
      const record = ensureTaskRecord(batch, task.operation)
      if (!record.activatedAt) {
        // Persist admission even before the first handler attempt, so a later
        // build outside the activation window can still resume this task.
        record.activatedAt = now()
        changed = true
      }
    }
    if (settledTasks(descriptor, batch)) {
      if (markBatchComplete(descriptor, batch, appVersion)) changed = true
      continue
    }
    // The progress screen lists the batch's already-settled rows together with
    // the rows admitted now. Future rows are deliberately absent: they must not
    // appear as pending work or be dispatched before their own start.
    const activeIds = new Set(activeTasks.map(task => task.operation))
    const tasks = descriptor.tasks.filter(task =>
      activeIds.has(task.operation) || oneTimeTaskSettled(batch.tasks[task.operation]))
    selected.push({ descriptor, tasks })
  }

  if (introductionDiscoverySettled(store)) {
    // A fresh-profile receipt is written before the appearance session. When
    // the stable store already proves discovery, settle that same receipt here
    // so the welcome card cannot run a second lookup after the migration.
    await settleDiscoveryFromMigration(true, '游戏查找已由一次性迁移记录覆盖')
  }

  if (!selected.length) {
    if (changed) {
      // The batch metadata/lastRun may not exist yet; persist the completion
      // evidence so later builds do not rediscover it.
      store.updatedAt = now()
      await writeFileAtomic(join(dataDir, STORE_FILE), JSON.stringify(store, null, 2))
    }
    const snapshot = completedSnapshot(dataDir, appVersion, store)
    if (snapshot) {
      await retireReceipt({
        dataDir,
        appVersion,
        store,
        batches: [],
        from: snapshot.from,
        current: null,
        background: new Map()
      })
      return snapshot
    }
    await retireReceipt({
      dataDir,
      appVersion,
      store,
      batches: [],
      from: null,
      current: null,
      background: new Map()
    })
    return isInactive()
  }

  const migration: ActiveMigration = {
    dataDir,
    appVersion,
    store,
    batches: selected,
    from: receipt?.from ?? null,
    current: null,
    background: new Map()
  }

  // Creating/refreshing the stable batch records is itself durable progress.
  let dirty = changed || selected.length > 0
  for (const batch of selected) {
    const record = store.batches[batch.descriptor.id]
    if (!record) continue
    for (const task of batch.tasks) {
      const item = record.tasks[task.operation]
      if (!item) continue
      if (item.phase === 'failed') {
        // A restart retries a failed inline step; its message is historical.
        item.phase = 'pending'
        item.message = ''
        dirty = true
      } else if (item.phase === 'running') {
        if (task.operation === 'discover-games') {
          // A result already handed to the renderer must stay visible for
          // confirmation. An interrupted scan is safe to retry.
          if (!item.result) {
            item.phase = 'pending'
            item.message = ''
            dirty = true
          }
        } else if (task.operation === 'wallpapers') {
          await resumeWallpapers(item)
          dirty = true
        } else {
          item.phase = 'pending'
          item.message = ''
          dirty = true
        }
      }
    }
    if (settledTasks(batch.descriptor, record)) {
      markBatchComplete(batch.descriptor, record, appVersion)
      dirty = true
    }
  }
  if (store.fatalError) {
    store.fatalError = null
    dirty = true
  }
  active = migration
  if (dirty) await persist(migration)
  const state = publicState(migration)
  // Headless startup preparation only admits and journals the work so the
  // window can open quickly. Active work is advanced by the renderer, which
  // owns the visible progress screen; HEAD used the same admission-only rule.
  if (!initializeOnly || !state.active) await converge(migration)
  return publicState(migration)
}

export function prepareUpgradeMigration(
  initializeOnly = false
): Promise<UpgradeMigrationState> {
  if (preparation) return preparation
  preparation = serial(() => runPrepare(initializeOnly)).catch(error => {
    const message = '升级准备失败：' + messageOf(error)
    log(message)
    return {
      ...isInactive(),
      active: true,
      phase: 'running' as const,
      target: currentAppVersion(),
      fatalError: message,
      message,
      canRetry: true,
      errors: [message]
    }
  }).finally(() => { preparation = undefined })
  return preparation
}

export async function upgradeMigrationAdvance(): Promise<UpgradeMigrationState> {
  const migration = await ensureActive()
  if (!migration) return upgradeMigrationStatus()
  return serial(async () => {
    await converge(migration, true)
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
    const found = batchRecord(migration, id)
    if (!found) throw Error('升级任务不存在')
    const record = found.record.tasks[id]
    if (!record) throw Error('升级任务不存在')
    const background = releaseOperations[id].background
    const reviewable = id === 'discover-games' &&
      (record.phase === 'running' && !!record.result || record.phase === 'done')
    if (command === 'reviewed' && (background && record.phase === 'done' || reviewable)) {
      record.reviewed = true
      record.phase = 'done'
      record.completedAt = now()
      record.message = id === 'discover-games'
        ? '游戏查找结果已核对，未勾选的游戏不会自动添加'
        : record.message
      await persist(migration)
      if (id === 'discover-games') await settleDiscoveryFromMigration(true)
    } else if (command === 'skip' && id === 'discover-games' && record.phase !== 'done') {
      record.reviewed = true
      record.phase = 'done'
      record.completedAt = now()
      record.message = '已跳过本次游戏导入'
      await persist(migration)
      await settleDiscoveryFromMigration(false)
    } else if (command === 'defer' && background && record.phase !== 'done') {
      migration.background.get(id)?.abort()
      migration.background.delete(id)
      record.phase = 'deferred'
      record.message = releaseOperations[id].name + '已暂停，可在启动器设置中继续'
      await persist(migration)
    } else if (command === 'retry' && (record.phase === 'failed' || record.phase === 'deferred')) {
      record.phase = 'pending'
      record.message = ''
      if (id === 'discover-games') delete record.result
      migration.store.fatalError = null
      await persist(migration)
    } else throw Error('升级任务状态已改变')
    // A reviewed/skipped lookup resolves the failure that previously blocked
    // the loading screen. Do not leave a stale fatal banner behind.
    if (command === 'reviewed' || command === 'skip') migration.store.fatalError = null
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

function currentWallpaperRecord(migration: ActiveMigration): OneTimeTaskRecord | null {
  for (const batch of migration.batches) {
    const record = migration.store.batches[batch.descriptor.id]
    const item = record?.tasks.wallpapers
    if (item) return item
  }
  return null
}

export async function upgradeMigrationNext(): Promise<UpgradeMigrationTask | null> {
  const migration = await ensureActive()
  if (!migration) return null
  return serial(async () => {
    const record = currentWallpaperRecord(migration)
    if (!record || record.phase !== 'running') return null
    const tasks = wallpaperItems(record)
    // Exactly one wallpaper is in flight. A second caller must wait for the
    // current result instead of starting a parallel model/worker pass.
    if (tasks.some(task => task.outcome === 'running')) return null
    for (const task of tasks) {
      if (task.outcome !== 'pending' || task.local) continue
      if (task.attempts >= UPGRADE_MIGRATION_MAX_ATTEMPTS) {
        task.outcome = 'failed'
        task.error = '多次处理失败，已暂停重试'
        await persist(migration)
        continue
      }
      const previousAttempts = task.attempts
      const previousOutcome = task.outcome
      task.attempts += 1
      task.outcome = 'running'
      task.error = null
      migration.current = { appName: task.appName, wallpaperName: task.wallpaperName, stage: '准备处理' }
      try {
        await persist(migration)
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
    const record = currentWallpaperRecord(migration)
    if (!record) return publicState(migration)
    let changed = false
    for (const task of wallpaperItems(record)) {
      if (task.outcome !== 'running') continue
      task.outcome = 'pending'
      changed = true
    }
    migration.current = null
    if (changed) await persist(migration)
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
    const record = currentWallpaperRecord(migration)
    const task = wallpaperItems(record ?? { phase: 'pending', attempts: 0, message: '', completedAt: null })
      .find(item => item.id === taskId)
    if (!task) throw new Error('升级壁纸任务不存在')
    if (task.outcome === 'done') return publicState(migration)
    if (task.outcome !== 'running') throw new Error('这个壁纸任务未在处理')
    if (task.local || task.kind !== 'image') throw new Error('这个壁纸不需要生成图层')
    await persistWallpaperLayers(task, buffers, bottom)
    task.outcome = 'done'
    task.error = null
    task.completedAt = now()
    migration.current = null
    await persist(migration)
    if (record) await finalizeWallpapers(migration, record)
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
    const record = currentWallpaperRecord(migration)
    const task = wallpaperItems(record ?? { phase: 'pending', attempts: 0, message: '', completedAt: null })
      .find(item => item.id === taskId)
    if (!task) throw new Error('升级壁纸任务不存在')
    if (task.outcome === 'done') return publicState(migration)
    if (task.outcome !== 'running') throw new Error('这个壁纸任务未在处理')
    if (task.local || task.kind !== 'image') throw new Error('这个壁纸不需要单层主体结果')
    // Write the decision before the config. If the process dies between the
    // two writes, startup settles the same item from this store field.
    task.singleReason = reason
    await persist(migration)
    await persistWallpaperSingle(task)
    task.outcome = 'done'
    task.error = null
    task.completedAt = now()
    migration.current = null
    await persist(migration)
    log(`upgradeMigration: ${task.appName} / ${task.wallpaperName} has no cuttable subject (${reason}); using single-depth`)
    if (record) await finalizeWallpapers(migration, record)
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
    const record = currentWallpaperRecord(migration)
    const task = wallpaperItems(record ?? { phase: 'pending', attempts: 0, message: '', completedAt: null })
      .find(item => item.id === taskId)
    if (!task || task.outcome === 'done') return publicState(migration)
    if (task.outcome === 'failed' || task.outcome === 'skipped') return publicState(migration)
    task.outcome = 'failed'
    task.error = (typeof error === 'string' && error.trim() ? error : '壁纸处理失败').slice(0, 2000)
    migration.current = null
    await persist(migration)
    log(`upgradeMigration: ${task.appName} / ${task.wallpaperName} failed: ${task.error}`)
    return publicState(migration)
  })
}

export async function upgradeMigrationRetry(): Promise<UpgradeMigrationState> {
  if (!active || !isCurrent(active)) return prepareUpgradeMigration()
  const migration = active
  return serial(async () => {
    for (const batch of migration.batches) {
      const batchRecord = migration.store.batches[batch.descriptor.id]
      if (!batchRecord) continue
      for (const task of batch.tasks) {
        const record = batchRecord.tasks[task.operation]
        if (!record) continue
        if (record.phase === 'failed' || record.phase === 'deferred') {
          record.phase = 'pending'
          record.message = ''
          if (task.operation === 'discover-games') delete record.result
        }
      }
      const wallpapers = batchRecord.tasks.wallpapers
      for (const task of wallpaperItems(wallpapers ?? {
        phase: 'pending', attempts: 0, message: '', completedAt: null
      })) {
        if (task.outcome !== 'failed') continue
        task.outcome = 'pending'
        task.attempts = 0
        task.error = null
        task.completedAt = null
      }
    }
    migration.store.fatalError = null
    await persist(migration)
    await converge(migration)
    return publicState(migration)
  })
}

export async function upgradeMigrationFinish(): Promise<UpgradeMigrationState> {
  const migration = await ensureActive()
  if (!migration) return isInactive()
  return serial(async () => {
    if (migration.store.fatalError) throw new Error('升级设置尚未保存，请重试')
    const record = currentWallpaperRecord(migration)
    if (!record) return publicState(migration)
    const tasks = wallpaperItems(record)
    if (tasks.some(task => task.outcome === 'pending' || task.outcome === 'running')) {
      throw new Error('仍有壁纸等待处理')
    }
    const at = now()
    let skipped = 0
    for (const task of tasks) {
      if (task.outcome !== 'failed') continue
      task.outcome = 'skipped'
      task.completedAt = at
      skipped++
    }
    migration.current = null
    await persist(migration)
    await finalizeWallpapers(migration, record)
    log(`upgradeMigration: finished with ${skipped} skipped wallpaper(s)`)
    return publicState(migration)
  })
}

/** Exported for tests/alternative descriptors without exposing the store file. */
export function oneTimeStateFile(dataDir: string): string {
  return join(dataDir, STORE_FILE)
}
