import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ThemeEffect } from '../src/shared/themePack'
import { ambienceSurface, pointerPressActive } from '../src/renderer/src/theme/ambient'
import { GLYPH_RAIN_LIMITS } from '../src/renderer/src/theme/glyphFeedback'

type Draw = { x: number; y: number; size: number; sy: number }
type Listener = { type: string; fn: EventListener; capture: boolean }

class FakeGradient {
  addColorStop(): void {}
}

class FakeContext {
  globalAlpha = 1
  font = ''
  textBaseline = ''
  textAlign = ''
  fillStyle = ''
  strokeStyle = ''
  lineWidth = 1
  shadowColor = ''
  shadowBlur = 0
  shadowOffsetY = 0
  draws: Draw[] = []
  setTransform(): void {}
  clearRect(): void {}
  save(): void {}
  restore(): void {}
  beginPath(): void {}
  rect(): void {}
  clip(): void {}
  closePath(): void {}
  moveTo(): void {}
  lineTo(): void {}
  quadraticCurveTo(): void {}
  bezierCurveTo(): void {}
  arc(): void {}
  ellipse(): void {}
  fill(): void {}
  stroke(): void {}
  fillRect(): void {}
  fillText(): void {}
  translate(): void {}
  rotate(): void {}
  createLinearGradient(): FakeGradient {
    return new FakeGradient()
  }
  createRadialGradient(): FakeGradient {
    return new FakeGradient()
  }
  drawImage(_image: unknown, ...args: number[]): void {
    if (args.length === 8) this.draws.push({ x: args[4], y: args[5], size: args[6], sy: args[1] })
  }
}

class FakeCanvas {
  width = 0
  height = 0
  className = ''
  ariaHidden = ''
  hidden = false
  dataset: Record<string, string> = {}
  style: { [key: string]: unknown; removeProperty: (name: string) => void } = {
    mixBlendMode: '',
    clipPath: '',
    removeProperty: (name: string) => {
      delete this.style[name]
    }
  }
  ctx = new FakeContext()
  parent: FakeHost | null = null
  getContext(): FakeContext {
    return this.ctx
  }
  remove(): void {
    if (this.parent) {
      this.parent.children = this.parent.children.filter((child) => child !== this)
      this.parent = null
    }
  }
}

type FakeTarget = object

const listenerCapture = (capture: boolean | object = false): boolean =>
  capture === true || (typeof capture === 'object' && 'capture' in capture && capture.capture === true)

class FakeHost {
  children: FakeCanvas[] = []
  listeners: Listener[] = []
  append(node: FakeCanvas): void {
    node.parent = this
    this.children.push(node)
  }
  querySelectorAll(): FakeCanvas[] {
    return []
  }
  contains(): boolean {
    return false
  }
  addEventListener(type: string, fn: EventListener, capture: boolean | object = false): void {
    this.listeners.push({ type, fn, capture: listenerCapture(capture) })
  }
  removeEventListener(type: string, fn: EventListener, capture: boolean | object = false): void {
    const flag = listenerCapture(capture)
    this.listeners = this.listeners.filter(
      (listener) => !(listener.type === type && listener.fn === fn && listener.capture === flag)
    )
  }
}

class FakeWindow {
  innerWidth = 1280
  innerHeight = 720
  devicePixelRatio = 1
  listeners: Listener[] = []
  addEventListener(type: string, fn: EventListener, capture: boolean | object = false): void {
    this.listeners.push({ type, fn, capture: listenerCapture(capture) })
  }
  removeEventListener(type: string, fn: EventListener, capture: boolean | object = false): void {
    const flag = listenerCapture(capture)
    this.listeners = this.listeners.filter(
      (listener) => !(listener.type === type && listener.fn === fn && listener.capture === flag)
    )
  }
  dispatch(type: string, event: object): void {
    for (const listener of this.listeners) if (listener.type === type) listener.fn.call(this, event as Event)
  }
}

class FakeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

const rainFx: ThemeEffect = {
  kind: 'glyphs',
  color: '#17468C',
  count: 1,
  trail: false,
  glyphPaint: 'rain',
  glyphLayout: 'rain',
  releaseLayout: 'rain',
  glyphStepMs: 50
}

