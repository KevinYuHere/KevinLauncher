import { afterEach, describe, expect, it } from 'vitest'
import { ambienceSurface } from '../src/renderer/src/theme/ambient'
import { snowControls } from '../src/renderer/src/theme/snowLedges'
import { BUILTIN_SNOW } from '../src/shared/sceneAtmosphere'

class FakeGradient {
  addColorStop(): void {}
}

class FakeContext {
  globalAlpha = 1
  fillStyle = ''
  strokeStyle = ''
  lineWidth = 1
  shadowColor = ''
  shadowBlur = 0
  shadowOffsetY = 0
  setTransform(): void {}
  clearRect(): void {}
  save(): void {}
  restore(): void {}
  beginPath(): void {}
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
  createLinearGradient(): FakeGradient {
    return new FakeGradient()
  }
}

class FakeCanvas {
  width = 0
  height = 0
  className = ''
  ariaHidden = ''
  hidden = false
  style: Record<string, string> = {}
  dataset: Record<string, string> = {}
  parent: FakeHost | null = null
  getContext(): FakeContext {
    return new FakeContext()
  }
  remove(): void {
    if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this)
  }
}

class ElementBase {}

class FakeElement extends ElementBase {
  tagName = 'BUTTON'
  id = ''
  className = 'start-btn'
  classList = ['start-btn']
  previousElementSibling: FakeElement | null = null
  rect = { left: 100, top: 200, width: 138, height: 54, right: 238, bottom: 254 }
  offsetWidth = 138
  offsetHeight = 54
  matches(selector: string): boolean {
    return selector === snowControls
  }
  closest(): null {
    return null
  }
  querySelector(): null {
    return null
  }
  contains(): boolean {
    return true
  }
  getAttribute(name: string): string | null {
    if (name === 'data-appearance-target') return 'page.home'
    if (name === 'aria-label') return '启动'
    return null
  }
  getBoundingClientRect(): DOMRect {
    return this.rect as DOMRect
  }
}

type Listener = { type: string; fn: EventListener; capture: boolean }

class FakeHost {
  children: FakeCanvas[] = []
  listeners: Listener[] = []
  constructor(private readonly element: FakeElement) {}
  append(node: FakeCanvas): void {
    node.parent = this
    this.children.push(node)
  }
  querySelectorAll(): FakeElement[] {
    return [this.element]
  }
  addEventListener(type: string, fn: EventListener, capture: boolean | object = false): void {
    this.listeners.push({ type, fn, capture: capture === true })
  }
  removeEventListener(type: string, fn: EventListener, capture: boolean | object = false): void {
    const flag = capture === true
    this.listeners = this.listeners.filter(
      (listener) => !(listener.type === type && listener.fn === fn && listener.capture === flag)
    )
  }
  dispatch(type: string, event: object): void {
    for (const listener of this.listeners)
      if (listener.type === type) listener.fn.call(this, event as Event)
  }
}

class FakeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

const originals = new Map<string, PropertyDescriptor | undefined>()
const set = (name: string, value: unknown) => {
  if (!originals.has(name)) originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
}

