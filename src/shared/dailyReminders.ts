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
