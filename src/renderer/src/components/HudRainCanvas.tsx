import { useEffect, useRef } from 'react'
import { rainPaceSpeedMultiplier } from '../theme/rainPace'
import {
  createRainField,
  RAIN_DEFAULT_DENSITY,
  type RainDirection,
  type RainField
} from '../theme/signalField'

export interface HudRainCanvasProps {
  color: string
  direction?: RainDirection
  density?: number
  style?: 'filament' | 'spectrum' | 'prism'
  /** Stop the animation while the HUD is exiting or otherwise inactive. */
  active?: boolean
  /**
   * Real horizontal travel span (the live HUD width). The mounted canvas
   * always measures and passes it; the option exists so an offline caller can
   * resolve the same paced speed without a DOM rect.
   */
  span?: number
}

const visualPaused = () =>
  document.hidden || document.documentElement.hasAttribute('data-visual-paused')

/** The HUD entry's recipe: foreground layer, horizontal axis, no font scaling. */
export function hudRainField({
  color,
  direction = 'right',
  density = RAIN_DEFAULT_DENSITY,
  style,
  span
}: HudRainCanvasProps) {
  return createRainField({
    color,
    density,
    style,
    direction,
    layers: 'front',
    streamsPerColumn: 3,
    scatter: 0.8,
    // A short HUD keeps the calm ambient foreground base; a wide one follows
    // the same span→pace rule as the sweep. Never below 1x, never a constant.
    speedMultiplier: rainPaceSpeedMultiplier(
      Number.isFinite(span) ? Math.max(0, span as number) : 0
    )
  })
}

/**
 * The HUD's host-painted code rain. It uses the same foreground painter, glyph
 * atlas, 11 CSS px glyph size, speed, colour, head/tail fade and mutation as
 * the scene atmosphere. Only the horizontal direction and the HUD clip differ;
 * the font is never scaled down to the HUD height.
 *
 * The loop is fully renderer-local: hidden/offscreen/reduced-motion states stop
 * scheduling frames, so a HUD that is not on screen costs nothing.
 */
export function HudRainCanvas({
  color,
  direction = 'right',
  density = RAIN_DEFAULT_DENSITY,
  style,
  active = true
}: HudRainCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !active) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let field: RainField | null = null
    let fieldKey = ''
    const fieldFor = (nextWidth: number): RainField => {
      // Quantise the live width so a resize only rebuilds the atlas when the
      // shared pace bucket really changes, never on every animation frame.
      const bucket = Math.round(Math.max(0, nextWidth) / 8) * 8
      const multiplier = rainPaceSpeedMultiplier(bucket)
      const key =
        color + ':' + density + ':' + direction + ':' + (style ?? '') + ':' +
        multiplier.toFixed(2)
      if (field && fieldKey === key) return field
      field = hudRainField({ color, density, style, direction, span: bucket })
      fieldKey = key
      canvas.dataset.klHudRainSpan = String(Math.round(bucket))
      canvas.dataset.klHudRainSpeed = multiplier.toFixed(2)
      return field
    }
    const motion = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null
    let width = 0
    let height = 0
    let raf = 0
    let elapsed = 0
    let last = 0
    let onScreen = true
    let disposed = false

    const measure = () => {
      const rect = canvas.getBoundingClientRect()
      const nextWidth = Math.max(0, rect.width)
      const nextHeight = Math.max(0, rect.height)
      if (!nextWidth || !nextHeight) return false
      const dpr = Math.min(2, devicePixelRatio || 1)
      const pixelWidth = Math.max(1, Math.round(nextWidth * dpr))
      const pixelHeight = Math.max(1, Math.round(nextHeight * dpr))
      if (canvas.width !== pixelWidth) canvas.width = pixelWidth
      if (canvas.height !== pixelHeight) canvas.height = pixelHeight
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      width = nextWidth
      height = nextHeight
      fieldFor(nextWidth)
      return true
    }

    const draw = () => {
      if (!width || !height || !field) return
      ctx.clearRect(0, 0, width, height)
      field.paint(ctx, elapsed, width, height)
      ctx.globalAlpha = 1
    }

    const stop = () => {
      if (raf) cancelAnimationFrame(raf)
      raf = 0
      last = 0
    }

    const start = () => {
      if (disposed || raf || !onScreen || !active || !width || !height) return
      if (visualPaused() || motion?.matches) return
      last = 0
      raf = requestAnimationFrame(step)
    }

    const step = (now: number) => {
      raf = 0
      if (disposed || !onScreen || visualPaused() || motion?.matches) return
      if (!last) last = now
      elapsed += Math.min(0.05, Math.max(0.001, (now - last) / 1000))
      last = now
      draw()
      raf = requestAnimationFrame(step)
    }

    const visibility = () => {
      if (document.hidden) stop()
      else start()
    }
    const motionChange = () => {
      if (motion?.matches) {
        stop()
        draw()
      } else start()
    }
    const pauseChange = () => {
      if (visualPaused()) stop()
      else start()
    }

    if (measure()) {
      if (motion?.matches) draw()
      else start()
    }

    const resize =
      typeof ResizeObserver === 'function'
        ? new ResizeObserver(() => {
            if (!measure()) return
            if (motion?.matches) draw()
            else start()
          })
        : null
    resize?.observe(canvas)
    const intersection =
      typeof IntersectionObserver === 'function'
        ? new IntersectionObserver((entries) => {
            onScreen = entries.some((entry) => entry.isIntersecting)
            if (!onScreen) stop()
            else start()
          })
        : null
    intersection?.observe(canvas)
    const pauseObserver =
      typeof MutationObserver === 'function'
        ? new MutationObserver(pauseChange)
        : null
    pauseObserver?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-visual-paused']
    })
    document.addEventListener('visibilitychange', visibility)
    motion?.addEventListener('change', motionChange)

    return () => {
      disposed = true
      stop()
      resize?.disconnect()
      intersection?.disconnect()
      pauseObserver?.disconnect()
      document.removeEventListener('visibilitychange', visibility)
      motion?.removeEventListener('change', motionChange)
    }
  }, [active, color, density, direction, style])

  return (
    <canvas
      ref={canvasRef}
      className="khud-rain"
      data-kl-hud-rain="true"
      data-direction={direction}
      aria-hidden="true"
    />
  )
}

export default HudRainCanvas
