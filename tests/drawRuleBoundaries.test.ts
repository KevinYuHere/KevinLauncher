import { describe, expect, it } from 'vitest'
import { drawForecast, drawRules, prepareDrawForecast, seedPlan, selectPlan, validPlan, type DrawPlan } from '../src/shared/drawPlan'
import { advanceRadiance, confirmedStreak, firstAwardUsed, matchesDrawRule, radianceChance, smallPityUpChance } from '../src/shared/drawRules'
import { accountKey } from '../src/shared/drawAccounts'
import { changeDrawPlan } from '../src/main/gacha/drawPlanStore'
import type { AppEntry, GachaPoolStat } from '../src/shared/types'

function plan(game: string, id: string, changes: Partial<DrawPlan> = {}) {
  const rule = drawRules(game).find(r => r.id === id)
  if (!rule) throw new Error('Missing preset: ' + game + '/' + id)
  return { ...seedPlan(game, rule), ...changes }
}

describe('Capturing Radiance probabilities and public guarantee', () => {
  it.each([0,0,0,0,0,0,.01,.05,.25,1].map((chance,score) => [score,chance]))(
    'distinguishes the animation, next gold and next pull at score %d', (score, chance) => {
      const p = plan('genshin','radiance',{radiance:score,tickets:1})
      expect(radianceChance(score)).toBe(chance)
      expect(smallPityUpChance(score)).toBe(chance + (1 - chance) / 2)
      expect(drawForecast(p).chance).toBeCloseTo(.006 * (chance + (1 - chance) / 2), 14)
      expect(drawForecast({...p,pity:89}).chance).toBeCloseTo(.5 + .5 * chance, 14)
      expect(drawForecast({...p,pity:89,guaranteed:true}).chance).toBe(1)
    })
  it('keeps the score after a guarantee, resets on a capture and clamps extreme changes', () => {
    expect(advanceRadiance({radiance:1,guaranteed:false},'win')).toEqual({radiance:0,guaranteed:false})
    const miss = advanceRadiance({radiance:8,guaranteed:false},'miss')
    expect(miss).toEqual({radiance:9,guaranteed:true})
    const win = advanceRadiance(miss,'guaranteed')
    expect(win).toEqual({radiance:9,guaranteed:false})
    expect(advanceRadiance(win,'radiance')).toEqual({radiance:3,guaranteed:false})
    const p = plan('genshin','radiance',{radiance:9, guaranteed:true, tickets:3, pity:89, copies:3})
    expect(drawForecast(p).chance).toBeCloseTo(.006 * .006 * .5,14)
  })
  it('counts completed losses only and never relies on an early statistical trigger for the reserve', () => {
    expect(confirmedStreak(1,['miss'])).toBe(1)
    expect(confirmedStreak(1,['miss','guaranteed','miss','guaranteed'])).toBe(3)
    expect(confirmedStreak(2,['win'])).toBe(0)
    expect(confirmedStreak(3,['radiance'])).toBe(0)
    const p = plan('genshin','radiance',{radiance:9})
    expect(drawForecast(p)).toMatchObject({ max:90, reserve:180 })
    expect(drawForecast({...p,bigRun:3})).toMatchObject({ max:90, reserve:90 })
    expect(drawForecast({...p,copies:4,pity:10}).reserve).toBe(620)
    expect(drawForecast({...p,bigRun:2,guaranteed:true,copies:2}).reserve).toBe(180)
    expect(validPlan({...p,bigRun:3,guaranteed:true})).toBe(false)
    expect(validPlan({...p,bigRun:1,radiance:2})).toBe(false)
    expect(validPlan({...p,bigRun:4})).toBe(false)
  })
  it('uses only the selected title and proven shared counter from history', () => {
    const pool = {game:'genshin',poolType:'400',topPity:68,topPityKnown:true} as GachaPoolStat
    expect(seedPlan('genshin',undefined,[{...pool,game:'zzz',topPity:1},pool]).pity).toBe(68)
    expect(seedPlan('genshin',undefined,[{...pool,topPityKnown:false}]).pity).toBe(0)
    expect(seedPlan('genshin',drawRules('genshin')[1],[pool]).pity).toBe(0)
  })
})