function mount(element: FakeElement) {
  const host = new FakeHost(element)
  const frames: FrameRequestCallback[] = []
  const win = {
    listeners: [] as Listener[],
    addEventListener(type: string, fn: EventListener, capture: boolean | object = false) {
      win.listeners.push({ type, fn, capture: capture === true })
    },
    removeEventListener(type: string, fn: EventListener, capture: boolean | object = false) {
      const flag = capture === true
      win.listeners = win.listeners.filter(
        (listener) => !(listener.type === type && listener.fn === fn && listener.capture === flag)
      )
    },
    dispatch(type: string, event: object) {
      for (const listener of win.listeners)
        if (listener.type === type) listener.fn.call(win, event as Event)
    }
  }
  const doc = {
    hidden: false,
    body: host,
    listeners: [] as Listener[],
    createElement: () => new FakeCanvas(),
    addEventListener(): void {},
    removeEventListener(): void {},
    elementFromPoint: () => element
  }
  set('Element', ElementBase)
  set('document', doc)
  set('window', win)
  set('innerWidth', 1280)
  set('innerHeight', 720)
  set('devicePixelRatio', 1)
  set('Image', class {})
  set('MutationObserver', FakeObserver)
  set('IntersectionObserver', FakeObserver)
  set('ResizeObserver', FakeObserver)
  set('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  set('cancelAnimationFrame', () => {})
  set('getComputedStyle', () => ({
    transform: 'none',
    borderTopLeftRadius: '999px',
    borderTopRightRadius: '999px',
    borderBottomRightRadius: '999px',
    borderBottomLeftRadius: '999px',
    clipPath: 'none',
    getPropertyValue: (name: string) => (name === 'rotate' ? 'none' : '')
  }))
  const stop = ambienceSurface(host as unknown as HTMLElement, BUILTIN_SNOW, undefined, true, 'sprite.svg')
  // The first frame is discover()'s deferred layout pass; the next would be the
  // animation tick, which these placement tests do not need.
  frames.shift()?.(performance.now())
  frames.length = 0
  return { host, frames, stop, win }
}

const capOf = (host: FakeHost): FakeCanvas =>
  host.children.find((child) => child.className === 'kl-snow-cap') as FakeCanvas

afterEach(() => {
  for (const [name, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else delete (globalThis as Record<string, unknown>)[name]
  }
  originals.clear()
})

describe('snow cap placement', () => {
  it('puts a pill cap between its real cap arcs and exactly on the top edge', () => {
    const element = new FakeElement()
    const { host, stop } = mount(element)
    const cap = capOf(host)
    expect(cap.width).toBe(84)
    expect(cap.style.left).toBe('127px')
    // Base = height - hang - 1 in drawCap; subtracting it from the cap top
    // lands the snow line exactly on rect.top (no 0.4px floating gap).
    expect(Number.parseFloat(cap.style.top)).toBeCloseTo(200 - (cap.height - 3.6 - 1), 5)
    expect(Number.parseFloat(cap.style.top) + cap.height - 3.6 - 1).toBeCloseTo(200, 5)
    expect(cap.hidden).toBe(false)
    stop()
  })

  it('follows the button through a hover translate/scale transition', () => {
    const element = new FakeElement()
    const { host, frames, stop } = mount(element)
    const cap = capOf(host)

    // 1.025 scale about the centre plus a 1px hover lift.
    element.rect = {
      left: 98.275,
      top: 198.325,
      width: 141.45,
      height: 55.35,
      right: 239.725,
      bottom: 253.675
    }
    host.dispatch('transitionrun', { type: 'transitionrun', propertyName: 'translate', target: element })
    expect(frames).toHaveLength(1)
    frames.shift()?.(performance.now())

    const scaleX = 141.45 / 138
    expect(Number.parseFloat(cap.style.left)).toBeCloseTo(98.275 + 27 * scaleX, 3)
    expect(Number.parseFloat(cap.style.top) + cap.height - 3.6 - 1).toBeCloseTo(198.325, 5)
    stop()
  })

  it('sits on a clipped top edge that is inset from the border box', () => {
    const element = new FakeElement()
    const { host, frames, stop } = mount(element)
    const cap = capOf(host)
    globalThis.getComputedStyle = (() => ({
      transform: 'none',
      borderTopLeftRadius: '0px',
      borderTopRightRadius: '0px',
      borderBottomRightRadius: '0px',
      borderBottomLeftRadius: '0px',
      clipPath: 'inset(10px 20px 0 20px)',
      getPropertyValue: () => 'none'
    })) as unknown as typeof getComputedStyle

    host.dispatch('transitionrun', { type: 'transitionrun', propertyName: 'width', target: element })
    frames.shift()?.(performance.now())
    expect(cap.style.left).toBe('120px')
    expect(cap.width).toBe(98)
    expect(Number.parseFloat(cap.style.top) + cap.height - 3.6 - 1).toBeCloseTo(210, 5)
    stop()
  })

  it('follows scrolling and only measures once per scheduled frame', () => {
    const element = new FakeElement()
    const { host, frames, win, stop } = mount(element)
    const cap = capOf(host)
    element.rect = { ...element.rect, top: 150 }
    win.dispatch('scroll', { type: 'scroll' })
    expect(frames).toHaveLength(1)
    frames.shift()?.(performance.now())
    expect(Number.parseFloat(cap.style.top) + cap.height - 3.6 - 1).toBeCloseTo(150, 5)
    stop()
  })

  it('hides the cap for an ellipse with no flat top', () => {
    const element = new FakeElement()
    const { host, frames, stop } = mount(element)
    const cap = capOf(host)
    // A 50% radius leaves no horizontal section.
    globalThis.getComputedStyle = (() => ({
      transform: 'none',
      borderTopLeftRadius: '50%',
      borderTopRightRadius: '50%',
      borderBottomRightRadius: '50%',
      borderBottomLeftRadius: '50%',
      clipPath: 'none',
      getPropertyValue: () => 'none'
    })) as unknown as typeof getComputedStyle
    element.rect = { left: 10, top: 10, width: 200, height: 100, right: 210, bottom: 110 }
    element.offsetWidth = 200
    element.offsetHeight = 100

    // A resize re-runs the geometry pass.
    host.dispatch('transitionrun', { type: 'transitionrun', propertyName: 'width', target: element })
    const step = frames.shift()
    step?.(performance.now())
    expect(cap.hidden).toBe(true)
    stop()
  })
})
