import { useCallback, useEffect, useRef, type RefObject } from 'react'
import {
  addTask,
  frostMotion,
  makeSpring,
  springSettled,
  springsActive,
  stepSpring,
  type Spring
} from './spring'

/**
 * Highly reusable "jelly" motion for any element: animates a springy position +
 * a press bulge + an inertia-driven axis-aligned stretch (no rotation). Give it
 * the target position (`x`/`y`) and whether it is pressed; it writes the element's
 * `transform` itself (so callers must not set `transform` via React).
 *
 * Used by the segmented highlight; the same hook can drive buttons, toggles, etc.
 */
export interface JellyOptions {
  /** Target translation in px. */
  x?: number
  y?: number
  /** Long-press / grabbed state → bulges the element. */
  pressed?: boolean
  bulge?: number
  maxStretch?: number
  stretchK?: number
  baseScaleX?: number
  baseScaleY?: number
}

export interface JellySprings {
  pos: Spring
  posy: Spring
  pop: Spring
  deform: Spring
  u: number
  task: boolean
}

export function createJellySprings(options: JellyOptions): JellySprings {
  return {
    pos: makeSpring(options.x ?? 0),
    posy: makeSpring(options.y ?? 0),
    pop: makeSpring(1),
    deform: makeSpring(0),
    u: 1,
    task: false
  }
}

function pressScale(options: JellyOptions): number {
  return options.pressed ? (options.bulge ?? 1.1) : 1
}

export function jellyTransform(state: JellySprings, options: JellyOptions): string {
  const a = state.deform.v
  const sx = (1 + state.u * a) * state.pop.v * (options.baseScaleX ?? 1)
  const sy = (1 - state.u * a) * state.pop.v * (options.baseScaleY ?? 1)
  return `translate(${state.pos.v.toFixed(2)}px, ${state.posy.v.toFixed(2)}px) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`
}

/**
 * Put the highlight directly at its layout target. This is the paused/reduced
 * motion path: no spring task, no transition, and no stale transform from the
 * previous selection while a game keeps the continuous visual gate closed.
 */
export function settleJelly(state: JellySprings, options: JellyOptions): void {
  state.pos.v = state.pos.target = options.x ?? 0
  state.posy.v = state.posy.target = options.y ?? 0
  state.pop.v = state.pop.target = pressScale(options)
  state.deform.v = state.deform.target = 0
  for (const spring of [state.pos, state.posy, state.pop, state.deform]) spring.vel = 0
  state.u = 0
}

/** Continuous spring motion is optional; paused/reduced motion still selects. */
export function shouldAnimateJelly(
  springsRunning: boolean,
  visualPaused: boolean,
  reducedMotion: boolean
): boolean {
  return springsRunning && !visualPaused && !reducedMotion
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false
}

export function useJelly(ref: RefObject<HTMLElement | null>, options: JellyOptions): void {
  const opts = useRef(options)
  const stop = useRef<(() => void) | undefined>()
  opts.current = options
  const s = useRef<JellySprings>(createJellySprings(options))

  const snap = useCallback((): void => {
    stop.current?.()
    stop.current = undefined
    const state = s.current
    state.task = false
    const current = opts.current
    settleJelly(state, current)
    const el = ref.current
    if (el) el.style.transform = jellyTransform(state, current)
  }, [])

  const ensure = (): void => {
    const st = s.current
    if (st.task) return
    st.task = true
    stop.current = addTask((dt) => {
      const o = opts.current
      st.pos.target = o.x ?? 0
      st.posy.target = o.y ?? 0
      st.pop.target = pressScale(o)
      // Inertia: stretch along the direction of travel, squeeze across it.
      const speed = Math.hypot(st.pos.vel, st.posy.vel)
      st.deform.target = Math.min(o.maxStretch ?? 0.2, speed * (o.stretchK ?? 0.008))
      const denom = Math.abs(st.pos.vel) + Math.abs(st.posy.vel) + 1e-4
      if (speed > 12) st.u = (Math.abs(st.pos.vel) - Math.abs(st.posy.vel)) / denom
      // 霆骇列律 replaces the elastic slide with a stiffer frost snap.
      if (frostMotion()) {
        stepSpring(st.pos, dt, 900, 28)
        stepSpring(st.posy, dt, 900, 28)
      } else {
        stepSpring(st.pos, dt)
        stepSpring(st.posy, dt)
      }
      // Same tuning as the drag hook so every jelly effect feels identical.
      stepSpring(st.pop, dt, 240, 7)
      stepSpring(st.deform, dt, 620, 20)
      const el = ref.current
      if (el) el.style.transform = jellyTransform(st, o)
      const settled =
        springSettled(st.pos, 0.2, 0.4) &&
        springSettled(st.posy, 0.2, 0.4) &&
        springSettled(st.pop) &&
        springSettled(st.deform)
      if (settled) {
        st.task = false
        return false
      }
      return true
    })
  }

  const mounted = useRef(false)
  const prevPressed = useRef(false)
  useEffect(() => () => {
    stop.current?.()
    s.current.task = false
  }, [])
  useEffect(() => {
    if (!mounted.current) {
      // First appearance: jump straight to the target position (no slide-in when
      // the page opens); only subsequent value changes animate.
      mounted.current = true
      s.current.pos.v = options.x ?? 0
      s.current.posy.v = options.y ?? 0
    }
    // On release, guarantee a visible pop even for a very short tap.
    if (prevPressed.current && !options.pressed) {
      const bulge = options.bulge ?? 1.1
      if (s.current.pop.v < 1 + (bulge - 1) * 0.4) s.current.pop.v = 1 + (bulge - 1) * 0.7
    }
    prevPressed.current = !!options.pressed
    const visualPaused =
      typeof document !== 'undefined' &&
      document.documentElement.hasAttribute('data-visual-paused')
    if (!shouldAnimateJelly(springsActive(), visualPaused, prefersReducedMotion())) {
      // The continuous spring loop is deliberately off while a game runs or the
      // window is hidden. The chosen option is still essential feedback, so land
      // on its measured layout position immediately instead of leaving the old
      // transform frozen mid-slide.
      snap()
      return
    }
    ensure()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.x, options.y, options.pressed])

  // Pausing mid-slide must also settle: the task cannot keep advancing while
  // the shared gate is closed. Local UI still selects after a paused change.
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
    const root = document.documentElement
    const sync = (): void => {
      if (!shouldAnimateJelly(springsActive(), root.hasAttribute('data-visual-paused'), prefersReducedMotion()))
        snap()
    }
    const observer = new MutationObserver(sync)
    observer.observe(root, { attributes: true, attributeFilter: ['data-visual-paused'] })
    const motion =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : undefined
    motion?.addEventListener('change', sync)
    sync()
    return () => {
      observer.disconnect()
      motion?.removeEventListener('change', sync)
    }
  }, [snap])
}
