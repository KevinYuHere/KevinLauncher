import { describe, expect, it } from 'vitest'
import { drawForecast, drawRules, seedPlan, validPlan, prepareDrawForecast } from '../src/shared/drawPlan'
import { accountKey, accountOptions, checkDrawHealth, parseAccountKey } from '../src/shared/drawAccounts'
import { changeDrawPlan } from '../src/main/gacha/drawPlanStore'
import type { AppEntry } from '../src/shared/types'
import { advanceRadiance } from '../src/shared/drawRules'
import { GachaIndex } from '../src/main/gacha/gachaIndex'

describe('waiting time for target drops', () => {
  it('reuses the distribution across budget changes and keeps copy probabilities in sync for every preset', () => {
    for (const game of ['genshin','starrail','zzz','arknights','endfield','nte','petitplanet']) {
      for (const rule of drawRules(game)) {
        const plan = { ...seedPlan(game, rule), copies: rule.firstOnly ? 1 : 3 }
        const lookup = prepareDrawForecast(plan)
        const baseline = lookup(plan)
        for (const tickets of [0,1,baseline.p50,baseline.max-1,baseline.max,9999].filter(n => n >= 0)) {
          const result = lookup({ ...plan, tickets })
          expect(result.pmf).toBe(baseline.pmf)
          expect(result.cdf).toBe(baseline.cdf)
          expect(result.chance).toBe(result.byCopy.at(-1))
          expect(result.chance).toBe(result.nowChance)
          if (tickets < baseline.max || baseline.unbounded) expect(result.chance).toBeLessThan(1)
          else expect(result.chance).toBe(baseline.completion)
        }
      }
    }
  })
  it('has exact small-model mass and cumulative probabilities without sampling', () => {
    // Two-pull pity, 50% base rate, 50/50: 0.5 F + 0.5 F * F.
    const result = drawForecast({ ...seedPlan('manual'), rate: 50, soft: 2, hard: 2, up: 50, tickets: 2 })
    expect(Array.from(result.pmf)).toEqual([0, .25, .375, .25, .125])
    expect(Array.from(result.cdf)).toEqual([0, .25, .625, .875, 1])
    expect(result.chance).toBe(.625)
    expect(result.p50).toBe(2)
    expect(result.p90).toBe(4)
    expect(result.mean).toBe(2.25)
  })
  it('applies the existing guarantee and pity only to the first target', () => {
    const result = drawForecast({ ...seedPlan('manual'), hard: 3, rate: 0, soft: 3, up: 50, cost: 160,
      copies: 2, pity: 2, guaranteed: true, tickets: 4, currency: 159, days: 2, daily: 160, extra: 1 })
    expect(result.max).toBe(7)
    expect(result.pmf[4]).toBe(.5)
    expect(result.pmf[7]).toBe(.5)
    expect(result.nowChance).toBe(.5)
    expect(result.chance).toBe(1)
    expect(result.byCopy).toEqual([1, 1])
    expect(result.missing).toBe(0)
  })
  for (const game of ['genshin', 'starrail', 'zzz']) {
    for (const rule of drawRules(game)) it(game + '/' + rule.id + ' conserves mass and orders quantiles', () => {
      const p = seedPlan(game, rule)
      if (rule.id === 'novice') {
        const f = drawForecast({ ...p, tickets:16 })
        expect(f.chance).toBeCloseTo(1 - .994 ** 20, 12)
        expect(f.completion).toBe(f.chance)
        expect(f.p50).toBe(-1)
        return
      }
      const f = drawForecast({ ...p, copies: rule.firstOnly ? 1 : 7, pity: rule.bundleCost ? 0 : 5 })
      expect(f.chance).toBe(0)
      expect(f.pmf.reduce((a,b) => a+b, 0)).toBeCloseTo(1, rule.id === 'unbound' ? 4 : 11)
      expect(f.p50).toBeLessThanOrEqual(f.p90)
      expect(f.p90).toBeLessThanOrEqual(f.p95)
      expect(f.p95).toBeLessThanOrEqual(f.max)
      const reserve = rule.id === 'ep' ? 14 * 80 - 5 : rule.id === 'radiance' ? 13 * 90 - 5 : f.max
      expect(f.missing).toBe(rule.id === 'unbound' ? null : p.cost * reserve)
    })
  }
  it('rejects unbounded state space and invalid chances', () => {
    const base = seedPlan('custom')
    for (const patch of [{ cost: 0 }, { copies: 15 }, { hard: 500 }, { pity: 100 }, { rate: NaN },
      { step: Infinity }, { days: -1 }, { tickets: 1.5 }, { up: 101 }]) {
      expect(validPlan({ ...base, ...patch })).toBe(false)
    }
  })
  it.each([
    ['genshin', 'radiance', 93.45], ['genshin', 'ep', 86.53], ['starrail','actor',89.55],
    ['starrail','weapon',65.09], ['zzz','replay',60.56], ['zzz','echo',48.33],
    ['arknights','single',66.16], ['arknights','limited',95.74], ['nte','board',52.71],
    ['nte','arc',6.153], ['endfield','permit',79.29], ['endfield','rebuild',77.83], ['endfield','arsenal',5.54]
  ] as const)('matches the independently published mean for %s %s', (game, id, expected) => {
    const p = seedPlan(game, drawRules(game).find(x => x.id === id))
    // The published community mean for weapons uses 40/80 individual items.
    const f = drawForecast(id === 'arsenal' ? { ...p, claimUnits:false } : p)
    expect(f.mean).toBeCloseTo(expected, 2)
    expect(f.pmf.reduce((a,b) => a+b, 0)).toBeCloseTo(1, 10)
  })
  it('propagates radiance between successes, retaining it through a guaranteed gold', () => {
    const p = seedPlan('genshin')
    for (const [radiance, chance] of [[0,.5],[3,.5],[6,.505],[7,.525],[8,.625],[9,1]]) {
      expect(drawForecast({ ...p, radiance, pity: 89, tickets: 1 }).chance).toBeCloseTo(chance, 10)
    }
    expect(drawForecast({ ...p, copies: 7 }).mean).toBeCloseTo(636.04, 2)
    expect(drawForecast({ ...p, copies: 2, radiance: 9, guaranteed: true }).max).toBe(180)
  })
  it('keeps group protection, fate and chronicled wish independent', () => {
    const weapon = seedPlan('genshin', drawRules('genshin')[1])
    const p = { ...weapon, pity: 76, tickets: 1 }
    expect(drawForecast(p).chance).toBeCloseTo(.375)
    expect(drawForecast({ ...p, groupUp: true }).chance).toBeCloseTo(.5)
    expect(drawForecast({ ...p, guaranteed: true }).chance).toBe(1)
    const chronicle = seedPlan('genshin', drawRules('genshin')[2])
    expect(drawForecast({ ...chronicle, radiance: 9, pity: 89, tickets: 1 }).chance).toBe(.5)
  })
  it('does not invent a fixed guarantee without Epitomized Path', () => {
    const weapon = seedPlan('genshin',drawRules('genshin').find(r=>r.id==='unbound'))
    const f = drawForecast({...weapon,tickets:154})
    expect(f.mean).toBeCloseTo(133.13,2)
    expect(f.chance).toBeLessThan(1)
    expect(f.missing).toBeNull()
    expect(f.cdf[f.max]).toBeGreaterThanOrEqual(.99999)
    expect(f.cdf[f.max-1]).toBeLessThan(.99999)
    expect(drawForecast({...weapon,pity:76,tickets:1,groupUp:true}).chance).toBe(.5)
    expect(drawForecast({...weapon,pity:76,tickets:1}).chance).toBe(.375)
    expect(drawForecast({...weapon,tickets:50000}).chance).toBeLessThan(1)
    expect(drawForecast({...weapon,copies:2}).mean).toBeCloseTo(f.mean*2,8)
  })
  it('retains a ZZZ guarantee behind a first-choice bonus and charges the first ten as a bundle', () => {
    const p = seedPlan('zzz', drawRules('zzz').find(r => r.id === 'echo'))
    const f = drawForecast({ ...p, copies: 2, guaranteed: true, pity: 79 })
    expect(f.max).toBe(79)
    expect(f.cdf[7]).toBe(0)
    expect(f.cdf[8]).toBeGreaterThan(0)
  })
  it('replays golds, including the guaranteed gold between two small pity losses', () => {
    let state = { radiance:3, guaranteed:false }
    for (const outcome of ['miss','guaranteed','win','miss','guaranteed'] as const) state = advanceRadiance(state,outcome)
    expect(state).toEqual({radiance:7,guaranteed:false})
    expect(advanceRadiance(state,'radiance')).toEqual({radiance:3,guaranteed:false})
    expect(() => advanceRadiance(advanceRadiance(state,'miss'),'radiance')).toThrow()
    expect(() => advanceRadiance({...state,radiance:9},'win')).toThrow()
  })
  it('counts the two different 150/300 awards independently of six-star pity', () => {
    const plan = seedPlan('arknights',drawRules('arknights').find(r=>r.id==='double'))
    const f = drawForecast(plan)
    expect(f.mean).toBeCloseTo(119.67,2)
    expect(f.cdf[300]).toBeCloseTo(.9318,4)
    expect(f.max).toBe(399)
    expect(drawForecast({...plan,pity:98,progress:150,tickets:1}).chance).toBe(.5)
    expect(drawForecast({...plan,pity:98,progress:300,tickets:1,groupUp:true}).chance).toBe(1)
  })
  it('does not force success at the end of the Genshin newcomer banner', () => {
    const plan = seedPlan('genshin',drawRules('genshin').find(r=>r.id==='novice'))
    expect(drawForecast({...plan,tickets:7}).chance).toBe(0)
    expect(drawForecast({...plan,tickets:8}).chance).toBeCloseTo(.0584,4)
    expect(drawForecast({...plan,tickets:10000,progress:10}).chance).toBeCloseTo(.0584,4)
    expect(validPlan({...plan,progress:5})).toBe(false)
  })
  it('uses whole bundles and does not treat a Petit set-piece as a guarantee of a full set', () => {
    const beginner = seedPlan('starrail',drawRules('starrail').find(r=>r.id==='departure'))
    expect(drawForecast({...beginner,progress:40,tickets:7}).chance).toBe(0)
    expect(drawForecast({...beginner,progress:40,tickets:8}).chance).toBe(1)
    const piece = seedPlan('petitplanet')
    expect(1 / drawForecast(piece).mean).toBeCloseTo(.135654,6)
    expect(drawForecast({...piece,pity:9,tickets:1,copies:2}).chance).toBe(0)
    expect(validPlan({...piece,rate:50})).toBe(false)
  })
  it('distinguishes retrieval age from the last pull', () => {
    const summary = new GachaIndex([]).stats()
    const account = { first: '2020', last: '2020', uid: '1', key: '1', conflicts: 0, synced: 1000 }
    expect(checkDrawHealth(account, summary, 2000)).toEqual([])
    expect(checkDrawHealth(account, summary, 161 * 86400000).join('')).toContain('过期')
  })
})