describe('Weapon course and group protection', () => {
  it('charges for the public 80+80 cap even when the fitted CDF reaches 1 earlier', () => {
    const p = plan('genshin','ep',{tickets:154})
    expect(drawForecast(p)).toMatchObject({max:154, reserve:160, chance:1, missing:960})
    expect(drawForecast({...p,copies:7,pity:11}).reserve).toBe(14*80-11)
    expect(drawForecast({...p,guaranteed:true,pity:20})).toMatchObject({max:57,reserve:60})
    expect(drawForecast({...p,pity:76,groupUp:true,tickets:1}).chance).toBe(.5)
    expect(drawForecast({...p,pity:76,guaranteed:true,tickets:1}).chance).toBe(1)
  })
  it('consumes both guarantees once, even with several targets', () => {
    const p = plan('genshin','ep',{pity:79,groupUp:true,guaranteed:true,tickets:2,copies:2})
    const [first,second] = drawForecast(p).byCopy
    expect(first).toBe(1)
    expect(second).toBeCloseTo(.007*.375,14)
    expect(drawForecast(p).reserve).toBe(161)
    expect(drawForecast({...p,guaranteed:false}).chance).toBeCloseTo(.5 * .007 * .375,14)
    expect(drawForecast({...p,rule:'unbound',guaranteed:false}).chance).toBeCloseTo(.5 * .007 * .375,14)
  })
  it.each([77,78,79])('bounds the first wait when the fitted law cannot be conditioned at %d', pity => {
    const p = plan('genshin','ep',{pity,guaranteed:true,tickets:1})
    const f = drawForecast(p)
    expect(f.timingGap).toBe(79-pity)
    expect(f.chance).toBe(pity === 79 ? 1 : 0)
    expect(f.chanceUpper).toBe(1)
    expect(drawForecast({...p,tickets:0}).chanceUpper).toBe(0)
    expect(drawForecast({...p,tickets:80-pity}).chance).toBe(1)
    const next = drawForecast({...p, copies:2, tickets:2})
    expect(next.chanceUpper).toBeCloseTo(.007 * .375,14)
    expect(next.byCopyUpper[1]).toBe(next.chanceUpper)
    expect(drawForecast({...p,rule:'unbound',guaranteed:false}).chanceUpper).toBe(.375)
  })
  it('rejects stale fate when unbinding and reselecting, keeping shared pity and UP protection', () => {
    const old = plan('genshin','ep',{guaranteed:true,pity:35,groupUp:true,currency:4880,tickets:12})
    const free = selectPlan('genshin','unbound',old,[plan('genshin','unbound')],[])
    expect(free).toMatchObject({pity:35,groupUp:true,guaranteed:false,currency:4880,tickets:12})
    const selected = selectPlan('genshin','ep',{...free,pity:43},[old],[])
    expect(selected).toMatchObject({pity:43,groupUp:true,guaranteed:false})
    expect(drawForecast({...selected,pity:79,tickets:1,currency:0}).chance).toBe(.5)
  })
  it('keeps Chronicled Wish separate from both weapon and character mechanics', () => {
    const p = plan('genshin','chronicle',{pity:89,groupUp:true,radiance:9,tickets:1})
    expect(drawForecast(p).chance).toBe(.5)
    expect(drawForecast({...p,guaranteed:true}).chance).toBe(1)
    expect(drawForecast({...p,copies:2,guaranteed:true,tickets:2}).chance).toBeCloseTo(.003,14)
  })
})

