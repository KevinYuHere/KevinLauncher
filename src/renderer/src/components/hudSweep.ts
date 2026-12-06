/**
 * State and geometry for the built-in Signal Deck HUD's real entrance/exit.
 *
 * The transition itself is the game-bar expand sweep: the same travelling rain
 * band is painted by `theme/rainSweep.ts`, while this module only decides
 * whether a sweep is allowed, which way it runs, and where the HUD's reveal
 * edge sits on the very same clock. Other HUD skins never enter this path, and
 * the persistent `.khud-rain` skin canvas is deliberately not consulted here.
 */
import type { KevinHudFrame } from '@shared/kevinHud'
import { OFFICIAL_SIGNAL_DECK } from '@shared/officialExtensions'
import { rainSweepBand, type RainSweepRecipe } from '../theme/rainSweep'

export type HudSweepMode = 'enter' | 'exit'
export type HudSweepDirection = 'left' | 'right'

export interface HudSweepRun {
  mode: HudSweepMode
  /** Monotonic run id; a new value restarts the canvas clock. */
  token: number
  /**
   * Normalized progress where this run starts. A full appearance starts at 0;
   * a close that interrupts an unfinished appearance starts at the matching
   * edge so quick hide/reshow never jumps the visible plate.
   */
  from: number
  /** The sweep clock reached 1. Exit keeps its closed mask until the hide. */
  done: boolean
}

/**
 * The reveal half of the shared timeline. It stays inside the coordinator's
 * 600 ms `KEVIN_HUD_CLOSE_DELAY_MS` so the native window is never destroyed
 * before the sweep has actually crossed the HUD.
 */
export const HUD_SWEEP_DURATION_MS = 520

/** A width where the bar band is proportional, so fractions are stable. */
const REFERENCE_WIDTH = 1000

const clamp01 = (value: number): number =>
  Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0

/**
 * The two built-in Signal Deck HUD modes (`hud/rain.css` and `hud/glow.css`)
 * are one official skin. Only that skin opts into the sweep; a disabled
 * extension has no `themeSkin`, and every other pack keeps its own entrance.
 */
export function isSignalDeckHudSkin(
  skin: KevinHudFrame['themeSkin'] | null | undefined
): boolean {
  return skin?.id === OFFICIAL_SIGNAL_DECK && skin.glyphFlow === 'rain'
}

/** Entrance opens left→right; the exit is the sensible reverse, right→left. */
export function hudSweepDirection(mode: HudSweepMode): HudSweepDirection {
  return mode === 'enter' ? 'right' : 'left'
}

/** The resolved themed skin exactly carries the HUD's rain recipe. */
export function hudSweepRecipe(
  skin: KevinHudFrame['themeSkin'] | null | undefined
): RainSweepRecipe {
  // The host already resolved the package ambience and the active app theme
  // colour into this skin; pass those exact values so the transient sweep can
  // never disagree with the stable HUD rain.
  return {
    color: skin?.accent ?? '#17468C',
    density: skin?.rainDensity,
    style: skin?.rainStyle,
    seed: 0
  }
}

function rawBandEdge(mode: HudSweepMode, progress: number, width: number): number {
  const band = rainSweepBand(
    clamp01(progress),
    hudSweepDirection(mode),
    Math.max(1, width)
  )
  // The reveal edge is the band's leading (right) edge in both directions: the
  // entrance reveals the plate behind the incoming rain, and the exit hides it
  // behind the outgoing rain. Keeping the curtain inside the still-visible
  // plate avoids painting rain over the transparent area in front of it.
  return band.end
}

/** Pixel position of the HUD reveal edge for one painted sweep frame. */
export function hudSweepEdgePx(
  mode: HudSweepMode,
  progress: number,
  width: number
): number {
  if (!Number.isFinite(width) || width <= 0) return 0
  return Math.max(0, Math.min(width, rawBandEdge(mode, progress, width)))
}

/**
 * Width-independent reveal edge (0…1). A wide HUD uses the proportional part of
 * the bar band, so this is the exact same fraction as `hudSweepEdgePx`.
 */
export function hudSweepEdgeFraction(
  mode: HudSweepMode,
  progress: number
): number {
  return clamp01(rawBandEdge(mode, progress, REFERENCE_WIDTH) / REFERENCE_WIDTH)
}

/**
 * Map the current appearance edge onto the close clock. `1` means the close is
 * already at its fully closed edge, `0` means it starts from the full plate.
 */
export function hudSweepExitFromEnter(progress: number): number {
  const edge = hudSweepEdgeFraction('enter', progress)
  if (edge >= 1) return 0
  if (edge <= 0) return 1
  const start = rawBandEdge('exit', 0, REFERENCE_WIDTH) / REFERENCE_WIDTH
  const end = rawBandEdge('exit', 1, REFERENCE_WIDTH) / REFERENCE_WIDTH
  const travel = start - end
  if (!(travel > 0)) return 1
  // The close band starts with its trailing edge just outside the right side
  // and leaves fully past the left side; solve the linear edge exactly instead
  // of assuming the clamped fraction spans 0…1.
  return clamp01((start - edge) / travel)
}

export interface HudSweepTransitionInput {
  skin: KevinHudFrame['themeSkin'] | null | undefined
  phase: KevinHudFrame['phase'] | null
  /** Phase observed before this update; null is the first visible frame. */
  previousPhase: KevinHudFrame['phase'] | null
  reducedMotion: boolean
  /** Run currently mounted on the surface, if any. */
  current: HudSweepRun | null
  /** Latest painted progress of `current` (0 when it has not painted). */
  progress: number
}

