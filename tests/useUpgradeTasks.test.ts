import { describe, expect, it } from 'vitest'
import type {
  ReleaseOperation,
  ReleaseOperationId,
  UpgradeMigrationState,
  UpgradeMigrationTask
} from '@shared/upgradeMigration'
import {
  isStaleStatus,
  UpgradeTaskDriver,
  type UpgradeTaskApi,
  type UpgradeTaskView,
  type UpgradeWallpaperProcessor
} from '../src/renderer/src/components/upgradeTaskDriver'

const TARGET = '3.1.0-beta.4'
const FROM = '3.1.0-beta.3'
const BASE = Date.UTC(2026, 0, 1)

type Outcome = 'pending' | 'running' | 'done' | 'failed' | 'skipped'

interface FakeTask {
  id: string
  outcome: Outcome
  attempts: number
  error: string | null
  completedAt: string | null
}

const scan = { mode: 'quick' as const, candidates: [], warnings: [], scannedAt: new Date(BASE).toISOString() }

/**
 * Faithful fake of the renderer-facing upgradeMigration service: one journal,
 * a broadcast after every write, one `running` item per claim, completed items
 * never reset, and discovery held open for the user's confirm/skip.
 */
class FakeUpgrade {
  operations: ReleaseOperation[] = [
    { id: 'discover-games', phase: 'running', attempts: 1, message: '请核对', result: scan, reviewed: false },
    { id: 'appearance', phase: 'pending', attempts: 0, message: '' },
    { id: 'wallpapers', phase: 'pending', attempts: 0, message: '' }
  ]
  tasks: FakeTask[] = []
  stamp = 0
  statusCalls = 0
  nextCalls = 0
  advanceCalls = 0
  claims = 0
  releaseCalls = 0
  retryCalls = 0
  finishCalls = 0
  actionCalls: Array<[ReleaseOperationId, string]> = []
  completeCalls: string[] = []
  singleCalls: Array<[string, string]> = []
  failedCalls: Array<[string, string]> = []
  confirmReadyCalls = 0
  hostNeeded = false
  failCompletes = 0
  completeError = 'IPC 写入失败'
  private listeners = new Set<(state: UpgradeMigrationState) => void>()

  snapshot(): UpgradeMigrationState {
    const done = this.tasks.filter((task) => task.outcome === 'done').length
    const failed = this.tasks.filter((task) => task.outcome === 'failed').length
    const skipped = this.tasks.filter((task) => task.outcome === 'skipped').length
    const pending = this.tasks.filter(
      (task) => task.outcome === 'pending' || task.outcome === 'running'
    ).length
    const operation = this.operations.find((entry) => entry.phase !== 'done')
    const complete = !operation
    const running = this.tasks.find((task) => task.outcome === 'running')
    const total = this.tasks.length
    return {
      active: !complete,
      phase: complete ? 'complete' : 'running',
      target: TARGET,
      from: FROM,
      total,
      done,
      failed,
      skipped,
      pending,
      percent: total ? Math.round(((done + skipped) / total) * 100) : 0,
      current: operation?.id === 'wallpapers' && running
        ? { appName: '原神', wallpaperName: running.id, stage: '准备处理' }
        : null,
      message: complete ? '升级完成' : '迁移壁纸',
      errors: this.tasks.flatMap((task) => task.error ? [task.error] : []),
      fatalError: null,
      canRetry: failed > 0,
      canFinish: failed > 0 && pending === 0,
      updatedAt: new Date(BASE + this.stamp).toISOString(),
      operations: structuredClone(this.operations),
      operation: operation?.id
    }
  }

  review(): UpgradeMigrationState {
    const discovery = this.operations.find((entry) => entry.id === 'discover-games')!
    if (discovery.phase === 'done') throw new Error('升级任务状态已改变')
    discovery.phase = 'done'
    discovery.reviewed = true
    this.operations.find((entry) => entry.id === 'appearance')!.phase = 'done'
    this.operations.find((entry) => entry.id === 'wallpapers')!.phase = 'running'
    if (!this.tasks.length) {
      this.tasks = Array.from({ length: 7 }, (_, index) => ({
        id: `task-${index + 1}`,
        outcome: index < 5 ? 'done' as const : 'pending' as const,
        attempts: index < 5 ? 1 : 0,
        error: null,
        completedAt: index < 5 ? new Date(BASE).toISOString() : null
      }))
    }
    return this.write()
  }

  emit(): void {
    this.broadcast(this.snapshot())
  }

  broadcast(state: UpgradeMigrationState): void {
    if (!this.listeners.size) return
    for (const listener of [...this.listeners]) listener(state)
  }

