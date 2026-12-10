import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { hudSweepEdgeFraction, hudSweepEdgePx } from '../src/renderer/src/components/hudSweep'
import {
  GAMES_BAR_RAIN_CLASS,
  GAMES_BAR_RAIN_Z_INDEX,
  GAMES_BAR_REVEAL_FEATHER_PX,
  GAMES_BAR_SWEEP_ATTR,
  GAMES_BAR_SWEEP_DURATION_MS,
  createGamesBarRainCanvas,
  gamesBarCanvasDpr,
  gamesBarMaskGradient,
  gamesBarRainLanes,
  gamesBarRainRecipe,
  gamesBarRainSpeed,
  gamesBarRevealEdge,
  gamesBarRevealFeather,
  startGamesBarSignal
} from '../src/renderer/src/theme/gamesBarSignal'
import type { ThemeAmbience } from '../src/shared/themePack'

const recipe = {
  kind: 'digital',
  signalField: 'filament',
  color: '#17468C',
  density: 30,
  accumulation: 'off',
  thickness: 0
} as ThemeAmbience

type Draw = { x: number; y: number; size: number }

function fakeContext() {
  const draws: Draw[] = []
  const ctx: Record<string, unknown> = {
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    font: '',
    textBaseline: '',
    textAlign: '',
    fillStyle: '',
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    clearRect: vi.fn(),
    setTransform: vi.fn(),
    fillRect: vi.fn(),
    fillText: vi.fn(),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    drawImage: vi.fn((_image: unknown, ...args: number[]) => {
      if (args.length === 8) draws.push({ x: args[4], y: args[5], size: args[6] })
    })
  }
  return { ctx, draws }
}

const metrics = {
  styleWrites: 0,
  layoutStyleWrites: 0,
  layoutReads: 0,
  queries: 0,
  backingResets: 0,
  canvasCreates: 0
}

function resetMetrics(): void {
  metrics.styleWrites = 0
  metrics.layoutStyleWrites = 0
  metrics.layoutReads = 0
  metrics.queries = 0
  metrics.backingResets = 0
  metrics.canvasCreates = 0
}

function countStyleWrite(name: string): void {
  metrics.styleWrites += 1
  if (name === 'width' || name === 'height') metrics.layoutStyleWrites += 1
}

function fakeStyle(): Record<string, unknown> {
  const style: Record<string, unknown> = {}
  Object.defineProperties(style, {
    setProperty: {
      value(name: string, value: string): void {
        countStyleWrite(name)
        style[name] = value
      }
    },
    removeProperty: {
      value(name: string): void {
        countStyleWrite(name)
        delete style[name]
      }
    }
  })
  return new Proxy(style, {
    set(target, name, value) {
      countStyleWrite(name as string)
      target[name as string] = value
      return true
    },
    deleteProperty(target, name) {
      countStyleWrite(name as string)
      delete target[name as string]
      return true
    }
  })
}

class FakeClassList {
  constructor(private values = new Set<string>()) {}
  add(name: string): void {
    this.values.add(name)
  }
  remove(name: string): void {
    this.values.delete(name)
  }
  contains(name: string): boolean {
    return this.values.has(name)
  }
}

class FakeNode {
  className = ''
  classList = new FakeClassList()
  dataset: Record<string, string> = {}
  attributes: Record<string, string> = {}
  style = fakeStyle()
  children: FakeNode[] = []
  parentElement: FakeNode | null = null
  scrollWidth = 0
  clientWidth = 0
  rect = { left: 0, top: 0, width: 0, height: 0 }
  inert = false
  ariaHidden = ''

  constructor(className = '', classes: string[] = []) {
    this.className = className
    this.classList = new FakeClassList(new Set(classes))
  }

  append(child: FakeNode): void {
    child.parentElement = this
    this.children.push(child)
  }

  remove(): void {
    if (!this.parentElement) return
    this.parentElement.children = this.parentElement.children.filter((child) => child !== this)
    this.parentElement = null
  }

