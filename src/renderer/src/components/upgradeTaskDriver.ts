import type { KevinApi } from '@shared/types'
import type {
  UpgradeMigrationState,
  UpgradeMigrationTask,
  UpgradeWallpaperProcessResult
} from '@shared/upgradeMigration'

/**
 * Non-visual driver for the one-time upgrade queue.
 *
 * The old loading screen ran the queue exactly once (and stopped as soon as a
 * discover-games review was on screen): when the user confirmed/skipped the
 * review, its `onUpgradeMigrationChanged` handler only replaced the status, so
 * the remaining wallpaper tasks were never claimed. This driver treats every
 * state broadcast as an idempotent wake-up, keeps exactly one pump alive, and
 * claims one wallpaper at a time until the queue really has nothing to do.
 */

export type UpgradeTaskApi = Pick<
  KevinApi,
  | 'upgradeMigrationStatus'
  | 'upgradeMigrationAdvance'
  | 'upgradeMigrationAction'
  | 'upgradeMigrationNext'
  | 'upgradeMigrationRelease'
  | 'upgradeMigrationComplete'
  | 'upgradeMigrationFailed'
  | 'upgradeMigrationSingle'
  | 'upgradeMigrationRetry'
  | 'upgradeMigrationFinish'
  | 'confirmAppReady'
  | 'appUpdateHostNeeded'
  | 'appUpdateCompleteHost'
  | 'onUpgradeMigrationChanged'
>

export type UpgradeWallpaperProcessor = (
  task: UpgradeMigrationTask,
  onStage: (message: string) => void,
  signal: AbortSignal
) => Promise<UpgradeWallpaperProcessResult>

export interface UpgradeTaskView {
  status: UpgradeMigrationState | null
  stage: string
  lastError: string
  busy: boolean
  retrying: boolean
  needsHost: boolean
}

/** Shared by every hook mount of one component (React StrictMode remounts). */
export interface UpgradeCompletionGate {
  has(key: string): boolean
  mark(key: string): void
}

export interface UpgradeTaskDriverOptions {
  api: UpgradeTaskApi
  initial: UpgradeMigrationState | null
  onDone(status: UpgradeMigrationState): void
  onChange(view: UpgradeTaskView): void
  processWallpaper?: UpgradeWallpaperProcessor
  completion?: UpgradeCompletionGate
  /**
   * Test seam: enables the real `processUpgradeWallpaper` import lazily so a
   * Node test does not need a DOM/worker just to exercise the queue logic.
   */
}

type Step = 'continue' | 'wait'

export function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 500)
}

function queueKey(status: UpgradeMigrationState): string {
  return status.target ? `${status.from ?? ''}->${status.target}` : 'inactive'
}

function currentKey(status: UpgradeMigrationState): string | null {
  const current = status.current
  return current ? `${current.appName}\u0000${current.wallpaperName}` : null
}

function timeOf(status: UpgradeMigrationState): number {
  if (!status.updatedAt) return Number.NaN
  const value = Date.parse(status.updatedAt)
  return Number.isFinite(value) ? value : Number.NaN
}

/**
 * Broadcasts can overtake an invoke response (the main process writes the
 * journal and broadcasts before the IPC promise resolves). Never let an older
 * snapshot roll the visible progress back, and never reopen a completed queue.
 */
export function isStaleStatus(previous: UpgradeMigrationState, next: UpgradeMigrationState): boolean {
  const before = timeOf(previous)
  const after = timeOf(next)
  if (!Number.isFinite(before) || !Number.isFinite(after)) return false
  if (after !== before) return after < before
  if (previous.phase === 'complete' && next.phase !== 'complete') return true
  return next.done + next.skipped < previous.done + previous.skipped
}

export class UpgradeTaskDriver {
  private readonly api: UpgradeTaskApi
  private readonly onDone: (status: UpgradeMigrationState) => void
  private readonly onChange: (view: UpgradeTaskView) => void
  private readonly processor?: UpgradeWallpaperProcessor
  private readonly completion: UpgradeCompletionGate

