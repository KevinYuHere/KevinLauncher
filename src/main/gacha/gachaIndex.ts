import type {
  GachaGame,
  GachaPoolStat,
  GachaRecord,
  GachaRecordPage,
  GachaStats,
  NteGachaStats
} from '@shared/types'
import { gachaTimeWithOffset, gachaWallTime, isGachaInstant } from './gachaTime'
import { poolGroup, poolName, secondRankFor, topRankFor } from './metadata'
import { isNewGachaGame } from './newGames'
import { buildEndfieldStats, emptyEndfieldStats, type EndfieldGroupInput } from './endfieldStats'
import { isNteGiftRecord } from './nteHistory'

const ENDFIELD_SERVER = /^\d{1,10}$/
const ENDFIELD_SERVER_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/
const ENDFIELD_SEQ = /^\d+$/
const ENDFIELD_VERSION_CONTROL = /[\u0000-\u001f\u007f]/
const MAX_ENDFIELD_SERVER = 2_147_483_647
const MAX_ENDFIELD_POOL_VERSION = 2_147_483_647

export function sourceRecordId(record: GachaRecord): string {
  const prefix = `${record.game}:${record.uid}:`
  return record.game !== 'arknights' && record.id.startsWith(prefix) ? record.id.slice(prefix.length) : record.id
}

/**
 * The only Endfield channel names the public import format documents. An
 * unrecognised value stays unrecognised: it is never mapped to a guessed
 * server or channel.
 */
export function endfieldChannelName(value: unknown): 'official' | 'bilibili' | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim().toLowerCase()
  return text === 'official' || text === 'bilibili' ? text : undefined
}

/** Canonical decimal server id, or the documented `bilibili` scope name. */
export function normalizeEndfieldServer(value: unknown): string | undefined {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 1 && value <= MAX_ENDFIELD_SERVER
      ? String(value)
      : undefined
  }
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (!text || text.length > 32) return undefined
  if (ENDFIELD_SERVER.test(text)) {
    const parsed = Number(text)
    return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= MAX_ENDFIELD_SERVER
      ? String(parsed)
      : undefined
  }
  return ENDFIELD_SERVER_NAME.test(text) ? text.toLowerCase() : undefined
}

/**
 * Resolve an Endfield server scope only from supplied facts. The documented
 * channel mapping (official is server `1`, Bilibili keeps `bilibili`) fills a
 * missing server; an explicit conflicting value is left unresolved instead of
 * being forced into one account. No other identity field is inferred.
 */
export function resolveEndfieldServer(channelValue: unknown, serverValue: unknown): string | undefined {
  const channel = endfieldChannelName(channelValue)
  const explicit = normalizeEndfieldServer(serverValue)
  if (channel === 'bilibili') {
    if (explicit === undefined) return 'bilibili'
    return explicit === 'bilibili' ? 'bilibili' : undefined
  }
  if (channel === 'official') {
    if (explicit === undefined) return '1'
    // An official channel cannot silently share the Bilibili scope name.
    return ENDFIELD_SERVER.test(explicit) ? explicit : undefined
  }
  return explicit
}

/** A non-empty, controlled value, or `undefined` for an absent/unsafe one. */
export function normalizeEndfieldPoolVersion(value: unknown): string | undefined {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 && value <= MAX_ENDFIELD_POOL_VERSION
      ? String(value)
      : undefined
  }
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (!text || text.length > 128 || ENDFIELD_VERSION_CONTROL.test(text)) return undefined
  return text
}

function recordExtra(record: GachaRecord): Record<string, unknown> | undefined {
  const extra = record.sourceExtra
  return extra && typeof extra === 'object' ? extra as Record<string, unknown> : undefined
}

function optionalRecordField(record: GachaRecord, key: string): unknown {
  return (record as unknown as Record<string, unknown>)[key]
}

function recordChannel(record: GachaRecord): 'official' | 'bilibili' | undefined {
  const extra = recordExtra(record)
  return endfieldChannelName(
    extra?.channel_name ?? extra?.channelName ?? extra?.channel ??
    optionalRecordField(record, 'channelName') ?? optionalRecordField(record, 'channel_name')
  )
}

