import { parseCssColor } from '../contrast'
import {
  rainPaceSpeedMultiplier,
  rainPaceSweepDuration
} from './rainPace'
import { buildRainSweepField, rainSweepLanes, type RainSweepRecipe } from './rainSweep'
import { RAIN_DEFAULT_DENSITY, type RainDirection, type RainField } from './signalField'

/**
 * The launch button's declared hover rain. It is a renderer-local canvas
 * controller around the one shared foreground painter and the same
 * game-bar/HUD sweep recipe: the same glyph atlas, 11 CSS px glyphs, head/tail
 * fade, mutation and speed family. Only the horizontal axis and the button clip
 * differ.
 *
 * The controller never imports the HUD module or checks a HUD skin. It starts
 * when the launch button's installed ornament declares hover rain. A mixed or disabled
 * launchButton area keeps its own hover treatment.
 *
 * Entry/exit are deliberately not a canvas show/hide:
 * - the field is revealed behind a soft leading edge travelling left→right, so
 *   the first displayed frame is empty and the steady frame is the full field;
 * - pointerleave freezes the reveal, keeps the field flowing and fades the
 *   whole surface over a few hundred milliseconds before removing the canvas;
 * - re-entering during that fade reverses the fade from its current brightness
 *   and continues the same reveal instead of starting full.
 * The shared sweep band (`drawRainSweep`) is a one-shot wipe that is never a
 * full-width steady field, so a persistent hover uses the field's soft edge
 * with the shared `buildRainSweepField` recipe rather than that band.
 */

export const LAUNCH_HOVER_RAIN_CLASS = 'kl-start-rain'
export const LAUNCH_HOVER_RAIN_DIRECTION: RainDirection = 'right'
export const LAUNCH_HOVER_RAIN_FALLBACK = '#17468C'
/** Keep the button useful in a zero-sized/display:none host. */
const MIN_RAIN_SIZE = 8
/**
 * One soft leading edge enters from the left over at least this many
 * milliseconds. The real value follows the measured button width through the
 * shared pace table, so a short button is slower than beta.9's fixed 280 ms and
 * a wide button is not crossed in a flash (see `launchHoverRainEnterMs`).
 */
export const LAUNCH_HOVER_RAIN_ENTER_MS = 280
/** Upper bound for the hover reveal so a wide button still feels responsive. */
export const LAUNCH_HOVER_RAIN_ENTER_MAX_MS = 560
/** Pointerleave keeps the residual field and fades it for this long. */
export const LAUNCH_HOVER_RAIN_EXIT_MS = 320
/** A stalled tab must not jump the reveal or fade to its endpoint. */
export const LAUNCH_HOVER_RAIN_MAX_FRAME_MS = 50
/** The entry edge blends over this fraction of the button width. */
export const LAUNCH_HOVER_RAIN_EDGE_RATIO = 0.42
export const LAUNCH_HOVER_RAIN_EDGE_MIN = 18
export const LAUNCH_HOVER_RAIN_EDGE_MAX = 72

const clamp01 = (value: number): number =>
  Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0

const smoothstep = (value: number): number => {
  const t = clamp01(value)
  return t * t * (3 - 2 * t)
}

/**
 * Entry front and whole-surface presence. `reveal` is the soft leading edge's
 * progress (0 = nothing, 1 = the full field); `presence` is the exit fade
 * (1 = the current reveal is at full brightness, 0 = removed).
 */
export interface LaunchHoverRainTiming {
  reveal: number
  presence: number
}

export function createLaunchHoverRainTiming(): LaunchHoverRainTiming {
  // A fresh hover does not need a second alpha ramp: the reveal itself is the
  // entrance. Keeping presence at 1 makes the first visible glyphs full ink.
  return { reveal: 0, presence: 1 }
}

/**
 * Enter/reveal duration for the measured button width. The shared pace table
 * starts every surface at the calm ambience foreground speed and gives the short
 * button a slightly longer front than beta.9, while a wide button is not
 * uncovered in one frame. Clamped so hover feedback always stays responsive.
 */
export function launchHoverRainEnterMs(width: number): number {
  const live = Number.isFinite(width) ? Math.max(0, width) : 0
  return Math.min(
    LAUNCH_HOVER_RAIN_ENTER_MAX_MS,
    Math.max(
      LAUNCH_HOVER_RAIN_ENTER_MS,
      rainPaceSweepDuration(LAUNCH_HOVER_RAIN_ENTER_MS, live)
    )
  )
}

