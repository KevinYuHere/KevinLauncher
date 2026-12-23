import { isQuiet, urgentMinute, type DailyReminder, type ReminderOptions, type ReminderReason } from '@shared/dailyReminders'

export interface ReminderRecord {
  seen?: number
  sent?: number
  urgentSent?: number
  skipped?: number
  snooze?: number
  repeated?: number
}

export interface Evidence {
  lastPlay?: number
  active: boolean
  starting: boolean
  gaming: boolean
  locked: boolean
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

export function decideReminder(now: number, rule: DailyReminder & { since: number }, options: ReminderOptions,
  record: ReminderRecord, evidence: Evidence) {
  const day = reminderDay(now, rule)
  const seen = Math.max(record.seen ?? 0, evidence.lastPlay ?? 0)
  const sent = record.sent ?? 0
  const skipped = record.skipped ?? 0
  // beta.4 had a single timestamp, including deliveries made inside the urgent window.
  const urgentSent = record.urgentSent ?? (sent >= day.urgentAt ? sent : 0)
  const last = Math.max(sent, urgentSent)
  const urgentPending = rule.urgent && urgentSent < day.start && day.urgentAt >= rule.since
  const urgent = urgentPending && now >= day.urgentAt
  // Only the newest outstanding ordinary occurrence matters, even after many offline days.
  const current = now >= day.due
  const ordinary = (current ? day.due : day.previous) >= rule.since &&
    Math.max(seen, skipped, sent) < (current ? day.start : day.previousStart)
  const snooze = last >= rule.since && seen <= last && skipped <= last && (record.snooze ?? 0) > last
    ? record.snooze : undefined
  const repeat = snooze !== undefined && now >= snooze
  const due = urgent ? day.urgentAt : snooze ?? day.due
  const result = (reason: ReminderReason, canSnooze = false) => ({
    reason, due, urgent, ordinary, repeat, canSnooze,
    nextAutomatic: urgentPending && !urgent && sent >= day.start ? day.urgentAt
      : urgentSent >= day.start && sent < day.start && now < day.due ? day.due : undefined
  })
  if (!rule.enabled) return result('disabled')
  if (evidence.active || seen >= day.start) return result('played')
  if (skipped >= day.start) return result('skipped')
  if (evidence.lastPlay === undefined) return result('unknown')
  if (evidence.starting) return result('starting')
  if (!urgent && !ordinary && !repeat) {
    if (snooze) return result('snoozed')
    if (last >= day.start) return result('sent', (record.repeated ?? 0) < day.start && last >= rule.since)
    return result('scheduled')
  }
  if (options.paused) return result('paused')
  if (evidence.locked) return result('locked')
  if (!urgent && options.deferPlaying && evidence.gaming) return result('playing')
  if (!urgent && isQuiet(options, day.minute)) return result('quiet')
  return result('ready')
}

/** One Windows submission can settle several simultaneous reasons for this app. */
export function reserveReminder(record: ReminderRecord, item: Pick<ReturnType<typeof decideReminder>,
  'ordinary' | 'urgent' | 'repeat'>, now: number): ReminderRecord {
  const row = { ...record }
  if (item.ordinary) {
    row.sent = now
    row.urgentSent ??= 0
  }
  if (item.urgent) row.urgentSent = now
  if (item.repeat) {
    row.repeated = now
    delete row.snooze
  }
  return row
}