/**
 * The account scope used to keep servers and channels apart. A confirmed
 * numeric server wins; only a confirmed official/Bilibili channel may supply
 * the documented server scope. A conflicting channel/server pair is left
 * unresolved instead of being forced into one account.
 */
export function endfieldServerScope(record: GachaRecord): string | undefined {
  if (record.game !== 'endfield') return undefined
  const extra = recordExtra(record)
  return resolveEndfieldServer(
    recordChannel(record),
    extra?.server_id ?? extra?.serverId ??
    optionalRecordField(record, 'serverId') ?? optionalRecordField(record, 'server_id')
  )
}

/** The real pool version of a restructured pool, when the source supplied it. */
export function endfieldPoolVersion(record: GachaRecord): string | undefined {
  if (record.game !== 'endfield') return undefined
  const extra = recordExtra(record)
  return normalizeEndfieldPoolVersion(
    extra?.pool_version ?? extra?.poolVersion ??
    optionalRecordField(record, 'poolVersion') ?? optionalRecordField(record, 'pool_version')
  )
}

/**
 * A cross-source Endfield identity exists only when every component is real:
 * account UID, explicit server/channel scope, character/weapon category, real
 * pool id and the original decimal sequence. Archives that cannot prove one of
 * these (plain Kwer JSON, a missing UID/channel, a synthetic pool id or no
 * sequence) keep their own source id instead. This is what prevents the same
 * UID on two servers from collapsing while still de-duplicating a confirmed
 * file import against the official-page sync.
 */
function endfieldIdentity(record: GachaRecord, server: string): string | undefined {
  if (recordExtra(record)?.identity_uncertain === true) return undefined
  const rawUid = typeof record.uid === 'string' ? record.uid.trim() : ''
  if (!rawUid) return undefined
  // A numeric UID with leading zeroes is the same account. Alphanumeric UIDs
  // are left exactly as supplied.
  const uid = ENDFIELD_SEQ.test(rawUid) ? rawUid.replace(/^0+(?=\d)/, '') : rawUid
  if (record.gachaType !== 'character' && record.gachaType !== 'weapon') return undefined
  const poolId = typeof record.poolId === 'string' ? record.poolId.trim() : ''
  if (!poolId) return undefined
  const seq = typeof record.seq === 'string' ? record.seq.trim() : ''
  if (!seq || !ENDFIELD_SEQ.test(seq)) return undefined
  return JSON.stringify([
    'endfield', uid, server, record.gachaType, poolId, seq.replace(/^0+(?=\d)/, '')
  ])
}

export function recordIdentity(record: GachaRecord): string {
  if (record.game === 'endfield') {
    const scope = endfieldServerScope(record)
    // Preserve the legacy three-part key when the server is genuinely unknown.
    if (scope) return endfieldIdentity(record, scope) ??
      JSON.stringify([record.game, record.uid, scope, sourceRecordId(record)])
  }
  return JSON.stringify([record.game, record.uid, sourceRecordId(record)])
}

/**
 * Pool group used by the index. A restructured pool can reuse its pool id, so
 * a supplied pool version becomes part of the group; no version is invented
 * for records that do not carry one.
 */
function indexedPool(record: GachaRecord): string {
  const pool = poolGroup(record.game, record.gachaType, record.poolId, record.uigfGachaType)
  if (record.game !== 'endfield') return pool
  const version = endfieldPoolVersion(record)
  return version === undefined ? pool : `${pool}\u0000version:${version}`
}

function orderKey(record: GachaRecord): string | undefined {
  if (isNewGachaGame(record.game as string) && record.seq && /^\d+$/.test(record.seq)) {
    return record.seq.replace(/^0+(?=\d)/, '')
  }
  const source = record.game === 'arknights' ? record.seq : sourceRecordId(record)
  return source && /^\d+$/.test(source) ? source.replace(/^0+(?=\d)/, '') : undefined
}

function compareDigits(left: string, right: string): number {
  return left.length - right.length || (left < right ? -1 : left > right ? 1 : 0)
}