let now = 1000
let frames = new Map<number, FrameRequestCallback>()
let frameId = 0
let attrs = new Set<string>()
let host: FakeHost
let win: FakeWindow
let doc: {
  hidden: boolean
  listeners: Listener[]
  documentElement: { hasAttribute: (name: string) => boolean }
  createElement: () => FakeCanvas
  addEventListener: (type: string, fn: EventListener, capture?: boolean | object) => void
  removeEventListener: (type: string, fn: EventListener, capture?: boolean | object) => void
  elementFromPoint: () => null
}
let motion: {
  matches: boolean
  listeners: EventListener[]
  addEventListener: (type: string, fn: EventListener) => void
  removeEventListener: (type: string, fn: EventListener) => void
  dispatch: () => void
}

function installDom() {
  host = new FakeHost()
  win = new FakeWindow()
  doc = {
    hidden: false,
    listeners: [],
    documentElement: { hasAttribute: (name: string) => attrs.has(name) },
    createElement: () => new FakeCanvas(),
    addEventListener(type: string, fn: EventListener, capture: boolean | object = false) {
      doc.listeners.push({ type, fn, capture: capture === true })
    },
    removeEventListener(type: string, fn: EventListener, capture: boolean | object = false) {
      const flag = capture === true
      doc.listeners = doc.listeners.filter(
        (listener) => !(listener.type === type && listener.fn === fn && listener.capture === flag)
      )
    },
    elementFromPoint: () => null
  }
  motion = {
    matches: false,
    listeners: [],
    addEventListener(type: string, fn: EventListener) {
      if (type === 'change') motion.listeners.push(fn)
    },
    removeEventListener(type: string, fn: EventListener) {
      if (type === 'change') motion.listeners = motion.listeners.filter((item) => item !== fn)
    },
    dispatch() {
      for (const fn of [...motion.listeners]) fn.call(motion, new Event('change'))
    }
  }
  vi.stubGlobal('document', doc)
  vi.stubGlobal('window', win)
  vi.stubGlobal('innerWidth', 1280)
  vi.stubGlobal('innerHeight', 720)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('matchMedia', (query: string) => {
    expect(query).toBe('(prefers-reduced-motion: reduce)')
    return motion
  })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = ++frameId
    frames.set(id, callback)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    frames.delete(id)
  })
  vi.stubGlobal('MutationObserver', FakeObserver)
  vi.stubGlobal('IntersectionObserver', FakeObserver)
  vi.stubGlobal('ResizeObserver', FakeObserver)
  vi.stubGlobal('Element', class {})
  vi.stubGlobal('Node', class {})
  vi.spyOn(performance, 'now').mockImplementation(() => now)
}

function runFrame(time: number) {
  now = time
  const pending = [...frames.values()]
  frames.clear()
  for (const callback of pending) callback(time)
}

function pointer(type: string, x: number, y: number, pointerId = 1, buttons = 1): object {
  return {
    type,
    isPrimary: true,
    button: 0,
    clientX: x,
    clientY: y,
    buttons,
    pointerId,
    target: new (globalThis.Element as unknown as new () => FakeTarget)()
  }
}

function mount(hold = false): { stop: () => void; canvas: FakeCanvas } {
  const stop = ambienceSurface(
    host as unknown as HTMLElement,
    undefined,
    undefined,
    true,
    undefined,
    undefined,
    (_target, kind) =>
      kind === 'click' || (hold && kind === 'hold') ? { effect: rainFx } : undefined
  )
  return { stop, canvas: host.children[0] }
}

