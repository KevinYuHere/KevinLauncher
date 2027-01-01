import type { DrawPlan } from './drawPlan'
import {
  advanceRadiance, discountCount, featuredPercent, findDrawRule, firstAwardUsed, isBoard, isReplay, radianceChance, targetWeaponChance,
  urgentEarned, weaponEvent, weaponTableEnd
} from './drawRules'

type Mass = Float64Array<ArrayBufferLike>
const rate = (p: DrawPlan, n: number) => n >= p.hard ? 1 :
  Math.min(1, (p.rate + Math.max(0, n - p.soft + 1) * p.step) / 100)

function gold(p: DrawPlan, pity: number): Mass {
  const result = new Float64Array(p.hard - pity + 1)
  // No conditional hazard is defined after surviving the end of the fitted
  // weapon table. Delay this first gold to the published cap for a lower bound.
  if (weaponEvent(p.rule) && pity >= weaponTableEnd) {
    result[p.hard - pity] = 1
    return result
  }
  let remaining = 1
  for (let i = 1; i < result.length; i++) {
    result[i] = remaining * rate(p, i + pity)
    remaining -= result[i]
  }
  return result
}
function sumOf(a: Mass, b: Mass): Mass {
  const out = new Float64Array(a.length + b.length - 1)
  for (let i = 0; i < a.length; i++) {
    if (a[i]) for (let j = 1; j < b.length; j++) out[i + j] += a[i] * b[j]
  }
  return out
}

/** Status of the first 150-pull award is independent of the shared six-star pity. */
function doubleUp(p: DrawPlan): Mass {
  const hard = p.hard
  const second = firstAwardUsed(p)
  const ceiling = Math.max(300, second ? 0 : Math.max(p.progress,150) + hard) + hard - p.progress
  const hits = new Float64Array(ceiling + 1)
  let live = new Float64Array(2 * hard)
  live[p.pity + (second ? hard : 0)] = 1
  for (let i = 1; i <= ceiling; i++) {
    const next = new Float64Array(live.length)
    const n = i + p.progress
    for (let k = 0; k < live.length; ++k) {
      const v = live[k]
      if (!v) continue
      const age = k % hard
      const h = rate(p, age + 1)
      const awarded = k >= hard
      const win = !awarded && n > 150 ? .5 : awarded && n > 300 ? 1 : .25
      hits[i] += v * h * win
      if (age + 1 < hard) next[k+1] += v * (1 - h)
      next[awarded || n > 150 ? hard : 0] += v * h * (1 - win)
    }
    live = next
  }
  return hits
}

/** Propagate pity after a non-target gold, without turning it into a guaranteed win. */
function race(p: DrawPlan, progress: number, pity: number): Mass {
  const single = p.rule === 'single'
  const ceiling = single ? 150 + p.hard : p.rule === 'limited' ? 300 :
    p.rule === 'permit' || p.rule === 'rebuild' || p.rule === 'joint' ? 120 : 80
  const hits = new Float64Array(ceiling - progress + 1)
  let live = new Float64Array(p.hard)
  // An already-earned batch can succeed without spending a regular pull.
  // Free rolls leave both regular counters unchanged.
  const missBatch = (1 - p.rate / 100 * (p.up / 100)) ** 10
  live[pity] = missBatch ** (p.pendingUrgent ?? 0)
  hits[0] = 1 - live[pity]
  for (let n = 1; n < hits.length; n++) {
    const step = progress + n
    const next = new Float64Array(p.hard)
    for (let age = 0; age < p.hard; age++) {
      if (!live[age]) continue
      const h = rate(p, age + 1)
      const hit = single && step > 150 ? 1 : p.up / 100
      if (step === ceiling) hits[n] += live[age]
      else {
        hits[n] += live[age] * h * hit
        if (age + 1 < p.hard) next[age + 1] += live[age] * (1 - h)
        next[0] += live[age] * h * (1 - hit)
      }
    }
    if (urgentEarned(p.rule, step) > urgentEarned(p.rule, step - 1)) {
      for (let i = 0; i < next.length; i++) {
        hits[n] += next[i] * (1 - missBatch)
        next[i] *= missBatch
      }
    }
    live = next
  }
  return hits
}

