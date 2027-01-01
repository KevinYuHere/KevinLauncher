import { DEFAULT_REMINDER, DEFAULT_REMINDER_OPTIONS, reminderTime,
  type ReminderCommand, type ReminderSnapshot } from '@shared/dailyReminders'
import type { RunningApp } from '@shared/types'
import { AppStore } from './appStore'
import { decideReminder, reminderDay, reserveReminder } from './reminderPolicy'
import { readReminderLedger, saveReminder, saveReminderLedger, type ReminderLedger } from './reminderStore'
import { log } from './logger'

type Config = Awaited<ReturnType<typeof AppStore.reminderConfig>>
type Item = ReminderSnapshot['apps'][number]
interface Environment {
  generation(): number
  running(): RunningApp[]
  starting(id: string): boolean
  locked(): boolean
  loadHistory(): Promise<void>
  lastPlay(id: string, now: number): number | undefined
  send(title: string, content: string, id: string): void
  toast(text: string): void
}

export function notificationText(items: Item[], names: boolean): string {
  const label = names ? items.map(item => '《' + item.name + '》').join('、') : ''
  const who = label && label.length < 105 ? label : items.length + ' 款应用'
  const urgent = items.filter(item => item.urgent)
  const suffix = !urgent.length ? '点击查看每日提醒。' : items.length === 1
    ? '即将于 ' + reminderTime(items[0].rule.reset) + ' 重置。'
    : '其中 ' + urgent.length + ' 款即将重置。'
  return '还没记录到 ' + who + ' 运行。' + suffix
}