describe('saved budgets by owner', () => {
  const uid = accountKey('genshin','100001')
  const anonymous = accountKey('genshin', '')
  const server = accountKey('endfield', '100001', 'Asia')
  const second = accountKey('genshin', '100002')
  it('reopens budgets that predate synchronization or outlive a single UID clear without adding history', () => {
    const entry = { addonId: 'genshin' } as AppEntry
    const plan = seedPlan('genshin')
    const other = seedPlan('genshin',drawRules('genshin')[1])
    for (const account of [anonymous, uid, second]) changeDrawPlan(entry, account, plan.rule, plan)
    changeDrawPlan(entry, anonymous, other.rule, other)
    const history = [{ key: uid, uid:'100001', first:'', last:'', conflicts:0 }]
    expect(accountOptions('genshin', history, entry.drawPlans)).toEqual([
      { value: uid, label: 'UID 100001' }, { value: anonymous, label: '未记录 UID · 仅预算' },
      { value: second, label: 'UID 100002 · 仅预算' }
    ])
    expect(accountOptions('genshin', history)).toHaveLength(1)
    expect(accountOptions('endfield', [], entry.drawPlans)).toHaveLength(0)
    changeDrawPlan(entry, anonymous, other.rule, null)
    expect(entry.drawPlans?.length).toBe(3)
    changeDrawPlan(entry, anonymous, plan.rule, null)
    expect(entry.drawPlans?.map(p => p.account)).toEqual([uid, second])
    expect(history).toHaveLength(1)
  })
  it('checks the full canonical account tuple and the selected game at the store boundary', () => {
    const entry = { addonId: 'genshin' } as AppEntry
    const plan = seedPlan('genshin')
    expect(parseAccountKey(server,'endfield')).toEqual({ uid:'100001', server:'Asia' })
    for (const key of [server, '["genshin",123,null]', '["genshin",', '["genshin","1",null,0]', uid+' ']) {
      expect(() => changeDrawPlan(entry, key, plan.rule, plan)).toThrow('抽卡账号')
    }
    expect(() => changeDrawPlan(entry, uid, plan.rule, seedPlan('starrail'))).toThrow('卡池')
    expect(entry.drawPlans).toBeUndefined()
  })
})
