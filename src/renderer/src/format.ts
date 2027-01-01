import { dataErrorDetails } from '@shared/dataErrors'
import type { AddonId } from '@shared/types'

/** Date and time for the current local offset. */
export function localTime(ms: number): string {
  const date = new Date(ms)
  return new Date(ms - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16).replace('T', ' ')
}

/** Reject rollover dates and nonexistent local times (including daylight-saving gaps). */
export function parseLocalTime(value: string): number {
  const input = value.trim()
  const time = Date.parse(input.replace(' ', 'T'))
  return Number.isFinite(time) && localTime(time) === input ? time : NaN
}

const GAME_NAMES: Record<AddonId, string> = {
  genshin: '原神',
  starrail: '崩坏：星穹铁道',
  zzz: '绝区零',
  arknights: '明日方舟',
  petitplanet: '星布谷地',
  endfield: '明日方舟：终末地',
  nte: '异环',
  identityv: '第五人格'
}

/** Stable add-on id → display name ('' when no module is bound). */
export function gameName(game: AddonId | null | undefined): string {
  return game ? GAME_NAMES[game] : ''
}

/**
 * Readable reason behind a renderer rejection. Data errors keep their upstream
 * message; Electron's IPC wrapper and leading `Error:` labels are removed.
 */
export function errorReason(error: unknown): string {
  if (error == null) return ''
  const dataError = dataErrorDetails(error)
  if (dataError) return dataError.message.trim()
  return (error instanceof Error ? error.message : String(error))
    .replace(/^(?:Error:\s*)?Error invoking remote method '[^']*':\s*(?:Error:\s*)?/i, '')
    .replace(/^Error:\s*/i, '')
    .trim()
}

/** Page-specific hint plus the readable reason, without printing an empty detail. */
export function failureText(error: unknown, hint: string): string {
  const reason = errorReason(error)
  return reason ? `${hint} 详情：${reason}` : hint
}

/** Human-readable rarity label (differs per game). */
export function displayRank(game: AddonId | null, rank: number): string {
  if (game === 'arknights') return `${rank + 1}★`
  if (game === 'zzz') return rank >= 4 ? 'S' : rank === 3 ? 'A' : 'B'
  // These games have no launcher-side rarity contract for every source; keep
  // an unknown value neutral instead of inventing a star rating.
  if (game === 'petitplanet' || game === 'endfield' || game === 'nte') {
    return rank > 0 ? `${rank}★` : '—'
  }
  return `${rank}★`
}

/** Colour class relative to the game's top rarity. */
export function rankClass(rank: number, topRank: number): string {
  if (rank >= topRank) return 'rank-top'
  if (rank === topRank - 1) return 'rank-second'
  return 'rank-third'
}

/** Keep units separate for large totals while sharing the rounding rule. */
export function playTimeParts(seconds: number): [string, string] {
  if (seconds >= 3600) return [(seconds / 3600).toFixed(1), '小时']
  return [String(seconds > 0 ? Math.max(1, Math.round(seconds / 60)) : 0), '分钟']
}

export function formatPlayTime(seconds: number): string {
  return playTimeParts(seconds).join(' ')
}

/** Round the graph's upper bound upwards in four equal steps. A CDF uses
 * 0–100% even for a pool with a nonzero probability of never succeeding. */
export function probabilityScale(peak: number): number {
  if (peak <= 0 || peak >= 1) return 1
  const base = 10 ** Math.floor(Math.log10(peak / 4))
  return Math.min(1, Math.ceil(peak / (4 * base)) * base * 4)
}

/** Keep the actual last pull on the axis. Prefer round intermediate ticks,
 * dropping the last one if it would crowd the endpoint. */
export function drawAxisTicks(last: number, intervals: number): number[] {
  if (last === 0) return [0]
  const target = last / intervals
  const unit = 10 ** Math.max(0, Math.floor(Math.log10(target)))
  const step = [1, 2, 2.5, 3, 4, 5, 6, 8, 10].map(n => n * unit)
    .find(n => Number.isInteger(n) && n >= target * .82)!
  const ticks = [0]
  for (let pull = step; pull <= last - target * .72; pull += step) ticks.push(pull)
  ticks.push(last)
  return ticks
}

/** The gallery is sorted and filtered by local modification time. */
export function formatPhotoTime(mtimeMs: number): string {
  const date = new Date(mtimeMs)
  if (!Number.isFinite(date.getTime())) return '时间未知'
  const pair = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}/${pair(date.getMonth() + 1)}/${pair(date.getDate())} ${pair(date.getHours())}:${pair(date.getMinutes())}`
}

/** Byte size with an automatically chosen unit (B / KB / MB / GB / TB). */
export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  const digits = unit === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2
  return `${value.toFixed(digits)} ${units[unit]}`
}

/** Byte-per-second speed, e.g. `3.4 MB/s`. */
export function formatSpeed(bytesPerSecond: number): string {
  if (!bytesPerSecond || bytesPerSecond <= 0 || !Number.isFinite(bytesPerSecond)) return '—'
  return `${formatBytes(bytesPerSecond)}/s`
}

/** Remaining time, e.g. `1 分 20 秒` / `2 小时 3 分`. */
export function formatEta(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return '—'
  if (seconds < 60) return `${Math.ceil(seconds)} 秒`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} 分 ${Math.round(seconds % 60)} 秒`
  const hours = Math.floor(minutes / 60)
  return `${hours} 小时 ${minutes % 60} 分`
}

