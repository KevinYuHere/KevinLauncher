import { randomUUID } from 'node:crypto'
import type { AppEntry, QueueChange, UpdateAgenda, UpdateBooking, UpdateMode, UpdateStatus } from '@shared/types'
import { canBeginBooking, canBook, nextBooking, validReservation } from '@shared/updateAgenda'
import { AppStore, requireApp } from './appStore'
import { gameInstallDirectory } from './gameInstallDirectory'
import { isFileSystemRoot, realDirectoryPath, sameDirectoryPath } from './directoryPath'

interface SchedulePorts {
  running: () => Set<string>
  busy: () => boolean
  changed: () => void
  cap: (megabytes: number) => void
  start: (entry: AppEntry, mode: UpdateMode, beforeClaim: () => void) => Promise<UpdateStatus>
}

class DeferredBooking extends Error {}

async function destination(entry: AppEntry) {
  if (!entry.addonId || !canBook(entry.addonId)) throw new Error('此游戏需要手动更新')
  const dir = gameInstallDirectory(entry)
  if (!dir) throw new Error('请先设置游戏安装目录')
  const directory = await realDirectoryPath(dir)
  if (isFileSystemRoot(directory)) throw new Error('不能更新磁盘根目录')
  return { directory, game: entry.addonId }
}

async function checkTarget(entry: AppEntry, task: UpdateBooking) {
  const current = await destination(entry)
  if (current.game !== task.game || !sameDirectoryPath(current.directory, task.directory)) {
    throw new Error('游戏模块或安装目录已更改，请重新预约')
  }
}

/** Only the main process can bind a reservation to the current installation. */
export class UpdateQueue {
  private active?: UpdateBooking
  constructor(private readonly ports: SchedulePorts) {}

  async snapshot(): Promise<UpdateAgenda> {
    const items = await AppStore.updateQueue()
    return { items, active: this.active?.token, playing: this.ports.running().size > 0, busy: this.ports.busy() }
  }

  reserved(id: string, installOnly = false) {
    return this.active?.appId === id && (!installOnly || this.active.mode === 'update')
  }

  updateLimit(): void {
    const active = this.active
    this.ports.cap(active?.playing === 'limit' && this.ports.running().size ? active.limit : 0)
  }

  async edit(change: QueueChange): Promise<void> {
    if (!change || typeof change !== 'object') throw new Error('无效的队列操作')
    await AppStore.mutate(async config => {
      const items = config.updateQueue ??= []
      if (change.kind === 'book') {
        const input = change.input
        if (!validReservation(input) || (input.when !== 'queue' && input.time <= Date.now())) {
          throw new Error('请检查预约时间、网速和预留时间')
        }
        const { appId, mode, when, time, bytes, speed, buffer, playing, limit } = input
        if (this.active?.appId === appId) throw new Error('请先暂停正在执行的任务')
        const target = await destination(requireApp(config, appId))
        const task = { appId, mode, when, time, bytes, speed, buffer, playing, limit,
          ...target, token: randomUUID() }
        const i = items.findIndex(v => v.appId === appId)
        if (i < 0) items.push(task)
        else items[i] = task
        return
      }
      const i = items.findIndex(x => x.token === change.token)
      if (i < 0) throw new Error('预约已变更，请刷新后再试')
      const item = items[i]
      if (this.active?.token === item.token) throw new Error('请先暂停正在执行的任务')
      switch (change.kind) {
        case 'remove': items.splice(i, 1); break
        case 'hold': item.hold = '已暂停预约'; break
        case 'resume':
          await checkTarget(requireApp(config, item.appId), item)
          delete item.hold
          break
        case 'earlier':
        case 'later': {
          const target = i + (change.kind === 'earlier' ? -1 : 1)
          if (items[target]) [items[i], items[target]] = [items[target], item]
          break
        }
        default: throw new Error('无效的队列操作')
      }
    })
    this.ports.changed()
  }

  private async settle(token: string, hold?: string) {
    await AppStore.mutate(config => {
      const items = config.updateQueue
      const item = items?.find(x => x.token === token)
      if (!items || !item) return
      if (hold) item.hold = hold
      else items.splice(items.indexOf(item), 1)
    })
    this.ports.changed()
  }

  /** A manual start supersedes only its matching reservation, even if it is paused later. */
  async takeManual(appId: string, mode: UpdateMode) {
    const item = (await AppStore.updateQueue()).find(x => x.appId === appId && x.mode === mode)
    if (item && item.token !== this.active?.token) await this.settle(item.token)
  }

  /** Run within the existing game-operation gate. A crash cannot replay a claimed job. */
  async tick(now = Date.now()): Promise<number> {
    if (this.active) return 0
    const items = await AppStore.updateQueue()
    const { item, next } = nextBooking(items, now, this.ports.running(), this.ports.busy())
    if (!item || this.active) return next
    this.active = item
    try {
      const entry = await AppStore.mutate(async config => {
        const live = config.updateQueue?.find(x => x.token === item.token)
        if (!live || live.hold) return
        const app = requireApp(config, item.appId)
        try {
          await checkTarget(app, live)
        } catch (error) {
          live.hold = error instanceof Error ? error.message : '无法确认游戏目录，请重新预约'
          return
        }
        live.hold = '任务曾中断，请确认后继续'
        return app
      })
      if (!entry) return Date.now() + 50
      this.ports.changed()
      const ensureReady = () => {
        if (!canBeginBooking(item, this.ports.running(), this.ports.busy())) throw new DeferredBooking()
      }
      let hold: string | undefined
      try {
        ensureReady()
        this.updateLimit()
        const status = await this.ports.start(entry, item.mode, ensureReady)
        if (status.phase !== 'done') {
          hold = status.phase === 'paused' ? '任务已暂停' : status.message || '任务未完成，请检查后继续'
        }
      } catch (error) {
        if (error instanceof DeferredBooking) {
          await AppStore.mutate(config => {
            const current = config.updateQueue?.find(x => x.token === item.token)
            if (current) delete current.hold
          })
          return Date.now() + 1000
        }
        hold = error instanceof Error && error.message ? error.message : '任务启动失败'
      }
      await this.settle(item.token, hold)
      return Date.now() + 50
    } finally {
      this.active = undefined
      this.updateLimit()
      this.ports.changed()
    }
  }
}