/** A weapon claim grants ten items. If a six-star is required, promote
 * one item in an otherwise empty batch, with the same featured share.
 * A non-target six-star resets the batch counter, not the featured counter. */
function weaponClaims(p: DrawPlan): Mass {
  const hits = new Float64Array(9 - p.progress / 10)
  const six = p.rate / 100, up = p.up / 100
  const empty = (1 - six) ** 10, ordinaryMiss = (1 - six * up) ** 10
  let live = new Float64Array(4)
  live[p.pity / 10] = 1
  for (let batch = 1; batch < hits.length; batch++) {
    const next = new Float64Array(4)
    for (let age = 0; age < 4; age++) {
      if (batch === hits.length - 1) {
        hits[batch] += live[age]
        continue
      }
      const forced = age === 3
      const missed = ordinaryMiss - (forced ? empty * up : 0)
      hits[batch] += live[age] * (1 - missed)
      next[0] += live[age] * (missed - (forced ? 0 : empty))
      if (!forced) next[age + 1] += live[age] * empty
    }
    live = next
  }
  return hits
}

// Only tile outcomes relevant to a first S are needed. A branch is entered on the roll after landing.
function board(p: DrawPlan): Mass {
  const limit = p.selectorProgress === undefined ? 90 - p.pity : 50 - p.selectorProgress
  const hits = new Float64Array(limit + 1)
  const ordinary = new Float64Array(73)
  for (const square of [2,4,5,7,8,11,13,14,16,19,20,23,25,26,28,31,32,34,35,38,40,43,46,47,50,53,58,60,62]) ordinary[square] = .002
  for (let square = 6; square <= 54; square += 6) ordinary[square] = .03
  for (const square of [57,59,61,63,64,67,68,69,70,71,72]) ordinary[square] = .03
  ordinary[55] = 1
  const altered = ordinary.map((v, square) => v === .03 && ![67,69,71].includes(square) ? 1 : v)
  for (const square of [2,14,26,38,50]) altered[square] = .03
  let state = new Float64Array(73)
  state[p.square] = 1
  for (let n = 1; n < hits.length - 1; n++) {
    const tile = n + p.pity > 70 ? altered : ordinary
    const next = new Float64Array(73)
    for (let i = 0; i < state.length; i++) {
      if (!state[i]) continue
      for (let die = 1; die <= 6; die++) {
        let dest = i + die
        if (i === 16 || i === 43) dest = (i === 16 ? 54 : 63) + die
        else if (i <= 54 && dest > 54) dest -= 54
        else if (i >= 55 && i <= 63 && dest > 63) dest = 18 + dest - 64
        else if (i >= 64 && dest > 72) dest = 45 + dest - 73
        const weight = state[i] / 6
        hits[n] += weight * tile[dest]
        next[dest] += weight * (1 - tile[dest])
      }
    }
    state = next
  }
  hits[hits.length - 1] = state.reduce((a,b) => a+b, 0)
  return hits
}

/** Without Epitomized Path an ordinary or a protected gold can miss repeatedly.
 * Track the joint law of copies and protection, dropping only a sub-1e-13 tail. */
function unboundCounts(p: DrawPlan) {
  const costs = Array.from({length:p.copies}, () => [0])
  let plain = new Float64Array(p.copies), protectedUp = new Float64Array(p.copies)
  ;(p.groupUp ? protectedUp : plain)[0] = 1
  let remaining = 1
  while (remaining > 1e-13) {
    const next = new Float64Array(p.copies), afterMiss = new Float64Array(p.copies)
    for (let i = 0; i < p.copies; i++) {
      const chosen = plain[i] * targetWeaponChance(false, false) + protectedUp[i] * targetWeaponChance(true, false)
      costs[i].push(chosen)
      // Another featured weapon and the target have the same weight.
      next[i] += chosen
      if (i + 1 < p.copies) next[i+1] += chosen
      afterMiss[i] = plain[i] * .25
    }
    plain = next
    protectedUp = afterMiss
    remaining = plain.reduce((s,v,i) => s + v + protectedUp[i], 0)
  }
  return costs.map(values => Float64Array.from(values))
}

