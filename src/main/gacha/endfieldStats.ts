import type {
  GachaPityBasis,
  GachaPoolStat,
  GachaRecord,
  GachaStats
} from '@shared/types'
import { gachaWallTime, isGachaInstant } from './gachaTime'

/**
 * Endfield-only pity projection.
 *
 * First-party rules used here (read 2026-12-02):
 * - https://web.hycdn.cn/endfield/webview/_gacha/commons.a83b1c.js
 *   (the official history WebView bundle: `CHAR_5_GUARANTEED: "10"`,
 *   `CHAR_6_GUARANTEED: "80"`, `CHAR_NEWBIE_TIME: "40"`; the `Special`,
 *   `Rerun`, `Joint`, `Standard` and `Beginner` pool types; the weapon rules
 *   for 10 items per claim, the 4-claim 6★ guarantee and the 8-claim UP rule).
 * - https://endfield.hypergryph.com/news/4776 (all 重构寻访 share the 10/80
 *   counter; every 重构申领 has its own 4-claim 6★ counter, and the 8-claim UP
 *   counter inherits only across same-name 重构申领).
 * - https://endfield.hypergryph.com/news/4781 (辉光庆典/Joint is independent:
 *   10 pulls for 5★+, 80 pulls for 6★; its free ten-pull does not count).
 *
 * This module deliberately does not infer the 120-pull featured-operator
 * guarantee, nor the weapon 8-claim featured guarantee: the history rows do
 * not prove the featured identity or the one-time consumption state. It also
 * never treats the earliest visible row (or a 90-day window) as zero, and it
 * never mixes accounts, servers or character/weapon categories.
 *
 * Evidence model:
 * - Only records produced by the official history page (`sourceExtra.source`)
 *   can be presented as an official current pity.
 * - `coverage_start_seq` / `coverage_end_seq` are written only by a completed
 *   official pagination scan. One valid range proves that every seq in it was
 *   traversed for that tab, even when the stored rows leave seq gaps (gifts or
 *   other tabs can occupy seq numbers without producing a stored row in this
 *   scope). Merged overlapping or adjacent ranges form one continuous source
 *   range. A current counter is official only when the last paid qualifying
 *   drop and the newest record are inside the same range.
 * - Legacy official records (written before the coverage fields existed) are
 *   observations only. Their stored seq order, or even a gap-free seq run,
 *   never proves that the months between two separate 90-day syncs were read.
 *   The direct exception is a newest row that is itself a determinate paid
 *   qualifying drop: the current counter is then provably 0, so it can be
 *   reported as official without a coverage range.
 * - Everything else is reported as an explicitly labelled observed value
 *   (`observed`) or as unknown.
 */

const TOP_RANK = 6
const SECOND_RANK = 5
const MAX_SEQ_CHARS = 64

const CHARACTER_RULES: Record<string, CharacterRule> = {
  E_CharacterGachaPoolType_Special: {
    family: 'special',
    label: '特许寻访',
    shared: true,
    topMax: 80,
    secondMax: 10,
    rule: '特许寻访共享：10 抽内必出 5★+，80 抽内必出 6★；免费加急十连不计入保底。'
  },
  E_CharacterGachaPoolType_Rerun: {
    family: 'rerun',
    label: '重构寻访',
    shared: true,
    topMax: 80,
    secondMax: 10,
    rule: '重构寻访共享：10 抽内必出 5★+，80 抽内必出 6★；与特许寻访分开继承，免费加急十连不计。'
  },
  E_CharacterGachaPoolType_Joint: {
    family: 'joint',
    label: '辉光庆典',
    shared: false,
    topMax: 80,
    secondMax: 10,
    rule: '辉光庆典独立：10 抽内必出 5★+，80 抽内必出 6★；免费十连不计入保底。'
  },
  E_CharacterGachaPoolType_Standard: {
    family: 'standard',
    label: '基础寻访',
    shared: false,
    topMax: 80,
    secondMax: 10,
    rule: '基础寻访独立：10 抽内必出 5★+，80 抽内必出 6★。'
  },
  E_CharacterGachaPoolType_Beginner: {
    family: 'beginner',
    label: '启程寻访',
    shared: false,
    topMax: 40,
    secondMax: 10,
    rule: '启程寻访独立：10 抽内必出 5★+，40 抽内必出 6★。'
  }
}

