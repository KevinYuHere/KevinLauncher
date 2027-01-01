import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  advanceLaunchHoverRainTiming,
  createLaunchHoverRainTiming,
  LAUNCH_HOVER_RAIN_CLASS,
  LAUNCH_HOVER_RAIN_DIRECTION,
  LAUNCH_HOVER_RAIN_EDGE_MAX,
  LAUNCH_HOVER_RAIN_ENTER_MAX_MS,
  LAUNCH_HOVER_RAIN_ENTER_MS,
  LAUNCH_HOVER_RAIN_EXIT_MS,
  LAUNCH_HOVER_RAIN_MAX_FRAME_MS,
  launchHoverRainColor,
  launchHoverRainEdge,
  launchHoverRainEnterMs,
  launchHoverRainField,
  launchHoverRainLanes,
  launchHoverRainOpacity,
  launchHoverRainSpeedMultiplier,
  mountLaunchHoverRain,
  launchHoverRainOrnament
} from '../src/renderer/src/theme/launchHoverRain'
import {
  RAIN_SWEEP_SPEED_MULTIPLIER,
  rainSweepLanes
} from '../src/renderer/src/theme/rainSweep'
import {
  createRainField,
  RAIN_DEFAULT_DENSITY,
  RAIN_FRONT_BOX,
  RAIN_FRONT_CSS_PX,
  type RainField
} from '../src/renderer/src/theme/signalField'

type Draw = { atlas: boolean; sx: number; sy: number; x: number; y: number; size: number; alpha: number }
type Listener = { type: string; fn: EventListener }
type GradientStop = { offset: number; color: string }
type Mask = { fromX: number; toX: number; stops: GradientStop[]; alpha: number }

class FakeGradient {
  stops: GradientStop[] = []
  constructor(
    readonly fromX: number,
    readonly fromY: number,
    readonly toX: number,
    readonly toY: number
  ) {}
  addColorStop(offset: number, color: string): void {
    this.stops.push({ offset, color })
  }
}

function fakeCanvas(atlasSource?: unknown) {
  const draws: Draw[] = []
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
    fillText: vi.fn(),
    fillRect: vi.fn(),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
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
  return { width: 0, height: 0, getContext: () => ctx, draws }
}

function installedField(): { field: RainField; atlas: unknown } {
  const canvases: ReturnType<typeof fakeCanvas>[] = []
  vi.stubGlobal('document', {
    createElement: () => {
      const canvas = fakeCanvas()
      canvases.push(canvas)
      return canvas
    }
  })
  return {
    field: launchHoverRainField('#E7395C', 54),
    atlas: canvases[0]
  }
}

/** Draw-tracking canvas for the pace test (the hover masks use their own fake). */
function trackingCanvas(atlasSource?: unknown) {
  const draws: Draw[] = []
  const ctx: Record<string, unknown> = {
    font: '',
    textBaseline: '',
    textAlign: '',
    fillStyle: '',
    globalAlpha: 1,
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    fillText: vi.fn(),
    fillRect: vi.fn(),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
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
  return { width: 0, height: 0, getContext: () => ctx, draws }
}

/** Median forward movement of real painted heads over `dt` seconds. */
function headMovement(
  field: RainField,
  atlas: unknown,
  dt: number,
  width = 600,
  height = 54
): number {
  const snap = (t: number): Map<number, number[]> => {
    const view = trackingCanvas(atlas)
    field.paint(view.getContext() as unknown as CanvasRenderingContext2D, t, width, height)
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
    const laneDeltas = xs.map((x, index) => next[index] - x)
    if (laneDeltas.every((delta) => delta > 0)) deltas.push(...laneDeltas)
  }
  deltas.sort((a, b) => a - b)
  return deltas[Math.floor(deltas.length / 2)] ?? 0
}

function parseAlpha(color: string): number {
  const match = /rgba?\([^)]*,\s*([\d.]+)\)/.exec(color)
  return match ? Number(match[1]) : 1
}

