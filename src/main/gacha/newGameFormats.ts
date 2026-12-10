import { createHash } from 'node:crypto'
import type { GachaRecord } from '@shared/types'
import { isObject } from '../services/configValidation'
import {
  endfieldChannelName,
  normalizeEndfieldPoolVersion,
  normalizeEndfieldServer,
  resolveEndfieldServer
} from './gachaIndex'
import { gachaWallTime, isGachaInstant } from './gachaTime'
import { asGachaGame, isNewGachaGame, NEW_GAMES, type NewGachaGame } from './newGames'
import { nteGiftEvidence, type NteGiftEvidence } from './nteHistory'

/**
 * Format references (read-only, MIT; implementation below is independent):
 * - MoguJunn/endfield-gacha@7db33656dda767c71e05dc7361f567f864a656c5
 *   docs/RESCUE_FILE_IMPORT.md, docs/FILE_IMPORT_RELIABILITY.md and
 *   src/utils/dataFormatRegistry.js (endgacha.kwer.top / EndfieldGachaHelper
 *   field names and the source star - 1 encoding).
 * - Anong0u0/NTE_Gacha_Exporter@992c356fae9743a0dba504ec9f468a622e4f81e6
 *   README.md (public JSON sample) and crates/nte-capture/src/document.rs
 *   (nte-gacha-export 2.1 `info` + `nte.list` layout and optional fields).
 *   The fixed writer uses the snake_case field `roll_label_id`; the README's
 *   `roll_label` is an older alias. A `BPUI_LotteryResult_jidianzengli` label
 *   (or the documented zero `roll_points` sentinel) is the extra set-point
 *   gift, never a die roll. Rarity 5 is only an item rarity and can include
 *   vehicle/glider paints or outfits, so it is never treated as an S character.
 *
 * No source code, fixtures or assets from either project is copied. These are
 * file-format notes only; all parsing and validation is implemented here.
 */

const MANUAL_FORMAT = 'kevinlauncher-gacha-manual'
const MANUAL_VERSION = 1
const MAX_RECORDS = 500_000
const MAX_TEXT = 256
const MAX_ID = 512
const MAX_UID = 128
const MAX_COUNT = 9999
const WALL_PATTERN = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.\d{1,9})?$/
const NUMERIC = /^\d+$/
const ENDFIELD_CATEGORIES = new Set(['character', 'weapon'])
const ENDFIELD_SOURCE_KWER = 'endgacha_kwer_top'
const ENDFIELD_SOURCE_HELPER = 'endfield_gacha_helper'
const NTE_RECORD_TYPES = new Set(['monopoly', 'fork'])

function invalid(message: string): never {
  throw new Error(`抽卡文件格式无效：${message}`)
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function text(value: unknown, max = MAX_TEXT): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(trimmed)) {
    return undefined
  }
  return trimmed
}

function optionalText(value: unknown, max = MAX_TEXT): string | undefined {
  return value === undefined || value === null || value === '' ? undefined : text(value, max)
}

function integer(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value
  if (typeof value === 'string' && NUMERIC.test(value.trim())) {
    const parsed = Number(value)
    return Number.isSafeInteger(parsed) ? parsed : undefined
  }
  return undefined
}

function decimalText(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value)
  if (typeof value === 'string' && NUMERIC.test(value.trim())) {
    return value.trim().replace(/^0+(?=\d)/, '')
  }
  return undefined
}