  getBoundingClientRect(): typeof this.rect {
    metrics.layoutReads += 1
    return this.rect
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value
    if (name.startsWith('data-')) {
      const key = name
        .slice(5)
        .replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase())
      this.dataset[key] = value
    }
  }

  removeAttribute(name: string): void {
    delete this.attributes[name]
    if (name.startsWith('data-')) {
      const key = name
        .slice(5)
        .replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase())
      delete this.dataset[key]
    }
  }

  hasAttribute(name: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.attributes, name)
  }

  getAttribute(name: string): string | undefined {
    return this.attributes[name]
  }

  matches(selector: string): boolean {
    return selector
      .split(',')
      .map((part) => part.trim())
      .some((part) => {
        if (part === '.games-wrap') return this.className.split(' ').includes('games-wrap')
        if (part === '.games-wrap[data-kl-area="gamesBar"]') {
          return (
            this.className.split(' ').includes('games-wrap') &&
            this.dataset.klArea === 'gamesBar'
          )
        }
        if (part === '.games-collapser') return this.classList.contains('games-collapser')
        if (part === '.games') return this.className.split(' ').includes('games')
        if (part === '.games-toggle') return this.className.split(' ').includes('games-toggle')
        if (part === '.linked-row-wrap') return this.className.split(' ').includes('linked-row-wrap')
        return false
      })
  }

  querySelector(selector: string): FakeNode | null {
    metrics.queries += 1
    for (const child of this.children) {
      if (child.matches(selector)) return child
      const nested = child.querySelector(selector)
      if (nested) return nested
    }
    return null
  }
}

class FakeCanvas extends FakeNode {
  private pixelWidth = 0
  private pixelHeight = 0
  context = fakeContext()

  constructor() {
    super('', [])
  }

  get width(): number {
    return this.pixelWidth
  }

  set width(value: number) {
    if (this.dataset.klGamesRain === 'true') metrics.backingResets += 1
    this.pixelWidth = value
  }

  get height(): number {
    return this.pixelHeight
  }

  set height(value: number) {
    if (this.dataset.klGamesRain === 'true') metrics.backingResets += 1
    this.pixelHeight = value
  }

  getContext(): Record<string, unknown> {
    return this.context.ctx
  }
}

interface ObserverLike {
  callback: MutationCallback
  target?: unknown
  disconnected?: boolean
  callbackRecords(records: MutationRecord[]): void
}

