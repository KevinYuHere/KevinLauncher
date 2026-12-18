import type { AppEntry } from '@shared/types'
import type { AnnualGame, AnnualReport, AnnualSpan, AnnualTotals } from '@shared/annualReport'
import type { PlaySessionRecord } from './playTimeStore'
import { FIRST_REPORT_YEAR } from '@shared/annualReport'
import { dayKey, secondsAt } from './playTimeStats'
import { annualStories, daysBetween, streak } from './annualStories'

const zeros = (n: number): number[] => Array(n).fill(0)
const largest = (totals: AnnualTotals) => Object.keys(totals).sort((a,b) => totals[b] - totals[a] || a.localeCompare(b))[0]
const sum = (totals: AnnualTotals) => Object.values(totals).reduce((a,b) => a+b,0)

function merge(input: AnnualSpan[]): AnnualSpan[] {
  const out: AnnualSpan[] = []
  for (const [a,b] of input.sort((x,y) => x[0]-y[0])) {
    const prev = out.at(-1)
    if (prev && prev[1] >= a) prev[1] = Math.max(prev[1], b)
    else out.push([a,b])
  }
  return out
}

function split([from,to]: AnnualSpan, visit: (day: string, a: number, b: number) => void) {
  for (let t = from; t < to;) {
    const d = new Date(t)
    const end = Math.min(to, new Date(d.getFullYear(),d.getMonth(),d.getDate()+1).getTime())
    visit(dayKey(d), t, end)
    t = end
  }
}

function overlap(intervals: Map<string, AnnualSpan[]>) {
  let duo: AnnualReport['duo']
  const all = [...intervals].filter(([,points]) => points.length)
  let longest = 0
  for (let i=0; i<all.length; i++) for (let j=i+1; j<all.length; j++) {
    const [left,a] = all[i], [right,b] = all[j]
    const times: AnnualTotals = {}
    let l=0, r=0
    while (l<a.length && r<b.length) {
      const start = Math.max(a[l][0], b[r][0]), end = Math.min(a[l][1], b[r][1])
      if (start<end) split([start,end], (key,x,y) => { times[key] = (times[key] ?? 0)+y-x })
      if (a[l][1] < b[r][1]) l++
      else r++
    }
    const ms = sum(times)
    if (ms > longest) {
      longest = ms
      duo = { ids:[left,right], sec:Math.round(ms/1000), days:Object.keys(times).length, example:largest(times) }
    }
  }
  return duo
}

function gameFor(app: AppEntry, joined: number, lower: number, upper: number): AnnualGame {
  const wallpaper = app.wallpapers[app.wallpaperIndex]
  return {
    id: app.id, name: app.name, joined: joined >= lower && joined < upper ? dayKey(new Date(joined)) : undefined,
    byDay: {}, hours: zeros(24), sec: 0,
    personal: {
      color: app.themeColor && /^#[a-f0-9]{6}$/i.test(app.themeColor) ? app.themeColor : null,
      auto: app.autoTheme, material: app.glass.material,
      smart: wallpaper?.depth?.settings?.mode === 'smart', hud: !!app.kevinHud?.enabled, methods: app.launchMethods.length
    }
  }
}

