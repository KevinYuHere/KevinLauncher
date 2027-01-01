export interface DailyReminder {
  enabled: boolean
  /** Local minutes after midnight. */
  at: number
  reset: number
  urgent: boolean
  lead: number
}

export interface ReminderOptions {
  paused: boolean
  quiet: boolean
  from: number
  until: number
  deferPlaying: boolean
  showNames: boolean
  toast: boolean
}

export const DEFAULT_REMINDER: DailyReminder = { enabled: false, at: 1200, reset: 0, urgent: false, lead: 30 }
export const DEFAULT_REMINDER_OPTIONS: ReminderOptions = {
  paused: false, quiet: true, from: 1380, until: 480, deferPlaying: true, showNames: false, toast: false
}

export type ReminderCommand =
  | { kind: 'settings'; id: string; patch: Partial<DailyReminder> }
  | { kind: 'copy'; id: string; sourceId: string }
  | { kind: 'options'; patch: Partial<ReminderOptions> }
  | { kind: 'skip' | 'undo' | 'snooze' | 'test'; id: string }

export type ReminderEvent = { kind: 'refresh' } | { kind: 'toast'; text: string } | { kind: 'open'; id: string }
export type ReminderReason = 'disabled' | 'played' | 'skipped' | 'sent' | 'scheduled' | 'paused' |
  'quiet' | 'playing' | 'starting' | 'locked' | 'ready' | 'snoozed' | 'unknown' | 'failed'

export interface ReminderSnapshot {
  options: ReminderOptions
  apps: Array<{
    id: string
    name: string
    configured: boolean
    rule: DailyReminder
    reason: ReminderReason
    due: number
    urgent: boolean
    ordinary: boolean
    repeat: boolean
    nextAutomatic?: number
    canSnooze: boolean
  }>
}

// Use local calendar dates even on days with fewer/more than 24 hours.
function local(date: Date, minute: number, offset: number): number {
  const result = new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset, 0, minute)
  // A time in a spring-forward gap resolves to the first available minute.
  if (result.getHours() * 60 + result.getMinutes() > minute) {
    const before = new Date(result.getTime() - 60000)
    while (before.getHours() * 60 + before.getMinutes() > minute) {
      result.setTime(before.getTime())
      before.setTime(before.getTime() - 60000)
    }
  }
  return result.getTime()
}

export function reminderDay(now: number, rule: DailyReminder) {
  const date = new Date(now)
  const offset = now < local(date, rule.reset, 0) ? -1 : 0
  const at = (minute: number, day = 0): number => local(date, minute, offset + day + Number(minute < rule.reset))
  const start = at(rule.reset)
  const end = at(rule.reset, 1)
  const urgentAt = rule.urgent ? at(urgentMinute(rule)) : end
  const due = at(rule.at)
  const previous = at(rule.at, -1)
  const minute = date.getHours() * 60 + date.getMinutes()
  return { start, end, due, urgentAt, previous, previousStart: at(rule.reset, -1), minute }
}

export function reminderTime(minutes: number): string {
  return [Math.floor(minutes / 60), minutes % 60].map(n => String(n).padStart(2, '0')).join(':')
}

export function urgentMinute(rule: DailyReminder): number {
  return (rule.reset + 1440 - rule.lead) % 1440
}

export function isQuiet(options: ReminderOptions, minute: number): boolean {
  const { from, until } = options
  return options.quiet && (from < until ? minute >= from && minute < until : minute >= from || minute < until)
}
