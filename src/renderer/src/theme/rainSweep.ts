import type { ThemeAmbience } from '@shared/themePack'
import { rainPaceSpan, rainPaceSpeedMultiplier } from './rainPace'
import {
  createRainField,
  RAIN_DEFAULT_DENSITY,
  RAIN_FRONT_BOX,
  type RainDirection,
  type RainField,
  type RainRecipe
} from './signalField'

/**
 * The one shared game-bar sweep. It is a destination clip that travels over a
 * continuously falling foreground field: the same glyph atlas, 11 CSS px glyph,
 * theme colour, head/tail fade, mutation, stream speed, four streams per lane
 * and scatter as the beta.8 `.games-wrap` rain. Every other entry (page switch,
 * HUD appear/disappear, launch) only chooses the direction and the surface it
 * fills; it never grows a second painter.
 */

export type RainSweepDirection = Extract<RainDirection, 'left' | 'right' | 'down' | 'up'>
export type RainSweepStyle = NonNullable<RainRecipe['style']>

export interface RainSweepRecipe {
  color: string
  density?: number
  style?: RainSweepStyle
  seed?: number
  /**
   * Real visible motion-axis span in CSS px: the width for left/right, the
   * height for down/up. Pass the live surface size (not the perpendicular one)
   * so the shared pace table can resolve the character speed.
   */
  alongSpan?: number
}

export interface RainSweepBand {
  start: number
  end: number
  width: number
}

/**
 * beta.8/beta.9's fixed foreground multiplier. It is kept only as the comparison
 * point documented in tests and reports ("the launch hover used to run 2.4x");
 * the shared painter no longer applies it. Real speed comes from `rainPace.ts`
 * and the measured motion-axis span.
 *
 * @deprecated use `rainPaceSpeedMultiplier(span)` / `buildRainSweepField(..., alongSpan)`.
 */
export const RAIN_SWEEP_SPEED_MULTIPLIER = 2.4
const RAIN_SWEEP_STREAMS = 4
const RAIN_SWEEP_SCATTER = 0.95
const RAIN_SWEEP_FALLBACK = '#17468C'
const RAIN_SWEEP_BAND_RATIO = 0.62
const RAIN_SWEEP_LEAD_FEATHER = 0.14
const RAIN_SWEEP_TAIL_FEATHER = 0.22
const RAIN_SWEEP_FEATHER_MAX = 140
const RAIN_SWEEP_ENTER = 0.06
const RAIN_SWEEP_EXIT = 0.06
const RAIN_SWEEP_MAX_LANES = 120
const RAIN_SWEEP_SHORT_SPAN = 120

const clamp01 = (value: number): number =>
  Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0

const smoothstep = (edge0: number, edge1: number, value: number): number => {
  if (edge1 <= edge0) return value >= edge1 ? 1 : 0
  const t = clamp01((value - edge0) / (edge1 - edge0))
  return t * t * (3 - 2 * t)
}

/** A soft entry/exit envelope so the first and last painted frames are dark. */
export function rainSweepEnvelope(progress: number): number {
  const p = clamp01(progress)
  return smoothstep(0, RAIN_SWEEP_ENTER, p) * (1 - smoothstep(1 - RAIN_SWEEP_EXIT, 1, p))
}

/** Visible part of the band inside the surface, in CSS pixels. */
export function rainSweepCoverage(
  progress: number,
  direction: RainSweepDirection,
  along: number
): number {
  const length = Number.isFinite(along) ? Math.max(1, along) : 1
  const band = rainSweepBand(progress, direction, length)
  return Math.max(0, Math.min(band.end, length) - Math.max(band.start, 0))
}

const validHex = (value: string | undefined): value is string =>
  typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)

/**
 * Lanes across the motion-perpendicular axis. A short bar/HUD keeps the exact
 * bar rhythm (one lane every 4 px, 8..16 lanes); a tall page or a wide launch
 * gets one 16 px foreground cell per lane, capped for frame cost. The lane
 * count never changes the 11 CSS px glyph.
 */