/** Character-speed multiplier for this button width; 138 px resolves to 1.0x. */
export function launchHoverRainSpeedMultiplier(width: number): number {
  return rainPaceSpeedMultiplier(Number.isFinite(width) ? Math.max(0, width) : 0)
}

/**
 * Advance the hover clock by one capped frame. Reveal only grows while the
 * pointer is over the button; leaving freezes it (no new area is uncovered) and
 * fades the existing surface. Re-entering before the fade ends reverses the
 * presence from exactly where it stopped. `enterMs` carries the measured
 * span-based reveal rate; the default keeps the pure timing helper usable
 * offline with the original beta.9 rate.
 */
export function advanceLaunchHoverRainTiming(
  state: LaunchHoverRainTiming,
  deltaMs: number,
  hovered: boolean,
  enterMs = LAUNCH_HOVER_RAIN_ENTER_MS
): LaunchHoverRainTiming {
  const delta = Math.min(
    LAUNCH_HOVER_RAIN_MAX_FRAME_MS,
    Math.max(0, Number.isFinite(deltaMs) ? deltaMs : 0)
  )
  const enter = Number.isFinite(enterMs) && enterMs > 0
    ? Math.max(1, enterMs)
    : LAUNCH_HOVER_RAIN_ENTER_MS
  const reveal = hovered
    ? clamp01(state.reveal + delta / enter)
    : clamp01(state.reveal)
  const presence = hovered
    ? clamp01(state.presence + delta / enter)
    : clamp01(state.presence - delta / LAUNCH_HOVER_RAIN_EXIT_MS)
  return { reveal, presence }
}

/** Visual whole-surface opacity for the current presence. */
export function launchHoverRainOpacity(presence: number): number {
  return smoothstep(presence)
}

/** Blending width of the soft leading edge at this button width. */
export function launchHoverRainEdgeSoftness(width: number): number {
  const live = Number.isFinite(width) ? Math.max(0, width) : 0
  return Math.min(
    LAUNCH_HOVER_RAIN_EDGE_MAX,
    Math.max(LAUNCH_HOVER_RAIN_EDGE_MIN, live * LAUNCH_HOVER_RAIN_EDGE_RATIO)
  )
}

export interface LaunchHoverRainEdge {
  /** Left side of the fade (opaque from here to the far left). */
  from: number
  /** Right side of the fade (transparent from here to the far right). */
  to: number
  /** True once the reveal has crossed the whole button; no edge mask needed. */
  full: boolean
}

/**
 * Geometry of the soft leading edge. At reveal 0 the edge sits at x=0, so the
 * first frame is empty. At reveal 1 the fade has completely left the right
 * edge, so the steady frame is the full field with no visible seam.
 */
export function launchHoverRainEdge(reveal: number, width: number): LaunchHoverRainEdge {
  const live = Number.isFinite(width) ? Math.max(0, width) : 0
  if (live <= 0) return { from: 0, to: 0, full: false }
  if (clamp01(reveal) >= 1) return { from: live, to: live, full: true }
  const softness = launchHoverRainEdgeSoftness(live)
  const front = smoothstep(reveal) * (live + softness)
  return { from: front - softness, to: front, full: false }
}

/**
 * A short button cannot rely on the shared height/16 lane cap (it leaves only
 * three lanes). The shared sweep lane count gives several overlapping,
 * scattered lanes without shrinking a single glyph.
 */
export function launchHoverRainLanes(height: number): number {
  return rainSweepLanes(height)
}

/** Foreground-only HUD/game-bar recipe; tests paint this, not a thinner copy. */
export function launchHoverRainRecipe(color: string, width?: number): RainSweepRecipe {
  return {
    color,
    density: RAIN_DEFAULT_DENSITY,
    style: 'filament',
    seed: 0,
    ...(Number.isFinite(width) && (width as number) > 0
      ? { alongSpan: width }
      : {})
  }
}

export function launchHoverRainField(
  color: string,
  height: number,
  width?: number
): RainField {
  return buildRainSweepField(
    launchHoverRainRecipe(color, width),
    LAUNCH_HOVER_RAIN_DIRECTION,
    height,
    Number.isFinite(width) && (width as number) > 0 ? width : undefined
  )
}