function sourceInstant(record: GachaRecord): number | undefined {
  if (isGachaInstant(record.timestampMs)) return record.timestampMs
  if (isNewGachaGame(record.game as string)) {
    // New-game formats either carry a wall clock (public JSON) or an absolute
    // timestamp. A wall clock is only an ordering ordinal here; it is never
    // presented as a host-local instant or used to invent a timezone.
    return gachaWallTime(record.time)
  }
  if (record.game === 'arknights' && record.uid) {
    // Older native records embedded the service's millisecond timestamp in their ID.
    const prefix = `arknights:${record.uid}:`
    const suffix = `:${record.seq}:${record.itemId}`
    if (record.seq && record.id.startsWith(prefix) && record.id.endsWith(suffix)) {
      const source = record.id.slice(prefix.length, -suffix.length)
      const millis = Number(source)
      if (/^\d+$/.test(source) && millis > 0 && isGachaInstant(millis)) return millis
    }
  }
  return gachaTimeWithOffset(record.time, record.timezone)
}

interface KeyedRecord {
  record: GachaRecord
  order?: string
  /** An absolute instant, or a wall-clock ordinal when `absolute` is false. */
  time?: number
  absolute: boolean
  identifier: string
}

/** How a group's records can be put in source order using only data it carries. */
type OrderBasis = 'source' | 'absolute' | 'sameSecond' | 'partial'

interface GroupBuild {
  pool: string
  list: KeyedRecord[]
  allOrder: boolean
  allAbsolute: boolean
  allNonAbsolute: boolean
  sameWall: boolean
  firstWall?: number
}

interface PoolIndex {
  top: GachaRecord[]
  topAndSecond: GachaRecord[]
}

function compareTime(left: KeyedRecord, right: KeyedRecord): number {
  // Display unplaced wall-clock records separately from records on the UTC timeline.
  if (left.absolute !== right.absolute) return left.absolute ? 1 : -1
  if (left.time !== undefined && right.time !== undefined) return left.time - right.time
  if (left.time !== right.time) return left.time === undefined ? -1 : 1
  return left.record.time < right.record.time ? -1 : left.record.time > right.record.time ? 1 : 0
}

function compareOrder(left: KeyedRecord, right: KeyedRecord): number {
  if (left.order !== undefined && right.order !== undefined) {
    const order = compareDigits(left.order, right.order)
    if (order) return order
  }
  if (left.order !== right.order) return left.order === undefined ? -1 : 1
  return left.identifier < right.identifier ? -1 : left.identifier > right.identifier ? 1 : 0
}

function compare(left: KeyedRecord, right: KeyedRecord): number {
  const time = compareTime(left, right)
  if (time) return time
  return compareOrder(left, right)
}

function orderBasis(game: GachaGame, group: GroupBuild): OrderBasis {
  // The service record ID is monotonic for one account and pool. Unlike the
  // displayed wall clock it does not depend on a known timezone.
  if (game !== 'arknights' && group.allOrder) return 'source'
  if (group.allAbsolute) return 'absolute'
  if (group.allNonAbsolute && group.allOrder && group.sameWall) return 'sameSecond'
  return 'partial'
}

function comparatorFor(basis: OrderBasis): (left: KeyedRecord, right: KeyedRecord) => number {
  if (basis === 'source' || basis === 'sameSecond') return compareOrder
  return compare
}

/**
 * True when the adjacent records have provable order. A source sequence is the
 * strongest evidence for the three miHoYo games; without it only absolute
 * instants, or one wall-clock second plus distinct source positions, suffice.
 */
function linked(left: KeyedRecord, right: KeyedRecord, basis: OrderBasis): boolean {
  if (basis === 'source' || basis === 'sameSecond') {
    return left.order !== undefined && right.order !== undefined &&
      compareDigits(left.order, right.order) !== 0
  }
  if (left.absolute !== right.absolute) return false
  if (left.time === undefined || right.time === undefined) return false
  if (left.time !== right.time) return left.absolute
  return left.order !== undefined && right.order !== undefined &&
    compareDigits(left.order, right.order) !== 0
}

