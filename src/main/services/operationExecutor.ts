import { DataError } from '@shared/dataErrors'
import { planOperation, type Access, type ExclusiveUse, type Operation, type OperationPlan } from './operationPolicy'
import { idleResources, transition, type ResourceEvent } from './operationState'

export type UpdateRequest = { kind: 'download'; retry: () => void } | { kind: 'host' | 'preview' }
type InstallRequest = { kind: 'install'; onWaiting: () => void }
type DataTask<T> = { kind: Access | ExclusiveUse; run: () => T | Promise<T> }
type Task<T> =
  | DataTask<T>
  | (UpdateRequest & { run: () => Promise<void> })
  | (InstallRequest & { run: (waited: boolean) => Promise<void> })

/** The only writer of the current snapshot. Completion handles are used
 * only for waiting. They cannot grant admission or change the policy. */
export class OperationExecutor {
  private state = idleResources
  private readonly readers = new Set<Promise<void>>()
  private readonly games = new Set<Promise<void>>()
  private dataReleased?: PromiseWithResolvers<void>

  get current() { return this.state }

  private apply(event: ResourceEvent): void {
    this.state = transition(this.state, event)
    if (event.type === 'settled' && event.claim === 'exclusive') {
      this.dataReleased?.resolve()
      this.dataReleased = undefined
    }
  }

  notify(event: Extract<ResourceEvent, { type: 'dataChanged' | 'recoveryRequired' }>): void {
    this.apply(event)
  }

  private dataReady(): Promise<void> | undefined {
    if (!this.state.exclusive) return
    this.dataReleased ??= Promise.withResolvers<void>()
    return this.dataReleased.promise
  }

  private decide(request: Operation, generation: number): Exclude<OperationPlan, { kind: 'deny' }> {
    const plan = planOperation(request, this.state, generation)
    if (plan.kind !== 'deny') return plan
    switch (plan.reason) {
      case 'closed': throw new Error('启动器正在关闭')
      case 'recovery': throw this.state.recovery
      case 'stale': throw new DataError('DATA_MOVED', '数据目录已更换，请重新操作')
      case 'dataBusy': throw new Error('正在导入或迁移数据，请稍后再试')
      case 'gameBusy': throw new Error('请先完成或取消当前的游戏更新，再继续操作')
      case 'installBusy': throw new Error('启动器正在安装更新，请稍后再试')
      case 'importBlocked': throw new Error('启动器正在更新，请等更新完成后再导入数据')
      case 'moveBlocked': throw new Error('启动器正在更新，请等更新完成后再迁移数据')
      case 'hostBlocked': throw new Error('数据正在迁移或启动器正在关闭，请稍后重试')
    }
  }

  execute<T>(task: DataTask<T>): Promise<T>
  execute(task: Task<void>): Promise<void>
  async execute<T>(task: Task<T>): Promise<T | void> {
    const generation = this.state.generation
    let waited = false
    for (;;) {
      const plan = this.decide(task.kind, generation)
      if (plan.kind === 'skip') return
      if (plan.kind === 'wait') {
        if (task.kind === 'install' && !waited) task.onWaiting()
        waited = true
        // Recheck on completion of the observed cohort, even if later jobs
        // are still active. Shutdown and recovery take priority on wakeup.
        if (plan.until === 'games') await Promise.all(this.games)
        else await this.dataReady()
        // Re-enter through the offer check. A channel change can invalidate it.
        if (task.kind === 'download') return task.retry()
        continue
      }

      // Publish synchronously so a second caller cannot race this reservation.
      const { claim, recheck } = plan
      if (claim) this.apply({ type: 'reserved', claim })
      const group = claim === 'game' ? this.games : claim === 'reader' ? this.readers : undefined
      let done: Promise<void> | undefined
      try {
        if (claim === 'exclusive') {
          // The exclusive admission rule has already ruled out running games.
          await Promise.all(this.readers)
          if (recheck) this.decide(recheck, generation)
        }
        if (task.kind === 'install') {
          const { run } = task
          return await run(waited)
        }
        const { run } = task
        if (!group) return await run()
        const result = Promise.resolve().then<T | void>(run)
        done = result.then(() => undefined, () => undefined)
        group.add(done)
        return await result
      } finally {
        if (done) group?.delete(done)
        if (claim) this.apply({ type: 'settled', claim })
      }
    }
  }

  async shutdown(cancelWork: () => Promise<void>, flush: () => Promise<void>): Promise<void> {
    this.apply({ type: 'closing' })
    try {
      await cancelWork()
      await this.dataReady()
      await Promise.all([...this.readers, ...this.games])
      await flush()
    } catch (error) {
      this.apply({ type: 'shutdownFailed' })
      throw error
    }
  }
}
