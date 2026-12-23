import { FIRST_REPORT_YEAR, type AnnualDraws, type AnnualTotals } from '@shared/annualReport'
import type { AppEntry, GachaGame, GachaRecord } from '@shared/types'
import { topRankFor } from '../gacha/metadata'
import { isGachaGameId } from '../gacha/newGames'
import { isNteGiftRecord } from '../gacha/nteHistory'
import type { PlaySessionRecord } from './playTimeStore'
import { annualStats } from './annualStats'

export function annualDraws(game: GachaGame, records: readonly GachaRecord[], cutoff: string,
  longest: string | undefined, allDays: Set<string>): AnnualDraws | undefined {
  const rank = topRankFor(game)
  const label = game === 'zzz' ? 'S 级' : game === 'arknights' || rank === 6 ? '六星' : rank ? '五星' : ''
  const unit = game === 'nte' || !rank ? '条' : '抽'
  const months: number[] = Array(12).fill(0), highMonths: number[] = Array(12).fill(0)
  const counts: AnnualTotals = {}, highs: AnnualTotals = {}
  const rare: GachaRecord[] = []
  const prefix = cutoff.slice(0,5)
  let total = 0
  for (const r of records) {
    if (r.game !== game) continue
    if (game === 'nte' && (isNteGiftRecord(r) || !['monopoly','fork'].includes(r.gachaType))) continue
    const date = r.time.slice(0,10)
    if (!allDays.has(date)) {
      if (!/^\d{4}-\d\d-\d\d$/.test(date) || Number(date.slice(0,4)) < FIRST_REPORT_YEAR ||
          !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date) continue
      allDays.add(date)
    }
    if (!date.startsWith(prefix) || date > cutoff) continue
    const m = Number(date.slice(5,7))-1
    months[m]++
    total++
    counts[date] = (counts[date] ?? 0)+1
    if (rank > 0 && r.rankType === rank) {
      rare.push(r)
      highMonths[m]++
      highs[date] = (highs[date] ?? 0)+1
    }
  }
  if (!total) return
  const dates = Object.keys(counts).sort()
  const peak = dates.reduce((best,d) => counts[d] > counts[best] ? d : best)
  const peakMonthN = Math.max(...months)
  const popular = new Map<string,number>()
  rare.sort((a,b) => a.time.localeCompare(b.time))
  for (const row of rare) if (row.time.startsWith(peak)) popular.set(row.itemName,(popular.get(row.itemName) ?? 0)+1)
  const repeat = [...popular].sort((a,b) => b[1]-a[1])[0]
  const moment = (row?: GachaRecord) => row && ({
    day: row.time.slice(0,10),
    name: rare.filter(x => x.time === row.time).map(x => x.itemName || '未记录名称').join('、')
  })
  return {
    label, unit, total, highest:rare.length, first:dates[0], last:dates[dates.length-1], months, highMonths,
    days:dates.length, topDays:Object.keys(highs).length, peak, peakDraws:counts[peak], peakTop:highs[peak] ?? 0,
    repeat:repeat?.[1] > 1 ? repeat : undefined, peakMonth:months.indexOf(peakMonthN)+1, peakMonthN,
    onLongest:longest ? counts[longest] ?? 0 : 0, onLongestTop:longest ? highs[longest] ?? 0 : 0,
    firstHigh:moment(rare[0]), lastHigh:moment(rare.at(-1)),
    singleHighMoment:!!rare.length && rare[0].time === rare.at(-1)?.time
  }
}

export async function collectAnnualReport(apps: AppEntry[], readSessions: () => Promise<readonly PlaySessionRecord[]>,
  readDraws: (appId: string) => Promise<GachaRecord[]>, now = new Date(), year = now.getFullYear()) {
  const issues: string[] = []
  const sessions = await readSessions().catch(() => {
    issues.push('本机使用时长暂时无法读取。')
    return []
  })
  const report = annualStats(apps, sessions, now, year)
  const days = new Set<string>()
  for (const [index,app] of apps.entries()) {
    if (!isGachaGameId(app.addonId)) continue
    try {
      report.games[index].draws = annualDraws(app.addonId, await readDraws(app.id), report.cutoff, report.peak, days)
    } catch {
      issues.push('《'+app.name+'》的抽卡记录暂时无法读取。')
    }
  }
  for (const day of days) {
    const drawYear = Number(day.slice(0,4))
    report.firstYear = Math.min(report.firstYear, drawYear)
    if (drawYear === year && day <= report.cutoff) report.more.drawDays++
  }
  report.issues = issues
  return report
}

export function validateReportPng(year: number, bytes: Uint8Array) {
  if (!Number.isInteger(year) || year < 1970 || year > 9999 || !(bytes instanceof Uint8Array) ||
      bytes.length < 45 || bytes.length > 96*1024*1024) throw new Error('长图格式或大小有误')
  const png = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (png.toString('hex',0,16) !== '89504e470d0a1a0a0000000d49484452' ||
      png.readUInt32BE(16) !== 1200 || png.readUInt32BE(20) > 32000 ||
      png.toString('hex', png.length-12) !== '0000000049454e44ae426082') throw new Error('请重新生成长图')
  return png
}
