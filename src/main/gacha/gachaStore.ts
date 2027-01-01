import { app } from 'electron'
import { join } from 'path'
import type { GachaGame, GachaRecord, GachaRecordPage, GachaStats } from '@shared/types'
import { writeFileAtomic } from '../services/atomicFile'
import { openJsonStore } from '../services/jsonStore'
import { currentAppVersion } from '../services/appVersion'
import { GachaIndex, recordIdentity } from './gachaIndex'
import { drawAccounts, drawOwner, hasConflict, readDrawLog, type DrawLog } from './drawAudit'
import { accountKey } from '@shared/drawAccounts'
import { decodeGachaArchive, exportGachaArchive } from './gachaFormats'
import { isObject } from '../services/configValidation'
import { isGachaGameId, isMiHoYoGameId } from './newGames'
import {
  readSyncCheckpoints,
  syncKey,
  type MiHoYoSyncCheckpoint,
  type MiHoYoSyncCheckpoints
} from './gachaSync'
import type { GachaIndexClient } from './gachaIndexClient'
import type { IndexQuery } from './gachaIndexMessages'
import type { EndfieldHistoryCheckpoint } from './endfieldHistoryApi'

interface StoreShape {
  version: number
  records: GachaRecord[]
  /** Optional incremental-sync boundaries, validated independently of records. */
  sync?: unknown
  /** Endfield official-page boundaries; never inferred from miHoYo checkpoints. */
  endfieldSync?: unknown
  audit?: DrawLog
}

const CURRENT_VERSION = 1
const LARGE_HISTORY_SIZE = 20_000
const DATASET_LIMIT = 6
const MAX_ENDFIELD_CHECKPOINTS = 10_000

function readEndfieldCheckpoints(value: unknown): Map<string, EndfieldHistoryCheckpoint> {
  const result = new Map<string, EndfieldHistoryCheckpoint>()
  if (!Array.isArray(value)) return result
  for (const raw of value.slice(0, MAX_ENDFIELD_CHECKPOINTS)) {
    if (!isObject(raw)) continue
    const text = (entry: unknown, max: number): string | undefined =>
      typeof entry === 'string' && entry.length > 0 && entry.length <= max ? entry : undefined
    const category = raw.category === 'character' || raw.category === 'weapon' ? raw.category : undefined
    const accountKey = text(raw.accountKey, 256)
    const uid = text(raw.uid, 128)
    const serverId = text(raw.serverId, 32)
    const poolType = text(raw.poolType, 128)
    const key = text(raw.key, 256)
    const boundarySeqId = typeof raw.boundarySeqId === 'string' && /^\d+$/.test(raw.boundarySeqId)
      ? raw.boundarySeqId
      : undefined
    const completedAt = typeof raw.completedAt === 'number' && Number.isFinite(raw.completedAt) &&
      raw.completedAt >= 0 ? raw.completedAt : undefined
    const pages = typeof raw.pages === 'number' && Number.isSafeInteger(raw.pages) && raw.pages > 0
      ? raw.pages
      : undefined
    if (raw.version !== 1 || raw.game !== 'endfield' || !category || !accountKey || !uid ||
        !serverId || !poolType || !key || boundarySeqId === undefined || completedAt === undefined ||
        pages === undefined) continue
    const poolId = text(raw.poolId, 200)
    const poolIds = Array.isArray(raw.poolIds) && raw.poolIds.length <= 100 &&
      raw.poolIds.every((entry) => typeof entry === 'string' && entry.length > 0 && entry.length <= 200)
      ? raw.poolIds.slice() as string[]
      : undefined
    if (poolId && poolIds) continue
    result.set(key, {
      version: 1, game: 'endfield', accountKey, uid, serverId, category, poolType,
      ...(poolId ? { poolId } : {}), ...(poolIds ? { poolIds } : {}),
      key, boundarySeqId, completedAt, pages
    })
  }
  return result
}

