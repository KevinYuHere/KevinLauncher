import { distributions } from './drawDistributions'
import {
  discountLimit, drawResources, drawRules, findDrawRule, isReplay, publicGoldLimit, urgentEarned,
  weaponEvent, weaponTableEnd, type DrawRule
} from './drawRules'
export { drawRules } from './drawRules'
import type { GachaPoolStat } from './types'

export interface DrawPlan {
  name: string
  rule: string
  pity: number
  guaranteed: boolean
  radiance: number
  groupUp: boolean
  firstBonus: boolean
  discount: boolean
  progress: number
  square: number
  pendingUrgent?: number
  /** Previously confirmed consecutive featured characters won on a guarantee. */
  bigRun?: number
  /** Use full claims (in multiples of ten pieces). Older plans used individual items. */
  claimUnits?: boolean
  /** Cumulative rolls before collecting the one-time S selector on the standard board. */
  selectorProgress?: number
  discountTens?: number
  spareKeys?: number
  sharedPity?: boolean
  randomUp?: boolean
  copies: number
  tickets: number
  currency: number
  daily: number
  days: number
  extra: number
  /** User-supplied target chance conditional on a non-guaranteed top rarity. */
  up: number
  cost: number
  hard: number
  rate: number
  soft: number
  step: number
}
export function seedPlan(game: string, rule?: DrawRule, pools: GachaPoolStat[] = []): DrawPlan {
  const preset = rule ?? drawRules(game)[0]
  const pool = pools.find(p => p.game === game && preset?.types.includes(p.poolType ?? '') && p.topPityKnown)
  const hard = preset?.hard ?? 100
  return {
    ...(preset?.id === 'arsenal' && { claimUnits:true }),
    name: '', rule: preset?.id ?? 'manual', pity: pool && pool.topPity < hard ? pool.topPity : 0,
    guaranteed: false, radiance: 3, groupUp: false, firstBonus: isReplay(preset?.id ?? ''),
    discount: isReplay(preset?.id ?? ''), progress: 0, square: 0, copies: 1, tickets: 0, currency: 0, daily: 0, days: 0, extra: 0,
    up: preset?.up ?? 100, cost: preset?.cost ?? (preset ? 160 : 1),
    hard, rate: preset?.rate ?? 1, soft: preset?.soft ?? hard, step: preset?.step ?? 0
  }
}

/** A change between weapon planning modes is a course change. The wish
 * counter and the featured-pair guarantee survive, the Fate Point does not. */
export function selectPlan(game: string, id: string, current: DrawPlan, saved: readonly DrawPlan[], pools: GachaPoolStat[]) {
  if (id === current.rule) return current
  const previous = saved.find(p => p.rule === id)
  const switchingCourse = weaponEvent(current.rule) && weaponEvent(id)
  if (previous && !switchingCourse) return previous
  const base = previous ?? seedPlan(id === 'manual' ? '' : game, drawRules(game).find(r => r.id === id), pools)
  const [resource, ticket] = drawResources(game, current.rule)
  const [nextResource, nextTicket] = drawResources(game, id)
  const same = resource === nextResource && nextResource !== nextTicket && id !== 'manual'
  return { ...base, ...(switchingCourse && { pity:current.pity, groupUp:current.groupUp, guaranteed:false }),
    days:current.days, tickets:same && ticket === nextTicket && ticket !== '本池凭证' ? current.tickets : 0,
    currency:same ? current.currency : 0, daily:same ? current.daily : 0, extra:same ? current.extra : 0 }
}

export function validPlan(value: unknown): value is DrawPlan {
  if (!value || typeof value !== 'object') return false
  const p = value as DrawPlan
  const int = (n: number, max: number, min = 0) => Number.isSafeInteger(n) && n >= min && n <= max
  const pct = (n: number) => Number.isFinite(n) && n >= 0 && n <= 100
  const rule = findDrawRule(p)
  return typeof p.name === 'string' && p.name.length <= 40 && typeof p.guaranteed === 'boolean' &&
    (p.rule === 'manual' || !!rule) && (p.rule !== 'unbound' || !p.guaranteed) &&
    int(p.radiance, 9) && int(p.square, 72) &&
    int(p.progress, rule?.progressLimit ?? 0) && (!rule?.firstOnly || p.copies === 1) &&
    (!rule?.bundleCost || p.progress % 10 === 0) &&
    (p.bigRun === undefined || (p.rule === 'radiance' && int(p.bigRun, 3) &&
      (!p.bigRun || p.radiance >= 3 * (p.bigRun + Number(p.guaranteed))))) &&
    (p.claimUnits === undefined || (p.rule === 'arsenal' && typeof p.claimUnits === 'boolean' &&
      (!p.claimUnits || (p.pity % 10 === 0 && p.progress % 10 === 0)))) &&
    (p.selectorProgress === undefined || (p.rule === 'standardBoard' && int(p.selectorProgress, 49) && p.pity <= p.selectorProgress)) &&
    (p.pendingUrgent === undefined || (['permit','rebuild','joint'].includes(p.rule) &&
      int(p.pendingUrgent, urgentEarned(p.rule, p.progress)))) &&
    (p.discountTens === undefined || (['stableFirst','standard','standardBoard'].includes(p.rule) &&
      int(p.discountTens, discountLimit(p.rule, p.progress)))) &&
    (p.spareKeys === undefined || (p.rule === 'arc' && int(p.spareKeys, 9))) &&
    (p.sharedPity === undefined || (p.rule === 'double' && typeof p.sharedPity === 'boolean')) &&
    (p.randomUp === undefined || (rule?.railDirect !== undefined && typeof p.randomUp === 'boolean')) &&
    [p.groupUp, p.firstBonus, p.discount].every(v => typeof v === 'boolean') && int(p.hard, 300, 1) &&
    int(p.pity, p.hard - 1) && int(p.copies, 7, 1) && int(p.soft, p.hard, 1) && pct(p.rate) &&
    pct(p.step) && pct(p.up) && int(p.cost, 1_000_000, 1) && int(p.days, 3650) &&
    [p.daily, p.tickets, p.currency, p.extra].every(n => int(n, 100_000_000))
}