  private view: UpgradeTaskView
  private status: UpgradeMigrationState | null
  private started = false
  private disposed = false
  private pumping = false
  private rerun = false
  private waiting = true
  private pumpBusy = false
  private actionBusy = false
  private action: string | null = null
  private ready = false
  private hostChecked = false
  private releasedStale = false
  private displayedCurrent: string | null = null
  private abort: AbortController | null = null
  private unsubscribe: (() => void) | null = null

  constructor(options: UpgradeTaskDriverOptions) {
    this.api = options.api
    this.onDone = options.onDone
    this.onChange = options.onChange
    this.processor = options.processWallpaper
    const notified = new Set<string>()
    this.completion = options.completion ?? {
      has: (key) => notified.has(key),
      mark: (key) => { notified.add(key) }
    }
    this.status = options.initial
    this.displayedCurrent = options.initial ? currentKey(options.initial) : null
    this.view = {
      status: options.initial,
      stage: '',
      lastError: '',
      busy: false,
      retrying: false,
      needsHost: false
    }
  }

  get value(): UpgradeTaskView {
    return this.view
  }

  start(): void {
    if (this.started || this.disposed) return
    this.started = true
    this.unsubscribe = this.api.onUpgradeMigrationChanged((state) => this.handleChanged(state))
    if (this.status && !this.status.active) {
      this.notifyDone(this.status)
      return
    }
    void this.pump()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.started = false
    this.rerun = false
    this.unsubscribe?.()
    this.unsubscribe = null
    this.abort?.abort()
    this.abort = null
  }

  async skipDiscovery(): Promise<void> {
    if (!this.live || this.pumping) return
    await this.runAction(async () => {
      try {
        const next = await this.api.upgradeMigrationAction('discover-games', 'skip')
        if (!this.live) return
        this.acceptStatus(next)
        this.releasedStale = false
        if (next.active) this.wake()
      } catch (error) {
        if (this.live) this.setLastError('无法跳过游戏导入：' + errorText(error))
      }
    })
  }

  async retry(): Promise<void> {
    if (!this.live || this.pumping) return
    await this.runAction(async () => {
      this.setRetrying(true)
      this.setLastError('')
      try {
        const next = await this.api.upgradeMigrationRetry()
        if (!this.live) return
        this.acceptStatus(next)
        this.releasedStale = false
        this.hostChecked = false
        if (next.active) this.wake()
      } catch (error) {
        if (this.live) this.setLastError('重试升级失败：' + errorText(error))
      } finally {
        this.setRetrying(false)
      }
    })
  }

  async finish(): Promise<void> {
    if (!this.live || this.pumping) return
    await this.runAction(async () => {
      try {
        const next = await this.api.upgradeMigrationFinish()
        if (!this.live) return
        this.acceptStatus(next)
        if (next.active) this.wake()
      } catch (error) {
        if (this.live) this.setLastError('无法完成升级：' + errorText(error))
      }
    })
  }

  async repairHost(): Promise<void> {
    if (!this.live || this.pumping) return
    await this.runAction(async () => {
      this.setLastError('')
      try {
        await this.api.appUpdateCompleteHost()
        if (!this.live) return
        let needed = true
        try {
          needed = await this.api.appUpdateHostNeeded()
        } catch {
          needed = true
        }
        if (!this.live) return
        if (needed) {
          this.setNeedsHost(true)
          return
        }
        this.setNeedsHost(false)
        this.hostChecked = false
        this.releasedStale = false
        this.wake()
      } catch (error) {
        if (this.live) this.setLastError(errorText(error))
      }
    })
  }

  private get live(): boolean {
    return this.started && !this.disposed
  }

  private handleChanged(state: UpgradeMigrationState): void {
    if (!this.live || !state || typeof state !== 'object') return
    this.acceptStatus(state)
    if (state.active) this.wake()
  }