/** Build the sorted projection and rarity summaries once per committed data revision. */
export class GachaIndex {
  readonly records: GachaRecord[]
  private readonly defaultGame: GachaGame
  private readonly pools = new Map<string, PoolIndex>()
  private readonly statsByGame = new Map<GachaGame, GachaStats>()

  constructor(records: readonly GachaRecord[], includeAllRecords = true) {
    this.defaultGame = records[0]?.game ?? 'genshin'
    const grouped = new Map<string, GroupBuild>()
    for (const record of records) {
      const pool = indexedPool(record)
      // Endfield's UID is not globally unique across servers/channels. A known
      // scope is part of the group; an archive that cannot prove its scope
      // keeps the compatible [game, uid, pool] group instead of guessing one.
      const scope = endfieldServerScope(record)
      const group = scope
        ? JSON.stringify([record.game, record.uid, scope, pool])
        : JSON.stringify([record.game, record.uid, pool])
      const current = grouped.get(group) ?? {
        pool, list: [], allOrder: true, allAbsolute: true, allNonAbsolute: true, sameWall: true
      }
      const when = sourceInstant(record)
      const wall = when === undefined ? gachaWallTime(record.time) : undefined
      const order = orderKey(record)
      current.list.push({
        record, order, identifier: recordIdentity(record),
        time: when ?? wall, absolute: when !== undefined
      })
      if (order === undefined) current.allOrder = false
      if (when === undefined) {
        current.allAbsolute = false
        if (wall === undefined) current.sameWall = false
        else if (current.firstWall === undefined) current.firstWall = wall
        else if (current.firstWall !== wall) current.sameWall = false
      } else {
        current.allNonAbsolute = false
      }
      grouped.set(group, current)
    }

    const endfieldGroups: EndfieldGroupInput[] = []
    for (const [group, built] of grouped) {
      const first = built.list[0]?.record
      if (first?.game !== 'endfield') continue
      built.list.sort(comparatorFor(orderBasis('endfield', built)))
      endfieldGroups.push({
        group,
        accountScope: endfieldServerScope(first),
        records: built.list.map(({ record }) => record)
      })
    }
    const endfield = buildEndfieldStats(endfieldGroups)

    const all: KeyedRecord[] = []
    for (const [group, built] of grouped) {
      const { pool, list } = built
      const basis = orderBasis(list[0].record.game, built)
      list.sort(comparatorFor(basis))
      const { game, uid } = list[0].record
      if (game === 'endfield') {
        const computed = endfield.get(group)
        if (!computed) continue
        const stats = this.statsByGame.get(game) ?? emptyEndfieldStats()
        this.statsByGame.set(game, stats)
        stats.total += computed.stat.count
        for (const [rank, count] of Object.entries(computed.stat.rankCounts ?? {})) {
          stats.rankCounts[rank] = (stats.rankCounts[rank] ?? 0) + count
        }
        for (const record of computed.records) {
          if (stats.lastUpdated === null || record.time > stats.lastUpdated) {
            stats.lastUpdated = record.time
          }
        }
        const server = endfieldServerScope(list[0].record)
        stats.pools.push(server ? { ...computed.stat, server } : computed.stat)
        this.pools.set(group, { top: computed.top, topAndSecond: computed.topAndSecond })
        if (includeAllRecords) {
          for (const record of computed.records) {
            const when = sourceInstant(record)
            const wall = when === undefined ? gachaWallTime(record.time) : undefined
            all.push({
              record,
              order: orderKey(record),
              identifier: recordIdentity(record),
              time: when ?? wall,
              absolute: when !== undefined
            })
          }
        }
        continue
      }
      const stats = this.statsByGame.get(game) ?? emptyStats(game)
      this.statsByGame.set(game, stats)
      const { topRank, secondRank } = stats
      const fullHistory = isNewGachaGame(game as string)
      const pityFloor = game === 'arknights' ? 0 : 1
      if (game === 'nte' && stats.nte === undefined) stats.nte = emptyNteStats()

      // Partial groups have no trusted order, so none of them may anchor a
      // pull count. For comparable bases walk back over the newest suffix; a
      // pair without provable order cannot anchor, so the suffix starts after
      // both of its records.
      let windowStart = list.length
      if (basis !== 'partial') {
        windowStart = list.length - 1
        for (let index = list.length - 1; index > 0; index--) {
          if (!linked(list[index - 1], list[index], basis)) {
            windowStart = index + 1
            break
          }
          windowStart = index - 1
        }
      }
      const fromStart = basis !== 'partial' && windowStart === 0
      const hasSecond = secondRank !== null
      const topResetsSecond = game === 'zzz' || game === 'arknights'

      const stat: GachaPoolStat = {
        group, game, uid, poolType: list[0]?.record.gachaType, pityKnown: false,
        topPityKnown: false, secondPityKnown: false,
        bannerName: pool, count: game === 'nte' ? 0 : list.length, topRank, secondRank,
        topPity: 0, secondPity: hasSecond ? 0 : null,
        lastTopName: null, lastTopTime: null, lastSecondName: null, lastSecondTime: null,
        rankCounts: {},
        // NTE has no exported or official counter; keep every pity field unknown
        // even when rows are present and ordered.
        ...(game === 'nte' ? { topPityBasis: 'unknown' as const } : {})
      }
      const top: GachaRecord[] = []
      const topAndSecond: GachaRecord[] = []
      let latestBanner: string | undefined
      let topPity = 0
      let secondPity = 0
      let lastTopPosition: number | undefined
      let lastSecondPosition: number | undefined
      let unknownSinceTop = 0
      let unknownSinceSecond = 0
      list.forEach((keyed, index) => {
        const { record } = keyed
        latestBanner = record.bannerName || latestBanner
        if (game === 'nte') {
          // New NTE imports do not store the explicit set-point gift row. An
          // older native backup can still contain one; keep it in storage and
          // the exported archive, but do not count or list it as a roll.
          if (isNteGiftRecord(record)) {
            stats.nte!.giftRows++
            if (includeAllRecords) all.push({ ...keyed, record: { ...record, group } })
            return
          }
          if (record.gachaType !== 'monopoly' && record.gachaType !== 'fork') {
            stats.nte!.unclassifiedRows++
            if (includeAllRecords) all.push({ ...keyed, record: { ...record, group } })
            return
          }
          stat.count++
          if (record.gachaType === 'monopoly') stats.nte!.rolls++
          else {
            stats.nte!.forkItemRows++
            stats.nte!.forkItemQuantity += nteForkQuantity(record)
          }
        }
        stats.rankCounts[String(record.rankType)] = (stats.rankCounts[String(record.rankType)] ?? 0) + 1
        stat.rankCounts![String(record.rankType)] = (stat.rankCounts![String(record.rankType)] ?? 0) + 1
        if (stats.lastUpdated === null || record.time > stats.lastUpdated) stats.lastUpdated = record.time
        // New games have no documented pity/pool-sharing contract. Report all
        // supplied rows in the history list and leave every pity field unknown
        // rather than deriving a counter from an assumed rule.
        const reference = fullHistory || record.rankType >= (secondRank ?? topRank)
        if (record.rankType >= topRank) {
          stat.lastTopName = record.itemName
          stat.lastTopTime = record.time
        }
        if (record.rankType === secondRank) {
          stat.lastSecondName = record.itemName
          stat.lastSecondTime = record.time
        }
        let pityAtPull: number | undefined
        if (!fullHistory && index >= windowStart) {
          const position = index - windowStart + 1
          if (record.rankType < pityFloor || !Number.isSafeInteger(record.rankType)) {
            // Unknown rarity may have been either display tier. It only matters
            // after a known win; a later known win starts a fresh window.
            unknownSinceTop++
            unknownSinceSecond++
            topPity++
            if (hasSecond) secondPity++
          } else {
            if (record.rankType >= topRank) {
              if (unknownSinceTop === 0) {
                if (lastTopPosition !== undefined) {
                  pityAtPull = position - lastTopPosition
                  // A well-ordered first page is not proof that it starts with pull one.
                  if (uid) {
                    const sample = stat.topIntervals ??= { count: 0, total: 0, buckets: Array<number>(10).fill(0) }
                    sample.count++
                    sample.total += pityAtPull
                    sample.buckets[Math.min(9, Math.floor((pityAtPull - 1) / 10))]++
                  }
                } else if (fromStart) pityAtPull = position
              }
              topPity = 0
              lastTopPosition = position
              unknownSinceTop = 0
            } else {
              topPity++
            }
            if (hasSecond) {
              if (record.rankType === secondRank) {
                if (unknownSinceSecond === 0) {
                  if (lastSecondPosition !== undefined) pityAtPull = position - lastSecondPosition
                  else if (fromStart) pityAtPull = position
                }
                secondPity = 0
                lastSecondPosition = position
                unknownSinceSecond = 0
              } else {
                secondPity++
              }
            }
          }
        }
        if (includeAllRecords || reference) {
          const row = { ...record, group, pityAtPull: !fullHistory && uid ? pityAtPull : undefined }
          if (includeAllRecords) all.push({ ...keyed, record: row })
          if (fullHistory || record.rankType >= topRank) top.push(row)
          if (reference) topAndSecond.push(row)
        }
      })
      stat.bannerName = poolName(game, pool, latestBanner)
      stat.topPityKnown = !fullHistory && Boolean(uid) && unknownSinceTop === 0 &&
        (lastTopPosition !== undefined || fromStart)
      // Keep the row's historical interval since the exact same tier. The live
      // lower-tier timer in these games restarts on either of the two tiers.
      stat.secondPityKnown = !fullHistory && Boolean(uid) && hasSecond && (
        (unknownSinceSecond === 0 && (lastSecondPosition !== undefined || fromStart)) ||
        (topResetsSecond && stat.topPityKnown))
      stat.pityKnown = stat.topPityKnown && (!hasSecond || stat.secondPityKnown)
      stat.topPity = fullHistory ? 0 : topPity
      stat.secondPity = hasSecond ? (topResetsSecond ? Math.min(topPity, secondPity) : secondPity) : null
      stats.total += game === 'nte' ? stat.count : list.length
      // A pool containing only excluded legacy rows is not an effective pool.
      // Its rows remain in storage/export and are disclosed in `stats.nte`.
      if (game === 'nte' && stat.count === 0) continue
      stats.pools.push(stat)
      this.pools.set(group, { top: top.reverse(), topAndSecond: topAndSecond.reverse() })
    }
    for (const stats of this.statsByGame.values()) stats.pools.sort((left, right) => right.count - left.count)
    this.records = all.sort((left, right) => compare(right, left)).map(({ record }) => record)
  }