const WEAPON_RULE: WeaponRule = {
  family: 'weapon',
  shared: false,
  topMax: 4,
  secondMax: null,
  itemsPerClaim: 10,
  rule: '武库每批 10 件按 1 次申领计数：连续 3 次未出 6★ 后第 4 次必出；第 8 次 UP 保底不推断。'
}

interface CharacterRule {
  family: 'special' | 'rerun' | 'joint' | 'standard' | 'beginner'
  label: string
  shared: boolean
  topMax: number
  secondMax: number
  rule: string
}

interface WeaponRule {
  family: 'weapon'
  shared: false
  topMax: number
  secondMax: null
  itemsPerClaim: number
  rule: string
}

type EndfieldRule = CharacterRule | WeaponRule

export interface EndfieldGroupInput {
  /** The group/card id computed by the shared index (already account-scoped). */
  group: string
  /** Explicit Endfield server scope, when the records prove one. */
  accountScope?: string
  records: readonly GachaRecord[]
}

export interface EndfieldGroupResult {
  stat: GachaPoolStat
  /** Newest first, carrying `group` and evidence-based intervals. */
  records: GachaRecord[]
  top: GachaRecord[]
  topAndSecond: GachaRecord[]
}

interface Interval {
  start: string
  end: string
}

interface RecordFacts {
  record: GachaRecord
  seq?: string
  official: boolean
  free?: boolean
  freeKnown: boolean
  rank: number
  rankKnown: boolean
  /** A source row still represents exactly one pull/item (never a batch). */
  single: boolean
  coverage?: Interval
  poolType?: string
}

interface OrderedFacts {
  facts: RecordFacts
  index: number
}

interface ScopeResult {
  topPity: number
  topPityKnown: boolean
  topPityBasis: GachaPityBasis
  secondPity: number | null
  secondPityKnown: boolean
  secondPityBasis: GachaPityBasis
  lastTopName: string | null
  lastTopTime: string | null
  lastSecondName: string | null
  lastSecondTime: string | null
  intervals: Map<string, { value: number; basis: GachaPityBasis }>
  order?: OrderedFacts[]
}

export function emptyEndfieldStats(): GachaStats {
  return {
    total: 0,
    pools: [],
    rankCounts: {},
    topRank: TOP_RANK,
    secondRank: SECOND_RANK,
    lastUpdated: null
  }
}

export function buildEndfieldStats(
  groups: readonly EndfieldGroupInput[]
): Map<string, EndfieldGroupResult> {
  const prepared = groups.map((group) => {
    const facts = group.records.map(recordFacts)
    const first = facts[0]
    const firstRule = first ? ruleFor(first) : undefined
    // A card must not mix verified and unverifiable pool types. Official tabs
    // are homogeneous; a malformed archive that is not is treated as unknown.
    const consistent = firstRule !== undefined && facts.every((fact) => {
      const rule = ruleFor(fact)
      return rule !== undefined && rule.family === firstRule.family
    })
    return { group, facts, rule: consistent ? firstRule : undefined }
  })

  const scopes = new Map<string, { rule: EndfieldRule; records: RecordFacts[] }>()
  for (const item of prepared) {
    if (!item.rule) continue
    for (const fact of item.facts) {
      const rule = ruleFor(fact)
      if (!rule || rule.family !== item.rule.family) continue
      const key = scopeKey(fact.record, item.group.group, item.group.accountScope, rule)
      const scope = scopes.get(key) ?? { rule, records: [] }
      scope.records.push(fact)
      scopes.set(key, scope)
    }
  }

  const computed = new Map<string, ScopeResult & { claimCount?: number }>()
  for (const [key, scope] of scopes) {
    computed.set(key, scope.rule.family === 'weapon'
      ? computeWeaponScope(scope.records, scope.rule)
      : computeCharacterScope(scope.records, scope.rule))
  }

  const results = new Map<string, EndfieldGroupResult>()
  for (const item of prepared) {
    const first = item.facts[0]
    const rule = item.rule
    const key = rule && first
      ? scopeKey(first.record, item.group.group, item.group.accountScope, rule)
      : undefined
    const scope = key ? computed.get(key) : undefined
    const result = groupResult(item.group, item.facts, rule, scope)
    results.set(item.group.group, result)
  }
  return results
}