function formatLocal(instant: number): string {
  const date = new Date(instant)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

interface SourceTime {
  wall: string
  instant?: number
}

/** A wall-clock without a zone, or an absolute instant rendered in local time. */
function sourceTime(value: unknown): SourceTime | undefined {
  if (typeof value === 'number') {
    if (!isGachaInstant(value)) return undefined
    return { wall: formatLocal(value), instant: value }
  }
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  const wall = WALL_PATTERN.exec(trimmed)
  if (wall) {
    const canonical = `${wall[1]} ${wall[2]}`
    return gachaWallTime(canonical) === undefined ? undefined : { wall: canonical }
  }
  if (NUMERIC.test(trimmed)) {
    const numeric = Number(trimmed)
    if (!Number.isSafeInteger(numeric)) return undefined
    const instant = trimmed.length <= 10 ? numeric * 1000 : numeric
    return isGachaInstant(instant) ? { wall: formatLocal(instant), instant } : undefined
  }
  const instant = Date.parse(trimmed)
  return isGachaInstant(instant) ? { wall: formatLocal(instant), instant } : undefined
}

function requireTime(value: unknown, label: string): SourceTime {
  return sourceTime(value) ?? invalid(`${label}缺少有效的时间`)
}

function requirePool(value: unknown, label: string): string {
  return optionalText(value) ?? invalid(`${label}缺少卡池名称`)
}

function claimCapacity(records: readonly unknown[], additions: number): void {
  if (records.length + additions > MAX_RECORDS) throw new Error(`抽卡文件超过 ${MAX_RECORDS} 条记录上限`)
}

function uidText(value: unknown): string | undefined {
  const uid = decimalText(value) ?? optionalText(value, MAX_UID)
  return uid && uid.length <= MAX_UID ? uid : undefined
}

function makeId(game: NewGachaGame, uid: string, suffix: string): string {
  const id = `${game}:${uid}:${suffix}`
  if (id.length > MAX_ID) invalid('记录 ID 过长')
  return id
}

function endfieldCategory(poolId: string | undefined, poolName: string): 'character' | 'weapon' {
  const id = (poolId ?? '').toLowerCase()
  if (id.startsWith('weaponbox') || id.startsWith('weponbox') || id.includes('weapon')) return 'weapon'
  if (poolName.includes('申领')) return 'weapon'
  return 'character'
}

function endfieldPoolId(explicit: string | undefined, poolName: string): string {
  return explicit && explicit.length <= 200 ? explicit : `endgacha:${digest(poolName).slice(0, 20)}`
}

function kwerRank(value: unknown): number {
  const rank = integer(value)
  if (rank === undefined) return 0
  if (rank < 0 || rank > 6) invalid('稀有度超出终末地记录范围')
  // endgacha.kwer.top stores Endfield rarity as star - 1 for 3/4/5 star rows;
  // 6 is already a star and 1/2 are preserved as supplied.
  return rank >= 3 && rank <= 5 ? rank + 1 : rank
}

function rankInRange(value: unknown, max: number, label: string): number {
  if (value === undefined || value === null || value === '') return 0
  const rank = integer(value)
  if (rank === undefined || rank < 0 || rank > max) invalid(`${label}稀有度超出范围`)
  return rank
}

interface KwerEntry {
  name: string
  rank: number
  itemId?: string
  count?: number
  sourceExtra?: Record<string, string | number | boolean>
}

type SourceExtra = Record<string, string | number | boolean>

/**
 * Account facts a file actually supplies. `channelName` is only one of the two
 * documented values; a missing server is mapped from that channel and never
 * guessed from a UID, a pool name or another account in the same file.
 */
interface EndfieldArchiveAccount {
  uid: string
  channelName?: 'official' | 'bilibili'
  serverId?: string
}

function extraValue(value: unknown): string | number | boolean | undefined {
  if (typeof value === 'string') return value.length <= 512 ? value : undefined
  if (typeof value === 'number' && Number.isFinite(value)) return value
  return typeof value === 'boolean' ? value : undefined
}

function addExtra(target: SourceExtra, key: string, value: unknown): void {
  const primitive = extraValue(value)
  if (primitive !== undefined) target[key] = primitive
}

function finishExtra(target: SourceExtra): SourceExtra | undefined {
  return Object.keys(target).length ? target : undefined
}

function endfieldAccount(
  uid: string,
  channelValue: unknown,
  serverValue: unknown
): EndfieldArchiveAccount {
  const channelName = endfieldChannelName(channelValue)
  const serverId = resolveEndfieldServer(channelName, serverValue)
  return {
    uid,
    ...(channelName ? { channelName } : {}),
    ...(serverId ? { serverId } : {})
  }
}

interface EndfieldRecordExtraOptions {
  source: string
  account: EndfieldArchiveAccount
  explicitPool: boolean
  seq?: string
  poolType?: string
  poolVersion?: string
  entryExtra?: SourceExtra
  /** The row is inside a multi-account file without stating its own UID. */
  forceUncertain?: boolean
}

/**
 * Source metadata shared by every imported Endfield row. `identity_uncertain`
 * is set when this row cannot prove the account + real pool + real sequence
 * needed for a cross-source identity; old archives simply omit the marker.
 */
function endfieldRecordExtra(options: EndfieldRecordExtraOptions): SourceExtra {
  const extra: SourceExtra = { source: options.source }
  if (options.account.channelName) extra.channel_name = options.account.channelName
  if (options.account.serverId) extra.server_id = options.account.serverId
  if (options.poolType) extra.pool_type = options.poolType
  if (options.poolVersion) extra.pool_version = options.poolVersion
  if (options.entryExtra) Object.assign(extra, options.entryExtra)
  if (options.forceUncertain || !options.account.uid || !options.account.serverId ||
      !options.explicitPool || !options.seq || !/^\d+$/.test(options.seq)) {
    extra.identity_uncertain = true
  }
  return extra
}

/** Pool type is only taken when the file states it; no category is invented. */
function endfieldPoolType(value: unknown): string | undefined {
  return optionalText(value, 64)
}

function kwerCategory(
  batch: Record<string, unknown>,
  poolId: string | undefined,
  poolName: string
): 'character' | 'weapon' {
  const category = optionalText(batch.category, 32)?.toLowerCase()
  if (category === 'character' || category === 'weapon') return category
  const poolType = endfieldPoolType(batch.poolType ?? batch.pool_type)?.toLowerCase()
  if (poolType === 'character' || poolType === 'weapon') return poolType
  if (poolType && (poolType.includes('weapon') || poolType.includes('wepon'))) return 'weapon'
  if (poolType && poolType.includes('character')) return 'character'
  return endfieldCategory(poolId, poolName)
}

function kwerEntry(value: unknown, label: string): KwerEntry {
  if (Array.isArray(value)) {
    const name = text(value[0])
    if (!name) invalid(`${label}物品名称无效`)
    const extra: SourceExtra = {}
    addExtra(extra, 'is_new', value[2])
    addExtra(extra, 'is_free', value[3])
    if (value[3] !== undefined && value[3] !== null) extra.free_status_known = true
    return {
      name,
      rank: kwerRank(value[1]),
      sourceExtra: finishExtra(extra)
    }
  }
  if (!isObject(value)) invalid(`${label}记录结构无效`)
  const name = text(value.name ?? value.n ?? value.itemName ?? value.item_name)
  if (!name) invalid(`${label}物品名称无效`)
  const extra: SourceExtra = {}
  addExtra(extra, 'is_new', value.isNew ?? value.is_new ?? value.new)
  addExtra(extra, 'is_free', value.isFree ?? value.is_free ?? value.free)
  if ((value.isFree ?? value.is_free ?? value.free) !== undefined &&
      (value.isFree ?? value.is_free ?? value.free) !== null) extra.free_status_known = true
  addExtra(extra, 'pool_version', normalizeEndfieldPoolVersion(value.poolVersion ?? value.pool_version))
  return {
    name,
    rank: kwerRank(value.rarity ?? value.r),
    itemId: optionalText(value.itemId ?? value.item_id ?? value.id, MAX_ID),
    count: value.count === undefined ? undefined : rankCount(value.count, label),
    sourceExtra: finishExtra(extra)
  }
}

function rankCount(value: unknown, label: string): number | undefined {
  const count = integer(value)
  if (count === undefined || count < 1 || count > MAX_COUNT) invalid(`${label}数量无效`)
  return count
}

function looksLikeKwerBatch(value: unknown): boolean {
  return isObject(value) &&
    Boolean(optionalText(value.p ?? value.poolName ?? value.pool_name)) &&
    Array.isArray(value.c) && value.c.length > 0
}

function looksLikeKwerMap(value: unknown): boolean {
  if (!isObject(value)) return false
  const entries = Object.entries(value)
  return entries.length > 0 && entries.every(([key, batch]) => sourceTime(key) !== undefined && looksLikeKwerBatch(batch))
}

function isKwerVerified(document: Record<string, unknown>): boolean {
  const info = isObject(document.info) ? document.info : undefined
  return Boolean(
    info &&
    typeof info.export_app === 'string' && info.export_app.toLowerCase() === 'endgacha' &&
    typeof info.export_type === 'string' && info.export_type.toLowerCase() === 'gacha' &&
    optionalText(info.verify) &&
    looksLikeKwerMap(document.data)
  )
}

function isKwerPlain(document: Record<string, unknown>): boolean {
  if (Object.hasOwn(document, 'info') || Object.hasOwn(document, 'records') || Object.hasOwn(document, 'list')) {
    return false
  }
  return looksLikeKwerMap(document)
}

function isKwerWrapper(document: Record<string, unknown>): boolean {
  return document.formatId === 'endgacha_kwer_top_plain_txt' && looksLikeKwerMap(document.data)
}

function looksLikeHelperRecord(value: unknown): boolean {
  return isObject(value) &&
    (value.gachaTs !== undefined || value.pulledAt !== undefined || value.timestamp !== undefined) &&
    (value.poolId !== undefined || value.pool_id !== undefined || value.pool !== undefined || value.poolName !== undefined) &&
    (value.itemName !== undefined || value.charName !== undefined || value.weaponName !== undefined ||
      value.itemId !== undefined || value.charId !== undefined || value.weaponId !== undefined)
}

function looksLikeHelper(document: Record<string, unknown>): boolean {
  for (const key of ['records', 'gachaRecords', 'weaponRecords'] as const) {
    const list = document[key]
    if (Array.isArray(list) && list.some(looksLikeHelperRecord)) return true
  }
  return false
}

function helperAccountInfo(raw: Record<string, unknown>): EndfieldArchiveAccount | undefined {
  const role = isObject(raw.roleId) ? raw.roleId : undefined
  const uid = (role ? uidText(role.roleId ?? role.id) : undefined) ??
    uidText(raw.gameUid ?? raw.game_uid ?? raw.roleId ?? raw.uid) ?? ''
  const channel = endfieldChannelName(
    raw.channelName ?? raw.channel_name ?? raw.channel ??
    role?.channelName ?? role?.channel_name
  )
  const server = normalizeEndfieldServer(
    raw.serverId ?? raw.server_id ?? role?.serverId ?? role?.server_id
  )
  if (!uid && !channel && !server) return undefined
  return endfieldAccount(uid, channel, server)
}

function helperAccounts(document: Record<string, unknown>): EndfieldArchiveAccount[] {
  const accounts = Array.isArray(document.accounts) ? document.accounts : []
  return accounts.filter(isObject).map(helperAccountInfo).filter(
    (account): account is EndfieldArchiveAccount => account !== undefined
  )
}

function helperAccountUid(document: Record<string, unknown>): string {
  return helperAccounts(document).find((account) => account.uid)?.uid ?? ''
}

/** Use an account's server only when the row's UID can be tied to it. */
function helperAccountFor(
  accounts: readonly EndfieldArchiveAccount[],
  uid: string
): EndfieldArchiveAccount | undefined {
  // A server may only be attached to the account whose UID it belongs to.
  // An unnamed single account is usable only for a row with no UID.
  if (uid) return accounts.find((account) => account.uid === uid)
  return accounts.length === 1 ? accounts[0] : undefined
}

function helperPool(
  value: unknown,
  poolName: string | undefined
): { poolId: string; explicit: boolean } {
  const explicit = optionalText(value, 200)
  if (explicit) return { poolId: explicit, explicit: true }
  if (!poolName) invalid('卡池缺少 ID 或名称')
  return { poolId: `endfield-helper:${digest(poolName).slice(0, 20)}`, explicit: false }
}

function helperCategory(value: unknown, fallback: 'character' | 'weapon'): 'character' | 'weapon' {
  if (value === undefined || value === null || value === '') return fallback
  const category = String(value).trim().toLowerCase()
  if (!ENDFIELD_CATEGORIES.has(category)) invalid('终末地卡池类型无效')
  return category as 'character' | 'weapon'
}

function kwerAccount(document: Record<string, unknown>): EndfieldArchiveAccount {
  const info = isObject(document.info) ? document.info : {}
  const uid = uidText(info.uid ?? info.gameUid ?? info.game_uid) ?? ''
  return endfieldAccount(
    uid,
    info.channelName ?? info.channel_name ?? info.channel,
    info.serverId ?? info.server_id
  )
}

function decodeKwer(document: Record<string, unknown>, appId: string, expected: NewGachaGame): GachaRecord[] {
  const account = kwerAccount(document)
  const uid = account.uid
  const data = isKwerWrapper(document) || isKwerVerified(document)
    ? (document.data as Record<string, unknown>)
    : document
  const batches = Object.entries(data)
    .map(([rawKey, batch]) => ({ rawKey, batch, time: sourceTime(rawKey) }))
    .filter((entry): entry is { rawKey: string; batch: Record<string, unknown>; time: SourceTime } =>
      entry.time !== undefined && isObject(entry.batch) && looksLikeKwerBatch(entry.batch))
    .sort((left, right) => (left.time.instant ?? 0) - (right.time.instant ?? 0) || left.rawKey.localeCompare(right.rawKey))
  if (!batches.length) invalid('没有可读取的寻访批次')

  const records: GachaRecord[] = []
  for (const { rawKey, batch, time } of batches) {
    const poolName = requirePool(batch.p ?? batch.poolName ?? batch.pool_name, `批次 ${rawKey} `)
    const items = batch.c
    if (!Array.isArray(items) || !items.length) invalid(`批次 ${rawKey} 没有物品`)
    claimCapacity(records, items.length)
    const explicitPool = optionalText(batch.pi ?? batch.poolId ?? batch.pool_id, 200)
    const poolId = endfieldPoolId(explicitPool, poolName)
    const category = kwerCategory(batch, explicitPool, poolName)
    const poolType = endfieldPoolType(batch.poolType ?? batch.pool_type)
    const poolVersion = normalizeEndfieldPoolVersion(batch.poolVersion ?? batch.pool_version)
    const batchSeq = integer(batch.seq ?? batch.seqId ?? batch.seq_id)
    const seqStart = batchSeq !== undefined && batchSeq > 0 && batchSeq <= Number.MAX_SAFE_INTEGER &&
      batchSeq >= items.length ? batchSeq - items.length + 1 : undefined
    const keyHash = digest(rawKey).slice(0, 20)
    const poolHash = digest(poolId).slice(0, 16)
    items.forEach((rawEntry, index) => {
      const entry = kwerEntry(rawEntry, `批次 ${rawKey} 第 ${index + 1} 条`)
      const seq = seqStart !== undefined ? String(seqStart + index) : undefined
      records.push({
        id: makeId(expected, uid, `${category}:${poolHash}:${keyHash}:${index}`),
        appId,
        game: asGachaGame(expected),
        uid,
        gachaType: category,
        poolId,
        bannerName: poolName,
        itemId: entry.itemId ?? '',
        itemName: entry.name,
        rankType: entry.rank,
        time: time.wall,
        timestampMs: time.instant,
        gachaId: explicitPool,
        seq,
        count: entry.count,
        sourceExtra: endfieldRecordExtra({
          source: ENDFIELD_SOURCE_KWER,
          account,
          explicitPool: Boolean(explicitPool),
          ...(seq !== undefined ? { seq } : {}),
          ...(poolType ? { poolType } : {}),
          ...(poolVersion ? { poolVersion } : {}),
          ...(entry.sourceExtra ? { entryExtra: entry.sourceExtra } : {})
        })
      })
    })
  }
  return records
}

function decodeHelper(document: Record<string, unknown>, appId: string, expected: NewGachaGame): GachaRecord[] {
  const accounts = helperAccounts(document)
  const uid = helperAccountUid(document)
  const occurrences = new Map<string, number>()
  const records: GachaRecord[] = []
  const collect = (list: unknown, fallback: 'character' | 'weapon'): void => {
    if (!Array.isArray(list)) return
    claimCapacity(records, list.length)
    list.forEach((raw, index) => {
      if (!isObject(raw) || !looksLikeHelperRecord(raw)) invalid(`第 ${index + 1} 条终末地小助手记录结构无效`)
      const time = requireTime(raw.gachaTs ?? raw.pulledAt ?? raw.timestamp ?? raw.time, `第 ${index + 1} 条记录`)
      const poolName = optionalText(raw.poolName ?? raw.pool_name ?? raw.pool, 200)
      const pool = helperPool(raw.poolId ?? raw.pool_id, poolName)
      const category = helperCategory(raw.category, fallback)
      const poolType = endfieldPoolType(raw.poolType ?? raw.pool_type)
      const poolVersion = normalizeEndfieldPoolVersion(raw.poolVersion ?? raw.pool_version)
      const itemName = optionalText(raw.itemName ?? raw.charName ?? raw.characterName ?? raw.weaponName) ?? ''
      const itemId = optionalText(raw.itemId ?? raw.charId ?? raw.characterId ?? raw.weaponId, MAX_ID) ?? ''
      if (!itemName && !itemId) invalid(`第 ${index + 1} 条记录缺少物品名称`)
      const ownUid = uidText(raw.gameUid ?? raw.game_uid ?? raw.uid)
      const recordUid = ownUid ?? uid
      const account = helperAccountFor(accounts, recordUid)
      const ambiguousAccount = !ownUid && accounts.length > 1
      const ownChannel = endfieldChannelName(raw.channelName ?? raw.channel_name ?? raw.channel)
      const ownServer = normalizeEndfieldServer(raw.serverId ?? raw.server_id)
      const channel = ownChannel ?? (ambiguousAccount ? undefined : account?.channelName)
      const server = resolveEndfieldServer(
        channel,
        ownServer ?? (ambiguousAccount ? undefined : account?.serverId)
      )
      const rank = rankInRange(raw.rarity, 6, '终末地')
      const seq = decimalText(raw.seqId ?? raw.seq_id)
      const count = raw.count === undefined ? undefined : rankCount(raw.count, `第 ${index + 1} 条记录`)
      const extra: SourceExtra = {}
      addExtra(extra, 'is_new', raw.isNew ?? raw.is_new)
      const free = raw.isFree ?? raw.is_free
      addExtra(extra, 'is_free', free)
      if (free !== undefined && free !== null) extra.free_status_known = true
      const sourceExtra = endfieldRecordExtra({
        source: ENDFIELD_SOURCE_HELPER,
        account: {
          uid: recordUid,
          ...(channel ? { channelName: channel } : {}),
          ...(server ? { serverId: server } : {})
        },
        explicitPool: pool.explicit,
        ...(seq !== undefined ? { seq } : {}),
        ...(poolType ? { poolType } : {}),
        ...(poolVersion ? { poolVersion } : {}),
        ...(Object.keys(extra).length ? { entryExtra: extra } : {}),
        ...(ambiguousAccount ? { forceUncertain: true } : {})
      })
      const suppliedId = optionalText(raw.recordUid ?? raw.record_id ?? raw.id, MAX_ID)
      let id: string
      if (suppliedId) {
        id = makeId(expected, recordUid, suppliedId)
      } else {
        const key = JSON.stringify([recordUid, category, pool.poolId, time.wall, itemName, itemId, rank, count])
        const occurrence = occurrences.get(key) ?? 0
        occurrences.set(key, occurrence + 1)
        id = makeId(expected, recordUid, `helper:${digest(key).slice(0, 24)}:${occurrence}`)
      }
      records.push({
        id, appId, game: asGachaGame(expected), uid: recordUid, gachaType: category,
        poolId: pool.poolId, bannerName: poolName ?? pool.poolId, itemId, itemName, rankType: rank,
        time: time.wall, timestampMs: time.instant, gachaId: optionalText(raw.poolId ?? raw.pool_id, 200),
        seq, count, sourceExtra
      })
    })
  }
  collect(document.records, 'character')
  collect(document.gachaRecords, 'character')
  collect(document.weaponRecords, 'weapon')
  return records
}

export function isEndfieldArchive(document: unknown): boolean {
  if (!isObject(document)) return false
  return isKwerVerified(document) || isKwerPlain(document) || isKwerWrapper(document) || looksLikeHelper(document)
}

function decodeEndfield(document: unknown, appId: string): GachaRecord[] {
  if (!isObject(document)) invalid('终末地文件根对象')
  if (isKwerVerified(document) || isKwerPlain(document) || isKwerWrapper(document)) {
    return decodeKwer(document, appId, 'endfield')
  }
  if (looksLikeHelper(document)) return decodeHelper(document, appId, 'endfield')
  return invalid('无法识别终末地记录格式')
}

export function isNteArchive(document: unknown): boolean {
  return isObject(document) && isObject(document.info) && document.info.schema === 'nte-gacha-export'
}

export interface NteArchiveInspection {
  /** Real rows only; explicit set-point gifts are returned separately. */
  records: GachaRecord[]
  /** Explicit gift rows retained for preview/evidence; never counted as rolls. */
  gifts: NteGiftEvidence[]
}

/**
 * Decode one nte-gacha-export 2.1 document.
 *
 * The fixed writer at the referenced commit uses snake_case `source_order`,
 * `record_type`, `lottery_id`, `banner_id`, `item_id`, `roll_points` and
 * `roll_label_id`. `pool_name`/`item_name` are optional display aliases seen in
 * older samples, not required fields. Only an explicit set-point gift marker
 * removes a row from `records`; ordinary labels, point values and unknown
 * names are preserved as supplied.
 *
 * This function does not write anything. The normal import path uses
 * `decodeNewGameArchive()`, while callers that need to explain skipped gifts
 * can use this inspection result directly.
 */
export function inspectNteArchive(document: unknown, appId: string): NteArchiveInspection {
  if (!isObject(document) || !isObject(document.info) || document.info.schema !== 'nte-gacha-export') {
    invalid('不是 nte-gacha-export 文件')
  }
  if (document.info.schema_version !== '2.1') {
    invalid(`仅支持 nte-gacha-export 2.1（文件为 ${String(document.info.schema_version ?? '未知')}）`)
  }
  const nte = document.nte
  if (!isObject(nte) || !Array.isArray(nte.list)) invalid('nte.list 不是记录列表')
  claimCapacity([], nte.list.length)
  const seen = new Set<string>()
  const records: GachaRecord[] = []
  const gifts: NteGiftEvidence[] = []
  for (let index = 0; index < nte.list.length; index++) {
    const raw = nte.list[index]
    if (!isObject(raw)) invalid(`第 ${index + 1} 条异环记录结构无效`)
    const recordId = optionalText(raw.record_id, 128)
    if (!recordId) invalid(`第 ${index + 1} 条异环记录缺少 record_id`)
    if (seen.has(recordId)) invalid(`异环记录 ID 重复：${recordId}`)
    seen.add(recordId)
    const order = integer(raw.source_order)
    if (order === undefined || order < 0) invalid(`第 ${index + 1} 条异环记录缺少有效 source_order`)
    const recordType = optionalText(raw.record_type, 32)
    if (!recordType || !NTE_RECORD_TYPES.has(recordType)) invalid(`第 ${index + 1} 条异环记录类型无效`)
    const time = requireTime(raw.time, `第 ${index + 1} 条异环记录`)
    const poolId = optionalText(raw.pool_id, 200)
    const lotteryId = optionalText(raw.lottery_id, 200)
    const bannerId = optionalText(raw.banner_id, 200)
    const poolName = optionalText(raw.pool_name, 200)
    if (!poolId && !lotteryId && !bannerId && !poolName) invalid(`第 ${index + 1} 条异环记录缺少卡池标识`)
    const itemId = optionalText(raw.item_id, MAX_ID) ?? ''
    const itemName = optionalText(raw.item_name) ?? ''
    if (!itemId && !itemName) invalid(`第 ${index + 1} 条异环记录缺少物品标识`)
    const rarity = raw.rarity === undefined ? 0 : rankInRange(raw.rarity, 5, '异环')
    const count = raw.count === undefined ? undefined : rankCount(raw.count, `第 ${index + 1} 条异环记录`)
    const canonicalPool = lotteryId ?? bannerId ?? poolId ?? `nte:${digest(poolName!).slice(0, 20)}`
    const extra: SourceExtra = {
      source: 'nte-gacha-export',
      record_id: recordId,
      source_order: order,
      record_type: recordType,
      // The exporter's own file order, never a server roll sequence.
      order_source: 'export_source_order'
    }
    if (poolId) extra.pool_id = poolId
    if (lotteryId) extra.lottery_id = lotteryId
    if (bannerId) extra.banner_id = bannerId
    if (poolName) extra.pool_name = poolName
    if (itemName) extra.item_name = itemName
    addExtra(extra, 'roll_points', raw.roll_points)
    addExtra(extra, 'roll_label', raw.roll_label)
    addExtra(extra, 'roll_label_id', raw.roll_label_id)
    addExtra(extra, 'secondary_item_id', raw.secondary_item_id)
    addExtra(extra, 'secondary_count', raw.secondary_count)
    addExtra(extra, 'rarity', raw.rarity)
    addExtra(extra, 'count', raw.count)
    const record: GachaRecord = {
      id: makeId('nte', '', recordId),
      appId,
      game: asGachaGame('nte'),
      uid: '',
      gachaType: recordType,
      poolId: canonicalPool,
      bannerName: poolName ?? lotteryId ?? poolId ?? recordType,
      itemId,
      itemName,
      rankType: rarity,
      time: time.wall,
      timestampMs: time.instant,
      gachaId: bannerId ?? lotteryId,
      seq: String(order),
      count,
      sourceExtra: finishExtra(extra)
    }
    const gift = nteGiftEvidence(record)
    if (gift) gifts.push(gift)
    else records.push(record)
  }
  return { records, gifts }
}

function decodeNte(document: unknown, appId: string): GachaRecord[] {
  return inspectNteArchive(document, appId).records
}

export function isManualArchive(document: unknown): boolean {
  return isObject(document) && document.format === MANUAL_FORMAT && document.version === MANUAL_VERSION
}

function manualCategory(game: NewGachaGame, value: unknown): string {
  const raw = optionalText(value, 64)
  if (game === 'endfield') {
    if (!raw) invalid('终末地手动记录需要 category（character 或 weapon）')
    const category = raw.toLowerCase()
    if (!ENDFIELD_CATEGORIES.has(category)) invalid('终末地手动记录 category 只能是 character 或 weapon')
    return category
  }
  if (game === 'nte') {
    if (!raw) invalid('异环手动记录需要 category（monopoly 或 fork）')
    const category = raw.toLowerCase()
    if (!NTE_RECORD_TYPES.has(category)) invalid('异环手动记录 category 只能是 monopoly 或 fork')
    return category
  }
  return raw ?? 'manual'
}

function decodeManual(document: Record<string, unknown>, appId: string, expected: NewGachaGame): GachaRecord[] {
  if (document.game !== expected) {
    invalid(`文件属于 ${String(document.game ?? '未知游戏')}，当前游戏是 ${expected}`)
  }
  if (!Array.isArray(document.records)) invalid('records 不是记录列表')
  claimCapacity([], document.records.length)
  const topUid = uidText(document.uid) ?? ''
  const occurrences = new Map<string, number>()
  return document.records.map((raw, index) => {
    if (!isObject(raw)) invalid(`第 ${index + 1} 条手动记录结构无效`)
    const uid = uidText(raw.uid) ?? topUid
    const time = requireTime(raw.time, `第 ${index + 1} 条手动记录`)
    const pool = requirePool(raw.pool ?? raw.bannerName ?? raw.banner_name ?? raw.poolName, `第 ${index + 1} 条手动记录`)
    const category = manualCategory(expected, raw.category ?? raw.gachaType ?? raw.poolType)
    const itemName = optionalText(raw.name ?? raw.itemName ?? raw.item_name) ?? ''
    const itemId = optionalText(raw.itemId ?? raw.item_id, MAX_ID) ?? ''
    if (!itemName && !itemId) invalid(`第 ${index + 1} 条手动记录缺少物品名称`)
    const rank = rankInRange(raw.rarity ?? raw.rankType ?? raw.rank_type, NEW_GAMES[expected].topRank || 99, NEW_GAMES[expected].name)
    const count = raw.count === undefined ? undefined : rankCount(raw.count, `第 ${index + 1} 条手动记录`)
    const suppliedId = optionalText(raw.id ?? raw.recordId ?? raw.record_id, MAX_ID)
    let id: string
    if (suppliedId) {
      id = makeId(expected, uid, suppliedId)
    } else {
      const key = JSON.stringify([uid, category, pool, time.wall, itemName, itemId, rank, count])
      const occurrence = occurrences.get(key) ?? 0
      occurrences.set(key, occurrence + 1)
      id = makeId(expected, uid, `manual:${digest(key).slice(0, 24)}:${occurrence}`)
    }
    return {
      id, appId, game: asGachaGame(expected), uid, gachaType: category,
      poolId: pool, bannerName: pool, itemId, itemName, rankType: rank,
      time: time.wall, timestampMs: time.instant,
      gachaId: optionalText(raw.gachaId ?? raw.gacha_id ?? raw.bannerId, 200),
      seq: decimalText(raw.seq ?? raw.seqId ?? raw.seq_id),
      count
    }
  })
}

/**
 * Returns the new game whose documented format this document matches, or
 * `undefined`. Manual archives report their declared game.
 */
export function detectNewGameArchive(document: unknown): NewGachaGame | undefined {
  if (isNteArchive(document)) return 'nte'
  if (isEndfieldArchive(document)) return 'endfield'
  if (isManualArchive(document) && isObject(document)) {
    const declared = document.game
    return isNewGachaGame(declared) ? declared : undefined
  }
  return undefined
}

export function decodeNewGameArchive(
  document: unknown,
  appId: string,
  expected: NewGachaGame
): GachaRecord[] | null {
  if (expected === 'endfield' && isEndfieldArchive(document)) return decodeEndfield(document, appId)
  if (expected === 'nte' && isNteArchive(document)) return decodeNte(document, appId)
  if (isManualArchive(document)) {
    if (!isObject(document)) return invalid('手动记录根对象无效')
    return decodeManual(document, appId, expected)
  }
  return null
}

/** JSON template shown by the renderer; imported through the normal file flow. */
export function manualTemplate(game: NewGachaGame): Record<string, unknown> {
  const record: Record<string, unknown> = {
    time: '2026-12-04 12:00:00',
    pool: game === 'petitplanet' ? '星海唤舟' : game === 'endfield' ? '卡池名称' : '卡池名称',
    name: '记录名称',
    uid: '',
    rarity: null
  }
  if (game === 'endfield') record.category = 'character'
  if (game === 'nte') record.category = 'monopoly'
  // Petit Planet has no documented category scale. Leave `category` out rather
  // than pre-filling "角色" for an item that may be a curio.
  return {
    format: MANUAL_FORMAT,
    version: MANUAL_VERSION,
    game,
    uid: '',
    records: [record]
  }
}
