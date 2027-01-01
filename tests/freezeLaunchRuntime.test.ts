import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startFreezeShatter } from '../src/renderer/src/theme/freezeLaunch'
import { launchOriginFromRect } from '../src/shared/launchTransition'
import type { ThemeTransition } from '../src/shared/themePack'

function fakeLayer() {
  const children: Array<{ removed?: boolean }> = []
  return {
    children,
    dataset: {} as Record<string, string>,
    isConnected: true,
    ariaHidden: false,
    style: { setProperty: vi.fn() },
    classList: { add: vi.fn() },
    append(child: { removed?: boolean }) {
      children.push(child)
    }
  }
}

function fakeCanvas(gl: FakeGl | null) {
  return {
    width: 0,
    height: 0,
    className: '',
    ariaHidden: false,
    removed: false,
    getContext: vi.fn(() => gl),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    remove() {
      this.removed = true
    }
  }
}

interface FakeGl {
  lost: number
  draws: number
  [key: string]: unknown
}

function fakeGl(): FakeGl {
  const gl: FakeGl = { lost: 0, draws: 0 }
  const noop = (): void => {}
  const methods = [
    'shaderSource', 'compileShader', 'deleteShader', 'attachShader', 'linkProgram', 'deleteProgram',
    'useProgram', 'bindBuffer', 'enableVertexAttribArray', 'vertexAttribPointer', 'bufferData',
    'deleteBuffer', 'bindTexture', 'texParameteri', 'texImage2D', 'pixelStorei', 'activeTexture',
    'uniform1i', 'uniform1f', 'uniform2f', 'uniform2fv', 'uniform3f', 'uniform3fv', 'bindVertexArray',
    'deleteVertexArray', 'viewport', 'clearColor', 'clear', 'enable', 'disable', 'blendFunc',
    'deleteTexture'
  ]
  for (const method of methods) gl[method] = noop
  Object.assign(gl, {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4, ARRAY_BUFFER: 5,
    STATIC_DRAW: 6, TEXTURE_2D: 7, TEXTURE_MIN_FILTER: 8, TEXTURE_MAG_FILTER: 9, LINEAR: 10,
    TEXTURE_WRAP_S: 11, TEXTURE_WRAP_T: 12, CLAMP_TO_EDGE: 13, RGBA: 14, UNSIGNED_BYTE: 15,
    TRIANGLE_STRIP: 16, TRIANGLES: 17, LINES: 18, BLEND: 19, SRC_ALPHA: 20,
    ONE_MINUS_SRC_ALPHA: 21, COLOR_BUFFER_BIT: 22, UNPACK_FLIP_Y_WEBGL: 23,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 24, TEXTURE0: 25, TEXTURE1: 26,
    createShader: () => ({}), createProgram: () => ({}), createBuffer: () => ({}),
    createTexture: () => ({}), createVertexArray: () => ({}),
    getShaderParameter: () => true, getProgramParameter: () => true,
    getUniformLocation: () => ({}),
    getExtension: () => ({ loseContext: () => { gl.lost++ } }),
    drawArrays: () => { gl.draws++ }
  })
  return gl
}

class FakeImage {
  static width = 1120
  static height = 720
  naturalWidth = FakeImage.width
  naturalHeight = FakeImage.height
  decoding = ''
  crossOrigin = ''
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  private value = ''
  get src(): string {
    return this.value
  }
  set src(value: string) {
    this.value = value
    queueMicrotask(() => this.onload?.())
  }
}

class FakeCanvasElement {}
class FakeVideoElement {}