beforeEach(() => {
  frames = new Map()
  frameId = 0
  attrs = new Set()
  now = 1000
  installDom()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('hack rain pointer lifecycle', () => {
  it('eases the burst in, wakes the idle rAF on the next move, and releases its own trail', () => {
    const { stop, canvas } = mount()
    now = 1000
    win.dispatch('pointerdown', pointer('pointerdown', 100, 110))
    // The pointer rain bloom gets its own additive layer; the glyph feedback
    // canvas itself stays source-over so character colours are unchanged.
    expect(host.children).toHaveLength(2)
    const bloom = host.children[1]
    expect(bloom.style.mixBlendMode).toBe('screen')
    expect(Number(bloom.style.zIndex)).toBeLessThan(Number(canvas.style.zIndex))
    expect(canvas.style.mixBlendMode).toBe('')
    runFrame(1000)
    // Frame 0 is not a lit block: the fixed first batch grows in.
    expect(canvas.ctx.draws).toHaveLength(0)
    expect(canvas.style.zIndex).toBe('10001')
    runFrame(1040)
    expect(canvas.ctx.draws.length).toBeGreaterThan(0)
    runFrame(1120)
    expect(canvas.ctx.draws.length).toBeGreaterThan(20)

    // Regular frames while held keep receiving naturally entered columns.
    for (let time = 1152; time <= 1600; time += 32) runFrame(time)
    expect(canvas.ctx.draws.length).toBeGreaterThan(0)

    // Stop the loop exactly like an idle frame does. The press state and its
    // anchor must survive.
    doc.hidden = true
    runFrame(1632)
    expect(frames.size).toBe(0)
    doc.hidden = false

    canvas.ctx.draws = []
    now = 1700
    win.dispatch('pointermove', pointer('pointermove', 200, 110))
    // The move only updates the region; it still restarts the idle rAF.
    expect(frames.size).toBeGreaterThan(0)
    runFrame(1720)
    expect(canvas.ctx.draws.length).toBeGreaterThan(0)

    // A move, a silent gap and another move in the same press.
    for (let time = 1752; time <= 1900; time += 32) runFrame(time)
    canvas.ctx.draws = []
    now = 1960
    win.dispatch('pointermove', pointer('pointermove', 300, 110))
    expect(frames.size).toBeGreaterThan(0)
    runFrame(1980)
    expect(canvas.ctx.draws.length).toBeGreaterThan(0)

    // Release stops sampling; the last trail is allowed to finish by itself.
    now = 2000
    win.dispatch('pointerup', pointer('pointerup', 300, 110, 1, 0))
    const afterRelease = canvas.ctx.draws.length
    runFrame(2010)
    expect(canvas.ctx.draws.length).toBeGreaterThanOrEqual(afterRelease)
    for (let time = 2042; time <= 4000; time += 32) runFrame(time)
    canvas.ctx.draws = []
    runFrame(4032)
    expect(canvas.ctx.draws).toHaveLength(0)
    // The temporary additive layer is removed once the gesture is quiet.
    expect(host.children).toHaveLength(1)

    stop()
    expect(host.children).toHaveLength(0)
    expect(win.listeners).toHaveLength(0)
    expect(doc.listeners).toHaveLength(0)
  })

  it('clears on window blur and on reduced motion, and skips visual pause', () => {
    const { stop, canvas } = mount()
    now = 1000
    win.dispatch('pointerdown', pointer('pointerdown', 100, 110))
    runFrame(1000)
    expect(canvas.ctx.draws).toHaveLength(0)
    runFrame(1080)
    expect(canvas.ctx.draws.length).toBeGreaterThan(0)
    win.dispatch('blur', {})
    canvas.ctx.draws = []
    runFrame(1100)
    expect(canvas.ctx.draws).toHaveLength(0)

    // A fresh press starts again; the OS reduced-motion change clears it.
    now = 1200
    win.dispatch('pointerdown', pointer('pointerdown', 100, 110))
    runFrame(1200)
    expect(canvas.ctx.draws).toHaveLength(0)
    runFrame(1280)
    expect(canvas.ctx.draws.length).toBeGreaterThan(0)
    motion.matches = true
    motion.dispatch()
    canvas.ctx.draws = []
    runFrame(1300)
    expect(canvas.ctx.draws).toHaveLength(0)

    motion.matches = false
    now = 1400
    win.dispatch('pointerdown', pointer('pointerdown', 100, 110))
    runFrame(1400)
    expect(canvas.ctx.draws).toHaveLength(0)
    runFrame(1480)
    expect(canvas.ctx.draws.length).toBeGreaterThan(0)
    attrs.add('data-visual-paused')
    canvas.ctx.draws = []
    runFrame(1500)
    expect(canvas.ctx.draws).toHaveLength(0)
    win.dispatch('pointermove', pointer('pointermove', 240, 110))
    runFrame(1520)
    expect(canvas.ctx.draws).toHaveLength(0)

    attrs.delete('data-visual-paused')
    stop()
    expect(host.children).toHaveLength(0)
  })

  it('refills a selected hold near the live pointer across seconds and goes quiet only after release', () => {
    const { stop, canvas } = mount(true)
    now = 1000
    win.dispatch('pointerdown', pointer('pointerdown', 100, 110))
    runFrame(1000)
    expect(canvas.ctx.draws).toHaveLength(0)
    runFrame(1100)
    expect(canvas.ctx.draws.length).toBeGreaterThan(0)

    let previous = new Set<number>()
    let laterHeads: { x: number; y: number }[] = []
    for (let time = 1120; time <= 3000; time += 32) {
      canvas.ctx.draws = []
      runFrame(time)
      const heads = canvas.ctx.draws.filter((draw) => draw.sy === 64)
      expect(heads.length, String(time)).toBeGreaterThan(0)
      // The stationary refill is bounded by the same live-column budget.
      expect(heads.length, String(time)).toBeLessThanOrEqual(GLYPH_RAIN_LIMITS.maxMotes)
      if (time === 2000) previous = new Set(heads.map((draw) => draw.x))
      if (time >= 2000) laterHeads = heads
    }
    expect(laterHeads.some((draw) => draw.y < 150)).toBe(true)
    expect(laterHeads.some((draw) => !previous.has(draw.x))).toBe(true)

    // Dragging while held moves the future landing region; the same beat
    // continues to refill near the new live pointer.
    now = 3040
    win.dispatch('pointermove', pointer('pointermove', 260, 130))
    let resumed: { x: number; y: number }[] = []
    for (let time = 3050; time <= 3400; time += 16) {
      canvas.ctx.draws = []
      runFrame(time)
      resumed = canvas.ctx.draws.filter((draw) => draw.sy === 64)
    }
    expect(resumed.some((draw) => draw.x > 230 && draw.y < 190)).toBe(true)

    // Release stops refilling; the remaining columns fall out by themselves.
    now = 3400
    win.dispatch('pointerup', pointer('pointerup', 260, 130, 1, 0))
    canvas.ctx.draws = []
    runFrame(3410)
    expect(canvas.ctx.draws.length).toBeGreaterThan(0)
    canvas.ctx.draws = []
    runFrame(6000)
    expect(canvas.ctx.draws).toHaveLength(0)

    stop()
    expect(host.children).toHaveLength(0)
  })

  it('removes the additive bloom on pointercancel and on visual pause', () => {
    const { stop } = mount()
    now = 1000
    win.dispatch('pointerdown', pointer('pointerdown', 100, 110))
    runFrame(1000)
    runFrame(1080)
    expect(host.children).toHaveLength(2)
    now = 1100
    win.dispatch('pointercancel', pointer('pointercancel', 100, 110, 1, 0))
    expect(host.children).toHaveLength(1)

    now = 1200
    win.dispatch('pointerdown', pointer('pointerdown', 100, 110))
    runFrame(1200)
    runFrame(1280)
    expect(host.children).toHaveLength(2)
    attrs.add('data-visual-paused')
    now = 1300
    win.dispatch('pointermove', pointer('pointermove', 200, 110))
    expect(host.children).toHaveLength(1)

    attrs.delete('data-visual-paused')
    stop()
    expect(host.children).toHaveLength(0)
  })

  it('treats click-only hack rain as a press and leaves ordinary click glyphs gated', () => {
    expect(pointerPressActive(rainFx, undefined)).toBe(true)
    expect(pointerPressActive({ ...rainFx, glyphPaint: 'filament' }, undefined)).toBe(false)
    expect(pointerPressActive(undefined, rainFx)).toBe(true)
  })
})