export function rainSweepLanes(perpendicularSpan: number): number {
  const span = Number.isFinite(perpendicularSpan) ? Math.max(0, perpendicularSpan) : 0
  if (span <= RAIN_SWEEP_SHORT_SPAN) {
    return Math.max(8, Math.min(16, Math.round(span / 4)))
  }
  return Math.max(16, Math.min(RAIN_SWEEP_MAX_LANES, Math.floor(span / RAIN_FRONT_BOX)))
}

/** Foreground-only sweep recipe; shared by the bar, pages, HUD and launch. */
export function buildRainSweepField(
  recipe: RainSweepRecipe,
  direction: RainSweepDirection,
  perpendicularSpan: number,
  alongSpan?: number
): RainField {
  // The real travel distance owns the speed. An old 3-argument caller still gets
  // a safe value (the perpendicular span is only a fallback), but every live
  // surface passes its measured width/height through the 4th argument.
  const rawSpan = alongSpan ?? recipe.alongSpan ?? perpendicularSpan
  const span = Number.isFinite(rawSpan) ? Math.max(0, rawSpan as number) : 0
  return createRainField({
    color: validHex(recipe.color) ? recipe.color : RAIN_SWEEP_FALLBACK,
    density:
      typeof recipe.density === 'number' && recipe.density > 0
        ? recipe.density
        : RAIN_DEFAULT_DENSITY,
    style: recipe.style,
    direction,
    layers: 'front',
    columns: rainSweepLanes(perpendicularSpan),
    streamsPerColumn: RAIN_SWEEP_STREAMS,
    scatter: RAIN_SWEEP_SCATTER,
    // Same foreground family, paced by the real distance (>= 1x the ambience
    // base). Never a fixed 2.4x and never below the ambience speed.
    speedMultiplier: rainPaceSpeedMultiplier(span),
    seed: recipe.seed
  })
}

/** Resolve a package ambience to the shared foreground recipe. */
export function rainSweepRecipeFromAmbience(
  ambience: ThemeAmbience | undefined,
  fallbackBrand?: string | null
): RainSweepRecipe {
  const color = validHex(ambience?.color)
    ? ambience!.color!
    : validHex(fallbackBrand ?? undefined)
      ? fallbackBrand!
      : RAIN_SWEEP_FALLBACK
  return {
    color,
    density: ambience?.density,
    style: ambience?.signalField
  }
}

/**
 * The travelling band. Both ends start fully outside the surface and the band
 * leaves completely at progress 1: a 62% window never flashes half a screen at
 * t=0. The glyphs inside it keep the beta.8 bar rhythm and speed.
 */
export function rainSweepBand(
  progress: number,
  direction: RainSweepDirection,
  along: number
): RainSweepBand {
  const p = clamp01(progress)
  const length = Number.isFinite(along) ? Math.max(1, along) : 1
  const width = Math.max(48, length * RAIN_SWEEP_BAND_RATIO)
  const travel = length + width
  // `right`/`down` travel toward increasing coordinates; `left`/`up` are the
  // exact mirrored axes and travel toward decreasing coordinates.
  const reverse = direction === 'left' || direction === 'up'
  const start = reverse ? length - travel * p : -width + travel * p
  return { start, end: start + width, width }
}

/**
 * Paint exactly one frame of the natural sweep. The field is clipped to the
 * band, then the whole sweep canvas is masked with a local linear gradient:
 * a soft leading edge, a longer soft trailing edge, and a time envelope that is
 * zero at both endpoints. The gradient never blurs the glyphs and costs one
 * fillRect; it does require a dedicated sweep canvas (the mask owns everything
 * outside the band). The caller clears that canvas first.
 */
