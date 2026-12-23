import { app } from 'electron'
import { join } from 'path'
import type { PlayTimeTotals } from '@shared/types'
import { writeFileAtomic } from './atomicFile'
import { openJsonStore } from './jsonStore'
import { log } from './logger'
import { calculatePlayTime, isPlayTimeData, recordedWeek } from './playTimeStats'

export interface PlaySessionRecord {
  appId: string
  startUtc: string
  endUtc: string
  durationSec: number
}

interface StoreShape {
  version: number
  sessions: PlaySessionRecord[]
}

const CURRENT_VERSION = 1
let singleton: PlayTimeStore | null = null

function sessionKey(record: PlaySessionRecord): string {
  return JSON.stringify([record.appId, record.startUtc, record.endUtc])
}

/**
 * Persists play sessions to `%userData%/playtime.json` (debounced, atomic
 * write). Kept dependency-free on purpose; can be swapped for SQLite later
 * without touching callers.
 */
export class PlayTimeStore {
  private sessions: PlaySessionRecord[] = []
  private latest = new Map<string, number>()
  private historyAvailable = false

  /** Half-open session intervals: ending at reset belongs only to the preceding day. */
  lastPlay(appId: string, now: number): number | undefined {
    if (!this.loaded || !this.historyAvailable) return undefined
    const latest = this.latest.get(appId) ?? 0
    if (latest <= now) return latest
    // On clock rollback, a future record must not hide valid earlier activity.
    let valid = 0
    for (const record of this.sessions) {
      if (record.appId !== appId || record.durationSec <= 0) continue
      const end = Date.parse(record.endUtc)
      if (end <= now && end > Date.parse(record.startUtc)) valid = Math.max(valid, end - 1)
    }
    return valid
  }
  private seen = new Set<string>()
  private totals = new Map<string,number>()
  private weeks = new Map<string,ReturnType<typeof recordedWeek>>()
  private loaded = false
  private loading: Promise<void> | undefined
  private revision = 0
  private persisted = 0
  private saveTimer: NodeJS.Timeout | null = null
  private saving: Promise<void> | undefined
  /** Set when the store file could not be read — writes are refused. */
  private saveBlocked = false

  static instance(): PlayTimeStore {
    if (!singleton) singleton = new PlayTimeStore()
    return singleton
  }

  private file(): string {
    return join(app.getPath('userData'), 'playtime.json')
  }

  async load(): Promise<void> {
    if (this.loaded) return
    this.loading ??= this.read().finally(() => { this.loading = undefined })
    await this.loading
  }

  async reportSessions(): Promise<readonly PlaySessionRecord[]> {
    await this.load()
    if (this.saveBlocked) throw new Error('使用时长暂时无法读取')
    return this.sessions.slice()
  }

  private async read(): Promise<void> {
    const { data, writable, status } = await openJsonStore<StoreShape>(
      this.file(),
      () => ({ version: CURRENT_VERSION, sessions: [] }),
      'playTime'
    )
    if (!isPlayTimeData(data)) throw new Error('使用时长文件格式或版本不受支持，已保留原文件')
    this.sessions = data.sessions
    this.latest.clear()
    this.historyAvailable = writable && status !== 'parse-error'
    this.totals.clear()
    this.weeks.clear()
    this.seen.clear()
    for (const session of this.sessions) this.indexSession(session, sessionKey(session))
    this.saveBlocked = !writable
    this.loaded = true
  }

  private indexSession(record: PlaySessionRecord, key: string): void {
    this.seen.add(key)
    const end = Date.parse(record.endUtc)
    if (record.durationSec > 0 && end > Date.parse(record.startUtc)) {
      this.latest.set(record.appId, Math.max(this.latest.get(record.appId) ?? 0, end - 1))
    }
    this.totals.set(record.appId, this.totalForApp(record.appId) + record.durationSec)
  }

  async addSession(record: PlaySessionRecord): Promise<void> {
    await this.load()
    if (!Number.isFinite(record.durationSec) || record.durationSec < 1) return
    const key = sessionKey(record)
    if (this.seen.has(key)) return
    this.sessions.push({ ...record })
    this.indexSession(record, key)
    this.weeks.delete(record.appId)
    this.revision += 1
    this.scheduleSave()
  }

  /** Drop everything and read from disk again. */
  async reload(): Promise<void> {
    await this.loading
    await this.flush()
    this.loaded = false
    await this.load()
  }

  /** Persist any pending change immediately (used on shutdown). */
  async flush(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }
    do {
      await this.save()
    } while (this.revision !== this.persisted)
  }

  totalForApp(appId: string): number {
    return this.totals.get(appId) ?? 0
  }
  readableTotal(appId:string):number | undefined {
    return this.loaded && !this.saveBlocked ? this.totalForApp(appId) : undefined
  }
  readableWeek(appId:string,start:number,now:number):number | undefined {
    if (!this.loaded || this.saveBlocked) return undefined
    let week=this.weeks.get(appId)
    if (!week || week.start!==start || now<week.validFrom || now>=week.validUntil) {
      week=recordedWeek(this.sessions,appId,start,now)
      this.weeks.set(appId,week)
    }
    return week.sec
  }

  totalsMap(): Record<string, number> {
    const result: Record<string, number> = Object.create(null)
    for (const [id, total] of this.totals) result[id] = total
    return result
  }

  summary(appId: string, days = 14): PlayTimeTotals {
    return calculatePlayTime(this.sessions, appId, days)
  }

  private scheduleSave(): void {
    if (this.saveTimer) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      void this.flush().catch((error) => log(`playTime: could not save sessions (${String(error)})`))
    }, 1000)
  }

  private async save(): Promise<void> {
    if (this.saving) return this.saving
    if (this.revision === this.persisted) return
    if (this.saveBlocked) throw new Error('无法读取现有使用时长，已保留原文件')
    const revision = this.revision
    const data: StoreShape = { version: CURRENT_VERSION, sessions: this.sessions }
    this.saving = writeFileAtomic(this.file(), JSON.stringify(data)).then(() => {
      this.persisted = revision
    }).finally(() => { this.saving = undefined })
    return this.saving
  }
}