/** Normalise any CSS colour the host exposes to the shared painter's hex form. */
export function launchHoverRainColor(value: string): string | null {
  const rgba = parseCssColor(value)
  if (!rgba || rgba.a <= 0) return null
  const channel = (number: number): string =>
    Math.max(0, Math.min(255, Math.round(number)))
      .toString(16)
      .padStart(2, '0')
  return `#${channel(rgba.r)}${channel(rgba.g)}${channel(rgba.b)}`
}

function cssProperty(el: Element, name: string): string {
  if (typeof getComputedStyle !== 'function') return ''
  try {
    return getComputedStyle(el).getPropertyValue(name).trim()
  } catch {
    return ''
  }
}

/**
 * Signal Deck deliberately publishes no editable hover colour: the rain follows
 * the current app theme (`--brand`) exactly like its HUD skin and pointer
 * effects. The inherited button token is checked first because the pack runtime
 * keeps the app colour there even when an area palette exists; `--kl-accent`
 * remains a fallback for hosts that expose only that token.
 */
export function launchHoverRainInk(button: Element): string {
  const candidates = [
    cssProperty(button, '--brand'),
    cssProperty(button, '--kl-accent'),
    typeof document === 'undefined' ? '' : cssProperty(document.documentElement, '--brand')
  ]
  for (const candidate of candidates) {
    const color = launchHoverRainColor(candidate)
    if (color) return color
  }
  return LAUNCH_HOVER_RAIN_FALLBACK
}

/**
 * Find the current area recipe's rain ornament on this button. The ornament is created and removed by the generic runtime, so this
 * also covers a mixed launchButton area and a disabled package without teaching
 * the button how HUD skins work.
 */
export function launchHoverRainOrnament(button: Element): Element | undefined {
  return Array.from(button.children).find(child => child.classList?.contains('kl-ornament') &&
    child.getAttribute('data-kl-hover-motion') === 'rain')
}

/** One hover-owned canvas; never a visible control and never a hit target. */
export function createLaunchHoverRainCanvas(): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.className = LAUNCH_HOVER_RAIN_CLASS
  canvas.ariaHidden = 'true'
  canvas.dataset.klStartRain = 'signal'
  canvas.dataset.klSignalDirection = LAUNCH_HOVER_RAIN_DIRECTION
  return canvas
}

export interface LaunchHoverRain {
  /** True while a canvas is mounted, including the short pointerleave fade. */
  readonly active: boolean
  /** Soft leading-edge progress (0…1); exposed for the offline timing tests. */
  readonly reveal: number
  /** Whole-surface fade (0…1); exposed for the offline timing tests. */
  readonly presence: number
  /** Measured span-based reveal duration (ms); exposed for the timing tests. */
  readonly enterMs: number
  /** Measured character-speed multiplier; exposed for the pace tests. */
  readonly speedMultiplier: number
  /** Re-evaluate hover and the installed area recipe (used by the observers). */
  refresh(): void
  dispose(): void
}

const px = (value: number): number => Math.max(0, Number.isFinite(value) ? value : 0)

/**
 * Attach one lifecycle to one real launch button. The listener set, canvas,
 * field and frame callback are all owned here; the component only has to keep
 * the returned disposer until unmount.
 */