/** Measured durations and elapsed wall time are intentionally separate. */
export function annualStats(apps: AppEntry[], records: readonly PlaySessionRecord[], now = new Date(), year = now.getFullYear()): AnnualReport {
  if (!Number.isInteger(year) || year < FIRST_REPORT_YEAR || year > now.getFullYear()) throw new Error('年份无效')
  const lower = +new Date(year,0,1)
  const upper = Math.min(+now, +new Date(year+1,0,1))
  const cutoff = dayKey(new Date(Math.min(+now, +new Date(year+1,0,1)-1)))
  let earliest = +now
  const games = apps.map(app => {
    const joined = Date.parse(app.createdAt)
    if (joined > 0 && joined < earliest) earliest = joined
    return gameFor(app,joined,lower,upper)
  })
  const byId = new Map(games.map(game => [game.id,game]))
  const intervals = new Map<string, AnnualSpan[]>(games.map(g => [g.id,[]]))
  const hours = zeros(24), monthly = zeros(12)
  const daily: AnnualTotals = {}, elapsed: AnnualTotals = {}, dayNet: AnnualTotals = {}
  const strips: AnnualReport['strips'] = Object.create(null)
  let orphan = 0
  for (const row of records) {
    const start = Date.parse(row.startUtc), end = Date.parse(row.endUtc)
    // Retain evidence of previous use even if the game has since been removed.
    if (row.durationSec > 0 && start > 0 && start < earliest) earliest = start
    const from = Math.max(start, lower), to = Math.min(end, upper)
    if (!row.durationSec || start >= upper || from > to || (from === to && start !== end)) continue
    const game = byId.get(row.appId)
    const at = (point: number) => secondsAt(start,end,row.durationSec,point)
    const total = start === end ? row.durationSec : at(to)-at(from)
    if (!total) continue
    if (!game) { orphan += total; continue }
    if (from < to) intervals.get(game.id)!.push([from,to])
    // A legacy point record has measured seconds but no observable interval.
    let t = from
    do {
      const d = new Date(t), key = dayKey(d), hour = d.getHours()
      const next = Math.min(to, t + 3600000 - d.getMinutes()*60000 - d.getSeconds()*1000 - d.getMilliseconds())
      const n = start === end ? total : at(next)-at(t)
      if (n) {
        game.sec += n
        game.hours[hour] += n
        game.byDay[key] = (game.byDay[key] ?? 0)+n
        daily[key] = (daily[key] ?? 0)+n
        monthly[d.getMonth()] += n
        hours[hour] += n
      }
      t = next
    } while (t < to)
  }
  for (const g of games) {
    g.bestRun = streak(Object.keys(g.byDay).sort())
    const spans = merge(intervals.get(g.id)!)
    intervals.set(g.id,spans)
    for (const span of spans) split(span,(day,a,b) => {
      const date = new Date(a)
      const midnight = +new Date(date.getFullYear(),date.getMonth(),date.getDate())
      const tracks = strips[day] ??= Object.create(null)
      const track = tracks[g.id] ??= []
      track.push([Math.floor((a-midnight)/60000), Math.min(1440,Math.ceil((b-midnight)/60000))])
    })
  }
  for (const span of merge([...intervals.values()].flat())) split(span,(key,a,b) => {
    elapsed[key] = (elapsed[key] ?? 0) + b-a
  })
  const keys = Object.keys(daily).sort()
  let ms = 0, union = 0
  for (const key of keys) {
    ms += elapsed[key] ?? 0
    dayNet[key] = Math.round(ms/1000) - union
    union += dayNet[key]
  }
  const run = streak(keys), first = keys[0], peak = largest(dayNet)
  const peakPieces: AnnualReport['peakPieces'] = []
  if (peak) {
    const base = +new Date(peak+'T00:00:00')
    for (const [id,spans] of intervals) for (const [a,b] of spans) {
      const start = Math.max(a,base), end = Math.min(b, base+86400000)
      if (start<end) peakPieces.push([id,Math.round((start-base)/1000),Math.round((end-start)/1000)])
    }
  }
  const {multi, stories} = annualStories(games,intervals,keys)
  return {
    year, firstYear:new Date(earliest).getFullYear(), cutoff, games, issues: [], orphan, daily, dayNet, strips, duo: overlap(intervals), peakPieces,
    sec:sum(daily), union, days:keys.length, first, peak, hours, monthly,
    streak:run?.days ?? 0, streakStart:run?.first, streakEnd:run?.last, stories,
    more:{drawDays:0, range:first ? daysBetween(first,cutoff)+1 : 0, avg:keys.length ? Math.round(union/keys.length) : 0, multi}
  }
}