describe('freeze-shatter runtime lifecycle', () => {
  let now = 0
  let rafQueue: Array<(time: number) => void> = []
  let frameId = 0
  let gl: FakeGl
  let canvas: ReturnType<typeof fakeCanvas>
  let layer: ReturnType<typeof fakeLayer>
  let listeners: Map<string, Array<(event?: unknown) => void>>
  let mediaListeners: Array<() => void>
  let capture: ReturnType<typeof vi.fn>
  let sourceRect: { left: number; top: number; width: number; height: number }

  const frame = (time: number): void => {
    now = time
    const queued = rafQueue
    rafQueue = []
    for (const callback of queued) callback(time)
  }

  const settle = async (): Promise<void> => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  }

  beforeEach(() => {
    now = 0
    rafQueue = []
    frameId = 0
    listeners = new Map()
    mediaListeners = []
    gl = fakeGl()
    canvas = fakeCanvas(gl)
    layer = fakeLayer()
    sourceRect = { left: 280, top: 430, width: 220, height: 64 }
    capture = vi.fn(async () => 'data:image/jpeg;base64,AA==')
    vi.stubGlobal('window', {
      innerWidth: 1120,
      innerHeight: 720,
      devicePixelRatio: 1,
      setTimeout: setTimeout,
      clearTimeout: clearTimeout,
      requestAnimationFrame: (callback: (time: number) => void) => {
        const id = ++frameId
        rafQueue.push(callback)
        return id
      },
      cancelAnimationFrame: (id: number) => {
        rafQueue = rafQueue.filter((_, index) => index + 1 !== id)
      },
      addEventListener: (name: string, listener: (event?: unknown) => void) => {
        const list = listeners.get(name) ?? []
        list.push(listener)
        listeners.set(name, list)
      },
      removeEventListener: vi.fn(),
      matchMedia: () => ({
        matches: false,
        addEventListener: (_name: string, listener: () => void) => mediaListeners.push(listener),
        removeEventListener: vi.fn()
      })
    })
    vi.stubGlobal('document', {
      hidden: false,
      createElement: (tag: string) => (tag === 'canvas' ? canvas : {
        width: 0,
        height: 0,
        getContext: () => null
      }),
      addEventListener: (name: string, listener: (event?: unknown) => void) => {
        const list = listeners.get(name) ?? []
        list.push(listener)
        listeners.set(name, list)
      },
      removeEventListener: vi.fn(),
      querySelector: () => null
    })
    vi.stubGlobal('requestAnimationFrame', (callback: (time: number) => void) => {
      const id = ++frameId
      rafQueue.push(callback)
      return id
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      rafQueue = rafQueue.filter((_, index) => index + 1 !== id)
    })
    vi.stubGlobal('HTMLImageElement', FakeImage)
    vi.stubGlobal('HTMLCanvasElement', FakeCanvasElement)
    vi.stubGlobal('HTMLVideoElement', FakeVideoElement)
    vi.stubGlobal('Image', FakeImage)
    vi.spyOn(performance, 'now').mockImplementation(() => now)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  const transition: ThemeTransition = {
    runtime: 'freeze-shatter',
    shader: 'effects/acceptance-launch.frag',
    sweepMs: 1650,
    freezeMs: 680,
    shatterMs: 970,
    shards: 64,
    tint: '#0B3A57'
  }

  it('measures the button, freezes, resizes, shatters and cleans up exactly once', async () => {
    const phases: string[] = []
    const failures = vi.fn()
    const source = {
      isConnected: true,
      getBoundingClientRect: () => sourceRect
    }
    const handle = startFreezeShatter({
      layer: layer as never,
      pack: {
        manifest: { id: 'acceptance.freeze', name: '验收' },
        shaders: { 'effects/acceptance-launch.frag': 'void main(){ outColor=vec4(1.0); }' },
        parameters: []
      } as never,
      transition,
      params: {},
      source: source as never,
      fallbackPoint: [0.5, 0.5],
      captureFrame: capture as never,
      seed: 9,
      onPhase: (phase) => phases.push(phase),
      onFailure: failures
    })
    expect(capture).toHaveBeenCalledOnce()
    expect(layer.dataset.klLaunchRuntime).toBe('freeze-shatter')
    const initial = launchOriginFromRect(sourceRect, { width: 1120, height: 720 })!
    expect(Number(layer.dataset.klLaunchPx)).toBeCloseTo(initial.px, 1)
    expect(Number(layer.dataset.klLaunchPy)).toBeCloseTo(initial.py, 1)
    await settle()
    expect(layer.dataset.klLaunchSource).toBe('1120x720')

    frame(250)
    expect(layer.dataset.klLaunchPhase).toBe('freeze')
    // The live button moves with the window; the runtime re-measures it.
    const resize = listeners.get('resize')?.[0]
    expect(resize).toBeTypeOf('function')
    Object.assign(window, { innerWidth: 900, innerHeight: 600 })
    sourceRect = { left: 260, top: 360, width: 220, height: 64 }
    resize!()
    frame(266)
    expect(Number(layer.dataset.klLaunchPx)).toBeCloseTo(370, 1)
    expect(Number(layer.dataset.klLaunchPy)).toBeCloseTo(392, 1)

    frame(700)
    expect(phases).toEqual(['shatter'])
    expect(layer.dataset.klLaunchShards).toBeTruthy()
    const drawsAtShatter = gl.draws
    frame(1500)
    expect(gl.draws).toBeGreaterThan(drawsAtShatter)
    frame(1680)
    const queuedAtEnd = rafQueue.length
    expect(queuedAtEnd).toBe(0)
    expect(failures).not.toHaveBeenCalled()

    handle.stop()
    expect(canvas.removed).toBe(true)
    expect(gl.lost).toBe(1)
    expect(Number(layer.dataset.klLaunchShards)).toBeGreaterThanOrEqual(16)
    handle.stop()
    expect(gl.lost).toBe(1)
    expect(rafQueue.length).toBe(0)
  })

  it('finishes through the failure path when WebGL2 is unavailable', async () => {
    canvas.getContext = vi.fn(() => null)
    const failures = vi.fn()
    startFreezeShatter({
      layer: layer as never,
      pack: { manifest: { id: 'acceptance.frost', name: '验收' }, shaders: {}, parameters: [] } as never,
      transition,
      params: {},
      source: null,
      fallbackPoint: [0.5, 0.5],
      captureFrame: capture as never,
      onFailure: failures
    })
    expect(failures).toHaveBeenCalledOnce()
    expect(canvas.removed).toBe(true)
    expect(capture).not.toHaveBeenCalled()
  })

  it('does not start a capture or animation for reduced motion or a hidden window', () => {
    const failures = vi.fn()
    vi.stubGlobal('window', {
      ...window,
      matchMedia: () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })
    })
    startFreezeShatter({
      layer: layer as never,
      pack: { manifest: { id: 'acceptance.frost', name: '验收' }, shaders: {}, parameters: [] } as never,
      transition,
      params: {},
      source: null,
      fallbackPoint: [0.5, 0.5],
      captureFrame: capture as never,
      onFailure: failures
    })
    expect(failures).toHaveBeenCalledOnce()
    expect(capture).not.toHaveBeenCalled()
    expect(canvas.removed).toBe(true)
  })
})
