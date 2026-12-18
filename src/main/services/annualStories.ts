import type { AnnualGame, AnnualGroup, AnnualReport, AnnualSpan } from '@shared/annualReport'
import { dayKey } from './playTimeStats'

export const daysBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86400000

export function streak(days: string[]) {
  let first = 0, best = 0, end = 0
  for (let i = 0; i < days.length; i++) {
    if (i && daysBetween(days[i - 1], days[i]) !== 1) first = i
    if (i - first + 1 > best) {
      best = i - first + 1
      end = i
    }
  }
  return best ? { days: best, first: days[end - best + 1], last: days[end] } : undefined
}

function frequency() {
  const groups = new Map<string, AnnualGroup>()
  return {
    add(ids: string[], day: string) {
      const key = JSON.stringify(ids)
      const group = groups.get(key)
      if (group) group.days.push(day)
      else groups.set(key, { ids, days: [day] })
    },
    sorted: () => [...groups.values()].sort((a,b) => b.days.length - a.days.length)
  }
}

function local(t: number) {
  const d = new Date(t)
  return dayKey(d) + 'T' + [d.getHours(), d.getMinutes()].map(n => String(n).padStart(2, '0')).join(':')
}

export function annualStories(games: AnnualGame[], intervals: Map<string, AnnualSpan[]>, days: string[]) {
  const common = frequency(), combo = frequency(), solo = frequency(), relay = frequency()
  const crowded: AnnualReport['stories']['crowded'] = []
  const reunions: AnnualReport['stories']['reunions'] = []
  const marathons: AnnualReport['stories']['marathons'] = []
  let multi = 0
  for (const day of days) {
    const ids = games.filter(g => g.byDay[day]).map(g => g.id)
    if (ids.length === 1) solo.add(ids, day)
    if (ids.length < 2) continue
    multi++
    if (ids.length > (crowded[0]?.ids.length ?? 0)) crowded.length = 0
    if (!crowded.length || ids.length === crowded[0].ids.length) crowded.push({day, ids})
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) common.add([ids[i], ids[j]], day)
    }
    if (ids.length >= 3) combo.add(ids, day)
  }
  const spans: {id:string; a:number; b:number}[] = []
  for (const { id, byDay } of games) {
    const active = Object.keys(byDay).sort()
    let longest = 0
    for (let i = 1; i < active.length; i++) {
      const gap = daysBetween(active[i-1], active[i]) - 1
      if (gap > longest) {
        if (longest) reunions.pop()
        reunions.push({id, before: active[i-1], after: active[i], gap})
        longest = gap
      }
    }
    let best: AnnualSpan | undefined
    for (const span of intervals.get(id) ?? []) {
      spans.push({id, a:span[0], b:span[1]})
      if (!best || span[1]-span[0] > best[1]-best[0]) best = span
    }
    if (best) marathons.push({id, start:local(best[0]), end:local(best[1]), sec:Math.round((best[1]-best[0])/1000)})
  }
  spans.sort((a,b) => a.a-b.a || a.b-b.b)
  for (let i = 1; i < spans.length; i++) {
    const a = spans[i-1], b = spans[i]
    const day = dayKey(new Date(b.a))
    if (a.id !== b.id && dayKey(new Date(a.a)) === day && b.a >= a.b && b.a-a.b <= 900000) {
      relay.add([a.id, b.id], day)
    }
  }
  reunions.sort((a,b) => b.gap-a.gap || a.after.localeCompare(b.after))
  marathons.sort((a,b) => b.sec-a.sec)
  return { multi, stories: {
    common: common.sorted()[0], relay: relay.sorted()[0], combo: combo.sorted()[0],
    solo: solo.sorted(), crowded, reunions, marathons
  }}
}