function enrichRecord(previous: GachaRecord, incoming: GachaRecord): GachaRecord | undefined {
  const patch: Partial<GachaRecord> = {}
  // A later sync or import can supply the item ID omitted by the history API.
  if (isMiHoYoGameId(previous.game) && previous.itemId === '' && /^\d+$/.test(incoming.itemId)) {
    patch.itemId = incoming.itemId
  }
  for (const key of ['lang', 'gachaId', 'timestampMs', 'uigfGachaType', 'seq', 'count', 'sourceExtra'] as const) {
    if (previous[key] === undefined && incoming[key] !== undefined) Object.assign(patch, { [key]: incoming[key] })
  }
  // An official Endfield scan may re-encounter a row first imported from a
  // file. Its coverage range is needed before the same range can be trusted.
  // Official provenance replaces an untrusted import (and merges with an
  // earlier official row); an untrusted import never replaces it. Replacing
  // also keeps sourceExtra below the store's 32-key limit.
  if (incoming.game === 'endfield' &&
      incoming.sourceExtra?.source === 'endfield_official_page') {
    const merged = previous.sourceExtra?.source === 'endfield_official_page'
      ? { ...previous.sourceExtra, ...incoming.sourceExtra }
      : { ...incoming.sourceExtra }
    if (JSON.stringify(merged) !== JSON.stringify(previous.sourceExtra)) patch.sourceExtra = merged
  }
  if (previous.timezone === undefined && incoming.timezone !== undefined && previous.time === incoming.time &&
      (previous.timestampMs === undefined || previous.timestampMs === incoming.timestampMs)) {
    patch.timezone = incoming.timezone
  }
  if (previous.rankType === 0 && previous.game !== 'arknights' && incoming.rankType > 0) patch.rankType = incoming.rankType
  if (Object.keys(patch).length) return { ...previous, ...patch }
  return undefined
}

/** Persists gacha records per application to `%userData%/gacha/<appId>.json`. */
export class GachaStore {
  private readonly cache = new Map<string, GachaRecord[]>()
  private readonly loading = new Map<string, Promise<GachaRecord[]>>()
  private readonly pending = new Map<string, { records: GachaRecord[]; sync: MiHoYoSyncCheckpoints; audit: DrawLog }>()
  private readonly audits = new Map<string, DrawLog>()
  // Small UID summaries survive raw-history eviction, so refreshing a daily board
  // with more games than DATASET_LIMIT does not reread every history file.
  private readonly accountCache = new Map<string, Map<GachaGame, ReturnType<typeof drawAccounts>>>()
  private readonly writes = new Map<string, Promise<void>>()
  private readonly indexes = new Map<string, { records: GachaRecord[]; index: GachaIndex }>()
  private readonly syncs = new Map<string, MiHoYoSyncCheckpoints>()
  private readonly endfieldSyncs = new Map<string, Map<string, EndfieldHistoryCheckpoint>>()
  private largeIndex: Promise<GachaIndexClient> | undefined
  private readonly revisions = new WeakMap<GachaRecord[], number>()
  private revision = 0
  private dir(): string {
    return join(app.getPath('userData'), 'gacha')
  }

  private file(appId: string): string {
    if (!/^[a-z0-9_-]+$/i.test(appId)) throw new Error('无效的应用编号')
    return join(this.dir(), `${appId}.json`)
  }

  async load(appId: string): Promise<GachaRecord[]> {
    const cached = this.cache.get(appId)
    if (cached) {
      this.remember(appId, cached)
      return cached
    }
    let pending = this.loading.get(appId)
    if (!pending) {
      pending = this.read(appId).finally(() => this.loading.delete(appId))
      this.loading.set(appId, pending)
    }
    return pending
  }