function installDom() {
  resetMetrics()
  const body = new FakeNode('body')
  const documentElement = new FakeNode('html')
  const wrap = new FakeNode('games-wrap', ['games-wrap'])
  wrap.dataset.klArea = 'gamesBar'
  wrap.rect = { left: 100, top: 0, width: 620, height: 60 }
  const collapser = new FakeNode('games-collapser', ['games-collapser'])
  collapser.rect = { left: 100, top: 10, width: 586, height: 46 }
  const row = new FakeNode('games', ['games'])
  row.rect = { left: 100, top: 10, width: 586, height: 46 }
  row.scrollWidth = 586
  const linked = new FakeNode('linked-row-wrap', ['linked-row-wrap'])
  linked.rect = { left: 100, top: 56, width: 720, height: 90 }
  const toggle = new FakeNode('games-toggle', ['games-toggle'])
  toggle.rect = { left: 686, top: 10, width: 34, height: 46 }
  collapser.append(row)
  collapser.append(linked)
  wrap.append(collapser)
  wrap.append(toggle)
  body.append(wrap)

  const observers: ObserverLike[] = []
  class FakeMutationObserver implements ObserverLike {
    callback: MutationCallback
    target?: unknown
    disconnected = false
    constructor(callback: MutationCallback) {
      this.callback = callback
      observers.push(this)
    }
    observe(target: unknown): void {
      this.target = target
    }
    disconnect(): void {
      this.disconnected = true
    }
    takeRecords(): MutationRecord[] {
      return []
    }
    callbackRecords(records: MutationRecord[]): void {
      this.callback(records, this as unknown as MutationObserver)
    }
  }

  const resizeObservers: Array<{ callback: ResizeObserverCallback; disconnected: boolean }> = []
  class FakeResizeObserver {
    callback: ResizeObserverCallback
    disconnected = false
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback
      resizeObservers.push(this)
    }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {
      this.disconnected = true
    }
  }

  let now = 1000
  let nextFrame = 0
  const frames = new Map<number, FrameRequestCallback>()
  const visibility = new Set<EventListener>()
  const windowListeners = new Map<string, Set<EventListener>>()
  const mediaHandlers = new Set<EventListener>()
  const media = {
    matches: false,
    addEventListener: vi.fn((name: string, handler: EventListener) => {
      if (name === 'change') mediaHandlers.add(handler)
    }),
    removeEventListener: vi.fn((name: string, handler: EventListener) => {
      if (name === 'change') mediaHandlers.delete(handler)
    })
  }

  const doc = {
    get hidden() {
      return doc.documentElement.hasAttribute('data-document-hidden')
    },
    body,
    documentElement,
    createElement: (name: string) => {
      if (name !== 'canvas') return new FakeNode()
      metrics.canvasCreates += 1
      return new FakeCanvas()
    },
    querySelector: (selector: string): FakeNode | null => {
      metrics.queries += 1
      if (selector === '.games-wrap' || selector === '.games-wrap[data-kl-area="gamesBar"]') {
        return wrap
      }
      return null
    },
    addEventListener: vi.fn((name: string, handler: EventListener) => {
      if (name === 'visibilitychange') visibility.add(handler)
    }),
    removeEventListener: vi.fn((name: string, handler: EventListener) => {
      if (name === 'visibilitychange') visibility.delete(handler)
    })
  }

  const win = {
    innerWidth: 1280,
    addEventListener: (name: string, handler: EventListener) => {
      const set = windowListeners.get(name) ?? new Set<EventListener>()
      set.add(handler)
      windowListeners.set(name, set)
    },
    removeEventListener: (name: string, handler: EventListener) => {
      windowListeners.get(name)?.delete(handler)
    }
  }

  vi.stubGlobal('document', doc)
  vi.stubGlobal('window', win)
  vi.stubGlobal('Element', FakeNode)
  vi.stubGlobal('MutationObserver', FakeMutationObserver)
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  vi.stubGlobal('matchMedia', () => media)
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
    const pending = [...frames.entries()]
    frames.clear()
    for (const [, callback] of pending) callback(now)
  }

  const hide = (hidden: boolean): void => {
    if (hidden) documentElement.setAttribute('data-document-hidden', '')
    else documentElement.removeAttribute('data-document-hidden')
    for (const handler of visibility) handler(new Event('visibilitychange'))
  }

  const setReducedMotion = (reduced: boolean): void => {
    media.matches = reduced
    for (const handler of mediaHandlers) handler(new Event('change'))
  }

  const setVisualPaused = (paused: boolean): void => {
    if (paused) documentElement.setAttribute('data-visual-paused', '')
    else documentElement.removeAttribute('data-visual-paused')
    const pauseObserver = observers.find(
      (observer) => observer.target === documentElement
    )
    if (!pauseObserver) return
    pauseObserver.callbackRecords([
      {
        type: 'attributes',
        target: documentElement,
        attributeName: 'data-visual-paused'
      } as unknown as MutationRecord
    ])
  }

  const resize = (): void => {
    for (const handler of windowListeners.get('resize') ?? []) {
      handler(new Event('resize'))
    }
    for (const observer of resizeObservers) {
      observer.callback([], observer as unknown as ResizeObserver)
    }
  }

  const gestureObserver = (): ObserverLike => {
    const observer = observers.find((item) => item.target === body)
    if (!observer) throw new Error('gesture observer not mounted')
    return observer
  }

  const toggleCollapsed = (value: boolean): void => {
    if (value) {
      wrap.classList.add('collapsed')
      collapser.classList.add('collapsed')
    } else {
      wrap.classList.remove('collapsed')
      collapser.classList.remove('collapsed')
    }
    gestureObserver().callbackRecords([
      { type: 'attributes', target: wrap, attributeName: 'class' } as unknown as MutationRecord
    ])
  }

  return {
    body,
    documentElement,
    wrap,
    collapser,
    row,
    linked,
    toggle,
    doc,
    media,
    observers,
    resizeObservers,
    advance,
    hide,
    setVisualPaused,
    setReducedMotion,
    resize,
    toggleCollapsed,
    gestureObserver,
    metrics
  }
}

const zIndex = (css: string, selector: string): number => {
  let start = -1
  let found: number | undefined
  while ((start = css.indexOf(selector + ' {', start + 1)) >= 0) {
    const block = css.slice(start, css.indexOf('}', start))
    const match = /z-index:\s*(\d+)/.exec(block)
    if (match) found = Number(match[1])
  }
  if (found === undefined) throw new Error(`no z-index for ${selector}`)
  return found
}

const px = (value: unknown): number => Number.parseFloat(String(value))

const maskEdge = (style: Record<string, unknown>): number => {
  const match = /transparent ([\d.]+)px\)/.exec(String(style['mask-image']))
  return match ? Number(match[1]) : Number.NaN
}

const maskSolid = (style: Record<string, unknown>): number => {
  const match = /#000 ([\d.]+)px, transparent/.exec(String(style['mask-image']))
  return match ? Number(match[1]) : Number.NaN
}

const maskFeather = (style: Record<string, unknown>): number =>
  maskEdge(style) - maskSolid(style)