describe('Different game / banner mechanics', () => {
  it.each([
    ['starrail','actor',.5625],['starrail','weapon',.78125],['starrail','crossover',.5],
    ['starrail','crossoverCone',.75],['zzz','actor',.5],['zzz','weapon',.75],['zzz','bangboo',1]
  ] as const)('checks the conditional hit share for %s/%s', (game,id,chance) => {
    const p = plan(game,id)
    expect(drawForecast({...p,pity:p.hard-1,tickets:1}).chance).toBe(chance)
  })
  it('counts a possible second route into the featured item only once per small pity', () => {
    const c = plan('starrail','crossover',{pity:89,tickets:1,randomUp:true})
    const w = plan('starrail','crossoverCone',{pity:79,tickets:1,randomUp:true})
    expect(drawForecast(c).chance).toBe(.5625)
    expect(drawForecast(w).chance).toBe(.78125)
    expect(drawForecast({...c,guaranteed:true}).chance).toBe(1)
    expect(drawForecast(plan('starrail','actor',{pity:89,tickets:1,randomUp:false})).chance).toBe(.5)
    expect(validPlan(plan('zzz','actor',{randomUp:true}))).toBe(false)
  })
  it('does not mix plans with the same short name or let a standard discount bleed into a different game', () => {
    const p = plan('zzz','actor')
    expect(matchesDrawRule(p,'starrail')).toBe(false)
    expect(matchesDrawRule(plan('arknights','anySix'),'endfield')).toBe(false)
    const entry = {addonId:'genshin'} as AppEntry
    expect(()=>changeDrawPlan(entry,accountKey('genshin','1'),'standard',plan('zzz','standard',{discountTens:1}))).toThrow()
    expect(entry.drawPlans).toBeUndefined()
  })
  it('retains individual searches before the ZZZ first S and charges a selected ten in full', () => {
    const p = plan('zzz','stableFirst',{progress:49,tickets:1})
    expect(drawForecast(p)).toMatchObject({max:1,chance:1})
    expect(drawForecast({...p,discountTens:1})).toMatchObject({max:8,chance:0})
    const q = plan('zzz','standard',{pity:89,tickets:7,discountTens:1})
    expect(drawForecast(q)).toMatchObject({max:8,chance:0})
    expect(drawForecast({...q,tickets:8}).chance).toBe(1)
    expect(validPlan({...q,discountTens:6})).toBe(false)
    expect(drawForecast({...p,progress:1,discountTens:0}).max).toBe(49)
  })
  it('uses the award history only when the Arknights shared counter allows it', () => {
    const p = plan('arknights','double',{progress:260,pity:2})
    expect(firstAwardUsed(p)).toBe(true)
    expect(firstAwardUsed({...p,sharedPity:true})).toBe(false)
    expect(firstAwardUsed({...p,progress:152})).toBe(false)
    expect(firstAwardUsed({...p,progress:153})).toBe(true)
    expect(drawForecast({...p,tickets:70}).chance).toBeGreaterThan(drawForecast({...p,sharedPity:true,tickets:70}).chance)
  })
  it.each([['permit',1,.004],['rebuild',3,.004],['joint',1,.002]] as const)(
    '%s counts earned free draws once without advancing either paid counter', (id,count,hit) => {
      const p = plan('endfield',id,{progress:30*count,pendingUrgent:count})
      const f = drawForecast(p)
      expect(f.pmf[0]).toBeCloseTo(1-(1-hit)**(10*count),13)
      expect(f.chance).toBe(f.pmf[0])
      expect(f.cdf[1]).toBeCloseTo(1-(1-hit)**(10*count+1),13)
      expect(f.reserve).toBe(120-30*count)
      expect(drawForecast({...p,progress:29,pendingUrgent:0,tickets:1}).chance).toBeCloseTo(1-(1-hit)**11,13)
      expect(drawForecast({...p,pendingUrgent:0}).chance).toBe(0)
      expect(validPlan({...p,pendingUrgent:count+1})).toBe(false)
    })
  it('uses claim boundaries, keeps older piece-mode budgets and charges the eighth claim only once', () => {
    const p = plan('endfield','arsenal',{tickets:1})
    expect(drawForecast(p).chance).toBeCloseTo(1-.99**10,13)
    expect(drawForecast({...p,pity:30,progress:30}).chance).toBeCloseTo(1-.99**10+.25*.96**10,13)
    expect(drawForecast({...p,progress:70}).chance).toBe(1)
    expect(validPlan({...p,pity:31})).toBe(false)
    expect(validPlan({...p,claimUnits:undefined,pity:31})).toBe(true)
    expect(drawForecast({...p,claimUnits:undefined}).mean).toBeCloseTo(5.54,2)
    expect(drawForecast(p).mean).toBeCloseTo(5.54730,5)
  })
  it.each([['nte','arc'],['arknights','limited'],['endfield','joint'],['endfield','arsenal']] as const)(
    'keeps inconsistent legacy %s/%s counters readable but requests correction before saving or forecasting', (game,id) => {
      const old = plan(game,id,{pity:10,progress:0})
      const entry = {addonId: game} as AppEntry
      expect(validPlan(old)).toBe(true)
      expect(()=>drawForecast(old)).toThrow()
      expect(()=>changeDrawPlan(entry,accountKey(game,''),id,old)).toThrow()
      expect(entry.drawPlans).toBeUndefined()
    })
  it('counts only whole arc ten-pulls but can pay the difference with spare keys', () => {
    const p = plan('nte','arc',{spareKeys:9,currency:159,extra:1})
    const lookup = prepareDrawForecast(p)
    expect(lookup(p)).toMatchObject({available:0,budget:1,nowChance:0,missing:11200})
    expect(lookup(p).chance).toBeCloseTo(1-.9925**10,13)
    expect(lookup({...p,spareKeys:0}).chance).toBe(0)
    expect(validPlan({...p,spareKeys:10})).toBe(false)
  })
  it('keeps the optional 50-roll selector independent of the current standard-board pity', () => {
    const p = plan('nte','standardBoard',{pity:3,selectorProgress:49,tickets:1})
    expect(drawForecast(p)).toMatchObject({chance:1,max:1})
    expect(drawForecast({...p,selectorProgress:undefined}).max).toBe(87)
    expect(drawForecast({...p,discountTens:1})).toMatchObject({chance:0,max:8})
    expect(validPlan({...p,pity:4,selectorProgress:3})).toBe(false)
    expect(validPlan({...p,rule:'board'})).toBe(false)
  })
})