  private async read(appId: string): Promise<GachaRecord[]> {
    const { data, writable } = await openJsonStore<StoreShape>(
      this.file(appId),
      () => ({ version: CURRENT_VERSION, records: [] }),
      `gacha:${appId}`
    )
    const valid = isObject(data) && (data.version === undefined || data.version === CURRENT_VERSION) &&
      Array.isArray(data.records) && data.records.every((entry) => isObject(entry) &&
        typeof entry.id === 'string' && typeof entry.time === 'string' &&
        isGachaGameId(entry.game) &&
        typeof entry.gachaType === 'string' && Number.isFinite(entry.rankType) &&
        (entry.count === undefined || (typeof entry.count === 'number' &&
          Number.isSafeInteger(entry.count) && entry.count >= 1)) &&
        (entry.sourceExtra === undefined || (isObject(entry.sourceExtra) &&
          Object.entries(entry.sourceExtra).length <= 32 &&
          Object.entries(entry.sourceExtra).every(([key, value]) => key.length > 0 && key.length <= 64 &&
            (typeof value === 'string' || typeof value === 'boolean' ||
              (typeof value === 'number' && Number.isFinite(value)))))))
    if (!writable) throw new Error('无法读取现有抽卡记录，已保留原文件')
    if (!valid) throw new Error('抽卡记录版本或格式不受支持，已保留原文件')
    const records = data.records.map((record) => ({ ...record, appId, uid: typeof record.uid === 'string' ? record.uid : '' }))
    // A malformed sync section only loses the incremental hint; records stay.
    this.syncs.set(appId, readSyncCheckpoints(data.sync))
    this.audits.set(appId, readDrawLog(data.audit))
    this.endfieldSyncs.set(appId, readEndfieldCheckpoints(data.endfieldSync))
    this.accountCache.delete(appId)
    this.remember(appId, records)
    return records
  }

  /** Add records, skipping duplicates. Returns the number of new records. */
  async add(appId: string, incoming: GachaRecord[], source?: {
    online: true; account?: string; checkpoints?: readonly MiHoYoSyncCheckpoint[]
  }): Promise<number> {
    return this.enqueue(appId, async () => {
      const current = await this.load(appId)
      const pending = this.pending.get(appId)
      const previous = pending?.records ?? current
      const records = previous.slice()
      const seen = new Map(records.map((record, index) => [recordIdentity(record), index]))
      let changed = previous !== current
      const audit = { ...(pending?.audit ?? this.audits.get(appId)) }
      const conflicts = new Map<string, number>()
      const now = Date.now()
      const fromServer = source?.online
      const checkpointUpdates = source?.checkpoints
      // An incremental Endfield sync may reach the trusted boundary with no new rows.
      if (source?.account && !incoming.length && previous.some(row => drawOwner(row) === source.account)) {
        audit[source.account] = { ...audit[source.account], synced: now }
        changed = true
      }
      for (const record of incoming) {
        const owner = drawOwner(record)
        if (fromServer && audit[owner]?.synced !== now) {
          audit[owner] = { ...audit[owner], synced: now }
          changed = true
        }
        if (!fromServer && !conflicts.has(owner)) conflicts.set(owner, 0)
        const key = recordIdentity(record)
        const existing = seen.get(key)
        if (existing !== undefined) {
          if (hasConflict(records[existing], record)) {
            if (!fromServer) conflicts.set(owner, (conflicts.get(owner) ?? 0) + 1)
            continue
          }
          const enriched = enrichRecord(records[existing], record)
          if (enriched) {
            records[existing] = enriched
            changed = true
          }
          continue
        }
        seen.set(key, records.length)
        records.push({ ...record, appId })
        changed = true
      }
      for (const [owner, count] of conflicts) {
        if (count !== (audit[owner]?.conflicts ?? 0)) {
          audit[owner] = { ...audit[owner], conflicts: count }
          changed = true
        }
      }
      const currentSync = pending?.sync ?? this.syncs.get(appId) ?? {}
      const nextSync = checkpointUpdates?.length ? { ...currentSync } : currentSync
      let syncChanged = false
      for (const checkpoint of checkpointUpdates ?? []) {
        const key = syncKey(checkpoint.game, checkpoint.uid, checkpoint.pool)
        const old = nextSync[key]
        nextSync[key] = checkpoint
        if (!old || old.boundaryId !== checkpoint.boundaryId || old.completedAt !== checkpoint.completedAt ||
            old.pages !== checkpoint.pages) syncChanged = true
      }
      const added = records.length - current.length
      if (changed || syncChanged) {
        this.pending.set(appId, { records, sync: nextSync, audit })
        await this.save(appId, records, nextSync, audit)
      }
      return added
    })
  }

