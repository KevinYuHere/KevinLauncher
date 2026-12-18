import type { GlassMaterial } from './types'

export const FIRST_REPORT_YEAR = 1970

export type AnnualSpan = [start: number, end: number]
export type AnnualTotals = Record<string, number>
export interface AnnualDraws {
  label: string
  unit: string
  total: number
  highest: number
  first: string
  last: string
  months: number[]
  highMonths: number[]
  days: number
  topDays: number
  peak: string
  peakDraws: number
  peakTop: number
  repeat?: [string, number]
  peakMonth: number
  peakMonthN: number
  onLongest: number
  onLongestTop: number
  firstHigh?: { day: string; name: string }
  lastHigh?: { day: string; name: string }
  singleHighMoment: boolean
}
export interface AnnualGame {
  id: string
  name: string
  joined?: string
  sec: number
  byDay: AnnualTotals
  hours: number[]
  bestRun?: { days: number; first: string; last: string }
  draws?: AnnualDraws
  personal: {
    color: string | null
    auto: boolean
    material: GlassMaterial
    smart: boolean
    hud: boolean
    methods: number
  }
}

export interface AnnualReport {
  year: number
  /** Earliest year with records, independent of the year being displayed. */
  firstYear: number
  cutoff: string
  games: AnnualGame[]
  issues: string[]
  orphan: number
  daily: AnnualTotals
  dayNet: AnnualTotals
  strips: Record<string, Record<string, AnnualSpan[]>>
  duo?: { ids: string[]; sec: number; days: number; example: string }
  peakPieces: [string, number, number][]
  sec: number
  union: number
  days: number
  first?: string
  peak?: string
  hours: number[]
  monthly: number[]
  streak: number
  streakStart?: string
  streakEnd?: string
  more: { drawDays: number; range: number; avg: number; multi: number }
  stories: {
    common?: AnnualGroup
    relay?: AnnualGroup
    combo?: AnnualGroup
    solo: AnnualGroup[]
    crowded: { day: string; ids: string[] }[]
    reunions: { id: string; before: string; after: string; gap: number }[]
    marathons: { id: string; start: string; end: string; sec: number }[]
  }
}

export interface AnnualGroup {
  ids: string[]
  days: string[]
}
