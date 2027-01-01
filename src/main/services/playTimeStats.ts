import type { PlayTimeDay, PlayTimeTotals } from '@shared/types'
import type { PlaySessionRecord } from './playTimeStore'

export function isPlayTimeData(value: unknown): value is { sessions: PlaySessionRecord[] } {
  if (!value || typeof value !== 'object' || ('version' in value && value.version !== 1) ||
      !('sessions' in value) || !Array.isArray(value.sessions)) return false
  return value.sessions.every(record =>
    record && typeof record === 'object' && typeof record.appId === 'string' &&
    typeof record.startUtc === 'string' && typeof record.endUtc === 'string' &&
    Date.parse(record.startUtc) <= Date.parse(record.endUtc) &&
    Number.isFinite(record.durationSec) && record.durationSec >= 0)
}

export function dayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

function localBoundary(today: Date, offset: number): number {
  return new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset).getTime()
}
export function localWeekStart(now:number):number {
  const today = new Date(now)
  return localBoundary(today,-((today.getDay()+6)%7))
}

/** Cumulative allocation preserves rounded legacy durations on both sides of a boundary. */
export function secondsAt(start:number,end:number,seconds:number,point:number):number {
  if (point <= start) return 0
  if (point >= end) return seconds
  return Math.floor(seconds*(point-start)/(end-start))
}

/** The cache is valid until a stored interval can change the answer, even after a clock rollback. */
export function recordedWeek(sessions:readonly PlaySessionRecord[],appId:string,start:number,now:number) {
  let sec=0, validFrom=start, validUntil=Infinity
  for (const record of sessions) {
    if (record.appId!==appId) continue
    const from=Date.parse(record.startUtc),to=Date.parse(record.endUtc)
    if (to < start) continue
    if (from > now) { validUntil=Math.min(validUntil,from); continue }
    if (to<=now) validFrom=Math.max(validFrom,to)
    else { validFrom=now; validUntil=now }
    if (to===from) sec+=record.durationSec
    else sec+=secondsAt(from,to,record.durationSec,now)-secondsAt(from,to,record.durationSec,start)
  }
  return {start,sec,validFrom,validUntil}
}

/** Use local calendar boundaries while preserving stored elapsed seconds. */
export function calculatePlayTime(
  sessions: readonly PlaySessionRecord[],
  appId: string,
  requestedDays: number,
  now = Date.now()
): PlayTimeTotals {
  const days = Number.isFinite(requestedDays) ? Math.max(1, Math.min(731, Math.trunc(requestedDays))) : 14
  const today = new Date(now)
  const length = Math.max(days, 30)
  const boundaries = Array.from({ length: length + 1 }, (_, index) => localBoundary(today, index - length + 1))
  const buckets = Array<number>(length).fill(0)
  let totalSec = 0

  for (const session of sessions) {
    if (session.appId !== appId) continue
    totalSec += session.durationSec
    const start = Date.parse(session.startUtc)
    const end = Date.parse(session.endUtc)
    if (!Number.isFinite(start) || end < boundaries[0] || start >= boundaries[length]) continue
    // Legacy durations are already rounded. Allocate each day its share of
    // the elapsed seconds using cumulative rounding so the parts add back up.
    const elapsed = end - start
    let first = 0
    let last = length
    while (first < last) {
      const middle = (first + last) >> 1
      if (boundaries[middle + 1] <= start) first = middle + 1
      else last = middle
    }
    if (!Number.isFinite(end) || elapsed <= 0) {
      if (first < length && start >= boundaries[0]) buckets[first] += session.durationSec
      continue
    }
    for (let index = first; index < length && boundaries[index] < end; index++) {
      buckets[index] += secondsAt(start,end,session.durationSec,boundaries[index + 1]) - secondsAt(start,end,session.durationSec,boundaries[index])
    }
  }
  const daily: PlayTimeDay[] = buckets.slice(-days).map((sec, index) => ({
    date: dayKey(new Date(boundaries[length - days + index])), sec
  }))
  const sum = (count: number): number => buckets.slice(-count).reduce((total, seconds) => total + seconds, 0)
  return { totalSec, todaySec: buckets[length - 1], weekSec: sum(7), monthSec: sum(30), daily }
}
