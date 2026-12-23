import { describe, expect, it } from 'vitest'
import { decideReminder, reminderDay, type Evidence, type ReminderRecord } from '../src/main/services/reminderPolicy'
import { DEFAULT_REMINDER, DEFAULT_REMINDER_OPTIONS, isQuiet, reminderTime, urgentMinute } from '../src/shared/dailyReminders'

const when = (date: number, hour: number, minute = 0) => new Date(2026, 11, date, hour, minute).getTime()
const rule = { ...DEFAULT_REMINDER, enabled: true, reset: 240, since: when(2, 10) }
const env = { active: false, starting: false, gaming: false, locked: false, lastPlay: 0 }
const options = DEFAULT_REMINDER_OPTIONS
const decide = (time: number, record: ReminderRecord = {}, evidence: Partial<Evidence> = {}, change = {}) =>
  decideReminder(time, { ...rule, ...change }, options, record, { ...env, ...evidence })

describe('local days and overdue reminders', () => {
  it('uses the previous calendar date before reset and the next calendar date for a late-night schedule', () => {
    const day = reminderDay(when(3, 1), { ...rule, at: 150 })
    expect(day).toMatchObject({ start: when(2, 4), end: when(3, 4), due: when(3, 2, 30) })
    expect(reminderDay(when(3, 4), rule).start).toBe(when(3, 4))
    expect(decide(when(2, 19, 59)).reason).toBe('scheduled')
    expect(decide(when(2, 20)).reason).toBe('ready')
    expect(decide(when(2, 20), {}, {}, { enabled: false }).reason).toBe('disabled')
  })
  it('coalesces arbitrarily old reminders and keeps them across a reset', () => {
    expect(decide(when(3, 4)).reason).toBe('quiet')
    expect(decide(when(3, 8)).reason).toBe('ready')
    expect(decide(when(28, 8)).reason).toBe('ready')
    expect(decide(when(28, 20), { sent: when(28, 8) }).reason).toBe('sent')
    expect(decide(when(28, 8), { seen: when(27, 15) }).reason).toBe('scheduled')
    expect(decide(when(28, 8), { skipped: when(27, 15) }).reason).toBe('scheduled')
    expect(decide(when(28, 8), { sent: when(27, 23) }).reason).toBe('scheduled')
    expect(decide(when(28, 8), { sent: when(27, 2) }).reason).toBe('ready')
  })
  it('never invents a backlog before opt-in and prevents duplicate delivery on clock rollback', () => {
    expect(decide(when(2, 21), {}, {}, { since: when(2, 20, 1) }).reason).toBe('scheduled')
    expect(decide(when(2, 20), { sent: when(2, 21) }).reason).toBe('sent')
  })
  it('defers only while each blocking condition holds and cancels on play evidence', () => {
    expect(decide(when(2, 23), {}, { gaming: true }).reason).toBe('playing')
    expect(decide(when(2, 23)).reason).toBe('quiet')
    expect(decide(when(3, 8), {}, { gaming: true }).reason).toBe('playing')
    expect(decide(when(2, 21), {}, { starting: true }).reason).toBe('starting')
    expect(decide(when(2, 21), {}, { active: true }).reason).toBe('played')
    expect(decide(when(2, 21), {}, { lastPlay: when(2, 4) }).reason).toBe('played')
    expect(decide(when(2, 21), {}, { lastPlay: when(2, 4) - 1 }).reason).toBe('ready')
    expect(decide(when(2, 21), {}, { lastPlay: undefined }).reason).toBe('unknown')
  })
  it('handles both overnight and daytime quiet periods with exclusive ends', () => {
    expect(isQuiet(options, 1380)).toBe(true)
    expect(isQuiet(options, 479)).toBe(true)
    expect(isQuiet(options, 480)).toBe(false)
    expect(isQuiet({ ...options, from: 120, until: 180 }, 120)).toBe(true)
    expect(isQuiet({ ...options, from: 120, until: 180 }, 180)).toBe(false)
    expect(isQuiet({ ...options, quiet: false }, 0)).toBe(false)
  })
  it('allows a configurable last chance through quiet and gaming only', () => {
    const urgent = { ...rule, urgent: true }
    expect(reminderTime(urgentMinute(urgent))).toBe('03:30')
    expect(reminderTime(urgentMinute({ ...urgent, reset: 0, lead: 73 }))).toBe('22:47')
    const time = when(3, 3, 30)
    expect(decide(time - 1, {}, { gaming: true }, urgent).reason).toBe('playing')
    expect(decide(time, {}, { gaming: true }, urgent)).toMatchObject({ reason: 'ready', urgent: true })
    expect(decide(time, {}, { locked: true }, urgent).reason).toBe('locked')
    expect(decide(time, {}, { active: true }, urgent).reason).toBe('played')
    expect(decide(time, { sent: when(2, 20) }, { gaming: true }, urgent))
      .toMatchObject({ reason: 'ready', ordinary: false, urgent: true })
    expect(decide(time, { sent: when(2, 20), urgentSent: time }, {}, urgent).reason).toBe('sent')
    expect(decide(time, { sent: time }, {}, urgent).reason).toBe('sent')
    expect(decide(time, { skipped: when(2, 21) }, {}, urgent).reason).toBe('skipped')
    expect(decideReminder(time, urgent, { ...options, paused: true }, {}, env).reason).toBe('paused')
    expect(decide(when(3, 4), {}, { gaming: true }, urgent).reason).toBe('playing')
    expect(decide(time, {}, { gaming: true }, { ...urgent, at: 235 }).reason).toBe('ready')
  })
  it('reserves each automatic notification independently, even with a manual repeat pending', () => {
    const time = when(3, 3, 30)
    const row = { sent: when(2, 20), snooze: when(3, 3, 40) }
    expect(decide(time, row, {}, { urgent: true })).toMatchObject({ reason: 'ready', urgent: true, repeat: false })
    expect(decide(time, { ...row, urgentSent: time }, {}, { urgent: true }).reason).toBe('snoozed')
    expect(decide(time, { ...row, snooze: time }, {}, { urgent: true }))
      .toMatchObject({ reason: 'ready', urgent: true, repeat: true })
    expect(decide(time, row, { lastPlay: time - 1 }, { urgent: true }).reason).toBe('played')
    expect(decide(time, row, { locked: true }, { urgent: true }).reason).toBe('locked')
  })
  it('allows a single explicit snooze and rechecks activity before the repeat', () => {
    const row = { sent: when(2, 20), snooze: when(2, 20, 15) }
    expect(decide(when(2, 20, 10), row).reason).toBe('snoozed')
    expect(decide(when(2, 20, 15), row).reason).toBe('ready')
    expect(decide(when(2, 20, 15), row, { lastPlay: when(2, 20, 12) }).reason).toBe('played')
    expect(decide(when(2, 21), { sent: row.snooze, repeated: row.snooze }).canSnooze).toBe(false)
  })
})
