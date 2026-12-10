import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  drawRainSweep,
  mountRainSweep,
  rainSweepBand,
  rainSweepCoverage
} from '../src/renderer/src/theme/rainSweep'
import {
  createRainField,
  RAIN_FRONT_BOX,
  type RainDirection
} from '../src/renderer/src/theme/signalField'
import {
  boundThemeValues,
  compileThemeParameters,
  effectiveThemeParameters,
  parameterStorageScope
} from '../src/shared/themeParameters'
import {
  THEME_SWEEP_DIRECTIONS,
  type ThemePack,
  type ThemeParamValue
} from '../src/shared/themePack'
import { themeParameterKey } from '../src/shared/themePack'

type Draw = {
  atlas: boolean
  sx: number
  sy: number
  x: number
  y: number
  size: number
  alpha: number
}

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

function stubCanvasDocument() {
  const canvases: ReturnType<typeof fakeCanvas>[] = []
  vi.stubGlobal('document', {
    createElement: () => {
      const canvas = fakeCanvas()
      canvases.push(canvas)
      return canvas
    }
  })
  return canvases
}

function rainField(direction: RainDirection, seed = 7) {
  return createRainField({
    color: '#17468C',
    density: 30,
    style: 'filament',
    direction,
    layers: 'front',
    columns: 12,
    streamsPerColumn: 2,
    scatter: 0.5,
    seed,
    speedMultiplier: 1
  })
}

function painted(direction: RainDirection, width = 240, height = 320) {
  const canvases = stubCanvasDocument()
  const field = rainField(direction)
  const view = fakeCanvas(canvases[0])
  field.paint(
    view.getContext() as unknown as CanvasRenderingContext2D,
    1.7,
    width,
    height,
    Number.NEGATIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    { clip: { x: 0, y: 0, width, height } }
  )
  return view.draws.filter((draw) => draw.atlas)
}

describe('four-axis sweep directions', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('mirrors the reverse axes and enters/exits completely on every axis', () => {
    const length = 400
    for (const direction of THEME_SWEEP_DIRECTIONS) {
      expect(rainSweepCoverage(0, direction, length), direction).toBe(0)
      expect(rainSweepCoverage(1, direction, length), direction).toBe(0)
      const middle = rainSweepBand(0.5, direction, length)
      expect(middle.start, direction).toBeLessThan(length / 2)
      expect(middle.end, direction).toBeGreaterThan(length / 2)
    }
    for (const progress of [0, 0.1, 0.25, 0.5, 0.8, 1]) {
      const right = rainSweepBand(progress, 'right', length)
      const left = rainSweepBand(progress, 'left', length)
      expect(left.start).toBeCloseTo(length - right.end, 10)
      expect(left.end).toBeCloseTo(length - right.start, 10)
      const down = rainSweepBand(progress, 'down', length)
      const up = rainSweepBand(progress, 'up', length)
      expect(up.start).toBeCloseTo(length - down.end, 10)
      expect(up.end).toBeCloseTo(length - down.start, 10)
    }
  })

  it('keeps the vertical up head above its tail without clipping the trail', () => {
    const height = 320
    const down = painted('down')
    const up = painted('up')
    expect(down.length).toBeGreaterThan(20)
    expect(up.length).toBe(down.length)

    // Matching the same seed and dimensions, `up` is the exact mirror of
    // `down` in the along axis: head and tail swap ends but never overlap.
    for (let i = 0; i < down.length; i++) {
      expect(up[i].sx).toBe(down[i].sx)
      expect(up[i].sy).toBe(down[i].sy)
      expect(up[i].x).toBe(down[i].x)
      expect(up[i].y).toBe(height - down[i].y - RAIN_FRONT_BOX)
      expect(up[i].size).toBe(RAIN_FRONT_BOX)
      expect(up[i].x).toBeGreaterThanOrEqual(0)
      expect(up[i].x + up[i].size).toBeLessThanOrEqual(240)
      expect(up[i].y).toBeGreaterThanOrEqual(0)
      expect(up[i].y + up[i].size).toBeLessThanOrEqual(height)
    }

    const headRows = (draws: Draw[]) => draws.filter((draw) => draw.sy === 64)
    const downHeads = headRows(down)
    const upHeads = headRows(up)
    expect(downHeads.length).toBeGreaterThan(5)
    expect(upHeads.length).toBeGreaterThan(5)
    // A down head is followed by its tail above it; an up head is followed by
    // its tail below it. Every head keeps at least one visible tail row, so the
    // reverse axis never paints a head over its own trail.
    for (const head of downHeads)
      expect(down.some((draw) => draw.x === head.x && draw.y < head.y)).toBe(true)
    for (const head of upHeads)
      expect(up.some((draw) => draw.x === head.x && draw.y > head.y)).toBe(true)
  })

  it('clips an upward sweep to its travelling vertical band', () => {
    const canvases = stubCanvasDocument()
    const field = createRainField({
      color: '#17468C',
      density: 30,
      style: 'filament',
      direction: 'up',
      layers: 'front',
      columns: 40,
      streamsPerColumn: 4,
      scatter: 0.9,
      seed: 11,
      speedMultiplier: 1
    })
    const view = fakeCanvas(canvases[0])
    const progress = 0.55
    drawRainSweep(
      view.getContext() as unknown as CanvasRenderingContext2D,
      field,
      600,
      400,
      0.3,
      progress,
      'up'
    )
    const glyphs = view.draws.filter((draw) => draw.atlas)
    expect(glyphs.length).toBeGreaterThan(0)
    const band = rainSweepBand(progress, 'up', 400)
    for (const draw of glyphs) {
      expect(draw.size).toBe(RAIN_FRONT_BOX)
      expect(draw.y).toBeGreaterThanOrEqual(band.start - 0.001)
      expect(draw.y + draw.size).toBeLessThanOrEqual(band.end + 0.001)
      expect(draw.x).toBeGreaterThanOrEqual(0)
      expect(draw.x + draw.size).toBeLessThanOrEqual(600)
    }
    const gradient = view.gradients[0]
    expect(gradient.from).toEqual([0, band.start])
    expect(gradient.to).toEqual([0, band.end])
    // The leading edge is the top edge for `up`, so it gets the short feather
    // and the bottom edge gets the longer trailing feather.
    const windowSize = band.width
    expect(gradient.stops[1].offset).toBeCloseTo(
      Math.min(0.49, Math.min(windowSize * 0.14, 140) / windowSize),
      10
    )
    expect(gradient.stops[2].offset).toBeCloseTo(
      Math.max(0.51, 1 - Math.min(windowSize * 0.22, 140) / windowSize),
      10
    )
  })
})