const toggleOffset = (style: Record<string, unknown>): number => {
  const match = /translate3d\((-?[\d.]+)px/.exec(String(style.transform))
  return match ? Number(match[1]) : 0
}

describe('game-bar rain overlay layer', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('mounts on the shared body overlay, not inside the clipped expanding bar', () => {
    const dom = installDom()
    const stop = startGamesBarSignal(dom.body as unknown as HTMLElement, recipe)
    const canvas = dom.body.children.find((node) => node.className === GAMES_BAR_RAIN_CLASS)
    expect(canvas).toBeTruthy()
    expect(canvas!.parentElement).toBe(dom.body)
    expect(canvas!.parentElement).not.toBe(dom.wrap)
    expect(canvas!.style).toMatchObject({
      position: 'fixed',
      pointerEvents: 'none',
      zIndex: String(GAMES_BAR_RAIN_Z_INDEX),
      display: 'none'
    })
    expect(canvas!.dataset).toMatchObject({
      klOverlay: 'gamesBarRain',
      klGamesRain: 'true'
    })
    stop()
    expect(dom.body.children).not.toContain(canvas)
  })

  it('stays above the topbar and below dialogs, menus and toasts', () => {
    installDom()
    const main = readFileSync('src/renderer/src/assets/main.css', 'utf8')
    const theme = readFileSync('src/renderer/src/theme/themePacks.css', 'utf8')
    const topbar = zIndex(main, '.topbar')
    const modal = zIndex(main, '.modal-mask')
    const select = zIndex(main, '.select-menu')
    const toast = zIndex(main, '.toast-stack')
    const popup = zIndex(main, '.glass-pop')
    const critical = zIndex(main, '.critical-blocker')
    const feedback = zIndex(theme, '.kl-weather-feedback')
    const snowCap = zIndex(theme, '.kl-snow-cap')
    const transition = zIndex(theme, '.kl-transition')

    expect(GAMES_BAR_RAIN_Z_INDEX).toBeGreaterThan(topbar)
    expect(GAMES_BAR_RAIN_Z_INDEX).toBeGreaterThan(feedback)
    expect(GAMES_BAR_RAIN_Z_INDEX).toBeGreaterThan(snowCap)
    // The launch cover is a full-window transition and may pass over the bar.
    expect(GAMES_BAR_RAIN_Z_INDEX).toBeLessThan(transition)
    expect(GAMES_BAR_RAIN_Z_INDEX).toBeLessThan(modal)
    expect(GAMES_BAR_RAIN_Z_INDEX).toBeLessThan(select)
    expect(GAMES_BAR_RAIN_Z_INDEX).toBeLessThan(toast)
    expect(GAMES_BAR_RAIN_Z_INDEX).toBeLessThan(popup)
    expect(GAMES_BAR_RAIN_Z_INDEX).toBeLessThan(critical)

    // The bar itself clips its children; this is why the overlay must not live
    // under `.games-collapser > .games`.
    expect(main).toMatch(/\.games-collapser > \.games \{[^}]*overflow:\s*clip/)
    expect(main).toMatch(/body \{[^}]*overflow:\s*hidden/)
  })

  it('keeps the rain transparent to the pointer', () => {
    installDom()
    const canvas = createGamesBarRainCanvas()
    expect(canvas.className).toBe(GAMES_BAR_RAIN_CLASS)
    expect(canvas.style.pointerEvents).toBe('none')
    expect(canvas.ariaHidden).toBe('true')
    expect(canvas.dataset.klOverlay).toBe('gamesBarRain')
  })

  it('raises the bar density without shrinking the shared foreground glyph', () => {
    expect(gamesBarRainLanes(60)).toBeGreaterThan(Math.floor(60 / 16))
    expect(gamesBarRainLanes(46)).toBeGreaterThanOrEqual(10)
    expect(gamesBarRainLanes(200)).toBeLessThanOrEqual(16)
    expect(gamesBarRainLanes(Number.NaN)).toBe(8)
    const bar = gamesBarRainRecipe(recipe, 60)
    expect(bar.columns).toBe(gamesBarRainLanes(60))
    expect(bar.streamsPerColumn).toBe(4)
    expect(bar.scatter).toBeGreaterThanOrEqual(0.9)
    // Speed is no longer a fixed multiplier in the bar recipe; the shared pace
    // table derives it from the real horizontal span.
    expect('speedMultiplier' in bar).toBe(false)
  })

  it('observes the gesture even when the themed area attribute is absent', () => {
    const dom = installDom()
    delete dom.wrap.dataset.klArea
    const stop = startGamesBarSignal(dom.body as unknown as HTMLElement, recipe)
    const canvas = dom.body.children.find((node) => node.className === GAMES_BAR_RAIN_CLASS)!

    dom.toggleCollapsed(true)
    dom.advance(80)
    expect(canvas.style.display).toBe('block')
    expect(canvas.dataset.klSignalDirection).toBe('left')
    stop()
  })

  it('retains the real content width and follows the HUD reveal edge on collapse', () => {
    const dom = installDom()
    const stop = startGamesBarSignal(dom.body as unknown as HTMLElement, recipe)
    const canvas = dom.body.children.find((node) => node.className === GAMES_BAR_RAIN_CLASS)!

    dom.toggleCollapsed(true)
    expect(dom.wrap.getAttribute(GAMES_BAR_SWEEP_ATTR)).toBe('collapse')
    expect(px(dom.collapser.style.width)).toBe(586)
    expect(dom.collapser.style['--kl-games-sweep-retained']).toBe('586px')
    // Collapse starts fully revealed: the HUD's exit band enters from the right.
    expect(maskEdge(dom.row.style)).toBe(586)
    expect(toggleOffset(dom.toggle.style)).toBe(0)

    dom.advance(200)
    const progress = 200 / GAMES_BAR_SWEEP_DURATION_MS
    const expected = hudSweepEdgePx('exit', progress, 586)
    expect(expected).toBeGreaterThan(0)
    expect(expected).toBeLessThan(586)
    // Layout never follows the frontier: the row stays at its retained width,
    // while the real masked edge and the menu button follow the shared HUD edge.
    expect(px(dom.collapser.style.width)).toBe(586)
    expect(dom.collapser.style['--kl-games-sweep-retained']).toBe('586px')
    expect(maskEdge(dom.row.style)).toBeCloseTo(expected, 1)
    expect(maskFeather(dom.row.style)).toBeCloseTo(gamesBarRevealFeather(expected, 586), 1)
    expect(dom.row.style['mask-image']).toBe(gamesBarMaskGradient(expected, 586))
    expect(toggleOffset(dom.toggle.style)).toBeCloseTo(expected - 586, 1)
    expect(canvas.style.display).toBe('block')
    expect(canvas.style.width).toBe('586px')
    expect(canvas.style.left).toBe('100px')
    expect(canvas.style.top).toBe('10px')
    expect(canvas.dataset.klSignalDirection).toBe('left')
    expect(canvas.dataset.klGamesRainPhase).toBe('collapse')
    expect(Number(canvas.dataset.klGamesRainSpan)).toBe(586)
    expect(Number(canvas.dataset.klGamesRainSpeed)).toBeCloseTo(gamesBarRainSpeed(586), 2)

    // The linked strip is a second real surface; it receives the same edge
    // fraction for its own width instead of popping in at the chip row's end.
    const linkedEdge = hudSweepEdgePx('exit', progress, 720)
    expect(maskEdge(dom.linked.style)).toBeCloseTo(linkedEdge, 1)
    expect(maskFeather(dom.linked.style)).toBeCloseTo(
      gamesBarRevealFeather(linkedEdge, 720),
      1
    )
    expect(dom.linked.style['mask-image']).toBe(gamesBarMaskGradient(linkedEdge, 720))

    // The mask/reveal rules are the real content boundary, not the old opacity
    // fade: the collapser keeps opacity 1 while the sweep is mounted, the row
    // keeps its measured width, and each real surface is masked. The gradient
    // itself is inline (paint-only) rather than an inherited custom property.
    const main = readFileSync('src/renderer/src/assets/main.css', 'utf8')
    expect(main).toMatch(
      /\.games-wrap\[data-kl-games-sweep\] \.games-collapser \{[^}]*opacity:\s*1/s
    )
    expect(main).toMatch(
      /\.games-wrap\[data-kl-games-sweep\] \.games-collapser > \.games \{[^}]*width:\s*var\(--kl-games-sweep-retained/s
    )
    expect(main).toContain('.games-collapser > .linked-row-wrap')
    expect(main).toMatch(/mask-size:\s*100% 100%/)
    expect(main).not.toContain('--kl-games-sweep-edge')
    expect(GAMES_BAR_REVEAL_FEATHER_PX).toBe(20)
    // The native overflow/scroll and drag behaviours remain the settled rules;
    // the sweep only adds a temporary mask and never owns the list structure.
    expect(main).toMatch(
      /\.games-collapser:not\(\.collapsed\) > \.games\[data-overflow\] \{[^}]*overflow-x:\s*auto/s
    )
    expect(main).toMatch(
      /\.games-collapser > \.games:has\(\.sortable-dragging\) \{[^}]*overflow:\s*visible/s
    )

    stop()
  })

  it('reveals retained content with the same edge on expand and restores layout', () => {
    const dom = installDom()
    const stop = startGamesBarSignal(dom.body as unknown as HTMLElement, recipe)
    const canvas = dom.body.children.find(
      (node) => node.className === GAMES_BAR_RAIN_CLASS
    ) as FakeCanvas

    // Complete a collapse first, then expand from the real measured width.
    dom.toggleCollapsed(true)
    dom.advance(GAMES_BAR_SWEEP_DURATION_MS + 20)
    expect(dom.wrap.hasAttribute(GAMES_BAR_SWEEP_ATTR)).toBe(false)
    expect(dom.collapser.style.width).toBeUndefined()
    expect(canvas.style.display).toBe('none')

    dom.toggleCollapsed(false)
    expect(dom.wrap.getAttribute(GAMES_BAR_SWEEP_ATTR)).toBe('expand')
    // Expand also retains the stable open layout for the whole gesture; only
    // the mask and the menu-button transform reveal the content.
    expect(px(dom.collapser.style.width)).toBe(586)
    expect(maskEdge(dom.row.style)).toBe(0)
    expect(toggleOffset(dom.toggle.style)).toBe(-586)

    dom.advance(160)
    const expected = hudSweepEdgePx('enter', 160 / GAMES_BAR_SWEEP_DURATION_MS, 586)
    expect(gamesBarRevealEdge(true, 160 / GAMES_BAR_SWEEP_DURATION_MS, 586)).toBe(expected)
    expect(px(dom.collapser.style.width)).toBe(586)
    expect(maskEdge(dom.row.style)).toBeCloseTo(expected, 1)
    expect(maskFeather(dom.row.style)).toBeCloseTo(gamesBarRevealFeather(expected, 586), 1)
    expect(toggleOffset(dom.toggle.style)).toBeCloseTo(expected - 586, 1)
    expect(canvas.dataset.klSignalDirection).toBe('right')
    expect(canvas.dataset.klGamesRainPhase).toBe('expand')
    expect(canvas.width).toBe(586)
    expect(canvas.height).toBe(46)

    dom.advance(GAMES_BAR_SWEEP_DURATION_MS + 20)
    expect(dom.wrap.hasAttribute(GAMES_BAR_SWEEP_ATTR)).toBe(false)
    expect(dom.collapser.style.width).toBeUndefined()
    expect(dom.row.style['mask-image']).toBeUndefined()
    expect(dom.toggle.style.transform).toBeUndefined()
    expect(canvas.style.display).toBe('none')
    stop()
  })

  it('can expand a bar that was already pinned closed when the theme mounted', () => {
    const dom = installDom()
    dom.wrap.classList.add('collapsed')
    dom.collapser.classList.add('collapsed')
    dom.row.rect = { left: 100, top: 10, width: 0, height: 46 }
    dom.row.scrollWidth = 0
    const stop = startGamesBarSignal(dom.body as unknown as HTMLElement, recipe)

    dom.toggleCollapsed(false)
    expect(dom.wrap.getAttribute(GAMES_BAR_SWEEP_ATTR)).toBe('expand')
    dom.advance(160)
    const canvas = dom.body.children.find((node) => node.className === GAMES_BAR_RAIN_CLASS)!
    expect(canvas.style.width).toBe('586px')
    expect(Number(canvas.dataset.klGamesRainSpan)).toBe(586)
    expect(px(dom.collapser.style.width)).toBe(586)
    expect(maskEdge(dom.row.style)).toBeGreaterThan(0)
    stop()
  })

  it('re-measures the real span on resize without resetting the gesture', () => {
    const dom = installDom()
    const stop = startGamesBarSignal(dom.body as unknown as HTMLElement, recipe)
    const canvas = dom.body.children.find((node) => node.className === GAMES_BAR_RAIN_CLASS)!

    dom.toggleCollapsed(true)
    dom.advance(200)
    expect(canvas.style.width).toBe('586px')

    dom.wrap.rect = { left: 100, top: 0, width: 520, height: 60 }
    dom.row.rect = { left: 100, top: 10, width: 486, height: 46 }
    dom.row.scrollWidth = 600
    dom.resize()
    dom.advance(16)
    expect(canvas.style.width).toBe('486px')
    expect(Number(canvas.dataset.klGamesRainSpan)).toBe(486)
    expect(px(dom.collapser.style.width)).toBe(486)
    expect(maskEdge(dom.row.style)).toBeLessThan(486)
    expect(dom.wrap.getAttribute(GAMES_BAR_SWEEP_ATTR)).toBe('collapse')
    stop()
  })

  it('reverses an interrupted sweep without jumping the visible edge', () => {
    const dom = installDom()
    const stop = startGamesBarSignal(dom.body as unknown as HTMLElement, recipe)

    dom.toggleCollapsed(true)
    dom.advance(200)
    const before = maskEdge(dom.row.style)
    expect(before).toBeGreaterThan(0)
    const beforeOffset = toggleOffset(dom.toggle.style)

    resetMetrics()
    dom.toggleCollapsed(false)
    // A reversed gesture is a new direction on the existing run: only the
    // observer's one class lookup, no layout read, width write or atlas reset.
    expect(metrics.layoutReads).toBe(0)
    expect(metrics.queries).toBeLessThanOrEqual(1)
    expect(metrics.layoutStyleWrites).toBe(0)
    expect(metrics.backingResets).toBe(0)
    // Both direction atlases were rasterized at the gesture boundary.
    expect(metrics.canvasCreates).toBe(0)
    // Forward progress of the interrupted close was 0.625; the shared exit
    // fraction must map to the same pixel edge in the opposite direction.
    expect(maskEdge(dom.row.style)).toBeCloseTo(before, 1)
    expect(toggleOffset(dom.toggle.style)).toBeCloseTo(beforeOffset, 1)
    const edgeFraction = hudSweepEdgeFraction('exit', 200 / GAMES_BAR_SWEEP_DURATION_MS)
    expect(maskEdge(dom.row.style)).toBeCloseTo(edgeFraction * 586, 1)
    expect(px(dom.collapser.style.width)).toBe(586)

    dom.advance(40)
    expect(maskEdge(dom.row.style)).toBeGreaterThanOrEqual(before)
    expect(dom.wrap.getAttribute(GAMES_BAR_SWEEP_ATTR)).toBe('expand')
    const canvas = dom.body.children.find((node) => node.className === GAMES_BAR_RAIN_CLASS)!
    expect(canvas.dataset.klSignalDirection).toBe('right')
    stop()
  })

  it('finishes immediately when the page is hidden so the bar stays usable', () => {
    const dom = installDom()
    const stop = startGamesBarSignal(dom.body as unknown as HTMLElement, recipe)
    dom.toggleCollapsed(true)
    dom.advance(200)
    expect(dom.wrap.hasAttribute(GAMES_BAR_SWEEP_ATTR)).toBe(true)

    dom.hide(true)
    expect(dom.wrap.hasAttribute(GAMES_BAR_SWEEP_ATTR)).toBe(false)
    expect(dom.collapser.style.width).toBeUndefined()
    expect(dom.row.style['mask-image']).toBeUndefined()
    expect(dom.toggle.style.transform).toBeUndefined()

    // The real CSS collapsed state remains, so the toggle still expands.
    dom.hide(false)
    dom.toggleCollapsed(false)
    dom.advance(160)
    expect(dom.wrap.getAttribute(GAMES_BAR_SWEEP_ATTR)).toBe('expand')
    expect(dom.body.children.some((node) => node.className === GAMES_BAR_RAIN_CLASS)).toBe(true)
    stop()
  })

  it('finishes immediately when visual work is paused', () => {
    const dom = installDom()
    const stop = startGamesBarSignal(dom.body as unknown as HTMLElement, recipe)
    dom.toggleCollapsed(true)
    dom.advance(160)
    expect(dom.wrap.hasAttribute(GAMES_BAR_SWEEP_ATTR)).toBe(true)

    dom.setVisualPaused(true)
    expect(dom.wrap.hasAttribute(GAMES_BAR_SWEEP_ATTR)).toBe(false)
    expect(dom.collapser.style.width).toBeUndefined()
    stop()
  })

  it('restores layout when reduced motion turns on mid-gesture', () => {
    const dom = installDom()
    const stop = startGamesBarSignal(dom.body as unknown as HTMLElement, recipe)
    dom.toggleCollapsed(true)
    dom.advance(160)
    expect(dom.wrap.hasAttribute(GAMES_BAR_SWEEP_ATTR)).toBe(true)

    dom.setReducedMotion(true)
    expect(dom.wrap.hasAttribute(GAMES_BAR_SWEEP_ATTR)).toBe(false)
    expect(dom.collapser.style.width).toBeUndefined()
    expect(dom.row.style['mask-image']).toBeUndefined()
    expect(dom.toggle.style.transform).toBeUndefined()
    const canvas = dom.body.children.find((node) => node.className === GAMES_BAR_RAIN_CLASS)!
    expect(canvas.style.display).toBe('none')
    stop()
  })

  it('never drives the mask under reduced motion', () => {
    const dom = installDom()
    dom.media.matches = true
    const stop = startGamesBarSignal(dom.body as unknown as HTMLElement, recipe)
    dom.toggleCollapsed(true)
    dom.advance(200)
    expect(dom.wrap.hasAttribute(GAMES_BAR_SWEEP_ATTR)).toBe(false)
    expect(dom.collapser.style.width).toBeUndefined()
    expect(dom.row.style['mask-image']).toBeUndefined()
    expect(dom.linked.style['mask-image']).toBeUndefined()
    const canvas = dom.body.children.find((node) => node.className === GAMES_BAR_RAIN_CLASS)!
    expect(canvas.style.display).toBe('none')
    // The inline mask only exists while the sweep attribute is mounted; reduced
    // motion never starts that state, so the fallback is the native state switch
    // with its transition disabled.
    const main = readFileSync('src/renderer/src/assets/main.css', 'utf8')
    expect(main).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.games-collapser \{\s*transition: none;?\s*\}/
    )
    stop()
  })

  it('caps the backing store by size and exports the mask law', () => {
    expect(gamesBarCanvasDpr(586, 46, 1)).toBe(1)
    expect(gamesBarCanvasDpr(586, 46, 1.25)).toBe(1.25)
    expect(gamesBarCanvasDpr(586, 46, 2)).toBe(1.5)
    const veryWide = gamesBarCanvasDpr(12000, 200, 2)
    expect(veryWide).toBeGreaterThanOrEqual(0.75)
    expect(veryWide).toBeLessThan(1.5)
    expect(gamesBarMaskGradient(0, 600)).toBe(
      'linear-gradient(90deg, transparent 0px, transparent 0px)'
    )
    expect(gamesBarMaskGradient(300, 600)).toContain('#000 290.00px')
    expect(gamesBarMaskGradient(300, 600)).toContain('transparent 300.00px')
    expect(gamesBarMaskGradient(600, 600)).toContain('transparent 600.00px')
  })

  it('bounds per-frame layout work and never resets the canvas backing store', () => {
    const dom = installDom()
    const stop = startGamesBarSignal(dom.body as unknown as HTMLElement, recipe)
    const canvas = dom.body.children.find(
      (node) => node.className === GAMES_BAR_RAIN_CLASS
    ) as FakeCanvas

    // Get past the gesture-boundary setup (reads/writes are allowed there) and
    // sample five deterministic steady frames in the middle of the collapse.
    resetMetrics()
    dom.toggleCollapsed(true)
    // The whole gesture boundary pays one batched measurement, one retained
    // width write, one real canvas resize and the two direction atlases. From
    // here on no layout/backing-store work is allowed.
    expect(metrics.layoutReads).toBe(4)
    expect(metrics.layoutStyleWrites).toBeLessThanOrEqual(4)
    expect(metrics.queries).toBeLessThanOrEqual(12)
    expect(metrics.backingResets).toBe(2)
    expect(metrics.canvasCreates).toBe(4)
    dom.advance(160)
    const retained = dom.collapser.style.width
    const pixelWidth = canvas.width
    const pixelHeight = canvas.height
    resetMetrics()
    for (let index = 0; index < 5; index++) dom.advance(16)

    // beta.10 measured, in this same fake DOM, six style writes per steady
    // frame including one layout width write and six querySelector calls, plus
    // width/height checks but no backing-store reset. The new steady frame does
    // no layout read, no DOM query, no width/height write and no reset.
    expect(metrics.layoutReads).toBe(0)
    expect(metrics.queries).toBe(0)
    expect(metrics.layoutStyleWrites).toBe(0)
    expect(metrics.backingResets).toBe(0)
    expect(metrics.canvasCreates).toBe(0)
    expect(metrics.styleWrites).toBeGreaterThan(0)
    expect(metrics.styleWrites).toBeLessThanOrEqual(15)
    expect(dom.collapser.style.width).toBe(retained)
    expect(canvas.width).toBe(pixelWidth)
    expect(canvas.height).toBe(pixelHeight)
    expect(maskEdge(dom.row.style)).toBeLessThan(586)
    expect(toggleOffset(dom.toggle.style)).toBeCloseTo(maskEdge(dom.row.style) - 586, 1)
    stop()
  })

  it('clears every temporary reveal property on dispose', () => {
    const dom = installDom()
    const stop = startGamesBarSignal(dom.body as unknown as HTMLElement, recipe)
    dom.toggleCollapsed(true)
    dom.advance(200)
    expect(dom.wrap.hasAttribute(GAMES_BAR_SWEEP_ATTR)).toBe(true)
    stop()
    expect(dom.wrap.hasAttribute(GAMES_BAR_SWEEP_ATTR)).toBe(false)
    expect(dom.collapser.style.width).toBeUndefined()
    expect(dom.row.style['mask-image']).toBeUndefined()
    expect(dom.linked.style['mask-image']).toBeUndefined()
    expect(dom.toggle.style.transform).toBeUndefined()
    expect(dom.collapser.style['--kl-games-sweep-retained']).toBeUndefined()
    expect(dom.body.children.some((node) => node.className === GAMES_BAR_RAIN_CLASS)).toBe(false)
    expect(dom.gestureObserver().disconnected).toBe(true)
  })
})
