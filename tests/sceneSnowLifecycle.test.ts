import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ambienceSurface } from '../src/renderer/src/theme/ambient'
import { mountSceneAtmosphere } from '../src/renderer/src/theme/sceneAtmosphereMount'
import { BUILTIN_SNOW, resolveSceneAtmosphere, type SceneAtmosphereOption } from '../src/shared/sceneAtmosphere'
import { visualBudget } from '../src/renderer/src/theme/shaderSurface'
import { compileTheme } from '../src/main/services/themePackage'

type Listener = { type: string; fn: EventListener; capture: boolean }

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
  font = ''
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
  drawImage(): void {}
  translate(): void {}
  rotate(): void {}
  fillText(): void {}
  createLinearGradient(): FakeGradient {
    return new FakeGradient()
  }
  createRadialGradient(): FakeGradient {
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
    if (this.parent) {
      this.parent.children = this.parent.children.filter((child) => child !== this)
      this.parent = null
    }
  }
}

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
    this.listeners.push({ type, fn, capture: capture === true || (typeof capture === 'object' && 'capture' in capture && capture.capture === true) })
  }
  removeEventListener(type: string, fn: EventListener, capture: boolean | object = false): void {
    const flag = capture === true || (typeof capture === 'object' && 'capture' in capture && capture.capture === true)
    this.listeners = this.listeners.filter(
      (listener) => !(listener.type === type && listener.fn === fn && listener.capture === flag)
    )
  }
}

class FakeImage {
  src = ''
  complete = false
  naturalWidth = 0
}

class FakeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

const set = (name: string, value: unknown) => {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
}

const listenerFlag = (capture: boolean | object = false): boolean =>
  capture === true || (typeof capture === 'object' && 'capture' in capture && capture.capture === true)

const originals = new Map<string, PropertyDescriptor | undefined>()

function installDom(host: FakeHost) {
  const doc = {
    hidden: false,
    body: host,
    documentElement: { dataset: {} as Record<string, string> },
    listeners: [] as Listener[],
    createElement: () => new FakeCanvas(),
    addEventListener(type: string, fn: EventListener, capture: boolean | object = false) {
      doc.listeners.push({ type, fn, capture: listenerFlag(capture) })
    },
    removeEventListener(type: string, fn: EventListener, capture: boolean | object = false) {
      const flag = listenerFlag(capture)
      doc.listeners = doc.listeners.filter(
        (listener) => !(listener.type === type && listener.fn === fn && listener.capture === flag)
      )
    },
    elementFromPoint: () => null
  }
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    listeners: [] as Listener[],
    addEventListener(type: string, fn: EventListener, capture: boolean | object = false) {
      win.listeners.push({ type, fn, capture: listenerFlag(capture) })
    },
    removeEventListener(type: string, fn: EventListener, capture: boolean | object = false) {
      const flag = listenerFlag(capture)
      win.listeners = win.listeners.filter(
        (listener) => !(listener.type === type && listener.fn === fn && listener.capture === flag)
      )
    }
  }
  let frame = 0
  const raf = (): number => ++frame
  const cancel = (): void => {}
  const names = [
    'document',
    'window',
    'innerWidth',
    'innerHeight',
    'devicePixelRatio',
    'Image',
    'MutationObserver',
    'IntersectionObserver',
    'ResizeObserver',
    'requestAnimationFrame',
    'cancelAnimationFrame'
  ]
  for (const name of names) if (!originals.has(name)) originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
  set('document', doc)
  set('window', win)
  set('innerWidth', 1280)
  set('innerHeight', 720)
  set('devicePixelRatio', 1)
  set('Image', FakeImage)
  set('MutationObserver', FakeObserver)
  set('IntersectionObserver', FakeObserver)
  set('ResizeObserver', FakeObserver)
  set('requestAnimationFrame', raf)
  set('cancelAnimationFrame', cancel)
  return { doc, win }
}