  /**
   * Merge one authoritative snapshot. Returns false for a late/old broadcast so
   * the UI cannot re-show an earlier stage or a smaller completed count.
   */
  private acceptStatus(next: UpgradeMigrationState): boolean {
    if (!this.live || !next || typeof next !== 'object') return false
    if (this.status && isStaleStatus(this.status, next)) return false
    const nextKey = currentKey(next)
    if (nextKey !== this.displayedCurrent) {
      this.displayedCurrent = nextKey
      this.view.stage = ''
    }
    this.status = next
    this.view.status = next
    if (!next.active) {
      this.view.stage = ''
      this.view.needsHost = false
    }
    this.emit()
    if (!next.active) this.notifyDone(next)
    return true
  }

  private notifyDone(status: UpgradeMigrationState): void {
    const key = queueKey(status)
    if (this.completion.has(key)) return
    this.completion.mark(key)
    this.onDone(status)
  }

  private wake(): void {
    if (!this.live) return
    this.waiting = false
    this.rerun = true
    if (!this.pumping) void this.pump()
  }

  private async pump(): Promise<void> {
    if (this.pumping || !this.live) return
    this.pumping = true
    this.rerun = false
    this.pumpBusy = true
    this.sync()
    try {
      for (;;) {
        if (!this.live) return
        // A broadcast that arrived while the previous step was in flight is a
        // reason to re-read state, but it can never start a second worker.
        this.rerun = false
        const step = await this.step()
        if (!this.live) return
        if (step === 'continue') continue
        if (this.rerun) continue
        this.waiting = true
        return
      }
    } finally {
      this.pumping = false
      this.pumpBusy = false
      this.sync()
      // A wake requested exactly at the boundary must not be lost. Work is
      // never retried in a loop by the driver itself; this only consumes an
      // explicit broadcast/action that arrived before `pumping` was cleared.
      if (this.live && this.rerun && !this.waiting) {
        this.rerun = false
        void this.pump()
      }
    }
  }

  private async step(): Promise<Step> {
    const status = await this.readStatus()
    if (!this.live || !status) return 'wait'
    if (status.fatalError) {
      this.setStage('')
      return 'wait'
    }
    if (!status.active) {
      this.notifyDone(status)
      return 'wait'
    }
    if (status.from && !this.ready) {
      try {
        await this.api.confirmAppReady()
        if (!this.live) return 'wait'
        this.ready = true
      } catch (error) {
        if (this.live) this.setLastError('升级暂时无法继续：' + errorText(error))
        return 'wait'
      }
    }

    const operation = status.operations?.find((entry) => entry.id === status.operation)
    if (operation?.phase === 'pending') {
      try {
        const next = await this.api.upgradeMigrationAdvance()
        if (!this.live) return 'wait'
        this.acceptStatus(next)
        return 'continue'
      } catch (error) {
        if (this.live) this.setLastError('升级暂时无法继续：' + errorText(error))
        return 'wait'
      }
    }
    // Discovery is intentionally a manual checkpoint. A failed/blocked lookup
    // also waits for the user's retry; no timer or polling is involved.
    if (operation && operation.id !== 'wallpapers') {
      this.setStage('')
      return 'wait'
    }
    if (!operation || operation.phase !== 'running') {
      this.setStage('')
      return 'wait'
    }
    if (status.pending <= 0) {
      this.setStage('')
      return 'wait'
    }

    if (!this.hostChecked) {
      this.hostChecked = true
      try {
        if (await this.api.appUpdateHostNeeded()) {
          if (!this.live) return 'wait'
          this.setNeedsHost(true)
          this.setStage('')
          return 'wait'
        }
      } catch (error) {
        if (this.live) this.setLastError('升级暂时无法继续：' + errorText(error))
        return 'wait'
      }
    }

    let task: UpgradeMigrationTask | null
    try {
      task = await this.api.upgradeMigrationNext()
    } catch (error) {
      if (this.live) this.setLastError('升级暂时无法继续：' + errorText(error))
      return 'wait'
    }
    if (!this.live) return 'wait'

    if (!task) {
      if (!this.releasedStale) {
        // A reloaded renderer can inherit its own still-`running` item. Release
        // it exactly once; a crash loop remains bounded by the journal.
        this.releasedStale = true
        try {
          const released = await this.api.upgradeMigrationRelease()
          if (!this.live) return 'wait'
          this.acceptStatus(released)
          return 'continue'
        } catch (error) {
          if (this.live) this.setLastError('升级暂时无法继续：' + errorText(error))
          return 'wait'
        }
      }
      try {
        const latest = await this.api.upgradeMigrationStatus()
        if (!this.live) return 'wait'
        this.acceptStatus(latest)
        if (latest.pending > 0) this.setLastError('升级任务暂时无法开始，请重试。')
      } catch (error) {
        if (this.live) this.setLastError('升级暂时无法继续：' + errorText(error))
      }
      return 'wait'
    }

    return this.runTask(task)
  }