/** A successful copy costs one or two golds. Radiance is carried between copies. */
function goldCounts(p: DrawPlan) {
  const ordinary = featuredPercent(p) / 100
  const outcomes: Mass[] = []
  let states = new Map<number, number>([[p.radiance, 1]])
  for (let copy = 0; copy < p.copies; copy++) {
    const next = new Map<number, number>()
    const cost = new Float64Array(2 * (copy + 1) + 1)
    const emit = (n: number, points: number, mass: number) => {
      if (!mass) return
      cost[n] += mass
      const id = n * 10 + points
      next.set(id, (next.get(id) ?? 0) + mass)
    }
    const free = isReplay(p.rule) && p.firstBonus
    for (const [id, v] of states) {
      const n = Math.floor(id / 10), points = id % 10
      if ((free && copy === 0) || (copy === Number(free) && p.guaranteed)) {
        emit(n + 1, points, v)
      } else if (p.rule === 'radiance') {
        const light = radianceChance(points)
        const state = { radiance: points, guaranteed: false }
        if (light) emit(n + 1, advanceRadiance(state, 'radiance').radiance, light * v)
        if (light < 1) {
          emit(n + 1, advanceRadiance(state, 'win').radiance, (1 - light) * v / 2)
          emit(n + 2, advanceRadiance(state, 'miss').radiance, (1 - light) * v / 2)
        }
      } else {
        const win = p.rule === 'ep' ? targetWeaponChance(copy === 0 && p.groupUp, false) : ordinary
        emit(n + 1, points, win * v)
        emit(n + 2, points, (1 - win) * v)
      }
    }
    states = next
    outcomes.push(cost)
  }
  return outcomes
}

/** Compute exact model mass per paid unit, including compulsory bundles. */
export function distributions(p: DrawPlan): Mass[] {
  if (p.claimUnits) return [weaponClaims(p)]
  if (p.rule === 'double') return [doubleUp(p)]
  const bundleCost = findDrawRule(p)?.bundleCost
  if (bundleCost) {
    const rounds = (p.hard - p.progress) / 10
    const out = new Float64Array(rounds * bundleCost + 1)
    let live = 1
    const miss = (1 - p.rate / 100) ** 10
    for (let i = 1; i <= rounds; i++) {
      out[i * bundleCost] = i === rounds && p.rule !== 'novice' ? live : live * (1 - miss)
      live *= miss
    }
    return [out]
  }
  const result: Mass[] = []
  if (isBoard(p.rule)) {
    result.push(board(p))
  } else if (p.rule === 'stableFirst') {
    result.push(gold(p, p.progress))
  } else if (['single','limited','permit','rebuild','joint','arc','arsenal'].includes(p.rule)) {
    let first = race(p, p.progress, p.pity)
    const later = p.copies > 1 ? race(p, 0, 0) : null
    for (let copy = 0; copy < p.copies; copy++) {
      if (copy && later) first = sumOf(first, later)
      result.push(first)
    }
  } else {
    const counts = p.rule === 'unbound' ? unboundCounts(p) : goldCounts(p)
    const regular = gold(p, 0)
    let current = gold(p, p.pity)
    for (const row of counts) {
      let limit = row.length - 1
      while (limit > 0 && !row[limit]) limit--
      result.push(new Float64Array(limit * p.hard - p.pity + 1))
    }
    for (let n = 1; n < counts.at(-1)!.length; n++) {
      if (n > 1 && current.length >= result.at(-1)!.length) break
      if (n > 1) current = sumOf(current, regular)
      counts.forEach((row, index) => {
        if (row[n]) for (let j = 1; j < current.length; j++) result[index][j] += current[j] * row[n]
      })
    }
  }
  const bundle = p.rule === 'arc' || p.rule === 'arsenal'
  const discount = discountCount(p)
  if (!bundle && !discount) return result
  // Pay for the entire discounted ten even if a target appears in its first slot.
  const cost = (n: number) => bundle ? Math.ceil(n / 10) :
    8 * Math.min(discount, Math.ceil(n / 10)) + Math.max(0, n - discount * 10)
  return result.map(row => {
    const converted = new Float64Array(cost(row.length - 1) + 1)
    for (let i = 1; i < row.length; i++) converted[cost(i)] += row[i]
    return converted
  })
}