export function mountLaunchHoverRain(button: HTMLButtonElement): LaunchHoverRain {
  const motion =
    typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null
  let hovered = false
  let active = false
  let disposed = false
  let canvas: HTMLCanvasElement | null = null
  let brush: CanvasRenderingContext2D | null = null
  let field: RainField | null = null
  let owner: Element | undefined
  let timing: LaunchHoverRainTiming = createLaunchHoverRainTiming()
  let frame = 0
  let width = 0
  let height = 0
  let ratio = 1
  let elapsed = 0
  let last = 0
  // Resolved from the live button width: the short button keeps the ambient
  // foreground base and a slightly longer reveal; a wide button breathes faster
  // without ever flashing its reveal.
  let enterMs = LAUNCH_HOVER_RAIN_ENTER_MS
  let speedMultiplier = 1
  // The atlas and halo are the expensive part of a field. Keep one between
  // hovers of the same size/colour; the painter itself is state-free.
  let cachedField: RainField | null = null
  let cachedFieldKey = ''

  const paused = (): boolean =>
    typeof document !== 'undefined' &&
    (document.hidden || document.documentElement.hasAttribute('data-visual-paused'))

  const cancelFrame = (): void => {
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    last = 0
  }

  function measure(rect: DOMRect): boolean {
    if (!canvas) return false
    const nextWidth = px(rect.width)
    const nextHeight = px(rect.height)
    if (nextWidth < MIN_RAIN_SIZE || nextHeight < MIN_RAIN_SIZE) return false
    const nextRatio = Math.min(2, Math.max(1, devicePixelRatio || 1))
    const pixelWidth = Math.max(1, Math.round(nextWidth * nextRatio))
    const pixelHeight = Math.max(1, Math.round(nextHeight * nextRatio))
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight
    width = nextWidth
    height = nextHeight
    ratio = nextRatio
    enterMs = launchHoverRainEnterMs(nextWidth)
    speedMultiplier = launchHoverRainSpeedMultiplier(nextWidth)
    if (canvas) {
      canvas.dataset.klStartRainSpan = String(Math.round(nextWidth))
      canvas.dataset.klStartRainSpeed = speedMultiplier.toFixed(2)
      canvas.dataset.klStartRainEnterMs = String(Math.round(enterMs))
    }
    return true
  }

  /** Destination-in gradient: keeps the glyphs and applies the soft edge/fade. */
  function maskEdge(edge: LaunchHoverRainEdge, opacity: number): void {
    if (!brush) return
    brush.save()
    brush.globalCompositeOperation = 'destination-in'
    if (edge.full) {
      // A full-width fade still needs a uniform alpha, not a visible edge.
      brush.globalAlpha = opacity
      brush.fillStyle = '#000'
      brush.fillRect(0, 0, width, height)
    } else {
      const gradient = brush.createLinearGradient(edge.from, 0, edge.to, 0)
      gradient.addColorStop(0, `rgba(0, 0, 0, ${opacity})`)
      gradient.addColorStop(1, 'rgba(0, 0, 0, 0)')
      brush.fillStyle = gradient
      brush.fillRect(0, 0, width, height)
    }
    brush.restore()
  }

  function paint(): void {
    if (!brush || !field || !width || !height) return
    brush.setTransform(ratio, 0, 0, ratio, 0, 0)
    brush.globalCompositeOperation = 'source-over'
    brush.globalAlpha = 1
    brush.clearRect(0, 0, width, height)
    const opacity = launchHoverRainOpacity(timing.presence)
    const edge = launchHoverRainEdge(timing.reveal, width)
    if (canvas) {
      canvas.dataset.klStartRainPhase = hovered
        ? edge.full
          ? 'steady'
          : 'enter'
        : 'exit'
    }
    if (opacity <= 0 || edge.to <= 0) return
    // Paint the real shared field first; the transient edge/fade is a mask over
    // it, so glyphs, atlas, ink and motion are exactly the steady recipe.
    field.paint(brush, elapsed, width, height, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, {
      clip: { x: 0, y: 0, width, height }
    })
    if (!edge.full || opacity < 1) maskEdge(edge, opacity)
    brush.globalCompositeOperation = 'source-over'
    brush.globalAlpha = 1
  }

  /** Reduced motion keeps one static frame as hover feedback, never a loop. */
  function drawStatic(): void {
    cancelFrame()
    timing = { reveal: 1, presence: 1 }
    paint()
  }

  function startLoop(): void {
    if (!active || frame || paused() || motion?.matches) return
    last = 0
    frame = requestAnimationFrame(tick)
  }

  function tick(now: number): void {
    frame = 0
    if (!active || disposed) return
    if (paused() || motion?.matches) return
    if (!last) last = now
    const delta = Math.min(
      LAUNCH_HOVER_RAIN_MAX_FRAME_MS,
      Math.max(0, Number.isFinite(now - last) ? now - last : 0)
    )
    last = now
    elapsed += delta / 1000
    timing = advanceLaunchHoverRainTiming(timing, delta, hovered, enterMs)
    paint()
    if (!hovered && timing.presence <= 0) {
      stop()
      return
    }
    frame = requestAnimationFrame(tick)
  }

  function stop(): void {
    active = false
    owner = undefined
    cancelFrame()
    canvas?.remove()
    canvas = null
    brush = null
    field = null
    width = 0
    height = 0
    elapsed = 0
    enterMs = LAUNCH_HOVER_RAIN_ENTER_MS
    speedMultiplier = 1
    timing = createLaunchHoverRainTiming()
  }

  function fieldFor(color: string, nextHeight: number, nextWidth: number): RainField {
    // Bucket the width to 8 px so a live layout resize reuses the cached atlas
    // unless the pace or lane count really changed; no per-frame rebuild.
    const bucket = Math.round(Math.max(0, nextWidth) / 8) * 8
    const key =
      color +
      ':' +
      launchHoverRainLanes(nextHeight) +
      ':' +
      rainPaceSpeedMultiplier(bucket).toFixed(2)
    if (cachedField && cachedFieldKey === key) return cachedField
    cachedField = launchHoverRainField(color, nextHeight, nextWidth)
    cachedFieldKey = key
    return cachedField
  }

  function start(): void {
    if (active || disposed || !hovered || paused()) return
    const ornament = launchHoverRainOrnament(button)
    if (!ornament) return
    const rect = button.getBoundingClientRect()
    if (px(rect.width) < MIN_RAIN_SIZE || px(rect.height) < MIN_RAIN_SIZE) return
    const nextCanvas = createLaunchHoverRainCanvas()
    const nextBrush = nextCanvas.getContext('2d')
    if (!nextBrush) {
      nextCanvas.remove()
      return
    }
    const color = launchHoverRainInk(button)
    const nextField = fieldFor(color, px(rect.height), px(rect.width))
    button.append(nextCanvas)
    canvas = nextCanvas
    brush = nextBrush
    field = nextField
    nextCanvas.dataset.klStartRainColor = color
    if (!measure(rect)) {
      stop()
      return
    }
    active = true
    owner = ornament
    timing = createLaunchHoverRainTiming()
    elapsed = 0
    last = 0
    if (motion?.matches) drawStatic()
    else startLoop()
  }

  /** Called by observers: theme area changes must stop, hover changes may start. */
  function refresh(): void {
    if (disposed) return
    const ornament = launchHoverRainOrnament(button)
    if (active && owner !== ornament) stop()
    if (!ornament) return
    if (hovered) {
      if (!active) start()
      else if (motion?.matches) drawStatic()
      else startLoop()
      return
    }
    // Leaving already froze the reveal; make sure the residual fade is running.
    if (active) {
      if (motion?.matches) stop()
      else startLoop()
    }
  }

  const onPointerEnter = (event: PointerEvent): void => {
    if (event.pointerType === 'touch') return
    hovered = true
    if (active) {
      if (motion?.matches) drawStatic()
      else startLoop()
    } else {
      start()
    }
  }
  const onPointerLeave = (): void => {
    // Keep the canvas and the already revealed rain; the loop fades it out.
    hovered = false
    if (!active) return
    if (motion?.matches) stop()
    else startLoop()
  }
  const onMotionChange = (): void => {
    if (!active) {
      if (hovered && !motion?.matches) start()
      return
    }
    if (motion?.matches) {
      cancelFrame()
      if (hovered) drawStatic()
      else stop()
    } else {
      // Also resumes an exit fade that was frozen by the preference change.
      startLoop()
    }
  }
  const onVisibility = (): void => {
    if (!active) {
      if (!paused() && hovered) start()
      return
    }
    if (paused()) cancelFrame()
    else if (!motion?.matches) startLoop()
  }
  const onPauseAttribute = (): void => onVisibility()

  button.addEventListener('pointerenter', onPointerEnter as EventListener)
  button.addEventListener('pointerleave', onPointerLeave)
  document.addEventListener('visibilitychange', onVisibility)
  motion?.addEventListener('change', onMotionChange)

  const areaObserver =
    typeof MutationObserver === 'function'
      ? new MutationObserver(() => refresh())
      : null
  areaObserver?.observe(button, { childList: true })
  const pauseObserver =
    typeof MutationObserver === 'function'
      ? new MutationObserver(onPauseAttribute)
      : null
  pauseObserver?.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-visual-paused']
  })
  if (button.matches?.(':hover') && matchMedia('(hover: hover)').matches) {
    hovered = true
    start()
  }

  return {
    get active() {
      return active
    },
    get reveal() {
      return timing.reveal
    },
    get presence() {
      return timing.presence
    },
    get enterMs() {
      return enterMs
    },
    get speedMultiplier() {
      return speedMultiplier
    },
    refresh,
    dispose() {
      if (disposed) return
      disposed = true
      stop()
      cachedField = null
      cachedFieldKey = ''
      button.removeEventListener('pointerenter', onPointerEnter as EventListener)
      button.removeEventListener('pointerleave', onPointerLeave)
      document.removeEventListener('visibilitychange', onVisibility)
      motion?.removeEventListener('change', onMotionChange)
      areaObserver?.disconnect()
      pauseObserver?.disconnect()
    }
  }
}