/**
 * Pure phase/selection state machine. It returns the run the surface should
 * mount, or null when no sweep layer may exist:
 * - no extension / another skin / reduced motion → null;
 * - first visible frame or a real re-entry → one entrance run;
 * - a phase update while already visible (live settings) → no new entrance,
 *   so changing a skin cannot be mistaken for the entrance;
 * - close during an unfinished entrance → one reverse run from the matching
 *   reveal edge; close after a finished entrance → a normal full reverse.
 */
export function nextHudSweepRun(
  input: HudSweepTransitionInput
): HudSweepRun | null {
  const { skin, phase, previousPhase, reducedMotion, current, progress } = input
  if (!phase || reducedMotion || !isSignalDeckHudSkin(skin)) return null

  if (phase === 'exit') {
    if (current?.mode === 'exit') return current
    const token = (current?.token ?? 0) + 1
    if (current?.mode === 'enter' && !current.done) {
      const from = hudSweepExitFromEnter(progress)
      return { mode: 'exit', token, from, done: from >= 1 }
    }
    return { mode: 'exit', token, from: 0, done: false }
  }

  // Announcement and monitor are the visible half of the same show.
  if (current?.mode === 'enter') return current.done ? null : current
  const reentry = previousPhase === 'exit' || previousPhase === null
  if (!reentry) return null
  return { mode: 'enter', token: (current?.token ?? 0) + 1, from: 0, done: false }
}

/** Progress of a controller that started at `from` after `elapsedMs`. */
export function hudSweepProgress(
  elapsedMs: number,
  from: number,
  durationMs = HUD_SWEEP_DURATION_MS
): number {
  const duration = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 1
  const base = Number.isFinite(from) ? clamp01(from) : 0
  return clamp01(base + Math.max(0, elapsedMs) / duration)
}

/** The smallest DOM-free surface the sweep clock needs. */
export interface HudSweepSize {
  width: number
  height: number
}

export interface HudSweepScheduler {
  now(): number
  request(callback: (now: number) => void): number
  cancel(handle: number): void
}

export interface HudSweepSurfacePort {
  /** Current CSS size; null while the host is not measurable. */
  measure(): HudSweepSize | null
  /** Clear and paint the transient band for this progress. */
  paint(progress: number, elapsedSeconds: number, size: HudSweepSize): void
  /** Couple the plate/foreground reveal to the same progress. */
  reveal(progress: number, mode: HudSweepMode): void
}

export interface HudSweepControllerOptions {
  mode: HudSweepMode
  from?: number
  durationMs?: number
  surface: HudSweepSurfacePort
  scheduler?: HudSweepScheduler
  /** Hidden window / `[data-visual-paused]`; checked once per frame. */
  isPaused?: () => boolean
  onDone?: (mode: HudSweepMode) => void
}

export interface HudSweepController {
  /** Stop the clock without completing or calling `onDone`. */
  dispose(): void
  /** Stop scheduling until `resume()`; retained elapsed time is not lost. */
  pause(): void
  /** Continue from the retained elapsed time. */
  resume(): void
  /** Jump straight to progress 1 (reduced motion / lost visibility). */
  complete(): void
  progress(): number
  done(): boolean
}

const rafScheduler: HudSweepScheduler = {
  now: () => performance.now(),
  request: (callback) => requestAnimationFrame(callback),
  cancel: (handle) => cancelAnimationFrame(handle)
}

/**
 * The controller behind the HUD's transient sweep. It owns exactly one RAF
 * chain, pauses without losing elapsed time, completes from the caller's
 * hand-off, and cancels synchronously on unmount. Unit tests drive it with a
 * fake scheduler, so mount/unmount/reentry are exercised without a real window.
 */
export function createHudSweepController(
  options: HudSweepControllerOptions
): HudSweepController {
  const scheduler = options.scheduler ?? rafScheduler
  const duration =
    Number.isFinite(options.durationMs) && (options.durationMs ?? 0) > 0
      ? (options.durationMs as number)
      : HUD_SWEEP_DURATION_MS
  const from = Number.isFinite(options.from) ? clamp01(options.from ?? 0) : 0
  let handle = 0
  let elapsedMs = from * duration
  let last = scheduler.now()
  let disposed = false
  let paused = false
  let finished = false
  let current = from

  const finish = () => {
    if (finished || disposed) return
    finished = true
    current = 1
    if (handle) {
      scheduler.cancel(handle)
      handle = 0
    }
    options.onDone?.(options.mode)
  }

  const paint = (progress: number) => {
    current = progress
    options.surface.reveal(progress, options.mode)
    const size = options.surface.measure()
    if (!size || size.width <= 0 || size.height <= 0) return
    options.surface.paint(progress, elapsedMs / 1000, size)
  }

  const schedule = () => {
    if (disposed || finished || paused || handle) return
    handle = scheduler.request(step)
  }

  const step = (now: number) => {
    handle = 0
    if (disposed || finished) return
    if (options.isPaused?.()) {
      paused = true
      return
    }
    elapsedMs += Math.max(0, now - last)
    last = now
    const progress = clamp01(elapsedMs / duration)
    paint(progress)
    if (progress >= 1) finish()
    else schedule()
  }

  if (from >= 1) {
    // Nothing is visible yet: a close started from an already closed edge.
    paint(1)
    finish()
  } else {
    schedule()
  }

  return {
    dispose() {
      disposed = true
      if (handle) {
        scheduler.cancel(handle)
        handle = 0
      }
    },
    pause() {
      if (disposed || finished) return
      paused = true
      if (handle) {
        scheduler.cancel(handle)
        handle = 0
      }
    },
    resume() {
      if (disposed || finished) return
      paused = false
      last = scheduler.now()
      schedule()
    },
    complete() {
      if (disposed || finished) return
      elapsedMs = duration
      paint(1)
      finish()
    },
    progress: () => current,
    done: () => finished
  }
}
