import type { GachaRecord } from '@shared/types'

/**
 * Independent 《异环》 counting and evidence rules.
 *
 * Format evidence (read-only, behaviour only; no third-party code or data is
 * copied):
 * - Anong0u0/NTE_Gacha_Exporter@992c356fae9743a0dba504ec9f468a622e4f81e6
 *   crates/nte-capture/src/document.rs writes `roll_label_id`; the sentinel
 *   values 0 and 0xffffffff decode to `BPUI_LotteryResult_jidianzengli` (the
 *   extra set-point gift) and `BPUI_LotteryResult_chenmiandi` respectively.
 *   crates/nte-core/src/public_json.rs reads `roll_label_id` first and then the
 *   documented `roll_points` sentinel for older documents.
 * - README.md at the same commit is an older public sample and spells the
 *   ordinary label alias `roll_label`. That is only a compatibility alias, not
 *   the fixed writer's `roll_label_id` field.
 * - Official server rules:
 *   https://www.taptap.cn/moment/874244072456324119 (limited board)
 *   https://www.taptap.cn/moment/874244957987147043 (arc-disc plan)
 *
 * Counting rules:
 * - A `monopoly` history row is one real die roll. A row explicitly marked as
 *   `BPUI_LotteryResult_jidianzengli` is an additional set-point gift and is
 *   never a roll.
 * - A `fork` history row is one arc-disc item row. One 研募 grants ten arc
 *   discs, so a single item must never be counted as one 研募. The public JSON
 *   has no reliable 研募 batch id, so this module cannot invent a 研募 count.
 * - Rarity 5 is only an item rarity. Vehicle/glider paints and outfits can be
 *   rarity 5 too. Without an explicit item category, a rarity-5 row is never
 *   labelled an S character.
 * - `source_order` is the exporter's own file order, not a server roll
 *   sequence. The same second does not prove adjacent server records either.
 *   No pity is derived from either signal.
 */

export const NTE_GIFT_ROLL_LABEL_ID = 'BPUI_LotteryResult_jidianzengli'
export const NTE_SECONDARY_ROLL_LABEL_ID = 'BPUI_LotteryResult_chenmiandi'

export const NTE_OFFICIAL_RULE_SOURCES = {
  limitedBoard: 'https://www.taptap.cn/moment/874244072456324119',
  fork: 'https://www.taptap.cn/moment/874244957987147043'
} as const

/** Which explicit source field proved that a row is the set-point gift. */
export type NteGiftSourceField = 'roll_label_id' | 'roll_label' | 'roll_points'

export interface NteGiftEvidence {
  recordId: string
  /** The exporter's own source order, when supplied; never a server sequence. */
  sourceOrder?: string
  recordType: string
  poolId: string
  bannerName: string
  itemId: string
  itemName: string
  time: string
  label: typeof NTE_GIFT_ROLL_LABEL_ID
  sourceField: NteGiftSourceField
}

export type NteItemKind =
  | 'vehicle-paint'
  | 'glider-paint'
  | 'outfit'
  | 'arc'
  | 'unknown'

export interface NteFiveStarItem {
  itemId: string
  itemName: string
  /** Item rows observed, never a claim that each row is a separate pull. */
  rows: number
  kind: NteItemKind
  /**
   * `false` only for an explicitly cosmetic/arc item. `null` means the source
   * does not prove a character, so it is deliberately not treated as an S
   * character.
   */
  character: false | null
}

export interface NtePoolSummary {
  poolId: string
  bannerName: string
  recordType: string
  /** Monopoly rows that are real die rolls (gift rows excluded). */
  rolls: number
  /** Fork item rows; never a 研募 count. */
  forkItemRows: number
  /** Fork item quantity sum, using `count` when present. */
  forkItemQuantity: number
  giftRows: number
  fiveStarRows: number
  recordRows: number
  firstTime: string | null
  lastTime: string | null
}

export interface NteHistorySummary {
  game: 'nte'
  /** Every stored NTE record, including old gift-labelled rows retained in a backup. */
  totalRecords: number
  /** Real monopoly die rolls only. */
  rolls: number
  /** Explicit set-point gift rows retained as evidence and excluded from rolls. */
  giftRows: number
  /** Fork item rows, not 研募 draws. */
  forkItemRows: number
  /** Sum of fork item quantities, not 研募 draws. */
  forkItemQuantity: number
  /** Always null: the public format has no reliable 研募 batch boundary. */
  forkDraws: null
  /** Rows whose `record_type` is neither monopoly nor fork. */
  unclassifiedRows: number
  /** Rarity-5 item rows from non-gift rows. */
  fiveStarRows: number
  fiveStarItems: NteFiveStarItem[]
  /** Always null: rarity 5 alone never proves an S character. */
  sCharacterCount: null
  /** Always false: imported history is not an official pity ledger. */
  officialPityComputable: false
  firstTime: string | null
  lastTime: string | null
  pools: NtePoolSummary[]
  giftEvidence: NteGiftEvidence[]
  warnings: string[]
}