  api(): UpgradeTaskApi {
    return {
      upgradeMigrationStatus: async () => {
        this.statusCalls++
        return this.snapshot()
      },
      upgradeMigrationAdvance: async () => {
        this.advanceCalls++
        const next = this.operations.find((entry) => entry.phase !== 'done')
        if (next?.phase === 'pending') next.phase = 'running'
        return this.write()
      },
      upgradeMigrationAction: async (id, command) => {
        this.actionCalls.push([id, command])
        if (id !== 'discover-games') throw new Error('升级任务不存在')
        if (command === 'reviewed' || command === 'skip') return this.review()
        throw new Error('升级任务状态已改变')
      },
      upgradeMigrationNext: async () => {
        this.nextCalls++
        if (this.tasks.some((task) => task.outcome === 'running')) return null
        const task = this.tasks.find((entry) => entry.outcome === 'pending')
        if (!task) return null
        task.outcome = 'running'
        task.attempts++
        this.claims++
        this.write()
        return {
          id: task.id,
          appId: 'app-1',
          appName: '原神',
          wallpaperId: task.id,
          wallpaperName: task.id,
          file: `${task.id}.png`,
          kind: 'image',
          local: false,
          outcome: 'running',
          attempts: task.attempts,
          error: null,
          completedAt: null
        } satisfies UpgradeMigrationTask
      },
      upgradeMigrationRelease: async () => {
        this.releaseCalls++
        for (const task of this.tasks) {
          if (task.outcome === 'running') task.outcome = 'pending'
        }
        return this.write()
      },
      upgradeMigrationComplete: async (taskId) => {
        this.completeCalls.push(taskId)
        const task = this.tasks.find((entry) => entry.id === taskId)
        if (!task || task.outcome !== 'running') throw new Error('这个壁纸任务未在处理')
        if (this.failCompletes > 0) {
          this.failCompletes--
          throw new Error(this.completeError)
        }
        task.outcome = 'done'
        task.completedAt = new Date(BASE + this.stamp + 1).toISOString()
        this.settle()
        return this.write()
      },
      upgradeMigrationFailed: async (taskId, error) => {
        this.failedCalls.push([taskId, error])
        const task = this.tasks.find((entry) => entry.id === taskId)
        if (!task || task.outcome === 'done') return this.snapshot()
        task.outcome = 'failed'
        task.error = error
        return this.write()
      },
      upgradeMigrationSingle: async (taskId, reason) => {
        this.singleCalls.push([taskId, reason])
        const task = this.tasks.find((entry) => entry.id === taskId)
        if (!task || task.outcome !== 'running') throw new Error('这个壁纸任务未在处理')
        task.outcome = 'done'
        task.completedAt = new Date(BASE + this.stamp + 1).toISOString()
        this.settle()
        return this.write()
      },
      upgradeMigrationRetry: async () => {
        this.retryCalls++
        for (const task of this.tasks) {
          if (task.outcome !== 'failed') continue
          task.outcome = 'pending'
          task.attempts = 0
          task.error = null
        }
        return this.write()
      },
      upgradeMigrationFinish: async () => {
        this.finishCalls++
        for (const task of this.tasks) {
          if (task.outcome === 'failed') task.outcome = 'skipped'
        }
        this.settle()
        return this.write()
      },
      confirmAppReady: async () => {
        this.confirmReadyCalls++
      },
      appUpdateHostNeeded: async () => this.hostNeeded,
      appUpdateCompleteHost: async () => {
        this.hostNeeded = false
      },
      onUpgradeMigrationChanged: (callback) => {
        this.listeners.add(callback)
        return () => { this.listeners.delete(callback) }
      }
    }
  }

  private settle(): void {
    const wallpapers = this.operations.find((entry) => entry.id === 'wallpapers')!
    if (this.tasks.every((task) => task.outcome === 'done' || task.outcome === 'skipped')) {
      wallpapers.phase = 'done'
    }
  }

  private write(): UpgradeMigrationState {
    this.stamp++
    this.emit()
    return this.snapshot()
  }
}

function deferred(): { promise: Promise<void>; resolve(): void } {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

function delay(ms = 0): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function settle(predicate: () => boolean, timeout = 3000): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeout) throw new Error('condition did not settle')
    await delay(0)
  }
}

interface Harness {
  driver: UpgradeTaskDriver
  notifications: UpgradeMigrationState[]
  views: UpgradeTaskView[]
  gate: Set<string>
  view(): UpgradeTaskView
}