/** Cross-counter conflicts stop a forecast, without rejecting a readable legacy configuration. */
export function drawPlanIssue(p: DrawPlan): string {
  if (p.rule === 'arc' && p.pity > p.progress) return '获得 UP 时两个计数一起归零，未出 UP 件数不能小于 S 级垫抽件数。'
  if (p.selectorProgress !== undefined && p.pity > p.selectorProgress) return '常驻棋盘的当前垫抽不能大于累计掷骰次数。'
  if ((p.rule === 'limited' || p.rule === 'joint') && p.pity > p.progress) return '这个卡池独立计数，当前垫抽不能大于本期已抽次数。'
  if (p.rule === 'arsenal' && p.pity > p.progress) return '本期连续未获六星的进度不能大于武库累计进度。'
  return ''
}

type Resources = Pick<DrawPlan, 'cost' | 'tickets' | 'currency' | 'daily' | 'days' | 'extra' | 'spareKeys'>

/** Build the waiting-time law once. Editing currency or the deadline only queries its CDF. */
export function prepareDrawForecast(p: DrawPlan) {
  if (!validPlan(p)) throw new Error('请检查抽数、保底和概率设置')
  const issue = drawPlanIssue(p)
  if (issue) throw new Error(issue)
  const unbounded = p.rule === 'unbound'
  const guaranteed = !unbounded && p.rule !== 'novice'
  const masses = distributions(p)
  const curves = masses.map(row => {
    let end = row.length - 1
    while (end > 1 && row[end] === 0) end--
    const cdf = new Float64Array(end + 1)
    cdf[0] = row[0]
    for (let i = 1; i <= end; i++) {
      // The sum may round to 1 while there is still an attainable tail.
      cdf[i] = guaranteed && i === end ? 1 : Math.min(1 - Number.EPSILON, cdf[i - 1] + row[i])
    }
    return cdf
  })
  const mass = masses.at(-1)!
  const cumulative = curves.at(-1)!
  const percentile = (q: number) => cumulative.findIndex(value => value + 1e-12 >= q)
  const completion = unbounded ? 1 : cumulative.at(-1)!
  const max = unbounded ? Math.max(1, percentile(.99999)) : cumulative.length - 1
  // Statistical support can end earlier than the guarantee in the game rules.
  const reserve = unbounded ? null : p.rule === 'ep' || p.rule === 'radiance'
    ? publicGoldLimit(p.copies, p.guaranteed, p.rule === 'radiance' ? (p.bigRun ?? 0) : undefined) * p.hard - p.pity : max
  // When the fitted weapon curve has zero surviving mass, only the time
  // of the first gold is unknown. Moving it from latest to earliest shifts
  // every completion CDF by exactly this number of pulls.
  const timingGap = weaponEvent(p.rule) && p.pity >= weaponTableEnd ? p.hard - p.pity - 1 : 0
  const curve = {
    pmf: mass.subarray(0,max+1), cdf: cumulative.subarray(0,max+1), max,
    reserve, timingGap,
    mean: mass.reduce((sum, value, i) => sum + i * value, 0) / completion,
    completion, unbounded, p50: percentile(0.5), p90: percentile(0.9), p95: percentile(0.95)
  }
  const at = (row: Float64Array, n: number) => row[Math.min(row.length - 1, n)]
  return ({ tickets, currency, cost, days, daily, extra, spareKeys }: Resources) => {
    const balance = currency + (p.rule === 'arc' ? (spareKeys ?? 0) * (cost / 10) : 0)
    const available = tickets + Math.floor(balance / cost)
    const income = days * daily + extra
    const budget = tickets + Math.floor((balance + income) / cost)
    const byCopy = curves.map(row => at(row, budget))
    return { ...curve, available, budget, income, byCopy,
      byCopyUpper: timingGap ? curves.map(row => at(row, budget + timingGap)) : byCopy,
      chance: at(cumulative, budget), nowChance: at(cumulative, available),
      chanceUpper: at(cumulative, budget + timingGap), nowChanceUpper: at(cumulative, available + timingGap),
      missing: reserve === null ? null : Math.max(0, (reserve - tickets) * cost - balance - income) }
  }
}

export function drawForecast(p: DrawPlan) {
  return prepareDrawForecast(p)(p)
}