function recordExtra(record: GachaRecord): Record<string, unknown> | undefined {
  const extra = record.sourceExtra
  return extra && typeof extra === 'object' ? extra as Record<string, unknown> : undefined
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed || undefined
}

function integer(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim())
    return Number.isSafeInteger(parsed) ? parsed : undefined
  }
  return undefined
}

/**
 * Explicit gift evidence only. Callers must not use names, ordinary labels,
 * ordinary point values, timestamps or row adjacency as a gift heuristic.
 *
 * Precedence mirrors the fixed public parser: a supplied `roll_label_id` wins,
 * then the documented README/legacy `roll_label` alias. The numeric
 * `roll_points` 0 sentinel is consulted only when neither label field exists.
 */
export function nteGiftEvidence(record: GachaRecord): NteGiftEvidence | undefined {
  if (record.game !== 'nte') return undefined
  const extra = recordExtra(record)
  if (!extra) return undefined

  let sourceField: NteGiftSourceField | undefined
  const labelId = text(extra.roll_label_id)
  const label = text(extra.roll_label)
  if (labelId !== undefined) {
    if (labelId === NTE_GIFT_ROLL_LABEL_ID) sourceField = 'roll_label_id'
  } else if (label !== undefined) {
    if (label === NTE_GIFT_ROLL_LABEL_ID) sourceField = 'roll_label'
  } else if (integer(extra.roll_points) === 0) {
    sourceField = 'roll_points'
  }
  if (!sourceField) return undefined

  const sourceOrder = extra.source_order !== undefined
    ? text(String(extra.source_order))
    : text(record.seq)
  return {
    recordId: record.id,
    ...(sourceOrder ? { sourceOrder } : {}),
    recordType: record.gachaType,
    poolId: record.poolId ?? '',
    bannerName: record.bannerName,
    itemId: record.itemId,
    itemName: record.itemName,
    time: record.time,
    label: NTE_GIFT_ROLL_LABEL_ID,
    sourceField
  }
}

export function isNteGiftRecord(record: GachaRecord): boolean {
  return nteGiftEvidence(record) !== undefined
}

/** A real monopoly die roll, excluding every explicit set-point gift row. */
export function isNteRollRecord(record: GachaRecord): boolean {
  return record.game === 'nte' && record.gachaType === 'monopoly' && !isNteGiftRecord(record)
}

export function countNteRolls(records: readonly GachaRecord[]): number {
  let count = 0
  for (const record of records) if (isNteRollRecord(record)) count++
  return count
}

/** Classify only from explicit source identifiers; never from a rarity alone. */
export function nteItemKind(record: Pick<GachaRecord, 'gachaType' | 'itemId'>): NteItemKind {
  const itemId = record.itemId.trim().toLowerCase()
  if (record.gachaType === 'fork' || itemId.startsWith('fork_')) return 'arc'
  if (itemId.startsWith('fashion_vehicle_')) return 'vehicle-paint'
  if (itemId.startsWith('glider_') || itemId.startsWith('gliderpaint_') ||
      itemId.startsWith('paraglider_') || itemId.startsWith('fashion_glider_') ||
      itemId.startsWith('fashion_paraglider_')) return 'glider-paint'
  if (itemId.startsWith('fashion_')) return 'outfit'
  return 'unknown'
}

function laterTime(left: string | null, right: string): string {
  return left === null || right > left ? right : left
}

function earlierTime(left: string | null, right: string): string {
  return left === null || right < left ? right : left
}

function addPoolRecord(
  pools: Map<string, NtePoolSummary>,
  record: GachaRecord
): NtePoolSummary {
  const recordType = record.gachaType
  const key = JSON.stringify([recordType, record.poolId ?? '', record.bannerName])
  let pool = pools.get(key)
  if (!pool) {
    pool = {
      poolId: record.poolId ?? '',
      bannerName: record.bannerName,
      recordType,
      rolls: 0,
      forkItemRows: 0,
      forkItemQuantity: 0,
      giftRows: 0,
      fiveStarRows: 0,
      recordRows: 0,
      firstTime: null,
      lastTime: null
    }
    pools.set(key, pool)
  }
  pool.recordRows++
  pool.firstTime = earlierTime(pool.firstTime, record.time)
  pool.lastTime = laterTime(pool.lastTime, record.time)
  return pool
}