class FakeContext {
  globalAlpha = 1
  globalCompositeOperation = 'source-over'
  font = ''
  textBaseline = ''
  textAlign = ''
  fillStyle: unknown = ''
  strokeStyle = ''
  draws: Draw[] = []
  fills: string[] = []
  masks: Mask[] = []
  gradients: FakeGradient[] = []
  private saved: Array<{ alpha: number; composite: string; fill: unknown }> = []
  setTransform = vi.fn()
  clearRect = vi.fn()
  save = vi.fn(() => {
    this.saved.push({
      alpha: this.globalAlpha,
      composite: this.globalCompositeOperation,
      fill: this.fillStyle
    })
  })
  restore = vi.fn(() => {
    const state = this.saved.pop()
    if (!state) return
    this.globalAlpha = state.alpha
    this.globalCompositeOperation = state.composite as string
    this.fillStyle = state.fill
  })
  beginPath = vi.fn()
  rect = vi.fn()
  clip = vi.fn()
  fillRect = vi.fn(() => {
    if (this.globalCompositeOperation !== 'destination-in') return
    const gradient = this.fillStyle instanceof FakeGradient ? this.fillStyle : null
    this.masks.push({
      fromX: gradient?.fromX ?? 0,
      toX: gradient?.toX ?? 0,
      stops: gradient?.stops ?? [],
      alpha: this.globalAlpha
    })
  })
  fillText = vi.fn(() => {
    this.fills.push(String(this.fillStyle))
  })
  createLinearGradient = vi.fn((x0: number, y0: number, x1: number, y1: number) => {
    const gradient = new FakeGradient(x0, y0, x1, y1)
    this.gradients.push(gradient)
    return gradient
  })
  createRadialGradient = vi.fn(() => ({ addColorStop: vi.fn() }))
  drawImage = vi.fn((_image: unknown, ...args: number[]) => {
    if (args.length === 8)
      this.draws.push({
        atlas: false,
        sx: args[0],
        sy: args[1],
        x: args[4],
        y: args[5],
        size: args[6],
        alpha: this.globalAlpha
      })
  })
}

class FakeCanvas {
  className = ''
  ariaHidden = ''
  width = 0
  height = 0
  dataset: Record<string, string> = {}
  parent: FakeButton | null = null
  ctx = new FakeContext()
  getContext(): FakeContext {
    return this.ctx
  }
  remove(): void {
    this.parent?.removeChild(this)
  }
}

class FakeOrnament {
  className = 'kl-ornament'
  dataset: Record<string, string>
  parent: FakeButton | null = null
  classList = { contains: (name: string) => this.className.split(' ').includes(name) }
  constructor(pack: string, hoverMotion = '') {
    this.dataset = { themePkg: pack, klHoverMotion: hoverMotion }
  }
  getAttribute(name: string): string | null {
    if (name === 'data-kl-hover-motion') return this.dataset.klHoverMotion || null
    if (name === 'data-theme-pkg') return this.dataset.themePkg ?? null
    if (name === 'class') return this.className
    return null
  }
}

class FakeRoot {
  attributes = new Set<string>()
  style: Record<string, string> = { '--brand': '#3778e5' }
  observers: FakeObserver[] = []
  hasAttribute(name: string): boolean {
    return this.attributes.has(name)
  }
  flush(): void {
    for (const observer of this.observers) observer.callback([], observer as unknown as MutationObserver)
  }
}

class FakeButton {
  children: Array<FakeCanvas | FakeOrnament> = []
  dataset: Record<string, string> = {}
  style: Record<string, string> = {}
  listeners: Listener[] = []
  observers: FakeObserver[] = []
  rect = { width: 138, height: 54 }
  addEventListener(type: string, fn: EventListener): void {
    this.listeners.push({ type, fn })
  }
  removeEventListener(type: string, fn: EventListener): void {
    this.listeners = this.listeners.filter((listener) => listener.type !== type || listener.fn !== fn)
  }
  dispatch(type: string, event: object = {}): void {
    for (const listener of this.listeners)
      if (listener.type === type) listener.fn.call(this, event as Event)
  }
  append(node: FakeCanvas | FakeOrnament): void {
    node.parent = this
    this.children.push(node)
  }
  removeChild(node: FakeCanvas | FakeOrnament): void {
    this.children = this.children.filter((child) => child !== node)
    node.parent = null
  }
  getBoundingClientRect(): typeof this.rect {
    return this.rect
  }
  flush(): void {
    for (const observer of this.observers) observer.callback([], observer as unknown as MutationObserver)
  }
}