export function drawRainSweep(
  ctx: CanvasRenderingContext2D,
  field: RainField,
  width: number,
  height: number,
  elapsedSeconds: number,
  progress: number,
  direction: RainSweepDirection,
  alpha = 1
): void {
  if (!(width > 0) || !(height > 0)) return
  const vertical = direction === 'down' || direction === 'up'
  const along = vertical ? height : width
  const band = rainSweepBand(progress, direction, along)
  // Fully outside: keep the canvas clean without depending on the caller.
  if (band.end <= 0 || band.start >= along) {
    ctx.clearRect(0, 0, width, height)
    return
  }
  const strength = clamp01(alpha) * rainSweepEnvelope(progress)
  if (strength <= 0) {
    ctx.clearRect(0, 0, width, height)
    return
  }
  const clip = vertical
    ? { x: 0, y: band.start, width, height: band.width }
    : { x: band.start, y: 0, width: band.width, height }
  field.paint(
    ctx,
    elapsedSeconds,
    width,
    height,
    Number.NEGATIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    { clip }
  )
  // A longer trailing edge than leading edge reads as rain arriving from the
  // direction of travel and dissolving behind it. `left` and `up` lead from the
  // low-coordinate side, so swap the two feather lengths there.
  const windowSize = Math.max(1, band.width)
  const lead = Math.min(windowSize * RAIN_SWEEP_LEAD_FEATHER, RAIN_SWEEP_FEATHER_MAX)
  const tail = Math.min(windowSize * RAIN_SWEEP_TAIL_FEATHER, RAIN_SWEEP_FEATHER_MAX)
  const reverse = direction === 'left' || direction === 'up'
  const startFeather = reverse ? lead : tail
  const endFeather = reverse ? tail : lead
  const startStop = Math.min(0.49, startFeather / windowSize)
  const endStop = Math.max(0.51, 1 - endFeather / windowSize)
  const gradient = vertical
    ? ctx.createLinearGradient(0, band.start, 0, band.end)
    : ctx.createLinearGradient(band.start, 0, band.end, 0)
  gradient.addColorStop(0, 'rgba(255,255,255,0)')
  gradient.addColorStop(startStop, `rgba(255,255,255,${strength.toFixed(3)})`)
  gradient.addColorStop(endStop, `rgba(255,255,255,${strength.toFixed(3)})`)
  gradient.addColorStop(1, 'rgba(255,255,255,0)')
  ctx.save()
  ctx.globalCompositeOperation = 'destination-in'
  ctx.globalAlpha = 1
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, width, height)
  ctx.restore()
}

export interface RainSweepMountOptions {
  host: HTMLElement
  direction: RainSweepDirection
  color: string
  density?: number
  style?: RainSweepStyle
  seed?: number
  duration: number
  startedAt?: number
  className?: string
  zIndex?: number
  onDone?: () => void
}

/**
 * One self-contained lifecycle around the shared painter. The host must be a
 * positioned box; the canvas fills it. One-shot gesture; the disposer removes
 * the canvas and listeners. Hidden-window and `[data-visual-paused]` freeze the
 * gesture and resume it from the same progress; reduced motion completes it
 * without painting.
 */
