import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildRainSweepField,
  drawRainSweep,
  mountRainSweep,
  RAIN_SWEEP_SPEED_MULTIPLIER,
  rainSweepBand,
  rainSweepCoverage,
  rainSweepEnvelope,
  rainSweepLanes
} from '../src/renderer/src/theme/rainSweep'
import { rainPaceSpeedMultiplier } from '../src/renderer/src/theme/rainPace'
import {
  gamesBarRainBand,
  gamesBarRainField,
  paintGamesBarRain
} from '../src/renderer/src/theme/gamesBarSignal'
import { RAIN_FRONT_BOX } from '../src/renderer/src/theme/signalField'
import type { ThemeAmbience } from '../src/shared/themePack'

type Draw = { atlas: boolean; sx: number; sy: number; x: number; y: number; size: number; alpha: number }

function fakeCanvas(atlasSource?: unknown) {
  const draws: Draw[] = []
  const gradients: {
    from: [number, number]
    to: [number, number]
    stops: { offset: number; color: string }[]
  }[] = []
  const ctx: Record<string, unknown> = {
    font: '',
    textBaseline: '',
    textAlign: '',
    fillStyle: '',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    clearRect: vi.fn(),
    setTransform: vi.fn(),
    fillText: vi.fn(),
    fillRect: vi.fn(),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    createLinearGradient: vi.fn((x0: number, y0: number, x1: number, y1: number) => {
      const gradient = {
        from: [x0, y0] as [number, number],
        to: [x1, y1] as [number, number],
        stops: [] as { offset: number; color: string }[],
        addColorStop(offset: number, color: string) {
          gradient.stops.push({ offset, color })
        }
      }
      gradients.push(gradient)
      return gradient
    }),
    drawImage: vi.fn((image: unknown, ...args: number[]) => {
      if (args.length === 8)
        draws.push({
          atlas: image === atlasSource,
          sx: args[0],
          sy: args[1],
          x: args[4],
          y: args[5],
          size: args[6],
          alpha: ctx.globalAlpha as number
        })
    })
  }
  return { width: 0, height: 0, getContext: () => ctx, draws, gradients }
}

function fieldWithAtlas(direction: 'right' | 'left' | 'down' | 'up', perpendicular: number, seed = 11) {
  const canvases: ReturnType<typeof fakeCanvas>[] = []
  vi.stubGlobal('document', {
    createElement: () => {
      const canvas = fakeCanvas()
      canvases.push(canvas)
      return canvas
    }
  })
  const field = buildRainSweepField(
    { color: '#17468C', density: 30, style: 'filament', seed },
    direction,
    perpendicular
  )
  return { field, atlas: canvases[0] }
}

/** Median forward movement of real painted heads over `dt` seconds. */
function headMovement(
  field: ReturnType<typeof buildRainSweepField>,
  atlas: unknown,
  dt: number,
  width = 1200,
  height = 60
): number {
  const snap = (t: number): Map<number, number[]> => {
    const view = fakeCanvas(atlas)
    field.paint(
      view.getContext() as unknown as CanvasRenderingContext2D,
      t,
      width,
      height
    )
    const lanes = new Map<number, number[]>()
    for (const draw of view.draws) {
      if (!draw.atlas || draw.sy !== 64) continue
      const lane = lanes.get(draw.y) ?? []
      lane.push(draw.x)
      lanes.set(draw.y, lane)
    }
    for (const lane of lanes.values()) lane.sort((a, b) => a - b)
    return lanes
  }
  const before = snap(0.37)
  const after = snap(0.37 + dt)
  const deltas: number[] = []
  for (const [y, xs] of before) {
    const next = after.get(y)
    if (!next || next.length !== xs.length) continue
    // A lane whose heads wrapped across the right edge is skipped instead of
    // guessed; the remaining lanes still give the median real displacement.
    const laneDeltas = xs.map((x, index) => next[index] - x)
    if (laneDeltas.every((delta) => delta > 0)) deltas.push(...laneDeltas)
  }
  deltas.sort((a, b) => a - b)
  return deltas[Math.floor(deltas.length / 2)] ?? 0
}

const recipe = {
  kind: 'digital',
  signalField: 'filament',
  color: '#17468C',
  density: 30,
  accumulation: 'off',
  thickness: 0
} as ThemeAmbience

