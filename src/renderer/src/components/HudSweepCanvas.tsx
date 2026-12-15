import { useEffect, useMemo, useRef } from 'react'
import type { KevinHudFrame } from '@shared/kevinHud'
import { rainPaceSpeedMultiplier } from '../theme/rainPace'
import { buildRainSweepField, drawRainSweep } from '../theme/rainSweep'
import type { RainField } from '../theme/signalField'
import {
  HUD_SWEEP_DURATION_MS,
  createHudSweepController,
  hudSweepDirection,
  hudSweepRecipe,
  type HudSweepMode,
  type HudSweepSize
} from './hudSweep'

export interface HudSweepCanvasProps {
  mode: HudSweepMode
  /** Restart id from the phase state machine. */
  token: number
  /** Normalized progress where this run starts (quick reverse). */
  from?: number
  durationMs?: number
  skin: NonNullable<KevinHudFrame['themeSkin']>
  onProgress?: (progress: number, mode: HudSweepMode, width: number) => void
  onDone?: (mode: HudSweepMode) => void
}

const reducedMotionQuery = (): MediaQueryList | null =>
  typeof matchMedia === 'function'
    ? matchMedia('(prefers-reduced-motion: reduce)')
    : null

const pausedNow = (): boolean =>
  typeof document !== 'undefined' &&
  (document.hidden ||
    document.documentElement.hasAttribute('data-visual-paused'))

/**
 * Transient host-painted sweep for the built-in Signal Deck HUD. It is not the
 * stable skin rain: this canvas exists only while the state machine reports one
 * appearance/close run, uses the shared game-bar painter, and is removed when
 * that run ends (a finished close keeps its mask closed until the native
 * window is destroyed).
 */
export function HudSweepCanvas({
  mode,
  token,
  from = 0,
  durationMs = HUD_SWEEP_DURATION_MS,
  skin,
  onProgress,
  onDone
}: HudSweepCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const onProgressRef = useRef(onProgress)
  const onDoneRef = useRef(onDone)
  const recipe = useMemo(() => hudSweepRecipe(skin), [skin.accent, skin.rainDensity, skin.rainStyle])
  const recipeRef = useRef(recipe)
  onProgressRef.current = onProgress
  onDoneRef.current = onDone
  // A live colour/density edit updates the next field build without restarting
  // the running clock.
  recipeRef.current = recipe

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return undefined
    const direction = hudSweepDirection(mode)
    const motion = reducedMotionQuery()

    // Reduced motion never paints or masks. The caller still gets a final
    // progress so the mask is removed and the settled values are readable.
    if (motion?.matches) {
      onProgressRef.current?.(1, mode, 0)
      onDoneRef.current?.(mode)
      return undefined
    }

    const ctx = canvas.getContext('2d')
    if (!ctx) {
      onProgressRef.current?.(1, mode, 0)
      onDoneRef.current?.(mode)
      return undefined
    }

    let field: RainField | null = null
    let fieldKey = ''
    let paintedRecipe: typeof recipe | undefined
    let width = 0
    let height = 0
    let size: HudSweepSize | null = null
    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      if (rect.width < 1 || rect.height < 1) {
        size = null
        width = height = 0
        return
      }
      const dpr = Math.min(2, devicePixelRatio || 1)
      const pixelWidth = Math.max(1, Math.round(rect.width * dpr))
      const pixelHeight = Math.max(1, Math.round(rect.height * dpr))
      if (canvas.width !== pixelWidth) canvas.width = pixelWidth
      if (canvas.height !== pixelHeight) canvas.height = pixelHeight
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      width = rect.width
      height = rect.height
      size = { width, height }
    }
    resize()
    const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null
    resizeObserver?.observe(canvas)

    const controller = createHudSweepController({
      mode,
      from,
      durationMs,
      isPaused: pausedNow,
      surface: {
        measure: () => size,
        reveal(progress) {
          onProgressRef.current?.(progress, mode, width)
        },
        paint(progress, elapsedSeconds, size) {
          // The horizontal HUD sweep travels along the real HUD width; the
          // shared pace table owns its character speed. Rebuild only when the
          // width bucket (and therefore the multiplier) really changes; the
          // atlas is never rebuilt per frame. The 520 ms clock is untouched by
          // this wiring because the native close budget caps it.
          const multiplier = rainPaceSpeedMultiplier(size.width)
          const key = Math.round(size.height) + ':' + multiplier.toFixed(2)
          if (!field || fieldKey !== key || paintedRecipe !== recipeRef.current) {
            field = buildRainSweepField(
              recipeRef.current,
              direction,
              size.height,
              size.width
            )
            fieldKey = key
            paintedRecipe = recipeRef.current
            canvas.dataset.klHudSweepSpan = String(Math.round(size.width))
            canvas.dataset.klHudSweepSpeed = multiplier.toFixed(2)
          }
          ctx.clearRect(0, 0, size.width, size.height)
          drawRainSweep(
            ctx,
            field,
            size.width,
            size.height,
            elapsedSeconds,
            progress,
            direction
          )
          ctx.globalAlpha = 1
        }
      },
      onDone(doneMode) {
        onDoneRef.current?.(doneMode)
      }
    })

    const visibility = () => {
      if (document.hidden) controller.pause()
      else controller.resume()
    }
    const pauseChange = () => {
      if (pausedNow()) controller.pause()
      else controller.resume()
    }
    const motionChange = () => {
      if (motion?.matches) controller.complete()
      else controller.resume()
    }
    document.addEventListener('visibilitychange', visibility)
    motion?.addEventListener('change', motionChange)
    const observer =
      typeof MutationObserver === 'function'
        ? new MutationObserver(pauseChange)
        : null
    observer?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-visual-paused']
    })

    return () => {
      controller.dispose()
      resizeObserver?.disconnect()
      observer?.disconnect()
      document.removeEventListener('visibilitychange', visibility)
      motion?.removeEventListener('change', motionChange)
      try {
        ctx.clearRect(0, 0, width, height)
      } catch {
        // A detached canvas has nothing to clear.
      }
    }
  }, [durationMs, from, mode, token])

  return (
    <canvas
      ref={canvasRef}
      className="kevin-hud-sweep"
      data-kl-hud-sweep="true"
      data-direction={hudSweepDirection(mode)}
      data-hud-sweep-mode={mode}
      aria-hidden="true"
    />
  )
}

export default HudSweepCanvas