/**
 * Describe what the stored records actually prove. This never mutates or drops
 * records: old gift-labelled rows stay available for the native backup, but
 * they do not increase the real roll count.
 */
export function summarizeNteHistory(records: readonly GachaRecord[]): NteHistorySummary {
  const pools = new Map<string, NtePoolSummary>()
  const fiveStars = new Map<string, NteFiveStarItem>()
  const giftEvidence: NteGiftEvidence[] = []
  let totalRecords = 0
  let rolls = 0
  let giftRows = 0
  let forkItemRows = 0
  let forkItemQuantity = 0
  let unclassifiedRows = 0
  let fiveStarRows = 0
  let firstTime: string | null = null
  let lastTime: string | null = null

  for (const record of records) {
    if (record.game !== 'nte') continue
    totalRecords++
    firstTime = earlierTime(firstTime, record.time)
    lastTime = laterTime(lastTime, record.time)
    const pool = addPoolRecord(pools, record)
    const gift = nteGiftEvidence(record)
    if (gift) {
      giftRows++
      pool.giftRows++
      giftEvidence.push(gift)
      continue
    }

    if (record.gachaType === 'monopoly') {
      rolls++
      pool.rolls++
    } else if (record.gachaType === 'fork') {
      const quantity = typeof record.count === 'number' &&
        Number.isSafeInteger(record.count) && record.count >= 1 ? record.count : 1
      forkItemRows++
      forkItemQuantity += quantity
      pool.forkItemRows++
      pool.forkItemQuantity += quantity
    } else {
      unclassifiedRows++
    }

    if (record.rankType === 5) {
      fiveStarRows++
      pool.fiveStarRows++
      const key = JSON.stringify([record.itemId, record.itemName])
      const existing = fiveStars.get(key)
      if (existing) {
        existing.rows++
      } else {
        const kind = nteItemKind(record)
        fiveStars.set(key, {
          itemId: record.itemId,
          itemName: record.itemName,
          rows: 1,
          kind,
          character: kind === 'unknown' ? null : false
        })
      }
    }
  }

  const warnings: string[] = []
  if (giftRows > 0) {
    warnings.push(
      `已识别 ${giftRows} 条带明确「集点赠礼」标记的记录（${NTE_GIFT_ROLL_LABEL_ID}）：` +
      '这些行保留在历史/备份中作为证据，但不计入掷骰。'
    )
  }
  if (forkItemRows > 0) {
    warnings.push(
      `弧盘记录按单件奖励行统计：${forkItemRows} 行、合计 ${forkItemQuantity} 件。` +
      '一次研募包含 10 个弧盘，导出格式没有可靠的研募批次，单件不能算一次研募，' +
      '因此不显示研募次数或 6/8 次保底。'
    )
  }
  if (fiveStarRows > 0) {
    warnings.push(
      '5★ 只表示物品稀有度：限定棋盘也可能产出车辆/滑翔翼涂装和时装。' +
      '导出文件没有物品类别时，不能把任意 5★ 当作 S 级角色；本统计不提供 S 角色数量。'
    )
  }
  if (unclassifiedRows > 0) {
    warnings.push(`${unclassifiedRows} 条记录的类型不是 monopoly/fork，未计入掷骰或弧盘条目。`)
  }
  if (totalRecords > 0) {
    warnings.push(
      'source_order 是导出文件的自编号，不是服务器连续掷骰序号；同一秒或相邻行也不证明连续记录。' +
      '本统计只描述已导入记录，不证明历史完整，也不承诺官方保底。'
    )
  }

  return {
    game: 'nte',
    totalRecords,
    rolls,
    giftRows,
    forkItemRows,
    forkItemQuantity,
    forkDraws: null,
    unclassifiedRows,
    fiveStarRows,
    fiveStarItems: [...fiveStars.values()]
      .sort((left, right) => right.rows - left.rows ||
        left.itemId.localeCompare(right.itemId) || left.itemName.localeCompare(right.itemName))
      .map((item) => ({
        itemId: item.itemId,
        itemName: item.itemName,
        rows: item.rows,
        kind: item.kind,
        character: item.character
      })),
    sCharacterCount: null,
    officialPityComputable: false,
    firstTime,
    lastTime,
    pools: [...pools.values()].sort((left, right) =>
      right.recordRows - left.recordRows ||
      left.recordType.localeCompare(right.recordType) ||
      left.poolId.localeCompare(right.poolId) ||
      left.bannerName.localeCompare(right.bannerName)
    ),
    giftEvidence,
    warnings
  }
}