function groupResult(
  group: EndfieldGroupInput,
  facts: readonly RecordFacts[],
  rule: EndfieldRule | undefined,
  scope: (ScopeResult & { claimCount?: number }) | undefined
): EndfieldGroupResult {
  const ids = new Set(facts.map((fact) => fact.record.id))
  const ordered = (scope?.order ?? displayOrder(facts))
    .filter((item) => ids.has(item.facts.record.id))
  const rankCounts: Record<string, number> = {}
  for (const fact of facts) {
    rankCounts[String(fact.rank)] = (rankCounts[String(fact.rank)] ?? 0) + 1
  }

  const latest = ordered.length ? ordered[ordered.length - 1].facts.record : facts[0]?.record

  const stat: GachaPoolStat = {
    group: group.group,
    game: 'endfield',
    uid: facts[0]?.record.uid ?? '',
    poolType: facts[0]?.record.gachaType,
    pityKnown: false,
    topPityKnown: false,
    secondPityKnown: false,
    bannerName: latest?.bannerName || (rule ? ruleLabel(rule) : '终末地'),
    count: facts.length,
    topRank: TOP_RANK,
    secondRank: rule && rule.family !== 'weapon' ? SECOND_RANK : null,
    topPity: 0,
    lastTopName: null,
    lastTopTime: null,
    secondPity: null,
    lastSecondName: null,
    lastSecondTime: null,
    rankCounts
  }

  if (rule) {
    stat.unit = rule.family === 'weapon' ? 'claim' : 'pull'
    stat.topPityMax = rule.topMax
    stat.pityShared = rule.shared
    stat.pityRule = rule.rule
    if (rule.family === 'weapon') {
      stat.itemCount = facts.length
      stat.claimCount = scope?.claimCount ?? 0
      stat.secondRank = null
    } else {
      stat.secondPityMax = rule.secondMax
    }
  }
  if (scope) {
    stat.topPity = scope.topPity
    stat.topPityKnown = scope.topPityKnown
    stat.topPityBasis = scope.topPityBasis
    stat.secondPity = scope.secondPity
    stat.secondPityKnown = scope.secondPityKnown
    stat.secondPityBasis = scope.secondPityBasis
    stat.pityKnown = scope.topPityKnown && (scope.secondPity === null || scope.secondPityKnown)
    stat.lastTopName = scope.lastTopName
    stat.lastTopTime = scope.lastTopTime
    stat.lastSecondName = scope.lastSecondName
    stat.lastSecondTime = scope.lastSecondTime
  } else {
    stat.topPityBasis = 'unknown'
    stat.secondPityBasis = 'unknown'
    stat.pityKnown = false
  }

  const page = ordered.map(({ facts: fact }) => {
    const interval = scope?.intervals.get(fact.record.id)
    return {
      ...fact.record,
      group: group.group,
      ...(interval
        ? { pityAtPull: interval.value, pityBasis: interval.basis }
        : {})
    } satisfies GachaRecord
  }).reverse()

  return { stat, records: page, top: page, topAndSecond: page }
}