  private async readStatus(): Promise<UpgradeMigrationState | null> {
    try {
      const status = await this.api.upgradeMigrationStatus()
      if (!this.live) return null
      this.acceptStatus(status)
      return status
    } catch (error) {
      if (this.live) this.setLastError('升级暂时无法继续：' + errorText(error))
      return null
    }
  }

  private async runTask(task: UpgradeMigrationTask): Promise<Step> {
    const controller = new AbortController()
    this.abort = controller
    this.setLastError('')
    this.setStage('准备处理…')
    try {
      const result = await this.process(task, (message) => {
        if (this.live && this.abort === controller) this.setStage(message)
      }, controller.signal)
      if (!this.live) return 'wait'
      const next = result.kind === 'single'
        ? await this.api.upgradeMigrationSingle(task.id, result.reason)
        : await this.api.upgradeMigrationComplete(task.id, result.layers, result.bottom)
      if (!this.live) return 'wait'
      this.acceptStatus(next)
      return 'continue'
    } catch (error) {
      // Unmounted: leave the item `running` so the next mount can release and
      // retry it exactly once; the old mount must not write another outcome.
      if (!this.live) return 'wait'
      const reason = errorText(error)
      this.setLastError(`「${task.appName} · ${task.wallpaperName}」：${reason}`)
      try {
        const next = await this.api.upgradeMigrationFailed(task.id, reason)
        if (!this.live) return 'wait'
        this.acceptStatus(next)
        return 'continue'
      } catch (recordError) {
        if (this.live) {
          this.setLastError(`「${task.appName} · ${task.wallpaperName}」：${reason}；记录失败：${errorText(recordError)}`)
        }
        return 'wait'
      }
    } finally {
      if (this.abort === controller) this.abort = null
      if (this.live) this.setStage('')
    }
  }

  private async process(
    task: UpgradeMigrationTask,
    onStage: (message: string) => void,
    signal: AbortSignal
  ): Promise<UpgradeWallpaperProcessResult> {
    if (this.processor) return this.processor(task, onStage, signal)
    const { processUpgradeWallpaper } = await import('../upgradeWallpaper')
    return processUpgradeWallpaper(task, onStage, signal)
  }

  private async runAction(action: () => Promise<void>): Promise<void> {
    if (!this.live || this.action) return
    this.action = 'action'
    this.actionBusy = true
    this.sync()
    try {
      await action()
    } finally {
      this.action = null
      this.actionBusy = false
      this.sync()
    }
  }

  private setStage(stage: string): void {
    if (!this.live || this.view.stage === stage) return
    this.view.stage = stage
    this.emit()
  }

  private setLastError(lastError: string): void {
    if (!this.live || this.view.lastError === lastError) return
    this.view.lastError = lastError
    this.emit()
  }

  private setNeedsHost(needsHost: boolean): void {
    if (!this.live || this.view.needsHost === needsHost) return
    this.view.needsHost = needsHost
    this.emit()
  }

  private setRetrying(retrying: boolean): void {
    if (!this.live || this.view.retrying === retrying) return
    this.view.retrying = retrying
    this.sync()
  }

  private sync(): void {
    if (!this.live) return
    this.view.busy = this.pumpBusy || this.actionBusy
    this.emit()
  }

  private emit(): void {
    if (!this.live) return
    this.onChange({ ...this.view })
  }
}
