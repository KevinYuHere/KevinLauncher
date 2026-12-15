import { createRainField, RAIN_DEFAULT_DENSITY, type RainField } from './signalField'
import { mountRainSweep, type RainSweepDirection, type RainSweepStyle } from './rainSweep'

const clamp01 = (value: number) => Math.max(0, Math.min(1, value))
const smoothstep = (edge0: number, edge1: number, value: number) => {
  const t = clamp01((value - edge0) / (edge1 - edge0))
  return t * t * (3 - 2 * t)
}

/**
 * The published launch rhythm: a full-screen flood descends from the top edge
 * and reaches the bottom by about 88% of the transition. The canvas painter
 * keeps that exact time curve; it only swaps the shader glyphs for the shared
 * foreground rain painter.
 */
export function launchRainCoverage(progress: number, height: number) {
  const t = clamp01(progress)
  const surface = 1.02 - 1.12 * smoothstep(0, 0.88, t)
  return {
    bottom: Math.max(0, Math.min(1, 1 - surface) * height),
    fade: 1 - smoothstep(0.9, 1, t)
  }
}

/** Context density: clearly above the scene field, still bounded for frame cost. */
export function launchRainColumns(density: number, width: number) {
  return Math.max(
    64,
    Math.min(
      140,
      Math.round(Math.max(1, width) / 18),
      Math.round(Math.max(1, density) * 4)
    )
  )
}

export function launchRainField({
  color,
  density = RAIN_DEFAULT_DENSITY,
  width
}: {
  color: string
  density?: number
  width: number
}): RainField {
  return createRainField({
    color,
    density,
    direction: 'down',
    layers: 'front',
    columns: launchRainColumns(density, width),
    streamsPerColumn: 2,
    scatter: 0.9
  })
}

export function paintLaunchRainFrame(
  ctx: CanvasRenderingContext2D,
  field: RainField,
  width: number,
  height: number,
  elapsed: number,
  progress: number
) {
  const coverage = launchRainCoverage(progress, height)
  if (coverage.bottom <= 0 || coverage.fade <= 0) return
  field.paint(ctx, elapsed, width, height, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, {
    alpha: coverage.fade,
    clip: { x: 0, y: 0, width, height: coverage.bottom }
  })
}

/**
 * Paint the launch flood on a normal canvas so the participating streams are
 * literally the shared painter and foreground style. The layer remains
 * transparent; only glyphs and head halos are composited.
 */
export function startLaunchRain(
  layer: HTMLElement,
  {
    color,
    density = RAIN_DEFAULT_DENSITY,
    duration,
    startedAt = performance.now()
  }: {
    color: string
    density?: number
    duration: number
    startedAt?: number
  }
): () => void {
  const canvas = document.createElement('canvas')
  canvas.className = 'kl-launch-rain'
  canvas.ariaHidden = 'true'
  layer.append(canvas)
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    canvas.remove()
    return () => undefined
  }
  const motion = typeof matchMedia === 'function'
    ? matchMedia('(prefers-reduced-motion: reduce)')
    : null
  let width = 0
  let height = 0
  let field = launchRainField({ color, density, width: 1 })
  let frame = 0
  let disposed = false

  const measure = () => {
    const nextWidth = Math.max(1, window.innerWidth)
    const nextHeight = Math.max(1, window.innerHeight)
    const dpr = Math.min(1.5, devicePixelRatio || 1)
    const pixelWidth = Math.max(1, Math.round(nextWidth * dpr))
    const pixelHeight = Math.max(1, Math.round(nextHeight * dpr))
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    if (nextWidth !== width) field = launchRainField({ color, density, width: nextWidth })
    width = nextWidth
    height = nextHeight
  }

  const paint = (now: number) => {
    frame = 0
    if (disposed) return
    if (document.hidden || document.documentElement.hasAttribute('data-visual-paused') || motion?.matches)
      return
    if (Math.max(1, window.innerWidth) !== width || Math.max(1, window.innerHeight) !== height)
      measure()
    const elapsed = Math.max(0, (now - startedAt) / 1000)
    const progress = Math.min(1, Math.max(0, elapsed / (duration / 1000)))
    ctx.clearRect(0, 0, width, height)
    paintLaunchRainFrame(ctx, field, width, height, elapsed, progress)
    ctx.globalAlpha = 1
    if (progress < 1) frame = requestAnimationFrame(paint)
  }

  measure()
  frame = requestAnimationFrame(paint)
  return () => {
    disposed = true
    cancelAnimationFrame(frame)
    canvas.remove()
  }
}

/**
 * The Signal Deck launch sweep. It is the same travelling-band gesture as the
 * game bar, now on any of the four shared axes: `down` (the historical launch
 * default), `up`, `left` and `right`. The shared foreground field is clipped to
 * a band that enters and leaves completely on the chosen axis; the direction is
 * passed straight through from the package/launch parameter, so preview and the
 * real launch cannot drift apart.
 */
export function startLaunchSweep(
  layer: HTMLElement,
  {
    color,
    density = RAIN_DEFAULT_DENSITY,
    style,
    direction = 'down',
    duration,
    startedAt = performance.now()
  }: {
    color: string
    density?: number
    style?: RainSweepStyle
    direction?: RainSweepDirection
    duration: number
    startedAt?: number
  }
): () => void {
  return mountRainSweep({
    host: layer,
    color,
    density,
    style,
    direction,
    duration,
    startedAt,
    className: 'kl-launch-rain kl-launch-sweep',
    zIndex: 0
  })
}