  /** Persist fetch results and their trusted sync boundaries in one atomic write. */
  async addWithSync(
    appId: string,
    incoming: GachaRecord[],
    checkpoints: readonly MiHoYoSyncCheckpoint[]
  ): Promise<number> {
    return this.add(appId, incoming, { online: true, checkpoints })
  }

  /** Trusted boundaries for the current app, optionally limited to one game. */
  async checkpoints(appId: string, game?: GachaGame): Promise<MiHoYoSyncCheckpoint[]> {
    await this.load(appId)
    return Object.values(this.syncs.get(appId) ?? {})
      .filter((checkpoint) => game === undefined || checkpoint.game === game)
      .map((checkpoint) => ({ ...checkpoint }))
  }

  async clear(appId: string, game?: GachaGame, account?: string): Promise<void> {
    return this.enqueue(appId, async () => {
      const current = await this.load(appId)
      if (this.pending.has(appId)) throw new Error('还有未保存的抽卡记录，请先重试保存')
      if (!game) return this.save(appId, [], {}, {}, new Map())
      const match = (r: GachaRecord) => r.game === game && (account === undefined || drawOwner(r) === account)
      const owners = new Set(current.filter(match).map(drawOwner))
      if (!owners.size) throw new Error('账号记录已变化，请刷新后再试')
      const sync = Object.fromEntries(Object.entries(this.syncs.get(appId) ?? {})
        .filter(([, c]) => !owners.has(accountKey(c.game, c.uid))))
      const audit = { ...this.audits.get(appId) }
      for (const owner of owners) delete audit[owner]
      const endfield = new Map(this.endfieldSyncs.get(appId))
      for (const [key, c] of endfield) {
        if (owners.has(accountKey('endfield', c.uid, c.serverId))) endfield.delete(key)
      }
      await this.save(appId, current.filter(r => !match(r)), sync, audit, endfield)
    })
  }

  async flush(): Promise<void> {
    await Promise.all(this.writes.values())
    const results = await Promise.allSettled([...this.pending.keys()].map((appId) => this.enqueue(appId, async () => {
      const pending = this.pending.get(appId)
      if (pending) await this.save(appId, pending.records, pending.sync, pending.audit)
    })))
    const failure = results.find((result) => result.status === 'rejected')
    if (failure) throw failure.reason
  }

  /** Reload only after outstanding writes have either succeeded or reported failure. */
  async reload(): Promise<void> {
    await Promise.allSettled(this.loading.values())
    await this.flush()
    this.cache.clear()
    this.accountCache.clear()
    this.indexes.clear()
    this.syncs.clear()
    this.audits.clear()
    this.endfieldSyncs.clear()
    await this.dispose()
  }

  async dispose(): Promise<void> {
    const large = this.largeIndex
    this.largeIndex = undefined
    if (large) await (await large).stop()
  }

  private async index(appId: string): Promise<GachaIndex> {
    const records = await this.load(appId)
    const cached = this.indexes.get(appId)
    if (cached?.records === records) return cached.index
    const index = new GachaIndex(records, false)
    this.indexes.set(appId, { records, index })
    return index
  }

  async count(appId: string, game?: GachaGame): Promise<number> {
    const records = await this.load(appId)
    return game ? records.reduce((total, record) => total + Number(record.game === game), 0) : records.length
  }

  async list(appId: string): Promise<GachaRecord[]> {
    return new GachaIndex(await this.load(appId)).records
  }

  async stats(appId: string, game?: GachaGame): Promise<GachaStats> {
    const result = await this.queryLargeIndex(appId, { type: 'stats', game })
    return result ? result as GachaStats : (await this.index(appId)).stats(game)
  }