function computeCharacterScope(
  facts: readonly RecordFacts[],
  _rule: EndfieldRule
): ScopeResult & { claimCount?: number } {
  const ordered = orderFacts(facts)
  if (!ordered || ordered.length === 0) {
    return {
      topPity: 0,
      topPityKnown: false,
      topPityBasis: 'unknown',
      secondPity: 0,
      secondPityKnown: false,
      secondPityBasis: 'unknown',
      lastTopName: null,
      lastTopTime: null,
      lastSecondName: null,
      lastSecondTime: null,
      intervals: new Map()
    }
  }

  const intervals = coverageIntervals(ordered)
  const newest = ordered[ordered.length - 1].facts
  const values = new Map<string, { value: number; basis: GachaPityBasis }>()
  let paidSinceTop = 0
  let paidSinceSecond = 0
  let lastPaidTop = -1
  let lastPaidSecond = -1
  let lastTopName: string | null = null
  let lastTopTime: string | null = null
  let lastSecondName: string | null = null
  let lastSecondTime: string | null = null
  let unknownSinceTop = false
  let unknownSinceSecond = false

  ordered.forEach((item, index) => {
    const fact = item.facts
    if (fact.rank >= TOP_RANK) {
      lastTopName = fact.record.itemName || lastTopName
      lastTopTime = fact.record.time
    }
    if (fact.rank >= SECOND_RANK) {
      lastSecondName = fact.record.itemName || lastSecondName
      lastSecondTime = fact.record.time
    }
    if (fact.free !== false) {
      if (fact.free === undefined) {
        unknownSinceTop = true
        unknownSinceSecond = true
      }
      return
    }

    paidSinceTop++
    paidSinceSecond++
    if (fact.rank >= TOP_RANK) {
      if (lastPaidTop >= 0 && !unknownSinceTop) {
        const interval = intervalBasis(
          ordered, intervals, lastPaidTop, index, fact
        )
        if (interval) {
          values.set(fact.record.id, { value: paidSinceTop, basis: interval })
        }
      }
      paidSinceTop = 0
      lastPaidTop = index
      unknownSinceTop = false
    }
    if (fact.rank >= SECOND_RANK) {
      if (lastPaidSecond >= 0 && !unknownSinceSecond) {
        const interval = intervalBasis(
          ordered, intervals, lastPaidSecond, index, fact
        )
        if (interval) {
          const existing = values.get(fact.record.id)
          if (!existing || fact.rank < TOP_RANK) {
            values.set(fact.record.id, { value: paidSinceSecond, basis: interval })
          }
        }
      }
      paidSinceSecond = 0
      lastPaidSecond = index
      unknownSinceSecond = false
    }
  })

  // A newest row that is itself a determinate paid drop directly proves the
  // current counter is 0: no later row is recorded, so no coverage range is
  // needed. Free or batch rows cannot prove the position of the drop.
  const newestDropProvesZero = (threshold: number): boolean =>
    newest.official && newest.free === false && newest.freeKnown &&
    newest.rankKnown && newest.rank >= threshold && newest.single

  const relevantTop = ordered.slice(lastPaidTop + 1)
  const relevantSecond = ordered.slice(lastPaidSecond + 1)
  const topObserved = observedRelevant(relevantTop)
  const secondObserved = observedRelevant(relevantSecond)
  const topKnown = newestDropProvesZero(TOP_RANK) || (
    lastPaidTop >= 0 && newest.seq !== undefined &&
    ordered[lastPaidTop].facts.seq !== undefined &&
    officialRange(ordered.slice(lastPaidTop), intervals, newest.seq,
      ordered[lastPaidTop].facts.seq)
  )
  const secondKnown = newestDropProvesZero(SECOND_RANK) || (
    lastPaidSecond >= 0 && newest.seq !== undefined &&
    ordered[lastPaidSecond].facts.seq !== undefined &&
    officialRange(ordered.slice(lastPaidSecond), intervals, newest.seq,
      ordered[lastPaidSecond].facts.seq)
  )

  return {
    topPity: paidSinceTop,
    topPityKnown: topKnown,
    topPityBasis: topKnown ? 'official' : topObserved ? 'observed' : 'unknown',
    secondPity: paidSinceSecond,
    secondPityKnown: secondKnown,
    secondPityBasis: secondKnown ? 'official' : secondObserved ? 'observed' : 'unknown',
    lastTopName,
    lastTopTime,
    lastSecondName,
    lastSecondTime,
    intervals: values,
    order: ordered
  }
}

