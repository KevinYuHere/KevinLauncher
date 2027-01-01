import type { AddonId, UpdateBooking, UpdateInfo, UpdateMode, UpdateReservation, UpdateStatus } from './types'

export function canBook(game: AddonId | null | undefined): boolean {
  // An external installer needs a user's explicit foreground action.
  return !!game && game !== 'identityv'
}

const bounded = (x: unknown, min: number, max: number): x is number =>
  typeof x === 'number' && Number.isFinite(x) && x >= min && x <= max

export function validReservation(value: unknown): value is UpdateReservation {
  if (!value || typeof value !== 'object') return false
  const v = value as UpdateReservation
  return typeof v.appId === 'string' && !!v.appId && (v.mode === 'update' || v.mode === 'preDownload') &&
    ['queue', 'at', 'ready'].includes(v.when) && Number.isSafeInteger(v.time) && v.time >= 0 && v.time <= 8.64e15 &&
    (v.bytes === undefined || (Number.isSafeInteger(v.bytes) && v.bytes >= 0)) &&
    (v.when !== 'ready' || v.bytes !== undefined) &&
    bounded(v.speed, 0.01, 100000) && Number.isInteger(v.buffer) && bounded(v.buffer, 0, 1440) &&
    ['wait', 'limit', 'normal'].includes(v.playing) && bounded(v.limit, 0.01, 100000)
}

export function expectedDuration(plan: UpdateReservation): number {
  return Math.ceil((plan.bytes ?? 0) / (plan.speed * 1024 ** 2) * 1000) + plan.buffer * 60000
}

/** Reserve time backwards for consecutive deadline jobs. Fixed starts remain a hard lower bound. */
export function queueStartTimes(items: UpdateBooking[]): number[] {
  const times: number[] = []
  let next = Infinity
  for (let i = items.length - 1; i >= 0; --i) {
    const item = items[i]
    if (item.hold) {
      times[i] = Infinity
      continue
    }
    if (item.when === 'ready') {
      next = Math.min(next, item.time) - expectedDuration(item)
      times[i] = Math.max(0, next)
    } else {
      times[i] = item.when === 'queue' ? 0 : item.time
      next = Infinity
    }
  }
  return times
}

export function canBeginBooking(item: UpdateBooking, running: Set<string>, busy: boolean) {
  return !busy && !running.has(item.appId) && (!running.size || item.playing !== 'wait')
}

export function nextBooking(items: UpdateBooking[], now: number, running: Set<string>, busy: boolean) {
  const times = queueStartTimes(items)
  let next = Infinity
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if (item.hold) continue
    if (times[i] > now) { next = Math.min(next, times[i]); continue }
    if (!canBeginBooking(item, running, busy)) {
      next = Math.min(next, now + 60000)
      continue
    }
    return { item, next: now }
  }
  return { item: undefined, next: Number.isFinite(next) ? Math.min(now + 3600000, next) : 0 }
}

export function transferPreview(info: UpdateInfo | undefined, mode: UpdateMode) {
  const pre = mode === 'preDownload'
  const announced = pre ? info?.preDownloadSizeBytes : info?.mainSizeBytes
  const remaining = pre ? info?.preDownloadRemainingBytes : info?.mainRemainingBytes
  const footprint = pre ? info?.preDownloadFootprint : info?.mainFootprint
  const bytes = remaining ?? (announced && announced > 0 ? announced : undefined)
  const reused = announced !== undefined && remaining !== undefined ? Math.max(0, announced - remaining) : undefined
  const reserve = footprint && (pre || footprint.outputs !== undefined)
    ? footprint.transfer + (footprint.outputs ?? 0) : undefined
  return { announced, bytes, reused, footprint, reserve, remaining, uncertain: !pre && !!info?.mainRemainingUnknown }
}

export function inProgress(status?: UpdateStatus): boolean {
  return status?.phase === 'checking' || status?.phase === 'downloading' || status?.phase === 'extracting'
}