afterEach(() => {
  for (const [name, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else delete (globalThis as Record<string, unknown>)[name]
  }
  originals.clear()
  visualBudget.particles = 0
})

const asHost = (host: FakeHost): HTMLElement => host as unknown as HTMLElement

describe('scene snow lifecycle', () => {
  beforeEach(() => {
    visualBudget.particles = 0
  })

  it('mounts exactly one snow layer and destroys every resource on stop', () => {
    const host = new FakeHost()
    const { doc, win } = installDom(host)
    const stop = ambienceSurface(host as unknown as HTMLElement, BUILTIN_SNOW, undefined, true, 'sprite.svg')
    expect(host.children).toHaveLength(2)
    expect(host.listeners.length).toBeGreaterThan(0)
    expect(win.listeners.length).toBeGreaterThan(0)
    expect(doc.listeners.length).toBe(1)

    stop()

    expect(host.children).toHaveLength(0)
    expect(host.listeners).toHaveLength(0)
    expect(win.listeners).toHaveLength(0)
    expect(doc.listeners).toHaveLength(0)
    expect(visualBudget.particles).toBe(0)
  })

  it('switches from snow to code rain without leaving the snow canvas or listeners behind', () => {
    const host = new FakeHost()
    const { doc, win } = installDom(host)
    const stopSnow = ambienceSurface(asHost(host), BUILTIN_SNOW, undefined, true, 'sprite.svg')
    stopSnow()
    expect(host.children).toHaveLength(0)

    const stopRain = ambienceSurface(
      asHost(host),
      { ...BUILTIN_SNOW, kind: 'digital', attachment: undefined, density: 30 },
      undefined,
      true
    )
    expect(host.children).toHaveLength(2)
    stopRain()
    expect(host.children).toHaveLength(0)
    expect(win.listeners).toHaveLength(0)
    expect(doc.listeners).toHaveLength(0)
  })

  it('never mounts the scene layer for the none selection', () => {
    expect(resolveSceneAtmosphere(null, 'none').recipe).toBeUndefined()
    expect(resolveSceneAtmosphere(null, 'snow').recipe).toBe(BUILTIN_SNOW)
  })

  it('keeps the original beta.5 snow thickness and dynamic accumulation', () => {
    expect(BUILTIN_SNOW).toMatchObject({
      kind: 'snow',
      attachment: 'snow',
      accumulation: 'dynamic',
      thickness: 8,
      seconds: 45
    })
  })

  it('mounts Signal Deck rain in each app colour and keeps the package fallback elsewhere', () => {
    const host = new FakeHost()
    const { doc } = installDom(host)
    const signal: SceneAtmosphereOption = {
      id: 'creators.signal-deck',
      label: '码雨',
      pack: compileTheme(new Map([['manifest.json', Buffer.from(JSON.stringify({
        id: 'creators.signal-deck', name: '码雨', author: '测试', license: 'MIT',
        schemaVersion: 2, version: '2.1.0', minLauncherVersion: '3.1.4-beta.2',
        capabilities: [], accentSource: 'app'
      }))]]), '3.1.4-beta.2'),
      recipe: {
        ...BUILTIN_SNOW,
        kind: 'digital',
        attachment: undefined,
        density: 30,
        accumulation: 'off',
        thickness: 0,
        color: '#17468C',
        signalField: 'filament'
      }
    }

    const stopFirst = mountSceneAtmosphere(signal, '#E7395C')
    expect(doc.documentElement.dataset.sceneAtmosphere).toBe('creators.signal-deck')
    expect(doc.documentElement.dataset.sceneAtmosphereColor).toBe('#E7395C')
    expect(host.children).toHaveLength(2)

    // Switching app colour replaces exactly one layer and never leaves the old
    // rain behind. The launcher-global selection itself is unchanged.
    stopFirst()
    expect(host.children).toHaveLength(0)
    const stopSecond = mountSceneAtmosphere(signal, '#00BB00')
    expect(doc.documentElement.dataset.sceneAtmosphere).toBe('creators.signal-deck')
    expect(doc.documentElement.dataset.sceneAtmosphereColor).toBe('#00BB00')
    expect(host.children).toHaveLength(2)
    stopSecond()

    // Switching from app A's manual red to an app with no custom colour must
    // use the already-painted host brand, never A's residual red.
    const stopHost = mountSceneAtmosphere(signal, '#3778e5')
    expect(doc.documentElement.dataset.sceneAtmosphereColor).toBe('#3778e5')
    expect(doc.documentElement.dataset.sceneAtmosphereColor).not.toBe('#E7395C')
    stopHost()
    expect(doc.documentElement.dataset.sceneAtmosphereColor).toBeUndefined()

    // Only when no host brand exists at all does the package's authored fallback
    // remain in place.
    const stopPackage = mountSceneAtmosphere(signal, null)
    expect(doc.documentElement.dataset.sceneAtmosphereColor).toBe('#17468C')
    stopPackage()
    expect(doc.documentElement.dataset.sceneAtmosphereColor).toBeUndefined()

    // A third-party scene and host snow keep their authored appearance.
    const other: SceneAtmosphereOption = { ...signal, id: 'test.rain', pack: undefined }
    const stopOther = mountSceneAtmosphere(other, '#E7395C')
    expect(doc.documentElement.dataset.sceneAtmosphereColor).toBe('#17468C')
    stopOther()

    const stopSnow = mountSceneAtmosphere(resolveSceneAtmosphere(null, 'snow'), '#E7395C')
    expect(doc.documentElement.dataset.sceneAtmosphereColor).toBeUndefined()
    stopSnow()
  })

  it('mounts, pauses, resumes and switches the scene layer across a launch sequence', () => {
    const host = new FakeHost()
    const { doc, win } = installDom(host)
    const snow = resolveSceneAtmosphere(null, 'snow')
    const rain: SceneAtmosphereOption = {
      id: 'test.rain',
      label: '码雨',
      recipe: {
        ...BUILTIN_SNOW,
        kind: 'digital',
        attachment: undefined,
        density: 30,
        accumulation: 'off',
        thickness: 0
      }
    }

    // Foreground: exactly one snow layer owns the DOM marker.
    const stopSnow = mountSceneAtmosphere(snow)
    expect(doc.documentElement.dataset.sceneAtmosphere).toBe('snow')
    expect(host.children).toHaveLength(2)
    expect(win.listeners.length).toBeGreaterThan(0)

    // Game takes the foreground: the layer is fully torn down, marker included.
    stopSnow()
    expect(host.children).toHaveLength(0)
    expect(win.listeners).toHaveLength(0)
    expect(doc.listeners).toHaveLength(0)
    expect(doc.documentElement.dataset.sceneAtmosphere).toBeUndefined()

    // Back to the launcher while the game keeps running: one fresh layer.
    const stopResumedSnow = mountSceneAtmosphere(snow)
    expect(doc.documentElement.dataset.sceneAtmosphere).toBe('snow')
    expect(host.children).toHaveLength(2)
    stopResumedSnow()

    // Switching the persisted selection after a pause still mounts one layer.
    const stopRain = mountSceneAtmosphere(rain)
    expect(doc.documentElement.dataset.sceneAtmosphere).toBe('test.rain')
    expect(host.children).toHaveLength(2)
    stopRain()
    expect(host.children).toHaveLength(0)
    expect(doc.documentElement.dataset.sceneAtmosphere).toBeUndefined()

    const stopFinal = mountSceneAtmosphere(snow)
    expect(host.children).toHaveLength(2)
    stopFinal()
    expect(host.children).toHaveLength(0)
    expect(win.listeners).toHaveLength(0)
    expect(doc.listeners).toHaveLength(0)
  })
})