  async page(
    appId: string,
    group: string,
    showSecond: boolean,
    offset: number,
    limit = 40,
    rank?: number
  ): Promise<GachaRecordPage> {
    const query = { type: 'page' as const, group, showSecond, offset, limit, ...(rank === undefined ? {} : { rank }) }
    const result = await this.queryLargeIndex(appId, query)
    return result ? result as GachaRecordPage : (await this.index(appId)).page(group, showSecond, offset, limit, rank)
  }

  private async queryLargeIndex(appId: string, query: IndexQuery): Promise<GachaStats | GachaRecordPage | null> {
    let records = await this.load(appId)
    while (records.length >= LARGE_HISTORY_SIZE) {
      let revision = this.revisions.get(records)
      if (revision === undefined) {
        revision = ++this.revision
        this.revisions.set(records, revision)
      }
      this.largeIndex ??= import('./gachaIndexClient').then(({ GachaIndexClient }) => new GachaIndexClient())
      const client = await this.largeIndex
      const reply = await client.request({ appId, file: this.file(appId), revision, query })
      const current = await this.load(appId)
      if (current === records) return reply
      records = current
    }
    return null
  }

  async accounts(appId: string, game: GachaGame) {
    const cached = this.accountCache.get(appId)?.get(game)
    if (cached) return structuredClone(cached)
    const records = await this.load(appId)
    const users = drawAccounts(records, game, this.audits.get(appId) ?? {}, this.syncs.get(appId) ?? {})
    const index = this.accountCache.get(appId) ?? new Map()
    index.set(game, users)
    this.accountCache.set(appId, index)
    return structuredClone(users)
  }

  async overview(appId: string, game: GachaGame): Promise<GachaStats> {
    const stats = await this.stats(appId, game)
    const accounts = await this.accounts(appId, game)
    return { ...stats, accounts }
  }

  async exportArchive(appId: string, game?: GachaGame, account?: string): Promise<ReturnType<typeof exportGachaArchive>> {
    const rows = (await this.load(appId)).filter(r => (!game || r.game === game) &&
      (account === undefined || drawOwner(r) === account))
    if (account !== undefined && !rows.length) throw new Error('未找到所选账号的记录')
    return exportGachaArchive(rows, currentAppVersion())
  }

  async importRecords(appId: string, raw: string, game?: GachaGame): Promise<number> {
    return this.add(appId, decodeGachaArchive(raw, appId, game))
  }

  private enqueue<T>(appId: string, action: () => Promise<T>): Promise<T> {
    const chain = this.writes.get(appId) ?? Promise.resolve()
    const task = chain.then(action)
    const next = task.then(() => undefined, () => undefined)
    this.writes.set(appId, next)
    void next.then(() => {
      if (this.writes.get(appId) === next) this.writes.delete(appId)
    })
    return task
  }

  private remember(appId: string, records: GachaRecord[]): void {
    this.cache.delete(appId)
    this.cache.set(appId, records)
    if (this.cache.size <= DATASET_LIMIT) return
    for (const key of this.cache.keys()) {
      if (key === appId || this.writes.has(key) || this.pending.has(key)) continue
      this.cache.delete(key)
      this.indexes.delete(key)
      if (this.cache.size <= DATASET_LIMIT) break
    }
  }

  private async save(appId: string, records: GachaRecord[], sync: MiHoYoSyncCheckpoints, audit: DrawLog,
    endfield = this.endfieldSyncs.get(appId)): Promise<void> {
    const data: StoreShape = { version: CURRENT_VERSION, records, sync, ...(Object.keys(audit).length && { audit }),
      ...(endfield?.size && { endfieldSync: [...endfield.values()] }) }
    await writeFileAtomic(this.file(appId), JSON.stringify(data))
    this.remember(appId, records)
    this.indexes.delete(appId)
    this.accountCache.delete(appId)
    this.syncs.set(appId, sync)
    this.audits.set(appId, audit)
    if (endfield) this.endfieldSyncs.set(appId, endfield)
    this.pending.delete(appId)
  }
}