/** All reads, edits and deliveries share a serial queue inside the data-access gate. */
export class DailyReminders {
  private queue = Promise.resolve()
  private generation = -1
  private ledger?: Promise<ReminderLedger>
  private failure = new Set<string>()
  private lastView = ''
  constructor(private readonly env: Environment) {}

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work)
    this.queue = result.then(() => {}, () => {})
    return result
  }

  private records(): Promise<ReminderLedger> {
    const generation = this.env.generation()
    if (this.generation !== generation) {
      this.generation = generation
      this.ledger = undefined
      this.failure.clear()
    }
    return this.ledger ??= readReminderLedger()
  }

  private async commit(records: ReminderLedger): Promise<void> {
    await saveReminderLedger(records)
    this.ledger = Promise.resolve(records)
  }

  private async history(): Promise<void> {
    try { await this.env.loadHistory() }
    catch (error) { log('dailyReminders: history unavailable ' + String(error)) }
  }

  private view(config: Config, records: ReminderLedger, now: number, retry = false): ReminderSnapshot {
    const options = config.options ?? DEFAULT_REMINDER_OPTIONS
    const running = new Map(this.env.running().map(app => [app.appId, app]))
    const active = (id: string) => !!(running.get(id)?.confirmed && running.get(id)?.activeSince)
    const gaming = config.apps.some(app => app.game && active(app.id))
    const locked = this.env.locked()
    const apps = config.apps.map(({ id, name, dailyReminder }) => {
      const { since, ...rule } = dailyReminder ?? { ...DEFAULT_REMINDER, since: now }
      const decision = decideReminder(now, { ...rule, since }, options, records.get(id) ?? {}, {
        lastPlay: this.env.lastPlay(id, now), active: active(id),
        starting: running.has(id) ? !!(running.get(id)?.starting || running.get(id)?.confirmed) : this.env.starting(id),
        gaming, locked
      })
      if (!retry && decision.reason === 'ready' && this.failure.has(id)) decision.reason = 'failed'
      return { id, name, configured: !!dailyReminder, rule, ...decision }
    })
    return { apps, options }
  }

  status(command?: ReminderCommand): Promise<ReminderSnapshot> {
    return this.serial(async () => {
      const config = await AppStore.reminderConfig()
      const records = await this.records()
      await this.history()
      const now = Date.now()
      const view = this.view(config, records, now)
      if (!command) return view
      if (command.kind === 'options' || command.kind === 'settings' || command.kind === 'copy') {
        await saveReminder(command, now)
        return this.view(await AppStore.reminderConfig(), records, now)
      }
      const item = view.apps.find(a => a.id === command.id)
      if (!item) throw new Error('应用已移除')
      if (command.kind === 'test') {
        if (this.env.locked()) throw new Error('解锁后再测试通知')
        this.env.send('KevinLauncher · 每日提醒', '这是一条 Windows 测试通知，不占用当天的提醒次数。', item.id)
        return view
      }
      if (!item.rule.enabled) throw new Error('请先开启每日提醒')
      const record = { ...records.get(item.id) }
      if (command.kind === 'skip') {
        record.skipped = now
        delete record.snooze
      } else if (command.kind === 'undo' && item.reason === 'skipped') {
        delete record.skipped
      } else if (command.kind === 'snooze' && item.canSnooze) {
        record.snooze = now + 15 * 60000
      } else throw new Error('提醒状态已变化，请刷新后重试')
      const updated = new Map(records).set(item.id, record)
      await this.commit(updated)
      return this.view(config, updated, now)
    })
  }

  tick() {
    return this.serial(async () => {
      const config = await AppStore.reminderConfig()
      const enabled = config.apps.filter(app => app.dailyReminder?.enabled)
      if (!enabled.length) {
        this.lastView = ''
        return { changed: false, next: 0 }
      }
      const records = await this.records()
      await this.history()
      const now = Date.now()
      const view = this.view(config, records, now, true)
      const ready = view.apps.filter(item => item.reason === 'ready')
      const updated = new Map(records)
      const tracked = new Set(config.apps.map(app => app.id))
      for (const id of records.keys()) if (!tracked.has(id)) updated.delete(id)
      let dirty = updated.size !== records.size
      // Only checkpoint confirmed activity once per game day, even during long sessions.
      for (const item of view.apps) {
        const old = records.get(item.id) ?? {}
        if (item.reason !== 'played') continue
        const { start } = reminderDay(now, item.rule)
        if (Math.max(old.seen ?? 0, this.env.lastPlay(item.id, now) ?? 0) < start) {
          updated.set(item.id, { ...old, seen: now })
          dirty = true
        }
      }
      if (dirty) await this.commit(updated)
      if (ready.length) await this.deliver(ready, updated, now)
      const final = this.view(config, await this.records(), Date.now())
      const key = JSON.stringify(final.apps.map(a => [a.id, a.reason, a.due, a.urgent, a.nextAutomatic, a.canSnooze]))
      const changed = this.lastView !== key
      this.lastView = key
      // One local timer, bounded for wall-clock changes. No game discovery or process scans.
      const next = nextReminderCheck(final, Date.now())
      return { changed, next }
    })
  }

  private async deliver(ready: Item[], records: ReminderLedger, now: number): Promise<void> {
    // Reserve before submitting. A crash after submission cannot replay the batch.
    const reserved = new Map(records)
    for (const item of ready) {
      reserved.set(item.id, reserveReminder(records.get(item.id) ?? {}, item, now))
    }
    await this.commit(reserved)
    let submitted = false
    try {
      // Recheck the target, lock and game-day boundary after asynchronous disk writes.
      const config = await AppStore.reminderConfig()
      const fresh = this.view(config, records, Date.now(), true)
      const batch = fresh.apps.filter(a => a.reason === 'ready')
      if (batch.length !== ready.length || batch.some((a, i) => a.id !== ready[i].id || a.due !== ready[i].due ||
        a.urgent !== ready[i].urgent || a.ordinary !== ready[i].ordinary || a.repeat !== ready[i].repeat)) return
      const text = notificationText(batch, fresh.options.showNames)
      this.env.send(batch.some(a => a.urgent) ? '每日提醒 · 即将重置' : 'KevinLauncher · 每日提醒', text, batch[0].id)
      submitted = true
      this.failure.clear()
      if (fresh.options.toast) this.env.toast(text)
    } catch (error) {
      if (!submitted) this.failure = new Set(ready.map(item => item.id))
      log('dailyReminders: ' + String(error))
    } finally {
      if (!submitted) await this.commit(records)
    }
  }
}

export function nextReminderCheck(view: ReminderSnapshot, now: number): number {
  let next = now + 15 * 60000
  const consider = (time: number) => { if (time > now) next = Math.min(time, next) }
  for (const item of view.apps) {
    if (!item.rule.enabled) continue
    const day = reminderDay(now, item.rule)
    consider(day.end)
    consider(day.due)
    consider(day.urgentAt)
    consider(item.due)
    if (item.reason === 'failed' || item.reason === 'unknown' || item.reason === 'ready') consider(now + 60000)
    if (item.reason === 'starting') consider(now + 10000)
    if (item.reason === 'quiet') {
      const end = new Date(now)
      end.setHours(0, view.options.until, 0, 0)
      if (end.getTime() <= now) end.setDate(end.getDate() + 1)
      consider(end.getTime())
    }
  }
  return next
}
