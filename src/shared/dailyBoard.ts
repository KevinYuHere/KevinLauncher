import { DEFAULT_REMINDER, reminderDay } from './dailyReminders'
import type { AppEntry } from './types'

export interface DailyCard {
  key: string
  label: string
  hidden: boolean
  doneAt: number
  minutes: number
  goal: string
  deadline: number
  energy?: { value: number; capacity: number; minutes: number; at: number }
}

export interface DailyFacts {
  id: string
  lastPlay?: number
  accounts: { key: string; label: string }[]
  unavailable?: boolean
}

export function newCard(key = 'local', label = '本机'): DailyCard {
  return { key, label, hidden: false, minutes: 10, doneAt: 0, goal: '完成日常', deadline: 0 }
}
export function validDailyCard(value: unknown): value is DailyCard {
  if (!value || typeof value !== 'object') return false
  const p = value as DailyCard
  const int = (v: number, min = 0, max = 8.64e15) => Number.isSafeInteger(v) && v >= min && v <= max
  const text = (s: string, n: number) => typeof s === 'string' && !!s.trim() && s.length <= n
  const e = p.energy
  return text(p.key, 1024) && text(p.label, 256) && text(p.goal, 80) &&
    typeof p.hidden === 'boolean' && int(p.doneAt) && int(p.minutes, 1, 1440) && int(p.deadline) &&
    (e === undefined || !!e && int(e.at, 1) && int(e.capacity, 1, 100000) && int(e.value, 0, e.capacity) && int(e.minutes, 1, 1440))
}

export function dailyRows(apps: AppEntry[], facts: DailyFacts[], running: string[], now: number) {
  const lookup = new Map(facts.map(f => [f.id, f]))
  return apps.flatMap(entry => {
    const f = lookup.get(entry.id)
    const cards = new Map((f?.accounts ?? []).map(a => [a.key, newCard(a.key, a.label)]))
    for (const card of entry.dailyCards ?? []) {
      if (card.key.startsWith('[') && !card.key.startsWith('[' + JSON.stringify(entry.addonId) + ',')) continue
      cards.set(card.key, card)
    }
    if (!cards.size) cards.set('local', newCard())
    const day = reminderDay(now, entry.dailyReminder ?? DEFAULT_REMINDER)
    const active = running.includes(entry.id)
    const played = active || !!(f?.lastPlay && f.lastPlay >= day.start)
    return [...cards.values()].map(card => {
      const e = card.energy
      const value = e ? Math.min(e.capacity, e.value + Math.floor(Math.max(0, now - e.at) / (e.minutes * 60000))) : null
      const fullAt = e ? e.at + (e.capacity - e.value) * e.minutes * 60000 : null
      const done = card.doneAt >= day.start && card.doneAt < day.end
      const due = Math.min(day.end, fullAt ?? Infinity, card.deadline || Infinity)
      return { entry, card, day, active, played, done, value, fullAt, due,
        unavailable: f?.unavailable || f?.lastPlay === undefined,
        visible: !card.hidden && !!(entry.addonId || entry.extensionGame || entry.dailyReminder?.enabled || entry.dailyCards?.some(c => c.key === card.key)) }
    })
  }).sort((a,b) => Number(a.done) - Number(b.done) || a.due - b.due || Number(a.played) - Number(b.played) ||
    a.entry.name.localeCompare(b.entry.name))
}
export type DailyRow = ReturnType<typeof dailyRows>[number]

export function dailyRoute(rows: DailyRow[], budget: number) {
  let left = budget
  return rows.filter(row => {
    if (row.done || !row.visible || row.card.minutes > left) return false
    left -= row.card.minutes
    return true
  })
}