class FakeObserver {
  callback: MutationCallback
  constructor(callback: MutationCallback) {
    this.callback = callback
  }
  observe(target: FakeRoot | FakeButton): void {
    target.observers.push(this)
  }
  disconnect(): void {}
}

class FakeMotion {
  matches = false
  listeners: Listener[] = []
  addEventListener(type: string, fn: EventListener): void {
    this.listeners.push({ type, fn })
  }
  removeEventListener(type: string, fn: EventListener): void {
    this.listeners = this.listeners.filter((listener) => listener.type !== type || listener.fn !== fn)
  }
  emit(): void {
    for (const listener of this.listeners)
      if (listener.type === 'change') listener.fn.call(this, {} as Event)
  }
}

function installDom({
  signal = false,
  reduced = false,
  brand = '#E7395C'
}: { signal?: boolean; reduced?: boolean; brand?: string } = {}) {
  const button = new FakeButton()
  button.style['--brand'] = brand
  if (signal) button.append(new FakeOrnament('studio.aurora', 'rain'))
  const root = new FakeRoot()
  const motion = new FakeMotion()
  motion.matches = reduced
  const created: FakeCanvas[] = []
  const listeners: Listener[] = []
  let now = 1000
  let nextFrame = 0
  const frames = new Map<number, FrameRequestCallback>()
  const doc = {
    hidden: false,
    documentElement: root,
    createElement: () => {
      const canvas = new FakeCanvas()
      created.push(canvas)
      return canvas
    },
    addEventListener(type: string, fn: EventListener): void {
      listeners.push({ type, fn })
    },
    removeEventListener(type: string, fn: EventListener): void {
      const index = listeners.findIndex((listener) => listener.type === type && listener.fn === fn)
      if (index >= 0) listeners.splice(index, 1)
    },
    dispatch(type: string): void {
      for (const listener of listeners)
        if (listener.type === type) listener.fn.call(doc, {} as Event)
    }
  }
  vi.stubGlobal('document', doc)
  vi.stubGlobal('getComputedStyle', (el: { style?: Record<string, string> }) => ({
    getPropertyValue: (name: string) => el.style?.[name] ?? ''
  }))
  vi.stubGlobal('matchMedia', () => motion)
  vi.stubGlobal('performance', { now: () => now })
  vi.stubGlobal('devicePixelRatio', 1.5)
  vi.stubGlobal('MutationObserver', FakeObserver)
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    nextFrame += 1
    frames.set(nextFrame, callback)
    return nextFrame
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  const rain = mountLaunchHoverRain(button as unknown as HTMLButtonElement)
  return {
    button,
    root,
    motion,
    doc,
    created,
    rain,
    listeners,
    canvas: (): FakeCanvas | undefined =>
      button.children.find((child) => child instanceof FakeCanvas && child.className === LAUNCH_HOVER_RAIN_CLASS) as
        | FakeCanvas
        | undefined,
    runFrame(ms = 16): void {
      now += ms
      const first = frames.entries().next().value as [number, FrameRequestCallback] | undefined
      if (!first) return
      frames.delete(first[0])
      first[1](now)
    },
    /** Drive real frame callbacks for about `ms` of wall time. */
    runFor(ms: number, step = 16): void {
      const target = now + Math.max(0, ms)
      let guard = 0
      while (now < target && frames.size && guard < 10000) {
        guard += 1
        this.runFrame(step)
      }
    },
    pending: (): number => frames.size
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Signal Deck launch hover rain', () => {
  it('keeps the shared foreground size and the HUD sweep lane/stream recipe', () => {
    expect(RAIN_FRONT_CSS_PX).toBe(11)
    expect(launchHoverRainLanes(54)).toBe(rainSweepLanes(54))
    expect(launchHoverRainLanes(54)).toBeGreaterThan(Math.floor(54 / RAIN_FRONT_BOX))
    expect(launchHoverRainLanes(Number.NaN)).toBe(8)
    expect(LAUNCH_HOVER_RAIN_DIRECTION).toBe('right')

    const { field, atlas } = installedField()
    const view = fakeCanvas(atlas)
    field.paint(view.getContext() as unknown as CanvasRenderingContext2D, 1.2, 138, 54, undefined, undefined, {
      clip: { x: 0, y: 0, width: 138, height: 54 }
    })
    const glyphs = view.draws.filter((draw) => draw.atlas)
    expect(glyphs.length).toBeGreaterThan(50)
    for (const draw of glyphs) {
      expect(draw.size).toBe(RAIN_FRONT_BOX)
      expect(draw.x).toBeGreaterThanOrEqual(0)
      expect(draw.x + draw.size).toBeLessThanOrEqual(138)
      expect(draw.y).toBeGreaterThanOrEqual(0)
      expect(draw.y + draw.size).toBeLessThanOrEqual(54)
    }
    const heads = glyphs.filter((draw) => draw.sy === 64)
    expect(heads.length).toBeGreaterThan(10)
    const xs = [...new Set(heads.map((draw) => draw.x))].sort((a, b) => a - b)
    expect(xs.length).toBeGreaterThan(8)
    const gaps = xs.slice(1).map((x, index) => x - xs[index])
    expect(new Set(gaps.map((gap) => Math.round(gap))).size).toBeGreaterThan(1)
    expect(new Set(heads.map((draw) => draw.y)).size).toBeGreaterThanOrEqual(2)
  })

  it('paces the hover speed and reveal by the real button width', () => {
    expect(LAUNCH_HOVER_RAIN_ENTER_MS).toBe(280)
    expect(LAUNCH_HOVER_RAIN_ENTER_MAX_MS).toBe(560)
    expect(launchHoverRainSpeedMultiplier(138)).toBe(1)
    expect(launchHoverRainSpeedMultiplier(Number.NaN)).toBe(1)
    expect(launchHoverRainSpeedMultiplier(1600)).toBe(2.5)
    // The old fixed 2.4x is strictly faster than the calm short-button base.
    expect(launchHoverRainSpeedMultiplier(138)).toBeLessThan(RAIN_SWEEP_SPEED_MULTIPLIER)
    expect(launchHoverRainEnterMs(138)).toBe(320)
    expect(launchHoverRainEnterMs(Number.NaN)).toBe(320)
    expect(launchHoverRainEnterMs(900)).toBe(LAUNCH_HOVER_RAIN_ENTER_MAX_MS)
    expect(launchHoverRainEnterMs(900)).toBeLessThanOrEqual(LAUNCH_HOVER_RAIN_ENTER_MAX_MS)

    const narrow = installDom({ signal: true })
    narrow.button.rect = { width: 138, height: 54 }
    narrow.button.dispatch('pointerenter', { pointerType: 'mouse' })
    const narrowCanvas = narrow.canvas()!
    expect(narrow.rain.speedMultiplier).toBe(1)
    expect(narrow.rain.enterMs).toBe(launchHoverRainEnterMs(138))
    expect(narrow.rain.enterMs).toBeGreaterThan(LAUNCH_HOVER_RAIN_ENTER_MS)
    expect(narrowCanvas.dataset.klStartRainSpeed).toBe('1.00')
    expect(narrowCanvas.dataset.klStartRainSpan).toBe('138')
    expect(narrowCanvas.dataset.klStartRainEnterMs).toBe('320')

    const wide = installDom({ signal: true })
    wide.button.rect = { width: 900, height: 54 }
    wide.button.dispatch('pointerenter', { pointerType: 'mouse' })
    expect(wide.rain.speedMultiplier).toBeGreaterThan(1.7)
    expect(wide.rain.speedMultiplier).toBeLessThan(2.5)
    expect(wide.canvas()!.dataset.klStartRainSpeed).toBe(
      wide.rain.speedMultiplier.toFixed(2)
    )
  })

  it('moves real hover glyphs at the ambient pace and slower than beta.9', () => {
    const canvases: ReturnType<typeof fakeCanvas>[] = []
    vi.stubGlobal('document', {
      createElement: () => {
        const canvas = fakeCanvas()
        canvases.push(canvas)
        return canvas
      }
    })
    const paced = launchHoverRainField('#E7395C', 54, 138)
    const legacy = createRainField({
      color: '#E7395C',
      density: RAIN_DEFAULT_DENSITY,
      direction: 'right',
      layers: 'front',
      columns: launchHoverRainLanes(54),
      streamsPerColumn: 4,
      scatter: 0.95,
      speedMultiplier: RAIN_SWEEP_SPEED_MULTIPLIER,
      seed: 0
    })
    const pacedDx = headMovement(paced, canvases[0], 0.1)
    const legacyDx = headMovement(legacy, canvases[2], 0.1)
    expect(pacedDx).toBeGreaterThan(0)
    expect(legacyDx).toBeGreaterThan(0)
    // 1.0x vs the beta.9 fixed 2.4x: about 42% of the old displacement, never
    // below the ambience base and clearly slower rather than a new constant.
    expect(pacedDx / legacyDx).toBeGreaterThan(0.3)
    expect(pacedDx / legacyDx).toBeLessThan(0.55)
    expect(legacyDx).toBeGreaterThan(pacedDx * 1.8)
  })

  it('normalises the current app theme colour for the shared painter', () => {
    expect(launchHoverRainColor('#E7395C')).toBe('#e7395c')
    expect(launchHoverRainColor('rgb(231, 57, 92)')).toBe('#e7395c')
    expect(launchHoverRainColor('transparent')).toBeNull()
    expect(launchHoverRainColor('not-a-colour')).toBeNull()
  })

  it('starts when the selected third-party area declares rain and stops on removal', () => {
    const dom = installDom()
    expect(launchHoverRainOrnament(dom.button as unknown as Element)).toBeUndefined()
    dom.button.dispatch('pointerenter', { pointerType: 'mouse' })
    expect(dom.rain.active).toBe(false)
    expect(dom.canvas()).toBeUndefined()

    const ornament = new FakeOrnament('studio.aurora', 'rain')
    dom.button.append(ornament)
    dom.button.flush()
    expect(dom.rain.active).toBe(true)
    expect(dom.canvas()).toBeTruthy()

    dom.button.removeChild(ornament)
    dom.button.flush()
    // A theme exit is a safety stop: no fade, the canvas leaves immediately.
    expect(dom.rain.active).toBe(false)
    expect(dom.canvas()).toBeUndefined()
    expect(dom.pending()).toBe(0)

    dom.button.append(new FakeOrnament('studio.aurora', 'rain'))
    dom.button.flush()
    expect(dom.rain.active).toBe(true)
    expect(dom.canvas()).toBeTruthy()

    dom.button.dispatch('pointerleave')
    expect(dom.rain.active).toBe(true)
    expect(dom.canvas()).toBeTruthy()
    dom.runFor(LAUNCH_HOVER_RAIN_EXIT_MS + 64)
    expect(dom.rain.active).toBe(false)
    expect(dom.canvas()).toBeUndefined()
    expect(dom.pending()).toBe(0)
  })

  it('leaves a different pack rendering the launch area on its own hover', () => {
    const dom = installDom()
    dom.button.append(new FakeOrnament('creators.fieldnotes'))
    dom.button.flush()
    expect(launchHoverRainOrnament(dom.button as unknown as Element)).toBeUndefined()
    dom.button.dispatch('pointerenter', { pointerType: 'mouse' })
    expect(dom.rain.active).toBe(false)
    expect(dom.canvas()).toBeUndefined()
  })

  it('ignores touch contact and keeps keyboard focus free of a second animation', () => {
    const dom = installDom({ signal: true })
    dom.button.dispatch('pointerenter', { pointerType: 'touch' })
    expect(dom.rain.active).toBe(false)
    dom.button.dispatch('pointerenter', { pointerType: 'mouse' })
    expect(dom.rain.active).toBe(true)
  })

  it('uses the app theme colour, not a hardcoded signal green', () => {
    const dom = installDom({ signal: true, brand: 'rgb(231, 57, 92)' })
    // A package/area accent must not override the app's own theme colour.
    dom.button.style['--kl-accent'] = '#12ff88'
    dom.button.dispatch('pointerenter', { pointerType: 'mouse' })
    const canvas = dom.canvas()!
    expect(canvas.dataset.klStartRainColor).toBe('#e7395c')
    expect(canvas.dataset.klSignalDirection).toBe('right')
    expect(canvas.width).toBe(Math.round(138 * 1.5))
    expect(canvas.height).toBe(Math.round(54 * 1.5))
    expect(canvas.ariaHidden).toBe('true')
  })

  it('inherits the root app brand when the button exposes no local token', () => {
    const dom = installDom({ signal: true })
    delete dom.button.style['--brand']
    dom.button.dispatch('pointerenter', { pointerType: 'mouse' })
    expect(dom.canvas()!.dataset.klStartRainColor).toBe('#3778e5')
  })

  it('enters behind a soft edge instead of painting a full block on the first frame', () => {
    const dom = installDom({ signal: true })
    dom.button.dispatch('pointerenter', { pointerType: 'mouse' })
    const canvas = dom.canvas()!
    expect(dom.rain.active).toBe(true)
    expect(dom.rain.reveal).toBe(0)
    expect(canvas.ctx.draws).toHaveLength(0)
    expect(dom.pending()).toBe(1)

    // The first callback only seeds the clock; it must not flash the field.
    dom.runFrame(100)
    expect(dom.rain.reveal).toBe(0)
    expect(canvas.ctx.draws).toHaveLength(0)

    dom.runFor(dom.rain.enterMs / 2)
    expect(dom.rain.reveal).toBeGreaterThan(0.2)
    expect(dom.rain.reveal).toBeLessThan(0.9)
    expect(canvas.ctx.draws.length).toBeGreaterThan(0)
    expect(canvas.dataset.klStartRainPhase).toBe('enter')

    const mask = canvas.ctx.masks.at(-1)!
    expect(mask.stops).toHaveLength(2)
    expect(parseAlpha(mask.stops[0].color)).toBe(1)
    expect(parseAlpha(mask.stops[1].color)).toBe(0)
    expect(mask.toX).toBeLessThan(138)
    expect(mask.toX).toBeGreaterThan(0)

    dom.runFor(dom.rain.enterMs)
    expect(dom.rain.reveal).toBe(1)
    expect(canvas.dataset.klStartRainPhase).toBe('steady')
    expect(canvas.ctx.draws.length).toBeGreaterThan(0)
    // A completed reveal has no visible edge and no whole-area dimming.
    const masksAtSteady = canvas.ctx.masks.length
    dom.runFrame(16)
    expect(canvas.ctx.masks.length).toBe(masksAtSteady)
  })

  it('keeps the residual rain and fades it out after pointerleave', () => {
    const dom = installDom({ signal: true })
    dom.button.dispatch('pointerenter', { pointerType: 'mouse' })
    const canvas = dom.canvas()!
    dom.runFor(LAUNCH_HOVER_RAIN_ENTER_MS + 64)
    const steadyDraws = canvas.ctx.draws.length

    dom.button.dispatch('pointerleave')
    expect(dom.rain.active).toBe(true)
    expect(dom.canvas()).toBe(canvas)
    expect(dom.pending()).toBe(1)
    expect(dom.rain.presence).toBe(1)

    dom.runFrame(16)
    expect(dom.rain.presence).toBeLessThan(1)
    expect(dom.rain.presence).toBeGreaterThan(0)
    expect(canvas.dataset.klStartRainPhase).toBe('exit')
    // The same field keeps flowing while the whole surface dims.
    expect(canvas.ctx.draws.length).toBeGreaterThan(steadyDraws)
    const fade = canvas.ctx.masks.at(-1)!
    expect(fade.alpha).toBeGreaterThan(0)
    expect(fade.alpha).toBeLessThan(1)

    dom.runFor(LAUNCH_HOVER_RAIN_EXIT_MS)
    expect(dom.rain.active).toBe(false)
    expect(dom.canvas()).toBeUndefined()
    expect(dom.pending()).toBe(0)
    expect(dom.rain.reveal).toBe(0)
  })

  it('quick re-entry continues the same reveal and fade instead of snapping full', () => {
    const dom = installDom({ signal: true })
    dom.button.dispatch('pointerenter', { pointerType: 'mouse' })
    const first = dom.canvas()!
    dom.runFor(100)
    const revealAtLeave = dom.rain.reveal
    expect(revealAtLeave).toBeGreaterThan(0)
    expect(revealAtLeave).toBeLessThan(1)

    dom.button.dispatch('pointerleave')
    dom.runFrame(80)
    const frozenReveal = dom.rain.reveal
    expect(frozenReveal).toBe(revealAtLeave)
    const presenceAtLeave = dom.rain.presence
    expect(presenceAtLeave).toBeLessThan(1)

    dom.button.dispatch('pointerenter', { pointerType: 'mouse' })
    expect(dom.canvas()).toBe(first)
    expect(dom.rain.reveal).toBe(frozenReveal)
    expect(dom.rain.presence).toBe(presenceAtLeave)

    dom.runFrame(16)
    expect(dom.rain.reveal).toBeGreaterThan(frozenReveal)
    expect(dom.rain.reveal).toBeLessThan(1)
    expect(dom.rain.presence).toBeGreaterThan(presenceAtLeave)
    expect(dom.rain.presence).toBeLessThan(1)

    dom.runFor(LAUNCH_HOVER_RAIN_ENTER_MS + 64)
    expect(dom.rain.reveal).toBe(1)
    expect(dom.rain.presence).toBe(1)
    expect(dom.canvas()).toBe(first)
  })

  it('stops at once on visibility/pause and resumes from the retained state', () => {
    const dom = installDom({ signal: true })
    dom.button.dispatch('pointerenter', { pointerType: 'mouse' })
    dom.runFor(100)

    dom.root.attributes.add('data-visual-paused')
    dom.root.flush()
    expect(dom.pending()).toBe(0)
    expect(dom.rain.active).toBe(true)

    const pausedAt = dom.rain.reveal
    dom.runFor(200)
    expect(dom.rain.reveal).toBe(pausedAt)
    expect(dom.pending()).toBe(0)

    dom.root.attributes.delete('data-visual-paused')
    dom.root.flush()
    expect(dom.pending()).toBe(1)

    dom.doc.hidden = true
    dom.doc.dispatch('visibilitychange')
    expect(dom.pending()).toBe(0)
    dom.doc.hidden = false
    dom.doc.dispatch('visibilitychange')
    expect(dom.pending()).toBe(1)
  })

  it('caps one frame so a stalled callback cannot jump to a full field', () => {
    const fresh = createLaunchHoverRainTiming()
    const jumped = advanceLaunchHoverRainTiming(fresh, 100_000, true)
    expect(jumped.reveal).toBeCloseTo(LAUNCH_HOVER_RAIN_MAX_FRAME_MS / LAUNCH_HOVER_RAIN_ENTER_MS)
    expect(jumped.presence).toBe(1)
    const clamped = advanceLaunchHoverRainTiming(fresh, Number.NaN, true)
    expect(clamped.reveal).toBe(0)
  })

  it('models a natural enter/leave schedule without a full first frame', () => {
    const fresh = createLaunchHoverRainTiming()
    expect(fresh).toEqual({ reveal: 0, presence: 1 })
    expect(launchHoverRainEdge(fresh.reveal, 138)).toMatchObject({ full: false })
    expect(launchHoverRainEdge(0, 138).to).toBe(0)
    expect(launchHoverRainEdge(1, 138).full).toBe(true)

    // The same clock respects the measured span-based reveal rate.
    let paced = fresh
    for (let guard = 0; guard < 4; guard += 1)
      paced = advanceLaunchHoverRainTiming(paced, 40, true, 320)
    expect(paced.reveal).toBeCloseTo(0.5)
    expect(advanceLaunchHoverRainTiming(fresh, 100_000, true, 320).reveal).toBeCloseTo(
      LAUNCH_HOVER_RAIN_MAX_FRAME_MS / 320
    )

    let mid = fresh
    for (let guard = 0; guard < 7; guard += 1)
      mid = advanceLaunchHoverRainTiming(mid, 20, true)
    expect(mid.reveal).toBeCloseTo(0.5)
    const edge = launchHoverRainEdge(mid.reveal, 138)
    expect(edge.from).toBeGreaterThan(0)
    expect(edge.to).toBeGreaterThan(edge.from)
    expect(edge.to).toBeLessThan(138)
    expect(edge.to - edge.from).toBeLessThanOrEqual(LAUNCH_HOVER_RAIN_EDGE_MAX)

    const left = advanceLaunchHoverRainTiming(mid, 64, false)
    expect(left.reveal).toBe(mid.reveal)
    expect(left.presence).toBeGreaterThan(0)
    expect(left.presence).toBeLessThan(1)

    const back = advanceLaunchHoverRainTiming(left, 16, true)
    expect(back.reveal).toBeGreaterThan(left.reveal)
    expect(back.presence).toBeGreaterThan(left.presence)
    expect(back.presence).toBeLessThan(1)

    let done = left
    for (let guard = 0; guard < 32; guard += 1)
      done = advanceLaunchHoverRainTiming(done, LAUNCH_HOVER_RAIN_MAX_FRAME_MS, false)
    expect(done.presence).toBe(0)
    expect(launchHoverRainOpacity(done.presence)).toBe(0)
    expect(launchHoverRainOpacity(back.presence)).toBeGreaterThan(0)
  })

  it('stops its frame loop for reduced motion but keeps one readable static frame', () => {
    const dom = installDom({ signal: true, reduced: true })
    dom.button.dispatch('pointerenter', { pointerType: 'mouse' })
    const canvas = dom.canvas()!
    expect(dom.pending()).toBe(0)
    expect(dom.rain.reveal).toBe(1)
    expect(canvas.ctx.draws.length).toBeGreaterThan(0)

    dom.motion.matches = false
    dom.motion.emit()
    expect(dom.pending()).toBe(1)
    dom.runFrame(40)
    const animated = canvas.ctx.draws.length
    expect(animated).toBeGreaterThan(0)

    dom.motion.matches = true
    dom.motion.emit()
    expect(dom.pending()).toBe(0)
    const staticDraws = canvas.ctx.draws.length
    expect(staticDraws).toBeGreaterThan(0)
    dom.runFrame(40)
    expect(canvas.ctx.draws.length).toBe(staticDraws)
    expect(dom.rain.active).toBe(true)

    // Reduced motion removes the residual at once instead of animating a fade.
    dom.button.dispatch('pointerleave')
    expect(dom.rain.active).toBe(false)
    expect(dom.canvas()).toBeUndefined()
    expect(dom.pending()).toBe(0)
  })

  it('removes the canvas and listeners at hover-out and dispose', () => {
    const dom = installDom({ signal: true })
    dom.button.dispatch('pointerenter', { pointerType: 'mouse' })
    const first = dom.canvas()!
    dom.button.dispatch('pointerleave')
    expect(first.parent).toBeTruthy()
    dom.runFor(LAUNCH_HOVER_RAIN_EXIT_MS + 64)
    expect(first.parent).toBeNull()
    expect(dom.pending()).toBe(0)

    dom.button.dispatch('pointerenter', { pointerType: 'mouse' })
    const second = dom.canvas()!
    expect(second).not.toBe(first)
    dom.rain.dispose()
    expect(dom.canvas()).toBeUndefined()
    expect(dom.rain.active).toBe(false)
    expect(dom.button.listeners).toHaveLength(0)
    expect(dom.listeners).toHaveLength(0)
    expect(dom.motion.listeners).toHaveLength(0)
  })

  it('keeps the stock sweep for every other theme and leaves the idle breathing line', () => {
    const rainSource = readFileSync('src/renderer/src/theme/launchHoverRain.ts', 'utf8')
    const runtime = readFileSync('src/renderer/src/theme/packRuntime.tsx', 'utf8')
    const main = readFileSync('src/renderer/src/assets/main.css', 'utf8')
    const optics = readFileSync('src/renderer/src/theme/signalOptics.css', 'utf8')
    expect(rainSource).toContain("from './rainSweep'")
    expect(rainSource).toContain('buildRainSweepField')
    expect(rainSource).not.toContain('HudRainCanvas')
    expect(runtime).toMatch(/recipe\.hoverMotion === 'rain'[^?]+\? mountLaunchHoverRain\(el\)/)
    expect(main).toContain('@keyframes btnFlow')
    expect(main).toContain('.start-btn::after')
    expect(optics).toContain('kl-start-left-breathe')
    expect(optics).toContain('.kl-start-rain')
    expect(optics).toMatch(/\.start-btn:has\(> \.kl-start-rain\)::after/)
    expect(optics).toMatch(/\.kl-start-rain\s*\{[^}]*pointer-events:\s*none/)
  })
})