function computeWeaponScope(
  facts: readonly RecordFacts[],
  rule: EndfieldRule
): ScopeResult & { claimCount?: number } {
  const ordered = orderFacts(facts)
  if (!ordered || ordered.length === 0) {
    return {
      topPity: 0,
      topPityKnown: false,
      topPityBasis: 'unknown',
      secondPity: null,
      secondPityKnown: false,
      secondPityBasis: 'unknown',
      lastTopName: null,
      lastTopTime: null,
      lastSecondName: null,
      lastSecondTime: null,
      intervals: new Map(),
      claimCount: 0
    }
  }

  const intervals = coverageIntervals(ordered)
  const itemsPerClaim = rule.family === 'weapon' ? rule.itemsPerClaim : 10
  const descending = [...ordered].reverse()
  const fullClaims = Math.floor(descending.length / itemsPerClaim)
  const partial = descending.slice(fullClaims * itemsPerClaim)
  const chunks: { facts: RecordFacts[]; consecutive: boolean; hasTop: boolean }[] = []
  for (let index = 0; index < fullClaims; index++) {
    const chunk = descending.slice(index * itemsPerClaim, (index + 1) * itemsPerClaim)
    chunks.push({
      facts: chunk.map((item) => item.facts),
      consecutive: consecutiveSeqs(chunk.map((item) => item.facts)),
      hasTop: chunk.some((item) => item.facts.rank >= TOP_RANK)
    })
  }

  const lastTopChunk = chunks.findIndex((chunk) => chunk.hasTop)
  const observed = lastTopChunk >= 0 ? lastTopChunk : fullClaims
  // A partial chunk at the newest end means the latest claim itself is not
  // complete. A partial chunk can only be at the oldest end when at least one
  // full claim exists, so that case does not invalidate the current counter.
  const latestClaimComplete = partial.length === 0 || fullClaims > 0
  const boundariesKnown = chunks.every((chunk) => chunk.consecutive)
  const newestSeq = descending[0]?.facts.seq
  const topFact = lastTopChunk >= 0
    ? chunks[lastTopChunk].facts.find((fact) => fact.rank >= TOP_RANK)
    : partial.find((item) => item.facts.rank >= TOP_RANK)?.facts
  const topKnown = Boolean(
    topFact &&
    newestSeq &&
    topFact.seq &&
    latestClaimComplete &&
    boundariesKnown &&
    weaponRangeOfficial(descending, intervals, newestSeq, topFact.seq)
  )

  const observedComplete = latestClaimComplete && boundariesKnown && fullClaims > 0 &&
    descending.every((item) => item.facts.rankKnown && item.facts.single)
  const values = new Map<string, { value: number; basis: GachaPityBasis }>()
  for (let index = 0; index < chunks.length; index++) {
    if (!chunks[index].hasTop) continue
    let previous = -1
    for (let older = index + 1; older < chunks.length; older++) {
      if (chunks[older].hasTop) {
        previous = older
        break
      }
    }
    if (previous < 0) continue
    const basis = weaponIntervalBasis(chunks, intervals, index, previous)
    if (!basis) continue
    for (const fact of chunks[index].facts) {
      if (fact.rank >= TOP_RANK) {
        values.set(fact.record.id, { value: previous - index, basis })
      }
    }
  }

  return {
    topPity: observed,
    topPityKnown: topKnown,
    topPityBasis: topKnown ? 'official' : observedComplete ? 'observed' : 'unknown',
    secondPity: null,
    secondPityKnown: false,
    secondPityBasis: 'unknown',
    lastTopName: topFact?.record.itemName ?? null,
    lastTopTime: topFact?.record.time ?? null,
    lastSecondName: null,
    lastSecondTime: null,
    intervals: values,
    order: ordered,
    claimCount: fullClaims
  }
}

function intervalBasis(
  ordered: readonly OrderedFacts[],
  intervals: readonly Interval[],
  previous: number,
  current: number,
  currentFact: RecordFacts
): GachaPityBasis | undefined {
  if (previous < 0 || current <= previous) return undefined
  const slice = ordered.slice(previous, current + 1)
  const official = slice.every(({ facts }) => facts.official && facts.seq !== undefined &&
    facts.freeKnown && facts.rankKnown && facts.single) &&
    sameComponent(intervals, ordered[previous].facts.seq, currentFact.seq)
  if (official) return 'official'
  const observed = slice.every(({ facts }) => facts.freeKnown && facts.rankKnown && facts.single)
  return observed ? 'observed' : undefined
}

function weaponIntervalBasis(
  chunks: readonly { facts: RecordFacts[] }[],
  intervals: readonly Interval[],
  current: number,
  previous: number
): GachaPityBasis | undefined {
  if (previous <= current) return undefined
  const slice = chunks.slice(current, previous + 1).flatMap((chunk) => chunk.facts)
  if (slice.some((fact) => !fact.rankKnown || !fact.single)) return undefined
  const currentSeq = chunks[current].facts[0]?.seq
  const previousSeq = chunks[previous].facts[chunks[previous].facts.length - 1]?.seq
  const official = slice.every((fact) => fact.official && fact.seq !== undefined) &&
    sameComponent(intervals, previousSeq, currentSeq)
  return official ? 'official' : 'observed'
}