describe('shared rain sweep', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('keeps the beta.8 game-bar band geometry on both bar directions', () => {
    for (const progress of [0, 0.17, 0.5, 0.83, 1]) {
      expect(rainSweepBand(progress, 'right', 600)).toEqual(gamesBarRainBand(true, progress, 600))
      expect(rainSweepBand(progress, 'left', 600)).toEqual(gamesBarRainBand(false, progress, 600))
    }
    const down = rainSweepBand(0.5, 'down', 400)
    expect(down.width).toBe(248)
    expect(down.start).toBeGreaterThan(0)
    expect(down.start).toBeLessThan(400)
  })

  it('keeps a short bar dense but scales lanes to the page and launch surfaces', () => {
    expect(rainSweepLanes(60)).toBe(15)
    expect(rainSweepLanes(46)).toBeGreaterThanOrEqual(10)
    expect(rainSweepLanes(120)).toBe(16)
    expect(rainSweepLanes(1080)).toBe(67)
    expect(rainSweepLanes(1920)).toBe(120)
    expect(rainSweepLanes(5000)).toBe(120)
    expect(rainSweepLanes(Number.NaN)).toBe(8)
    expect(RAIN_SWEEP_SPEED_MULTIPLIER).toBe(2.4)
  })

  it('enters from the edge, is dark at both endpoints and exits completely', () => {
    expect(rainSweepCoverage(0, 'right', 600)).toBe(0)
    expect(rainSweepCoverage(1, 'right', 600)).toBe(0)
    expect(rainSweepCoverage(0, 'left', 600)).toBe(0)
    expect(rainSweepCoverage(1, 'left', 600)).toBe(0)
    expect(rainSweepCoverage(0, 'down', 400)).toBe(0)
    expect(rainSweepCoverage(1, 'down', 400)).toBe(0)
    expect(rainSweepCoverage(0, 'up', 400)).toBe(0)
    expect(rainSweepCoverage(1, 'up', 400)).toBe(0)
    expect(rainSweepEnvelope(0)).toBe(0)
    expect(rainSweepEnvelope(1)).toBe(0)
    const nearStart = rainSweepCoverage(0.02, 'right', 600)
    const nearEnd = rainSweepCoverage(0.98, 'right', 600)
    expect(nearStart).toBeGreaterThan(0)
    expect(nearStart).toBeLessThan(40)
    expect(nearEnd).toBeGreaterThan(0)
    expect(nearEnd).toBeLessThan(40)
    expect(rainSweepEnvelope(0.02)).toBeLessThan(0.5)
    expect(rainSweepEnvelope(0.98)).toBeLessThan(0.5)
    expect(rainSweepEnvelope(0.5)).toBe(1)
    expect(rainSweepCoverage(0.5, 'right', 600)).toBeCloseTo(
      rainSweepBand(0.5, 'right', 600).width
    )
  })

  it('applies the time envelope and edge feather to the painted mask', () => {
    const maxAlpha = (progress: number): number | null => {
      const { field, atlas } = fieldWithAtlas('right', 60)
      const view = fakeCanvas(atlas)
      drawRainSweep(
        view.getContext() as unknown as CanvasRenderingContext2D,
        field,
        600,
        60,
        0.2,
        progress,
        'right'
      )
      const gradient = view.gradients[0]
      if (!gradient) return null
      expect(gradient.stops).toHaveLength(4)
      expect(gradient.stops[0].offset).toBe(0)
      expect(gradient.stops[3].offset).toBe(1)
      expect(gradient.stops[0].color).toContain(',0)')
      expect(gradient.stops[3].color).toContain(',0)')
      return Math.max(
        ...gradient.stops.map((stop) => Number(/,([0-9.]+)\)$/.exec(stop.color)?.[1] ?? 1))
      )
    }
    expect(maxAlpha(0)).toBeNull()
    expect(maxAlpha(0.02)).toBeCloseTo(rainSweepEnvelope(0.02), 2)
    expect(maxAlpha(0.5)).toBe(1)
    expect(maxAlpha(0.98)).toBeCloseTo(rainSweepEnvelope(0.98), 2)
    expect(maxAlpha(1)).toBeNull()
  })

  it('is the exact same frame as the game-bar painter for a right sweep', () => {
    const { field, atlas } = fieldWithAtlas('right', 60)
    const bars = (() => {
      const canvases: ReturnType<typeof fakeCanvas>[] = []
      vi.stubGlobal('document', {
        createElement: () => {
          const canvas = fakeCanvas()
          canvases.push(canvas)
          return canvas
        }
      })
      return { field: gamesBarRainField(recipe, 'right', 11, 60), atlas: canvases[0] }
    })()
    const sweepView = fakeCanvas(atlas)
    const barView = fakeCanvas(bars.atlas)
    drawRainSweep(
      sweepView.getContext() as unknown as CanvasRenderingContext2D,
      field,
      600,
      60,
      0.12,
      0.5,
      'right'
    )
    paintGamesBarRain(
      barView.getContext() as unknown as CanvasRenderingContext2D,
      bars.field,
      600,
      60,
      0.12,
      0.5,
      true
    )
    expect(sweepView.draws).toEqual(barView.draws)
    expect(sweepView.draws.length).toBeGreaterThan(0)
  })

  it('paces real character displacement by the measured along span', () => {
    const build = (span: number) => {
      const canvases: ReturnType<typeof fakeCanvas>[] = []
      vi.stubGlobal('document', {
        createElement: () => {
          const canvas = fakeCanvas()
          canvases.push(canvas)
          return canvas
        }
      })
      const field = buildRainSweepField(
        { color: '#17468C', density: 30, style: 'filament', seed: 7 },
        'right',
        60,
        span
      )
      return { field, atlas: canvases[0] }
    }
    const short = build(138)
    const mid = build(448)
    const long = build(1600)
    const shortDx = headMovement(short.field, short.atlas, 0.05)
    const midDx = headMovement(mid.field, mid.atlas, 0.05)
    const longDx = headMovement(long.field, long.atlas, 0.05)
    // One glyph cell is 11 CSS px and the base is 118 px/s, so the short range
    // must move only a few pixels in 50 ms; the wide range must clearly outrun it.
    expect(shortDx).toBeGreaterThan(2)
    expect(shortDx).toBeLessThan(9)
    expect(midDx).toBeGreaterThanOrEqual(shortDx)
    expect(longDx).toBeGreaterThan(midDx)
    expect(longDx).toBeGreaterThan(shortDx * 1.8)
    expect(rainPaceSpeedMultiplier(138)).toBe(1)
    expect(rainPaceSpeedMultiplier(1600)).toBe(2.5)
    // beta.9's fixed 2.4x is now only the historical comparison point.
    expect(RAIN_SWEEP_SPEED_MULTIPLIER).toBe(2.4)
  })

  it('accepts the real span either as the 4th argument or on the recipe', () => {
    const canvases: ReturnType<typeof fakeCanvas>[] = []
    vi.stubGlobal('document', {
      createElement: () => {
        const canvas = fakeCanvas()
        canvases.push(canvas)
        return canvas
      }
    })
    const byArgument = buildRainSweepField(
      { color: '#17468C', density: 30, style: 'filament', seed: 5 },
      'right',
      60,
      1600
    )
    const byRecipe = buildRainSweepField(
      { color: '#17468C', density: 30, style: 'filament', seed: 5, alongSpan: 1600 },
      'right',
      60
    )
    const first = fakeCanvas(canvases[0])
    const second = fakeCanvas(canvases[2])
    byArgument.paint(
      first.getContext() as unknown as CanvasRenderingContext2D,
      0.2,
      900,
      60
    )
    byRecipe.paint(
      second.getContext() as unknown as CanvasRenderingContext2D,
      0.2,
      900,
      60
    )
    expect(first.draws).toEqual(second.draws)
    expect(first.draws.length).toBeGreaterThan(0)
  })

  it('clips a downward sweep to the travelling horizontal band', () => {
    const { field, atlas } = fieldWithAtlas('down', 600)
    const view = fakeCanvas(atlas)
    const progress = 0.55
    drawRainSweep(
      view.getContext() as unknown as CanvasRenderingContext2D,
      field,
      600,
      400,
      0.3,
      progress,
      'down'
    )
    const glyphs = view.draws.filter((draw) => draw.atlas)
    expect(glyphs.length).toBeGreaterThan(0)
    const band = rainSweepBand(progress, 'down', 400)
    for (const draw of glyphs) {
      expect(draw.size).toBe(RAIN_FRONT_BOX)
      expect(draw.y).toBeGreaterThanOrEqual(band.start - 0.001)
      expect(draw.y + draw.size).toBeLessThanOrEqual(band.end + 0.001)
      expect(draw.x).toBeGreaterThanOrEqual(0)
      expect(draw.x + draw.size).toBeLessThanOrEqual(600)
    }
  })

  it('wires every entry to the one painter instead of a second implementation', () => {
    const rain = readFileSync('src/renderer/src/theme/rainSweep.ts', 'utf8')
    expect(rain).toContain('createRainField')
    expect(rain).toContain("direction,")
    expect(rain).toContain("layers: 'front'")
    expect(rain).toContain('streamsPerColumn: RAIN_SWEEP_STREAMS')
    expect(rain).toContain('speedMultiplier: rainPaceSpeedMultiplier(span)')
    expect(rain).not.toContain('speedMultiplier: RAIN_SWEEP_SPEED_MULTIPLIER')
    expect(rain).toContain('data-visual-paused')
    expect(rain).toContain("'visibilitychange'")
    expect(rain).toContain('prefers-reduced-motion: reduce')

    const bar = readFileSync('src/renderer/src/theme/gamesBarSignal.ts', 'utf8')
    expect(bar).toContain('drawRainSweep')
    expect(bar).toContain('rainSweepBand')
    expect(bar).toContain('buildRainSweepField')
    expect(bar).not.toContain('fillText')

    const runtime = readFileSync('src/renderer/src/theme/packRuntime.tsx', 'utf8')
    expect(runtime).toContain("intro.runtime === 'rain-sweep'")
    expect(runtime).toContain('mountRainSweep')
    expect(runtime).toContain('startLaunchSweep')
    expect(runtime).toContain("sweepDirection(tuning.direction, intro.direction ?? 'right')")
    expect(runtime).toContain("sweepDirection(tuning.direction, effect.direction ?? 'right')")
    expect(runtime).toContain('intro.launchTransition.direction ?? \'down\'')
    expect(runtime).toContain('sweepDirection(')
    // The page/launch play the canonical durations without a second clock.
    expect(runtime).toContain('Number(tuning.sweepMs ?? intro.sweepMs)')
    expect(runtime).toContain('Number(tuning.sweepMs ?? intro.launchTransition.sweepMs)')
    expect(runtime).toContain('Math.max(0, duration - 430)')

    const launch = readFileSync('src/renderer/src/theme/launchRain.ts', 'utf8')
    expect(launch).toContain('startLaunchSweep')
    expect(launch).toContain("direction = 'down'")
    expect(launch).toContain('mountRainSweep')
  })

  it('mounts, paints, pauses/resumes and cancels one canvas', () => {
    const context: Record<string, unknown> = {
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      clearRect: vi.fn(),
      setTransform: vi.fn(),
      drawImage: vi.fn(),
      fillText: vi.fn(),
      fillRect: vi.fn(),
      createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() }))
    }
    class FakeCanvas {
      className = ''
      ariaHidden = ''
      width = 0
      height = 0
      dataset: Record<string, string> = {}
      style: Record<string, string> = {}
      parentElement: FakeHost | null = null
      getContext(): typeof context {
        return context
      }
      remove(): void {
        if (!this.parentElement) return
        this.parentElement.children = this.parentElement.children.filter((node) => node !== this)
        this.parentElement = null
      }
    }
    class FakeHost {
      children: FakeCanvas[] = []
      clientWidth = 640
      clientHeight = 360
      append(node: FakeCanvas): void {
        node.parentElement = this
        this.children.push(node)
      }
      getBoundingClientRect(): { width: number; height: number } {
        return { width: this.clientWidth, height: this.clientHeight }
      }
    }
    class FakeObserver {
      constructor(_callback: MutationCallback) {}
      observe(): void {}
      disconnect(): void {}
    }
    const host = new FakeHost()
    let now = 1000
    let nextFrame = 0
    let paused = false
    const listeners = new Map<string, () => void>()
    const frames = new Map<number, FrameRequestCallback>()
    vi.stubGlobal('document', {
      hidden: false,
      createElement: () => new FakeCanvas(),
      addEventListener: (name: string, listener: () => void) => listeners.set(name, listener),
      removeEventListener: (name: string) => listeners.delete(name),
      documentElement: {
        hasAttribute: (name: string) => name === 'data-visual-paused' && paused
      }
    })
    vi.stubGlobal('MutationObserver', FakeObserver)
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    }))
    vi.stubGlobal('performance', { now: () => now })
    vi.stubGlobal('devicePixelRatio', 1)
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      nextFrame += 1
      frames.set(nextFrame, callback)
      return nextFrame
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
    const advance = (ms: number): void => {
      now += ms
      const [id, callback] = frames.entries().next().value ?? []
      if (id === undefined || !callback) return
      frames.delete(id)
      callback(now)
    }
    const done = vi.fn()
    const stop = mountRainSweep({
      host: host as unknown as HTMLElement,
      direction: 'down',
      color: '#17468C',
      duration: 100,
      startedAt: now,
      onDone: done
    })
    expect(host.children).toHaveLength(1)
    advance(50)
    expect(host.children[0].style.display).toBe('block')
    expect(context.drawImage).toHaveBeenCalled()
    // The caller/theme clock is kept (page teardown and the launch timeline are
    // authored around it); the real 360 px height only paces the character speed.
    expect(host.children[0].dataset.klRainSweepSpan).toBe('360')
    expect(host.children[0].dataset.klRainSweepDuration).toBe('100')
    expect(host.children[0].dataset.klRainSweepSpeed).toBe(
      rainPaceSpeedMultiplier(360).toFixed(2)
    )
    paused = true
    advance(10)
    expect(host.children[0].style.display).toBe('none')
    paused = false
    listeners.get('visibilitychange')?.()
    advance(10)
    expect(host.children[0].style.display).toBe('block')
    advance(60)
    expect(done).toHaveBeenCalledTimes(1)
    expect(host.children).toHaveLength(0)
    stop()

    // A longer authored duration is never shortened by the pace.
    const longRun = mountRainSweep({
      host: host as unknown as HTMLElement,
      direction: 'down',
      color: '#17468C',
      duration: 1000,
      startedAt: now
    })
    advance(16)
    expect(host.children[0].dataset.klRainSweepDuration).toBe('1000')
    // A live height resize updates the measured span, but the already-running
    // pace stays frozen so the falling heads cannot jump by re-scaling elapsed
    // time; the lane layout (perpendicular width) is unchanged here.
    host.clientHeight = 800
    advance(16)
    expect(host.children[0].dataset.klRainSweepSpan).toBe('800')
    expect(host.children[0].dataset.klRainSweepSpeed).toBe(
      rainPaceSpeedMultiplier(360).toFixed(2)
    )
    longRun()

    const cancelled = vi.fn()
    const stopSecond = mountRainSweep({
      host: host as unknown as HTMLElement,
      direction: 'down',
      color: '#17468C',
      duration: 100,
      startedAt: now,
      onDone: cancelled
    })
    expect(host.children).toHaveLength(1)
    stopSecond()
    expect(host.children).toHaveLength(0)
    expect(cancelled).not.toHaveBeenCalled()
  })

  it('completes reduced motion without scheduling a frame or painting', () => {
    class FakeCanvas {
      width = 0
      height = 0
      dataset: Record<string, string> = {}
      style: Record<string, string> = {}
      ariaHidden = ''
      className = ''
      parent: FakeHost | null = null
      getContext(): Record<string, unknown> {
        return {
          setTransform: vi.fn(),
          clearRect: vi.fn(),
          drawImage: vi.fn()
        }
      }
      remove(): void {
        this.parent?.children.splice(this.parent.children.indexOf(this), 1)
        this.parent = null
      }
    }
    class FakeHost {
      children: FakeCanvas[] = []
      clientWidth = 640
      clientHeight = 360
      append(node: FakeCanvas): void {
        node.parent = this
        this.children.push(node)
      }
      getBoundingClientRect(): { width: number; height: number } {
        return { width: this.clientWidth, height: this.clientHeight }
      }
    }
    const host = new FakeHost()
    const request = vi.fn()
    vi.stubGlobal('document', {
      hidden: false,
      createElement: () => new FakeCanvas(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      documentElement: { hasAttribute: () => false }
    })
    vi.stubGlobal('MutationObserver', class {
      observe(): void {}
      disconnect(): void {}
    })
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    }))
    vi.stubGlobal('requestAnimationFrame', request)
    const done = vi.fn()
    const stop = mountRainSweep({
      host: host as unknown as HTMLElement,
      direction: 'right',
      color: '#17468C',
      duration: 520,
      onDone: done
    })
    expect(done).toHaveBeenCalledTimes(1)
    expect(request).not.toHaveBeenCalled()
    expect(host.children).toHaveLength(0)
    stop()
  })
})
