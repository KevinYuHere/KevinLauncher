import { isQuiet, reminderDay, type DailyReminder, type ReminderOptions, type ReminderReason } from '@shared/dailyReminders'
export { reminderDay } from '@shared/dailyReminders'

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