function weaponRangeOfficial(
  ordered: readonly OrderedFacts[],
  intervals: readonly Interval[],
  newestSeq: string | undefined,
  fromSeq: string | undefined
): boolean {
  if (!newestSeq || !fromSeq) return false
  const relevant = ordered.filter(({ facts }) =>
    facts.seq === undefined || compareDecimal(facts.seq, fromSeq) >= 0)
  if (relevant.length === 0) return false
  if (!relevant.every(({ facts }) => facts.official && facts.seq !== undefined &&
    facts.rankKnown && facts.single)) {
    return false
  }
  return sameComponent(intervals, fromSeq, newestSeq)
}

function officialRange(
  ordered: readonly OrderedFacts[],
  intervals: readonly Interval[],
  newestSeq: string | undefined,
  fromSeq?: string
): boolean {
  if (!newestSeq) return false
  const relevant = fromSeq ? ordered.filter(({ facts }) =>
    facts.seq === undefined || compareDecimal(facts.seq, fromSeq) >= 0) : ordered
  if (relevant.length === 0) return false
  if (!relevant.every(({ facts }) => facts.official && facts.seq !== undefined &&
    facts.freeKnown && facts.rankKnown && facts.single)) return false
  const component = findInterval(intervals, newestSeq)
  if (!component) return false
  if (fromSeq) {
    const start = findInterval(intervals, fromSeq)
    if (!start || start !== component) return false
  }
  return true
}

function observedRelevant(ordered: readonly OrderedFacts[]): boolean {
  return ordered.every(({ facts }) => facts.freeKnown && facts.rankKnown && facts.single)
}

function recordFacts(record: GachaRecord): RecordFacts {
  const extra = record.sourceExtra
  const source = typeof extra?.source === 'string' ? extra.source : ''
  const official = source === 'endfield_official_page'
  const freeValue = extra?.is_free
  const free = typeof freeValue === 'boolean' ? freeValue : undefined
  const freeKnown = free !== undefined &&
    (extra?.free_status_known === true || official)
  const rank = record.rankType
  const rankKnown = Number.isSafeInteger(rank) && rank >= 1 && rank <= TOP_RANK
  const seq = canonicalSeq(record.seq)
  return {
    record,
    seq,
    official,
    free,
    freeKnown,
    rank,
    rankKnown,
    single: record.count === undefined || record.count === 1,
    // Only an official scan can write a trustworthy range, and a valid range
    // must contain the row it is attached to.
    coverage: official ? readCoverage(extra, seq) : undefined,
    poolType: typeof extra?.pool_type === 'string' ? extra.pool_type.trim() : undefined
  }
}

function ruleFor(fact: RecordFacts): EndfieldRule | undefined {
  if (fact.record.gachaType === 'weapon') return WEAPON_RULE
  if (fact.record.gachaType !== 'character') return undefined
  const poolType = fact.poolType
  return poolType && Object.hasOwn(CHARACTER_RULES, poolType)
    ? CHARACTER_RULES[poolType]
    : undefined
}

function scopeKey(
  record: GachaRecord,
  group: string,
  accountScope: string | undefined,
  rule: EndfieldRule
): string {
  if (!accountScope) return `${group}\u0000scope-unknown`
  if (rule.shared) {
    return JSON.stringify(['endfield', record.uid, accountScope, 'character', rule.family])
  }
  return `${group}\u0000${rule.family}`
}

function ruleLabel(rule: EndfieldRule): string {
  return rule.family === 'weapon' ? '武库申领' : rule.label
}

function orderFacts(facts: readonly RecordFacts[]): OrderedFacts[] | undefined {
  if (facts.length === 0) return []
  const allSeq = facts.every((fact) => fact.seq !== undefined)
  if (allSeq) {
    return facts.map((fact, index) => ({ facts: fact, index })).sort((left, right) =>
      compareDecimal(left.facts.seq!, right.facts.seq!) ||
      left.facts.record.id.localeCompare(right.facts.record.id) ||
      left.index - right.index
    )
  }
  const allInstant = facts.every((fact) => isGachaInstant(fact.record.timestampMs))
  if (allInstant) {
    return facts.map((fact, index) => ({ facts: fact, index })).sort((left, right) =>
      (left.facts.record.timestampMs ?? 0) - (right.facts.record.timestampMs ?? 0) ||
      left.facts.record.id.localeCompare(right.facts.record.id) ||
      left.index - right.index
    )
  }
  if (facts.every((fact) => gachaWallTime(fact.record.time) !== undefined)) {
    return facts.map((fact, index) => ({ facts: fact, index })).sort((left, right) =>
      left.facts.record.time.localeCompare(right.facts.record.time) ||
      left.facts.record.id.localeCompare(right.facts.record.id) ||
      left.index - right.index
    )
  }
  return undefined
}

