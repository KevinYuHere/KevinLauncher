import type {
  KevinHudDirection,
  KevinHudFrame,
  KevinHudMetric
} from '@shared/kevinHud'
import { HUD_SWEEP_DURATION_MS } from './hudSweep'

/**
 * State and timing for the one content transition inside an already visible
 * HUD: the launch announcement hands its identity over to the settled monitor
 * bank. This is deliberately not another entrance/exit. The native host, plate,
 * background, measured surface and the existing sweep clock all stay exactly as
 * they are; only the announcement content and the monitor content meet at one
 * travelling, feathered frontier.
 *
 * The run is keyed by the renderer's real phase sequence:
 *   announce → monitor  one run (empty monitor samples included)
 *   monitor  → monitor  no run; ordinary value refresh never replays the text
 *   first visible frame is monitor  no run; the normal entrance owns it
 *   exit / hidden / null  clears any run and a later stale monitor frame cannot
 *                         resurrect it
 */
export type HudHandoverFront = 'left' | 'right' | 'up' | 'down' | 'center'

export interface HudHandoverRun {
  /** Monotonic id; a new value may only start after a new announcement. */
  token: number
  /** Travelling direction of the shared frontier. */
  direction: HudHandoverFront
  durationMs: number
  from: 'announce'
  to: 'monitor'
}

export interface HudHandoverState {
  /** Phase observed by the previous renderer update. */
  phase: KevinHudFrame['phase'] | null
  /** Mounter session (`entryEpoch`); a new show owns a new number. */
  session: number
  run: HudHandoverRun | null
}

export interface HudHandoverEvent {
  phase: KevinHudFrame['phase'] | null
  session: number
  /** New attempt id from the caller; only used when a run actually starts. */
  token: number
  reducedMotion: boolean
  motion?: 'wipe' | 'fade' | 'none'
  skinDirection?: 'left' | 'right' | null
  configDirection?: KevinHudDirection | null
}

/**
 * The content frontier uses the same duration as the HUD's existing appearance
 * sweep, so the handover is paced like the rain front it replaces or continues.
 * It stays inside the coordinator's 600 ms close delay.
 */
export const HUD_HANDOVER_DURATION_MS = HUD_SWEEP_DURATION_MS

/** A little room after the mask clock before the transient layer is removed. */
export const HUD_HANDOVER_SETTLE_MS = 60

/**
 * The announcement stays on screen after the main process reports `monitor`
 * until its bank has at least one real sampled value. This bounded wait is not
 * a second animation: once a value lands (normally the first monitor sample,
 * ~1 s after the phase change) the one finite handover runs. If every selected
 * metric stays unavailable (for example a helper that never starts), the same
 * handover still runs at this deadline with the placeholder bank, so the HUD
 * can never remain on the launch announcement forever.
 */
export const HUD_MONITOR_READY_TIMEOUT_MS = 1_500

/**
 * Identity and clock-like metrics are always resolved by the main process, so
 * they cannot prove that a live sample has arrived. At least one selected
 * sampled metric must have a real textual value before the content handover
 * starts. `null`/missing/`--` are "not ready", not "zero".
 */
const UNSAMPLED_HUD_METRICS: ReadonlySet<KevinHudMetric> = new Set([
  'appName',
  'clock',
  'sessionTime',
  'totalTime'
])

export function hudMonitorValuesReady(
  values: Readonly<Partial<Record<KevinHudMetric, string | null>>> | null | undefined,
  metrics: readonly KevinHudMetric[]
): boolean {
  if (metrics.length === 0) return true
  let sampled = false
  for (const metric of metrics) {
    if (UNSAMPLED_HUD_METRICS.has(metric)) continue
    sampled = true
    const value = values?.[metric]
    if (typeof value !== 'string') continue
    const text = value.trim()
    if (text && text !== '--') return true
  }
  return !sampled
}

/**
 * Resolve the frontier travel from the active skin first, then the app-wide
 * HUD direction. A skin's `left`/`right` is its rain flow; the app direction is
 * the plate entrance side, so `left` means the content enters from the left and
 * the frontier travels right (and the reverse for `right`). Top/bottom map to
 * the same travel as their entrance; centre crossfades without a wipe.
 */
export function hudHandoverFront(
  skinDirection: 'left' | 'right' | null | undefined,
  configDirection: KevinHudDirection | null | undefined
): HudHandoverFront {
  if (skinDirection === 'left' || skinDirection === 'right') return skinDirection
  switch (configDirection) {
    case 'left':
      return 'right'
    case 'right':
      return 'left'
    case 'top':
      return 'down'
    case 'bottom':
      return 'up'
    default:
      return 'center'
  }
}

export function createHudHandoverState(): HudHandoverState {
  return { phase: null, session: 0, run: null }
}

/**
 * Pure reducer for the phase stream the overlay presents. It does not read
 * telemetry itself: the overlay keeps the visible phase at `announce` until a
 * real sample exists, then presents `monitor` once. The reducer therefore
 * starts exactly one run for the first readable monitor content and keeps it
 * across ordinary monitor refreshes.
 */
export function advanceHudHandover(
  state: HudHandoverState,
  event: HudHandoverEvent
): HudHandoverState {
  const session = Number.isFinite(event.session) ? event.session : 0
  const sameSession = session === state.session
  const next: HudHandoverState = {
    phase: event.phase,
    session,
    run: sameSession ? state.run : null
  }

  if (!event.phase || event.reducedMotion || event.motion === 'none' || event.phase !== 'monitor') {
    next.run = null
    return next
  }

  // Only the announcement of this very same shown session may hand over. The
  // first direct monitor frame (previous phase null) keeps its normal entrance.
  if (!sameSession || state.phase !== 'announce') return next
  // One handover per announcement. A repeat monitor update in the same show
  // keeps the in-flight run without restarting it.
  if (next.run) return next

  const front = hudHandoverFront(event.skinDirection, event.configDirection)
  next.run = {
    token: event.token,
    direction: event.motion === 'fade' ? 'center' : event.motion === 'wipe' && front === 'center' ? 'right' : front,
    durationMs: HUD_HANDOVER_DURATION_MS,
    from: 'announce',
    to: 'monitor'
  }
  return next
}

/** Remove a finished run. A stale timer can never clear a newer handover. */
export function expireHudHandover(
  state: HudHandoverState,
  token: number
): HudHandoverState {
  if (!state.run || state.run.token !== token) return state
  return { ...state, run: null }
}