  stats(game: GachaGame = this.defaultGame): GachaStats {
    return this.statsByGame.get(game) ?? emptyStats(game)
  }

  page(
    group: string,
    showSecond: boolean,
    offset: number,
    limit: number,
    rank?: number
  ): GachaRecordPage {
    const parsedLimit = Number.isSafeInteger(limit) ? Math.max(1, Math.min(limit, 100)) : 40
    const parsedOffset = Number.isSafeInteger(offset) ? Math.max(0, offset) : 0
    const pool = this.pools.get(group)
    const all = (showSecond ? pool?.topAndSecond : pool?.top) ?? []
    const records = rank === undefined
      ? all
      : all.filter((record) => record.rankType === rank)
    return {
      records: records.slice(parsedOffset, parsedOffset + parsedLimit),
      offset: parsedOffset, limit: parsedLimit, matched: records.length
    }
  }
}

function emptyNteStats(): NteGachaStats {
  return { rolls: 0, forkItemRows: 0, forkItemQuantity: 0, giftRows: 0, unclassifiedRows: 0 }
}

/** A fork source row represents one item line; a supplied count is its quantity. */
function nteForkQuantity(record: GachaRecord): number {
  return typeof record.count === 'number' && Number.isSafeInteger(record.count) && record.count >= 1
    ? record.count
    : 1
}

function emptyStats(game: GachaGame): GachaStats {
  const stats: GachaStats = {
    total: 0,
    pools: [],
    rankCounts: {},
    topRank: topRankFor(game),
    secondRank: secondRankFor(game),
    lastUpdated: null
  }
  if (game === 'nte') stats.nte = emptyNteStats()
  return stats
}
