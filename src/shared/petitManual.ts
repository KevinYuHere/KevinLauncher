/**
 * Normal-user contract for manually recording Petit Planet (星布谷地) history.
 *
 * As of 2026-12-02 the public material only confirms the in-game 星海唤舟 page
 * and clothing / curio / furniture content. No official personal-history API,
 * pagination contract or share-link format is documented, so this path never
 * fetches anything: the player types what the game itself shows and confirms a
 * preview before the existing manual-archive decoder writes it. The fixed
 * public context is recorded in docs/GAME-ADAPTER-REFERENCES.md §4.1; no
 * upstream source code or fixtures are used here.
 *
 * This module has no Electron or Node imports; the main process revalidates
 * every renderer submission with the same function before decoding it.
 */

export const PETIT_MANUAL_MAX_ROWS = 5000
export const PETIT_MANUAL_MAX_TEXT = 256
export const PETIT_MANUAL_MAX_UID = 128
export const PETIT_MANUAL_MAX_CATEGORY = 64
export const PETIT_MANUAL_MAX_COUNT = 9999
export const PETIT_MANUAL_MAX_RARITY = 99

const WALL_CLOCK = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/
// Visible history fields are single-line; reject tab/newline/DEL as well as the
// decoder's own control-character set.
const CONTROL = /[\u0000-\u001f\u007f]/

/** One visible row as typed by the player. Optional values stay optional. */
export interface PetitManualRowInput {
  itemName: string
  /** In-game banner / activity / page name, e.g. 星海唤舟 or a furniture event. */
  poolName: string
  /** Local wall clock as shown by the game, `YYYY-MM-DD HH:MM:SS`. */
  time: string
  uid?: string
  /** Optional visible category; never inferred by the launcher. */
  category?: string
  /** Optional visible rarity; 0/empty means unrecorded. */
  rarity?: number | string | null
  /** Identical items represented by this visible row (1 when omitted). */
  count?: number | string | null
}

export interface PetitManualSubmission {
  /** Optional account UID; rows may override it individually. */
  uid?: string
  rows: PetitManualRowInput[]
}

export interface PetitManualNormalizedRow {
  itemName: string
  poolName: string
  time: string
  uid?: string
  category?: string
  rarity?: number
  count?: number
}

export interface PetitManualNormalizedSubmission {
  uid: string
  rows: PetitManualNormalizedRow[]
}

export type PetitManualNormalization =
  | { ok: true; value: PetitManualNormalizedSubmission }
  | { ok: false; error: string }

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > max || CONTROL.test(trimmed)) return undefined
  return trimmed
}

function optionalText(value: unknown, max: number): { ok: true; value?: string } | { ok: false } {
  if (value === undefined || value === null || value === '') return { ok: true }
  if (typeof value !== 'string') return { ok: false }
  const trimmed = value.trim()
  if (!trimmed) return { ok: true }
  if (trimmed.length > max || CONTROL.test(trimmed)) return { ok: false }
  return { ok: true, value: trimmed }
}

/** Canonical local wall clock, or undefined when the date is impossible. */
function wallClock(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const match = WALL_CLOCK.exec(value.trim())
  if (!match) return undefined
  const canonical = `${match[1]}-${match[2]}-${match[3]} ${match[4]}:${match[5]}:${match[6]}`
  const iso = canonical.replace(' ', 'T')
  const instant = Date.parse(`${iso}Z`)
  if (!Number.isFinite(instant)) return undefined
  return new Date(instant).toISOString().slice(0, 19) === iso ? canonical : undefined
}

function integerInRange(value: unknown, min: number, max: number): number | undefined | false {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'string' && value.trim() === '') return undefined
  let parsed: number
  if (typeof value === 'number') {
    parsed = value
  } else if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    parsed = Number(value.trim())
  } else {
    return false
  }
  return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max ? parsed : false
}

/**
 * Validate and canonicalise a submission. The returned rows are exactly what a
 * preview displays and what the main process should decode, so a confirmed
 * preview and the later write cannot see different data.
 */
export function normalizePetitManualSubmission(input: unknown): PetitManualNormalization {
  if (!isObject(input)) return { ok: false, error: '手动记录格式无效。' }
  const topUid = optionalText(input.uid, PETIT_MANUAL_MAX_UID)
  if (!topUid.ok) return { ok: false, error: 'UID 需为不超过 128 个字符的文本，或留空。' }
  if (!Array.isArray(input.rows)) return { ok: false, error: '手动记录列表无效。' }
  if (input.rows.length === 0) return { ok: false, error: '请至少填写一条记录。' }
  if (input.rows.length > PETIT_MANUAL_MAX_ROWS) {
    return { ok: false, error: `手动记录超过 ${PETIT_MANUAL_MAX_ROWS} 条上限，请分批保存。` }
  }

  const rows: PetitManualNormalizedRow[] = []
  for (let index = 0; index < input.rows.length; index++) {
    const raw = input.rows[index]
    const label = `第 ${index + 1} 条记录`
    if (!isObject(raw)) return { ok: false, error: `${label}格式无效。` }
    const itemName = cleanText(raw.itemName, PETIT_MANUAL_MAX_TEXT)
    if (!itemName) return { ok: false, error: `${label}缺少物品名称。` }
    const poolName = cleanText(raw.poolName, PETIT_MANUAL_MAX_TEXT)
    if (!poolName) return { ok: false, error: `${label}缺少祈愿或活动名称。` }
    const time = wallClock(raw.time)
    if (!time) return { ok: false, error: `${label}的时间需为有效的 YYYY-MM-DD HH:MM:SS（游戏内当地时间）。` }
    const uid = optionalText(raw.uid, PETIT_MANUAL_MAX_UID)
    if (!uid.ok) return { ok: false, error: `${label}的 UID 过长或包含不可用字符。` }
    const category = optionalText(raw.category, PETIT_MANUAL_MAX_CATEGORY)
    if (!category.ok) return { ok: false, error: `${label}的类别过长或包含不可用字符。` }
    const rarity = integerInRange(raw.rarity, 0, PETIT_MANUAL_MAX_RARITY)
    if (rarity === false) {
      return { ok: false, error: `${label}的稀有度需为 0–${PETIT_MANUAL_MAX_RARITY} 的整数，或留空。` }
    }
    const count = integerInRange(raw.count, 1, PETIT_MANUAL_MAX_COUNT)
    if (count === false) {
      return { ok: false, error: `${label}的同秒数量需为 1–${PETIT_MANUAL_MAX_COUNT} 的整数，或留空。` }
    }
    const row: PetitManualNormalizedRow = { itemName, poolName, time }
    if (uid.value !== undefined) row.uid = uid.value
    if (category.value !== undefined) row.category = category.value
    if (rarity !== undefined) row.rarity = rarity
    if (count !== undefined) row.count = count
    rows.push(row)
  }

  return { ok: true, value: { uid: topUid.value ?? '', rows } }
}