/** A deterministic newest-first display order when a trusted order is unavailable. */
function displayOrder(facts: readonly RecordFacts[]): OrderedFacts[] {
  return facts.map((fact, index) => ({ facts: fact, index })).sort((left, right) => {
    const leftTime = left.facts.record.timestampMs ?? gachaWallTime(left.facts.record.time) ?? 0
    const rightTime = right.facts.record.timestampMs ?? gachaWallTime(right.facts.record.time) ?? 0
    if (leftTime !== rightTime) return leftTime - rightTime
    if (left.facts.record.time !== right.facts.record.time) {
      return left.facts.record.time < right.facts.record.time ? -1 : 1
    }
    return left.facts.record.id.localeCompare(right.facts.record.id) || left.index - right.index
  })
}

function readCoverage(
  extra: Record<string, string | number | boolean> | undefined,
  seq: string | undefined
): Interval | undefined {
  const start = canonicalSeq(extra?.coverage_start_seq)
  const end = canonicalSeq(extra?.coverage_end_seq)
  if (!start || !end || compareDecimal(start, end) > 0) return undefined
  if (!seq || compareDecimal(start, seq) > 0 || compareDecimal(seq, end) > 0) return undefined
  return { start, end }
}

/**
 * Explicit ranges from completed official scans are the only proof that rows
 * between two seq values were read. Legacy official rows without a range stay
 * observations: adjacent storage order, even across a small seq gap, cannot
 * prove that the gap was ever fetched.
 */
function coverageIntervals(ordered: readonly OrderedFacts[]): Interval[] {
  const intervals: Interval[] = []
  for (const { facts } of ordered) {
    if (facts.official && facts.coverage) intervals.push(facts.coverage)
  }
  return mergeIntervals(intervals)
}

function mergeIntervals(intervals: readonly Interval[]): Interval[] {
  const sorted = [...intervals].sort((left, right) => compareDecimal(left.start, right.start))
  const merged: Interval[] = []
  for (const interval of sorted) {
    const last = merged[merged.length - 1]
    if (!last) {
      merged.push({ ...interval })
      continue
    }
    if (compareDecimal(interval.start, incrementDecimal(last.end)) <= 0) {
      if (compareDecimal(interval.end, last.end) > 0) last.end = interval.end
    } else {
      merged.push({ ...interval })
    }
  }
  return merged
}

function findInterval(intervals: readonly Interval[], seq: string | undefined): Interval | undefined {
  if (!seq) return undefined
  return intervals.find((interval) =>
    compareDecimal(interval.start, seq) <= 0 && compareDecimal(seq, interval.end) <= 0
  )
}

function sameComponent(
  intervals: readonly Interval[],
  left: string | undefined,
  right: string | undefined
): boolean {
  const a = findInterval(intervals, left)
  const b = findInterval(intervals, right)
  return Boolean(a && b && a === b)
}

function consecutiveSeqs(item: readonly RecordFacts[]): boolean {
  const seqs = item.map((entry) => entry.seq)
  if (seqs.some((seq) => seq === undefined)) return false
  const sorted = seqs.map((seq) => seq!).sort(compareDecimal)
  for (let index = 1; index < sorted.length; index++) {
    if (compareDecimal(sorted[index], incrementDecimal(sorted[index - 1])) !== 0) return false
  }
  return true
}

function canonicalSeq(value: unknown): string | undefined {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) return undefined
    return String(value)
  }
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (!text || text.length > MAX_SEQ_CHARS || !/^\d+$/.test(text)) return undefined
  return text.replace(/^0+(?=\d)/, '')
}

function compareDecimal(left: string, right: string): number {
  return left.length - right.length || (left < right ? -1 : left > right ? 1 : 0)
}

function incrementDecimal(value: string): string {
  const digits = value.split('')
  let carry = 1
  for (let index = digits.length - 1; index >= 0 && carry; index--) {
    const next = digits[index].charCodeAt(0) - 47
    if (next < 10) {
      digits[index] = String(next)
      carry = 0
    } else {
      digits[index] = '0'
    }
  }
  return carry ? `1${digits.join('')}` : digits.join('')
}
