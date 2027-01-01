import { RAIN_FRONT_LAYER, RAIN_SPEEDS } from './signalField'

/**
 * The one code-rain pace table for every surface that has a real travel axis:
 * the launch-button hover, the persistent horizontal HUD rain, the HUD
 * entrance/exit sweep, the game bar, the page sweep and the full-screen launch.
 *
 * The user-visible rule is "the same rain, but its speed follows the distance it
 * actually has to cross". The base is the public ambience foreground speed
 * (`RAIN_SPEEDS[RAIN_FRONT_LAYER]`); a span maps to a multiplier >= 1 that is
 * applied on top of the existing per-column/per-stream random family, so the
 * result is never one constant velocity:
 * - a short launch button keeps the calm foreground base (~118 px/s instead of
 *   the beta.9 fixed 2.4x);
 * - a HUD, bar, page or launch screen accelerates smoothly with its real width
 *   or height, and both the multiplier and the whole-front duration are capped.
 *
 * This module is intentionally canvas-free and dependency-free so any surface
 * (including the game-bar owner) can resolve the same pace without importing a
 * painter or a second speed table.
 */

export type RainPaceDirection = 'left' | 'right' | 'down' | 'up'

/** The public ambience foreground base speed, in CSS px/s. Never changed here. */
export const RAIN_PACE_BASE_SPEED = RAIN_SPEEDS[RAIN_FRONT_LAYER]

/** A span at or below the knee keeps exactly the ambient foreground base. */
export const RAIN_PACE_SPEED_FLOOR = 1
/** Long surfaces stop accelerating here; the random family still varies. */
export const RAIN_PACE_SPEED_CAP = 2.5
export const RAIN_PACE_KNEE_SPAN = 160
export const RAIN_PACE_FULL_SPAN = 1600

/**
 * Front-completion time. The very short launch button already spans a whole
 * gesture in 320 ms; from there the time grows with the distance so a wide page
 * or a tall launch screen is not crossed in a flash. 900 ms is the cap: a
 * longer surface accelerates instead of stretching the transition forever.
 */
export const RAIN_PACE_MIN_FRONT_MS = 320
export const RAIN_PACE_MAX_FRONT_MS = 900
/** The span that already consumes the minimum front time. */
export const RAIN_PACE_FRONT_START_SPAN = 138
export const RAIN_PACE_FRONT_RAMP_MS_PER_PX =
  (RAIN_PACE_MAX_FRONT_MS - RAIN_PACE_MIN_FRONT_MS) /
  (RAIN_PACE_FULL_SPAN - RAIN_PACE_FRONT_START_SPAN)

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value))

const finite = (value: number): number => (Number.isFinite(value) ? value : 0)

/** Real visible motion-axis span in CSS px (`down` and `up` share the height). */
export function rainPaceSpan(
  direction: RainPaceDirection,
  width: number,
  height: number
): number {
  const vertical = direction !== 'left' && direction !== 'right'
  return Math.max(0, finite(vertical ? height : width))
}

/**
 * Monotonic, never below 1 (the ambient foreground base) and capped at 2.5.
 * The smoothstep makes the short-button/HUD range change gently instead of
 * jumping at a threshold. Callers must still apply it to the shared random
 * family, never as a constant speed.
 */
export function rainPaceSpeedMultiplier(span: number): number {
  const live = Math.max(0, finite(span))
  if (live <= RAIN_PACE_KNEE_SPAN) return RAIN_PACE_SPEED_FLOOR
  if (live >= RAIN_PACE_FULL_SPAN) return RAIN_PACE_SPEED_CAP
  const t = (live - RAIN_PACE_KNEE_SPAN) / (RAIN_PACE_FULL_SPAN - RAIN_PACE_KNEE_SPAN)
  const eased = t * t * (3 - 2 * t)
  return RAIN_PACE_SPEED_FLOOR + (RAIN_PACE_SPEED_CAP - RAIN_PACE_SPEED_FLOOR) * eased
}

/** Base movement of one glyph at this span, in CSS px/s (before the random family). */
export function rainPaceCharacterSpeed(span: number): number {
  return RAIN_PACE_BASE_SPEED * rainPaceSpeedMultiplier(span)
}

/** Suggested time for the sweep front to cross the whole surface, in ms. */
export function rainPaceFrontDuration(span: number): number {
  const live = Math.max(0, finite(span))
  return clamp(
    RAIN_PACE_MIN_FRONT_MS +
      (live - RAIN_PACE_FRONT_START_SPAN) * RAIN_PACE_FRONT_RAMP_MS_PER_PX,
    RAIN_PACE_MIN_FRONT_MS,
    RAIN_PACE_MAX_FRONT_MS
  )
}

/**
 * Effective gesture duration: the caller's authored/theme duration is a lower
 * bound (it is never shortened), but a span that needs more time than the
 * caller asked for gets the paced front duration. This is what keeps a very
 * short surface from flashing even if its requested duration is tiny, and it is
 * bounded by `RAIN_PACE_MAX_FRONT_MS` because the suggestion itself is capped.
 */
export function rainPaceSweepDuration(requestedMs: number, span: number): number {
  const requested = Number.isFinite(requestedMs) && requestedMs > 0 ? requestedMs : 0
  return Math.max(requested, rainPaceFrontDuration(span))
}