describe('independent page and launch direction parameters', () => {
  const canonical = JSON.parse(
    readFileSync('theme-sdk/creators.signal-deck/parameters.json', 'utf8')
  ) as { parameters: unknown[] }
  const parameters = compileThemeParameters(
    canonical,
    new Set(['hud/rain.css', 'hud/glow.css'])
  )
  const pack = {
    manifest: { id: 'creators.signal-deck', name: '数据骇客' },
    parameters
  } as ThemePack
  const page = parameters.find(
    (parameter) => parameter.scope === 'transition.page' && parameter.id === 'direction'
  )!
  const launch = parameters.find(
    (parameter) => parameter.scope === 'transition.launch' && parameter.id === 'direction'
  )!
  const pageKey = themeParameterKey(pack.manifest.id, 'transition.page', 'direction')
  const launchKey = themeParameterKey(pack.manifest.id, 'transition.launch', 'direction')

  it('declares the four axes with the agreed defaults and storage layers', () => {
    expect(page).toMatchObject({
      kind: 'enum',
      default: 'right',
      storageScope: 'launcher',
      options: ['right', 'left', 'up', 'down'].map((value) => expect.objectContaining({ value })),
      bindings: [{ to: 'effect', property: 'direction' }]
    })
    expect(launch).toMatchObject({
      kind: 'enum',
      default: 'down',
      storageScope: 'app',
      bindings: [{ to: 'effect', property: 'direction' }]
    })
    expect(parameters
      .filter((parameter) => parameter.id === 'direction' && parameter.scope.startsWith('transition.'))
      .map((parameter) => parameter.scope))
      .toEqual(['transition.page', 'transition.launch'])
    expect(parameterStorageScope(page)).toBe('launcher')
    expect(parameterStorageScope(launch)).toBe('app')
    expect(boundThemeValues(pack, 'transition.page', 'effect', {}).direction).toBe('right')
    expect(boundThemeValues(pack, 'transition.launch', 'effect', {}).direction).toBe('down')
  })

  it('reads real values back, falls back on old/invalid saves and keeps the layers apart', () => {
    const saved: Record<string, ThemeParamValue> = { [pageKey]: 'up', [launchKey]: 'left' }
    expect(boundThemeValues(pack, 'transition.page', 'effect', saved).direction).toBe('up')
    expect(boundThemeValues(pack, 'transition.launch', 'effect', saved).direction).toBe('left')
    // A save from before the parameter existed (or a hand-edited invalid value)
    // must never reach the painter; the declaration default wins.
    expect(boundThemeValues(pack, 'transition.page', 'effect', { [pageKey]: 'diagonal' }).direction)
      .toBe('right')
    expect(boundThemeValues(pack, 'transition.launch', 'effect', { [launchKey]: 3 }).direction)
      .toBe('down')
    const pageOverride: Record<string, ThemeParamValue> = { [pageKey]: 'left' }
    const launchOverride: Record<string, ThemeParamValue> = { [launchKey]: 'up' }
    const effective = effectiveThemeParameters([pack], pageOverride, launchOverride)
    expect(effective[pageKey]).toBe('left')
    expect(effective[launchKey]).toBe('up')
    expect(pageOverride[launchKey]).toBeUndefined()
    expect(launchOverride[pageKey]).toBeUndefined()
    // The reverse direction is the app value; the launcher page value stays.
    expect(boundThemeValues(pack, 'transition.page', 'effect', effective).direction).toBe('left')
    expect(boundThemeValues(pack, 'transition.launch', 'effect', effective).direction).toBe('up')
  })

  it('writes page direction to the launcher and launch direction to the app', async () => {
    const { packParameterProps } = await import('../src/renderer/src/components/ThemeParameterSettings')
    const writes: unknown[] = []
    vi.stubGlobal('window', {
      api: {
        updateApp: (appId: string, patch: unknown) => {
          writes.push(['app', appId, patch])
          return Promise.resolve()
        },
        themeChoose: (edit: unknown) => {
          writes.push(['launcher', edit])
          return Promise.resolve()
        }
      }
    })
    try {
      const entry = { id: 'app-a', themeWorkParams: {} }
      const pageProps = packParameterProps(pack, 'transition.page', {}, () => {}, entry)
      const launchProps = packParameterProps(pack, 'transition.launch', {}, () => {}, entry)
      expect(pageProps.layer).toBe('launcher')
      expect(launchProps.layer).toBe('app')
      expect(pageProps.hidden).toBe(false)
      expect(launchProps.hidden).toBe(false)
      await pageProps.onChange({ direction: 'up' })
      await launchProps.onChange({ direction: 'left' })
      expect(writes).toEqual([
        ['launcher', { params: { [pageKey]: 'up' } }],
        ['app', 'app-a', { themeWorkParams: { [launchKey]: 'left' } }]
      ])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('renders the direction through the existing Select control', async () => {
    const { default: ThemeParameterSettings } = await import(
      '../src/renderer/src/components/ThemeParameterSettings'
    )
    const html = renderToStaticMarkup(
      createElement(ThemeParameterSettings, {
        pack,
        scope: 'transition.page',
        values: { direction: 'up' },
        onChange: async () => {}
      })
    )
    expect(html).toContain('data-parameter-id="direction"')
    expect(html).toContain('切页码雨方向')
    expect(html).toContain('class="select-trigger"')
    expect(html).toContain('向上')
    expect(html).toMatch(/role="combobox"/)
  })

  it('wires the launcher control into the transition area and the app control into launch', () => {
    const mix = readFileSync(
      'src/renderer/src/components/AppearanceMixSettings.tsx',
      'utf8'
    )
    expect(mix).toContain("parameter.scope === 'transition.page'")
    expect(mix).toContain("packParameterProps(pagePack!, 'transition.page'")
    expect(mix).toContain("area?.id === 'transition'")
    const view = readFileSync('src/renderer/src/components/AppearanceView.tsx', 'utf8')
    expect(view).toContain("'transition.launch'")
    expect(view).toContain('parameters(launchWork')
    const runtime = readFileSync('src/renderer/src/theme/packRuntime.tsx', 'utf8')
    expect(runtime).toContain("const tuning = boundThemeValues(p, scope, 'effect', previewParams)")
    expect(runtime).toContain("const tuning = boundThemeValues(pagePack, 'transition.page', 'effect', choice.params)")
    expect(runtime).toContain("const tuning = boundThemeValues(intro, 'transition.launch', 'effect', params)")
  })
})

describe('upward sweep animation lifecycle', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('disposes an upward sweep and its listeners', () => {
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
    const listeners = new Map<string, () => void>()
    const frames = new Map<number, FrameRequestCallback>()
    vi.stubGlobal('document', {
      hidden: false,
      createElement: () => new FakeCanvas(),
      addEventListener: (name: string, listener: () => void) => listeners.set(name, listener),
      removeEventListener: (name: string) => listeners.delete(name),
      documentElement: { hasAttribute: () => false }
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
      direction: 'up',
      color: '#17468C',
      duration: 100,
      startedAt: now,
      onDone: done
    })
    expect(host.children).toHaveLength(1)
    expect(host.children[0].dataset.klRainSweepDirection).toBe('up')
    advance(50)
    // The gesture clock stays the caller's duration; only the glyph speed is
    // paced by the measured span. Both diagnostics are exposed for offline
    // assertions, and the animation still ends at the authored duration.
    expect(Number(host.children[0].dataset.klRainSweepSpan)).toBeGreaterThan(0)
    expect(Number(host.children[0].dataset.klRainSweepSpeed)).toBeGreaterThanOrEqual(1)
    advance(200)
    expect(done).toHaveBeenCalledTimes(1)
    expect(host.children).toHaveLength(0)
    expect(listeners.has('visibilitychange')).toBe(false)
    stop()

    const cancelled = vi.fn()
    const second = mountRainSweep({
      host: host as unknown as HTMLElement,
      direction: 'up',
      color: '#17468C',
      duration: 100,
      startedAt: now,
      onDone: cancelled
    })
    expect(host.children).toHaveLength(1)
    second()
    expect(host.children).toHaveLength(0)
    expect(cancelled).not.toHaveBeenCalled()
  })
})