export function mountRainSweep(options: RainSweepMountOptions): () => void {
  const host = options.host
  const canvas = document.createElement('canvas')
  canvas.className = options.className ?? 'kl-rain-sweep'
  canvas.ariaHidden = 'true'
  canvas.dataset.klRainSweep = 'true'
  canvas.dataset.klRainSweepDirection = options.direction
  canvas.style.position = 'absolute'
  canvas.style.inset = '0'
  canvas.style.width = '100%'
  canvas.style.height = '100%'
  canvas.style.pointerEvents = 'none'
  canvas.style.zIndex = String(options.zIndex ?? 30)
  canvas.style.display = 'none'
  canvas.dataset.klRainSweepDuration = String(
    Math.round(Math.max(1, Number.isFinite(options.duration) ? options.duration : 1))
  )
  host.append(canvas)

  const context = canvas.getContext('2d')
  if (!context) {
    canvas.remove()
    return () => undefined
  }
  const ctx: CanvasRenderingContext2D = context

  const duration = Math.max(
    1,
    Number.isFinite(options.duration) ? options.duration : 1
  )
  const motion =
    typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null
  let startedAt = options.startedAt ?? performance.now()
  let width = 0
  let height = 0
  let field: RainField | null = null
  let fieldKey = ''
  let reportedSpan = -1
  // The pace is frozen on the first measurable frame: a live resize may need a
  // new lane layout, but it must never jump the heads by re-scaling elapsed time.
  let paceSpan = -1
  let frame = 0
  let pausedAt = 0
  let disposed = false
  let done = false

  const paused = (): boolean =>
    typeof document !== 'undefined' &&
    (document.hidden || document.documentElement.hasAttribute('data-visual-paused'))

  const stopFrame = (): void => {
    if (frame) cancelAnimationFrame(frame)
    frame = 0
  }

  function cleanup(): void {
    stopFrame()
    try {
      pauseObserver?.disconnect()
    } catch {
      // A fake document in an offline test may not implement disconnect.
    }
    document.removeEventListener?.('visibilitychange', wake)
    motion?.removeEventListener?.('change', motionChanged)
  }

  function finish(): void {
    if (done) return
    done = true
    cleanup()
    canvas.remove()
    options.onDone?.()
  }

  function measure(): boolean {
    if (host.isConnected === false) return false
    const rect = typeof host.getBoundingClientRect === 'function' ? host.getBoundingClientRect() : null
    const nextWidth = Math.max(0, host.clientWidth || rect?.width || 0)
    const nextHeight = Math.max(0, host.clientHeight || rect?.height || 0)
    if (!nextWidth || !nextHeight) return false
    const dpr = Math.min(1.5, Math.max(1, devicePixelRatio || 1))
    const pixelWidth = Math.max(1, Math.round(nextWidth * dpr))
    const pixelHeight = Math.max(1, Math.round(nextHeight * dpr))
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    const vertical = options.direction !== 'left' && options.direction !== 'right'
    const perpendicular = vertical ? nextWidth : nextHeight
    const along = rainPaceSpan(options.direction, nextWidth, nextHeight)
    // The gesture clock stays the caller/theme duration (page teardown and the
    // launch timeline are authored around it); only the character speed follows
    // the real span. The exposed dataset makes both values checkable offline,
    // and is only written when the measured span really changes.
    const spanCss = Math.round(along)
    if (paceSpan < 0) paceSpan = Math.max(0, along)
    if (spanCss !== reportedSpan) {
      reportedSpan = spanCss
      canvas.dataset.klRainSweepSpan = String(spanCss)
      canvas.dataset.klRainSweepSpeed = rainPaceSpeedMultiplier(paceSpan).toFixed(2)
    }
    const lanes = rainSweepLanes(perpendicular)
    const key = options.direction + ':' + lanes
    if (!field || fieldKey !== key) {
      field = buildRainSweepField(
        {
          color: options.color,
          density: options.density,
          style: options.style,
          seed: options.seed
        },
        options.direction,
        perpendicular,
        paceSpan
      )
      fieldKey = key
    }
    width = nextWidth
    height = nextHeight
    return true
  }

  function tick(now: number): void {
    frame = 0
    if (disposed || done) return
    if (host.isConnected === false) {
      finish()
      return
    }
    if (paused() || motion?.matches) {
      if (!pausedAt) pausedAt = now
      canvas.style.display = 'none'
      if (motion?.matches) finish()
      return
    }
    if (pausedAt) {
      startedAt += now - pausedAt
      pausedAt = 0
    }
    canvas.style.display = 'block'
    if (!measure() || !field) {
      frame = requestAnimationFrame(tick)
      return
    }
    const elapsed = Math.max(0, now - startedAt)
    const progress = Math.min(1, Math.max(0, elapsed / duration))
    ctx.clearRect(0, 0, width, height)
    drawRainSweep(ctx, field, width, height, elapsed / 1000, progress, options.direction)
    ctx.globalAlpha = 1
    if (progress >= 1) {
      finish()
      return
    }
    frame = requestAnimationFrame(tick)
  }

  function wake(): void {
    if (disposed || done || frame || paused() || motion?.matches) return
    frame = requestAnimationFrame(tick)
  }

  function motionChanged(): void {
    if (motion?.matches) finish()
    else wake()
  }

  const pauseObserver =
    typeof MutationObserver === 'function'
      ? new MutationObserver(() => {
          if (paused()) stopFrame()
          else wake()
        })
      : null
  pauseObserver?.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-visual-paused']
  })
  document.addEventListener?.('visibilitychange', wake)

  const disposer = (): void => {
    if (disposed) return
    disposed = true
    cleanup()
    canvas.remove()
  }

  if (motion?.matches) {
    finish()
    return disposer
  }
  motion?.addEventListener?.('change', motionChanged)
  frame = requestAnimationFrame(tick)
  return disposer
}