function createHarness(
  fake: FakeUpgrade,
  options: {
    initial?: UpgradeMigrationState | null
    processor?: UpgradeWallpaperProcessor
    gate?: Set<string>
  } = {}
): Harness {
  const notifications: UpgradeMigrationState[] = []
  const views: UpgradeTaskView[] = []
  const gate = options.gate ?? new Set<string>()
  let current: UpgradeTaskView | null = null
  const driver = new UpgradeTaskDriver({
    api: fake.api(),
    initial: options.initial === undefined ? fake.snapshot() : options.initial,
    processWallpaper: options.processor ?? (async (_task, onStage) => {
      onStage('正在识别主体…')
      await delay(0)
      return { kind: 'layers', layers: [new Uint8Array([1, 2, 3])], bottom: false }
    }),
    completion: {
      has: (key) => gate.has(key),
      mark: (key) => { gate.add(key) }
    },
    onDone: (status) => { notifications.push(status) },
    onChange: (view) => {
      current = view
      views.push(view)
    }
  })
  driver.start()
  return {
    driver,
    notifications,
    views,
    gate,
    view: () => {
      if (!current) throw new Error('driver never emitted')
      return current
    }
  }
}

describe('renderer upgrade queue driver', () => {
  it('waits at the discovery review without polling or claiming wallpapers', async () => {
    const fake = new FakeUpgrade()
    const harness = createHarness(fake)
    await settle(() => harness.view().status?.operation === 'discover-games' && !harness.view().busy)
    const calls = fake.statusCalls
    await delay(25)
    expect(fake.statusCalls).toBe(calls)
    expect(fake.advanceCalls).toBe(0)
    expect(fake.nextCalls).toBe(0)
    expect(harness.view().stage).toBe('')
  })

  it('continues after skip: claims the two remaining items once each, 5/7 to 7/7', async () => {
    const fake = new FakeUpgrade()
    const harness = createHarness(fake)
    await settle(() => harness.view().status?.operation === 'discover-games' && !harness.view().busy)
    await harness.driver.skipDiscovery()
    await settle(() => harness.notifications.length === 1)

    expect(harness.view().status).toMatchObject({ active: false, done: 7, pending: 0 })
    expect(harness.view().stage).toBe('')
    expect(fake.completeCalls).toEqual(['task-6', 'task-7'])
    expect(fake.claims).toBe(2)
    expect(fake.failedCalls).toHaveLength(0)
    // Completed 5/7 items were never claimed or processed again.
    expect(fake.completeCalls).not.toContain('task-1')
    expect(harness.notifications).toHaveLength(1)
  })

  it('settles a recognized no-subject result as one layer and completes the queue', async () => {
    const fake = new FakeUpgrade()
    fake.review()
    const harness = createHarness(fake, {
      processor: async (_task, onStage) => {
        onStage('没有可分离的主体，正在使用单层景深…')
        await delay(0)
        return { kind: 'single', reason: 'no-subject' }
      }
    })
    await settle(() => harness.notifications.length === 1)

    expect(fake.singleCalls).toEqual([
      ['task-6', 'no-subject'],
      ['task-7', 'no-subject']
    ])
    expect(fake.completeCalls).toHaveLength(0)
    expect(fake.failedCalls).toHaveLength(0)
    expect(harness.view().status).toMatchObject({ active: false, done: 7, failed: 0 })
    expect(harness.notifications).toHaveLength(1)
  })

  it('continues after an external confirm event (the old runQueue break bug)', async () => {
    const fake = new FakeUpgrade()
    const harness = createHarness(fake)
    await settle(() => harness.view().status?.operation === 'discover-games')

    // `GameDiscovery` calls the IPC directly and only a broadcast reaches the
    // loading screen; the driver must treat it as a wake-up.
    await fake.api().upgradeMigrationAction('discover-games', 'reviewed')
    await settle(() => harness.notifications.length === 1)

    expect(harness.notifications[0]).toMatchObject({ active: false, done: 7 })
    expect(fake.completeCalls).toEqual(['task-6', 'task-7'])
    expect(harness.view().status?.done).toBe(7)
  })

  it('deduplicates repeated broadcasts, double-clicks and the completion hand-off', async () => {
    const fake = new FakeUpgrade()
    const harness = createHarness(fake)
    await settle(() => harness.view().status?.operation === 'discover-games' && !harness.view().busy)

    const first = harness.driver.skipDiscovery()
    const second = harness.driver.skipDiscovery()
    await Promise.all([first, second])
    expect(fake.actionCalls).toHaveLength(1)

    await settle(() => harness.notifications.length === 1)
    for (let index = 0; index < 4; index++) fake.emit()
    await delay(10)

    expect(harness.notifications).toHaveLength(1)
    expect(fake.completeCalls).toEqual(['task-6', 'task-7'])
    expect(fake.claims).toBe(2)
  })

  it('keeps completed progress and stage when a late/old snapshot arrives', async () => {
    const fake = new FakeUpgrade()
    fake.review()
    const harness = createHarness(fake)
    await settle(() => harness.notifications.length === 1)

    const completed = harness.view().status!
    expect(completed).toMatchObject({ active: false, done: 7 })
    expect(harness.view().stage).toBe('')

    const stale: UpgradeMigrationState = {
      ...completed,
      active: true,
      phase: 'running',
      done: 5,
      skipped: 0,
      pending: 2,
      percent: 71,
      updatedAt: new Date(BASE).toISOString(),
      operations: completed.operations?.map((entry) => (
        entry.id === 'wallpapers' ? { ...entry, phase: 'running' as const } : entry
      ))
    }
    expect(isStaleStatus(completed, stale)).toBe(true)
    fake.broadcast(stale)
    await delay(10)
    expect(harness.view().status).toMatchObject({ active: false, done: 7 })
    expect(harness.view().stage).toBe('')
    expect(harness.notifications).toHaveLength(1)
  })

  it('releases a running item after unmount and completes 5/7 to 7/7 on the next mount', async () => {
    const fake = new FakeUpgrade()
    fake.review()
    const started = deferred()
    let activeProcessors = 0
    let maxActiveProcessors = 0
    let blockFirst = true
    const blocking: UpgradeWallpaperProcessor = async (task, onStage, signal) => {
      activeProcessors++
      maxActiveProcessors = Math.max(maxActiveProcessors, activeProcessors)
      try {
        onStage(`正在处理 ${task.id}`)
        if (task.id === 'task-6' && blockFirst) {
          blockFirst = false
          started.resolve()
          await new Promise<never>((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('图像处理已取消')), { once: true })
          })
        }
        await delay(0)
        return { kind: 'layers', layers: [new Uint8Array([1])], bottom: false }
      } finally {
        activeProcessors--
      }
    }
    const first = createHarness(fake, { processor: blocking })
    await started.promise
    expect(first.view().stage).toContain('task-6')
    first.driver.dispose()
    await delay(10)
    expect(fake.completeCalls).toHaveLength(0)
    expect(fake.failedCalls).toHaveLength(0)

    const second = createHarness(fake, { processor: blocking, gate: first.gate })
    await settle(() => second.notifications.length === 1)
    expect(fake.releaseCalls).toBe(1)
    expect(fake.completeCalls).toEqual(['task-6', 'task-7'])
    expect(second.view().status?.done).toBe(7)
    expect(second.notifications).toHaveLength(1)
    expect(maxActiveProcessors).toBe(1)
  })

  it('records a completion IPC failure, then retries and finishes the same item', async () => {
    const fake = new FakeUpgrade()
    fake.review()
    fake.failCompletes = 1
    const harness = createHarness(fake)
    await settle(() => fake.failedCalls.length === 1 && harness.view().status?.done === 6 && !harness.view().busy)

    expect(harness.views.some((view) => view.lastError.includes('IPC 写入失败'))).toBe(true)
    expect(harness.view().status).toMatchObject({ failed: 1, canRetry: true, canFinish: true })

    await harness.driver.retry()
    await settle(() => harness.notifications.length === 1)
    expect(fake.retryCalls).toBe(1)
    expect(harness.view().lastError).toBe('')
    expect(harness.view().status).toMatchObject({ active: false, done: 7, failed: 0 })
    expect(harness.notifications).toHaveLength(1)
  })

  it('keeps successes when finishing with unprocessable items', async () => {
    const fake = new FakeUpgrade()
    fake.review()
    fake.failCompletes = 2
    const harness = createHarness(fake)
    await settle(() => fake.failedCalls.length === 2 && !harness.view().busy && harness.view().status?.canFinish === true)
    expect(harness.view().status).toMatchObject({ done: 5, failed: 2, skipped: 0 })

    await harness.driver.finish()
    await settle(() => harness.notifications.length === 1)
    expect(harness.view().status).toMatchObject({ active: false, done: 5, failed: 0, skipped: 2 })
    expect(harness.notifications).toHaveLength(1)
  })

  it('stops for the host-update prompt and resumes after repairHost', async () => {
    const fake = new FakeUpgrade()
    fake.review()
    fake.hostNeeded = true
    const harness = createHarness(fake)
    await settle(() => harness.view().needsHost && !harness.view().busy)
    expect(fake.nextCalls).toBe(0)

    await harness.driver.repairHost()
    await settle(() => harness.notifications.length === 1)
    expect(harness.view().needsHost).toBe(false)
    expect(harness.view().status?.done).toBe(7)
    expect(harness.notifications).toHaveLength(1)
  })
})
