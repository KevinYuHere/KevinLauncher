import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizeKevinHudConfig, type KevinHudFrame } from '@shared/kevinHud'
import type { KevinHudRect } from '../src/main/services/kevinHudPlacement'

const electronState = vi.hoisted(() => {
  type Rect = { x: number; y: number; width: number; height: number }
  type Display = {
    id: number
    bounds: Rect
    workArea: Rect
    scaleFactor: number
  }

  return {
    createWindow: null as null | ((options: Record<string, unknown>) => unknown),
    displays: [] as Display[],
    listeners: new Map<string, Set<(...args: unknown[]) => void>>(),
    stats: { getAllDisplaysCalls: 0 }
  }
})

vi.mock('electron', () => ({
  BrowserWindow: function (options: Record<string, unknown>) {
    if (!electronState.createWindow) throw new Error('test BrowserWindow factory is not ready')
    return electronState.createWindow(options)
  },
  screen: {
    getPrimaryDisplay: () => electronState.displays[0],
    getAllDisplays: () => {
      electronState.stats.getAllDisplaysCalls += 1
      return electronState.displays
    },
    dipToScreenRect: (_window: unknown, rect: { x: number; y: number; width: number; height: number }) =>
      ({ ...rect }),
    on: (event: string, listener: (...args: unknown[]) => void) => {
      let listeners = electronState.listeners.get(event)
      if (!listeners) {
        listeners = new Set()
        electronState.listeners.set(event, listeners)
      }
      listeners.add(listener)
    },
    removeListener: (event: string, listener: (...args: unknown[]) => void) => {
      electronState.listeners.get(event)?.delete(listener)
    }
  }
}))

import { KevinHudWindow } from '../src/main/services/kevinHudWindow'

class FakeWebContents extends EventEmitter {
  destroyed = false
  invalidateCalls = 0
  readonly sent: Array<{ channel: string; frame: unknown }> = []

  setWindowOpenHandler = vi.fn((_handler: unknown) => undefined)

  send = vi.fn((channel: string, frame: unknown) => {
    this.sent.push({ channel, frame })
  })

  invalidate = vi.fn(() => {
    this.invalidateCalls += 1
  })

  isDestroyed(): boolean {
    return this.destroyed
  }
}

class FakeWindow extends EventEmitter {
  readonly webContents = new FakeWebContents()
  readonly options: Record<string, unknown>
  readonly alwaysOnTopCalls: Array<{ value: boolean; level?: string }> = []
  readonly boundsWrites: KevinHudRect[] = []
  readonly ignoreMouseCalls: boolean[] = []
  readonly loadUrls: string[] = []

  bounds: KevinHudRect
  visible = false
  destroyed = false
  showInactiveCalls = 0
  hideCalls = 0
  focusCalls = 0
  moveTopCalls = 0

  constructor(options: Record<string, unknown>) {
    super()
    this.options = options
    this.bounds = {
      x: Number(options.x),
      y: Number(options.y),
      width: Number(options.width),
      height: Number(options.height)
    }
  }

  setMenuBarVisibility(_visible: boolean): void {}
  setSkipTaskbar(_skip: boolean): void {}

  setIgnoreMouseEvents(ignore: boolean): void {
    this.ignoreMouseCalls.push(ignore)
  }

  setAlwaysOnTop(value: boolean, level?: string): void {
    this.alwaysOnTopCalls.push({ value, level })
  }

  showInactive(): void {
    this.showInactiveCalls += 1
    this.visible = true
  }

  hide(): void {
    this.hideCalls += 1
    this.visible = false
  }

  focus(): void {
    this.focusCalls += 1
  }

  moveTop(): void {
    this.moveTopCalls += 1
  }

  getBounds(): KevinHudRect {
    return { ...this.bounds }
  }

  setBounds(bounds: KevinHudRect, _animate?: boolean): void {
    this.bounds = { ...bounds }
    this.boundsWrites.push({ ...bounds })
  }

  isDestroyed(): boolean {
    return this.destroyed
  }

  isVisible(): boolean {
    return this.visible
  }

  loadURL(url: string): Promise<void> {
    this.loadUrls.push(url)
    return Promise.resolve()
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.visible = false
    this.webContents.destroyed = true
    this.emit('closed')
  }
}

let windows: FakeWindow[] = []

function primaryDisplay() {
  return {
    id: 1,
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 0, width: 1920, height: 1040 },
    scaleFactor: 1
  }
}

function hudFrame(phase: KevinHudFrame['phase'] = 'announce'): KevinHudFrame {
  return {
    phase,
    config: normalizeKevinHudConfig({}),
    appName: '原神',
    iconUrl: null,
    fontFamily: null,
    appGlass: null,
    values: { fps: '60' }
  }
}

function openHud(phase: KevinHudFrame['phase'] = 'announce'): {
  hud: KevinHudWindow
  win: FakeWindow
} {
  const hud = new KevinHudWindow({
    rendererUrl: 'https://hud.test/hud.html',
    preloadPath: join(process.cwd(), 'tests', 'kevinHud.js')
  })
  expect(hud.display(hudFrame(phase))).not.toBeNull()
  const win = windows.at(-1)
  expect(win).toBeDefined()
  win!.webContents.emit('did-finish-load')
  return { hud, win: win! }
}

function emitDisplayEvent(event: string): void {
  for (const listener of electronState.listeners.get(event) ?? []) {
    listener({}, electronState.displays[0], ['bounds'])
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  windows = []
  electronState.createWindow = (options) => {
    const win = new FakeWindow(options)
    windows.push(win)
    return win
  }
  electronState.displays.length = 0
  electronState.displays.push(primaryDisplay())
  electronState.listeners.clear()
  electronState.stats.getAllDisplaysCalls = 0
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('Kevin HUD window z-order recovery', () => {
  it('pre-lays out one auto width so announce to monitor never resizes the host', () => {
    const config = normalizeKevinHudConfig({
      autoWidth: true,
      width: 1,
      metrics: ['appName', 'fps', 'memory']
    })
    const announce: KevinHudFrame = {
      ...hudFrame('announce'),
      appName: 'A'.repeat(40),
      config
    }
    const monitor: KevinHudFrame = {
      ...announce,
      phase: 'monitor',
      values: { fps: '144', memory: '9.7 / 31.3 GB · 31%' }
    }
    const hud = new KevinHudWindow({
      rendererUrl: 'https://hud.test/hud.html',
      preloadPath: join(process.cwd(), 'tests', 'kevinHud.js')
    })
    expect(hud.display(announce)).not.toBeNull()
    const win = windows.at(-1)!
    win.webContents.emit('did-finish-load')
    const opened = win.getBounds()

    // The departure target and the native host agree before the show starts.
    expect(hud.measure(monitor)?.width).toBe(opened.width)
    expect(hud.send(monitor)).toBe(true)
    expect(win.boundsWrites).toHaveLength(0)
    expect(win.getBounds()).toEqual(opened)
  })

  it('re-asserts topmost after the first show without activating or breaking click-through', () => {
    const { win } = openHud()

    expect(win.options.focusable).toBe(false)
    expect(win.options.alwaysOnTop).toBe(true)
    expect(win.options.skipTaskbar).toBe(true)
    expect(win.ignoreMouseCalls).toEqual([true])
    expect(win.showInactiveCalls).toBe(1)
    expect(win.visible).toBe(true)
    expect(win.focusCalls).toBe(0)
    expect(win.moveTopCalls).toBe(1)
    expect(win.webContents.invalidateCalls).toBe(1)
    expect(win.alwaysOnTopCalls.at(-1)).toEqual({ value: true, level: 'screen-saver' })

    // The entrance burst is not the only chance: a finite, decaying settle
    // survives a game that takes tens of seconds to reach its final fullscreen
    // window. It stops on its own and never activates or re-shows the HUD.
    vi.advanceTimersByTime(100_000)
    expect(win.moveTopCalls).toBe(13)
    expect(win.webContents.invalidateCalls).toBe(11)
    expect(vi.getTimerCount()).toBe(0)
    expect(win.showInactiveCalls).toBe(1)
    expect(win.focusCalls).toBe(0)
    vi.advanceTimersByTime(100_000)
    expect(win.moveTopCalls).toBe(13)
  })

  it('re-asserts on announce to monitor but not for same-phase samples', () => {
    const { hud, win } = openHud('announce')
    vi.advanceTimersByTime(100_000)
    const baseline = win.moveTopCalls

    expect(hud.send(hudFrame('monitor'))).toBe(true)
    expect(win.moveTopCalls).toBe(baseline + 1)
    expect(vi.getTimerCount()).toBe(2)

    expect(hud.send(hudFrame('monitor'))).toBe(true)
    expect(win.moveTopCalls).toBe(baseline + 1)
    expect(vi.getTimerCount()).toBe(2)

    vi.advanceTimersByTime(5_000)
    expect(win.moveTopCalls).toBe(baseline + 3)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('re-asserts and repaints once when the first real FPS arrives after a slow monitor start', () => {
    const { hud, win } = openHud('announce')
    vi.advanceTimersByTime(100_000)
    const baselineMove = win.moveTopCalls
    const baselineInvalidate = win.webContents.invalidateCalls

    const pending = hudFrame('monitor')
    pending.values = { fps: null }
    expect(hud.send(pending)).toBe(true)
    expect(win.moveTopCalls).toBe(baselineMove + 1)
    expect(win.webContents.invalidateCalls).toBe(baselineInvalidate)
    vi.advanceTimersByTime(5_000)
    expect(vi.getTimerCount()).toBe(0)
    const monitorSettledMove = win.moveTopCalls

    const firstSample = hudFrame('monitor')
    firstSample.values = { fps: '58.4' }
    expect(hud.send(firstSample)).toBe(true)
    expect(win.moveTopCalls).toBe(monitorSettledMove + 1)
    expect(win.webContents.invalidateCalls).toBe(baselineInvalidate + 1)
    expect(vi.getTimerCount()).toBe(2)

    vi.advanceTimersByTime(5_000)
    expect(vi.getTimerCount()).toBe(0)
    const settledMove = win.moveTopCalls
    const settledInvalidate = win.webContents.invalidateCalls

    for (const fps of ['59.1', null, '61.2']) {
      const changed = hudFrame('monitor')
      changed.values = { fps }
      expect(hud.send(changed)).toBe(true)
    }
    expect(win.moveTopCalls).toBe(settledMove)
    expect(win.webContents.invalidateCalls).toBe(settledInvalidate)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('re-asserts when the game display hint first appears and ignores an unchanged hint', () => {
    const { hud, win } = openHud('monitor')
    vi.advanceTimersByTime(100_000)
    const baseline = win.moveTopCalls
    const hint = {
      displayId: 1,
      gameWindowRect: { x: 0, y: 0, width: 1920, height: 1080 }
    }

    hud.display(hudFrame('monitor'), hint)
    expect(win.moveTopCalls).toBe(baseline + 1)
    expect(vi.getTimerCount()).toBe(2)

    hud.display(hudFrame('monitor'), hint)
    expect(win.moveTopCalls).toBe(baseline + 1)
    expect(vi.getTimerCount()).toBe(2)
  })

  it('coalesces a display-metrics burst into one placement and topmost recovery', () => {
    const { hud, win } = openHud('monitor')
    vi.advanceTimersByTime(100_000)
    const moveBefore = win.moveTopCalls
    const invalidateBefore = win.webContents.invalidateCalls
    const readsBefore = electronState.stats.getAllDisplaysCalls

    for (let index = 0; index < 3; index += 1) {
      electronState.displays[0].workArea = {
        x: 0,
        y: 0,
        width: 1920,
        height: 1000 - index * 20
      }
      emitDisplayEvent('display-metrics-changed')
    }

    expect(win.moveTopCalls).toBe(moveBefore)
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(100)
    expect(win.moveTopCalls).toBe(moveBefore)
    vi.advanceTimersByTime(500)

    expect(win.moveTopCalls).toBe(moveBefore + 1)
    expect(win.webContents.invalidateCalls).toBe(invalidateBefore + 1)
    expect(electronState.stats.getAllDisplaysCalls).toBe(readsBefore + 1)
    expect(vi.getTimerCount()).toBe(0)
    expect(hud.isOpen()).toBe(true)
  })

  it('cancels pending re-assertions and display recovery on close', () => {
    const { hud, win } = openHud('announce')
    vi.advanceTimersByTime(100_000)
    expect(vi.getTimerCount()).toBe(0)
    emitDisplayEvent('display-metrics-changed')
    expect(vi.getTimerCount()).toBe(1)
    const moveBefore = win.moveTopCalls
    const readsBefore = electronState.stats.getAllDisplaysCalls

    hud.close()
    expect(win.destroyed).toBe(true)
    expect(hud.isOpen()).toBe(false)
    expect(vi.getTimerCount()).toBe(0)

    vi.advanceTimersByTime(5_000)
    expect(win.moveTopCalls).toBe(moveBefore)
    expect(win.showInactiveCalls).toBe(1)
    expect(electronState.stats.getAllDisplaysCalls).toBe(readsBefore)
  })

  it('cancels pending re-assertions when the exit frame starts', () => {
    const { hud, win } = openHud('announce')
    expect(vi.getTimerCount()).toBe(3)

    expect(hud.send(hudFrame('exit'))).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    const calls = win.moveTopCalls
    vi.advanceTimersByTime(100_000)
    expect(win.moveTopCalls).toBe(calls)
    expect(hud.isOpen()).toBe(true)
    hud.close()
  })

  it('re-asserts a live HUD on demand after an external fullscreen transition', () => {
    const { hud, win } = openHud('monitor')
    vi.advanceTimersByTime(100_000)
    const moves = win.moveTopCalls
    const invalidates = win.webContents.invalidateCalls
    const shows = win.showInactiveCalls

    expect(hud.assertTopOrder()).toBe(true)
    expect(win.moveTopCalls).toBe(moves + 1)
    expect(win.webContents.invalidateCalls).toBe(invalidates + 1)
    expect(win.showInactiveCalls).toBe(shows)
    expect(win.focusCalls).toBe(0)
    expect(vi.getTimerCount()).toBe(2)

    vi.advanceTimersByTime(5_000)
    expect(win.moveTopCalls).toBe(moves + 3)
    expect(vi.getTimerCount()).toBe(0)
    expect(hud.isOpen()).toBe(true)
    hud.close()
  })

  it('keeps ordinary visibility when another app takes the foreground and leaves unrelated recovery intact', () => {
    const { hud, win } = openHud('monitor')
    vi.advanceTimersByTime(100_000)
    const shows = win.showInactiveCalls
    const hides = win.hideCalls
    const invalidates = win.webContents.invalidateCalls
    const bounds = win.getBounds()

    // First true acquisition: same visible surface, non-activating recovery.
    hud.setGameForeground(true)
    expect(win.visible).toBe(true)
    expect(win.showInactiveCalls).toBe(shows)
    expect(win.focusCalls).toBe(0)
    vi.advanceTimersByTime(1_300)
    const movesAfterGain = win.moveTopCalls

    // A display-metrics recovery is already pending when ownership is lost. It
    // does not belong to the foreground gate and must still run.
    emitDisplayEvent('display-metrics-changed')
    expect(vi.getTimerCount()).toBe(3)

    hud.setGameForeground(false)
    expect(win.visible).toBe(true)
    expect(win.hideCalls).toBe(hides)
    expect(win.showInactiveCalls).toBe(shows)
    expect(win.getBounds()).toEqual(bounds)
    expect(win.moveTopCalls).toBe(movesAfterGain)
    expect(win.focusCalls).toBe(0)
    // Only the two foreground-specific retries are gone; the debounced display
    // restore still owns its own timer.
    expect(vi.getTimerCount()).toBe(1)

    const beforeRestore = win.moveTopCalls
    vi.advanceTimersByTime(500)
    expect(win.moveTopCalls).toBe(beforeRestore + 1)
    expect(vi.getTimerCount()).toBe(0)

    // An on-demand raise and a new frame stay available while another app is
    // focused: the HUD is not disabled or gated.
    expect(hud.assertTopOrder()).toBe(true)
    expect(win.webContents.invalidateCalls).toBe(invalidates + 3)
    expect(hud.send(hudFrame('monitor'))).toBe(true)
    expect(win.visible).toBe(true)
    expect(win.options.focusable).toBe(false)
    expect(win.ignoreMouseCalls).toEqual([true])
    vi.advanceTimersByTime(5_000)
    expect(win.focusCalls).toBe(0)
    hud.close()
  })

  it('repairs a missing surface on the first Genshin gain and on a same-rectangle reacquisition', () => {
    const { hud, win } = openHud('monitor')
    vi.advanceTimersByTime(100_000)
    win.hide()
    const shows = win.showInactiveCalls
    const moves = win.moveTopCalls
    const invalidates = win.webContents.invalidateCalls

    // First true acquisition with a genuinely missing overlay: re-present the
    // same window without focus, then run the bounded recovery.
    hud.setGameForeground(true)
    expect(win.visible).toBe(true)
    expect(win.showInactiveCalls).toBe(shows + 1)
    expect(win.moveTopCalls).toBe(moves + 1)
    expect(win.webContents.invalidateCalls).toBe(invalidates + 1)
    expect(win.focusCalls).toBe(0)
    expect(vi.getTimerCount()).toBe(4)

    vi.advanceTimersByTime(10_000)
    expect(win.moveTopCalls).toBe(moves + 5)
    expect(win.showInactiveCalls).toBe(shows + 1)
    expect(vi.getTimerCount()).toBe(0)

    // Repeated true readings are idempotent; no replay on every poll.
    const settledMoves = win.moveTopCalls
    hud.setGameForeground(true)
    expect(win.moveTopCalls).toBe(settledMoves)
    expect(vi.getTimerCount()).toBe(0)

    // Losing the foreground never hides or disables the ordinary surface.
    hud.setGameForeground(false)
    expect(win.visible).toBe(true)
    expect(win.showInactiveCalls).toBe(shows + 1)
    expect(vi.getTimerCount()).toBe(0)

    // Reacquisition on the same rectangle re-arms the bounded recovery; the
    // visible surface is re-ordered and repainted instead of being hidden.
    hud.setGameForeground(true)
    expect(win.visible).toBe(true)
    expect(win.showInactiveCalls).toBe(shows + 1)
    expect(win.moveTopCalls).toBe(settledMoves + 1)
    expect(win.focusCalls).toBe(0)
    expect(vi.getTimerCount()).toBe(4)
    vi.advanceTimersByTime(10_000)
    expect(win.moveTopCalls).toBe(settledMoves + 5)
    expect(vi.getTimerCount()).toBe(0)

    // Exit owns the surface and cancels the foreground recovery.
    expect(hud.send(hudFrame('exit'))).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    const exitMoves = win.moveTopCalls
    hud.setGameForeground(true)
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(30_000)
    expect(win.moveTopCalls).toBe(exitMoves)
    expect(win.focusCalls).toBe(0)
    expect(hud.isOpen()).toBe(true)
    hud.close()
  })

  it('cancels only a pending foreground burst on loss and never hides the HUD', () => {
    const { hud, win } = openHud('monitor')
    vi.advanceTimersByTime(100_000)
    const shows = win.showInactiveCalls
    const hides = win.hideCalls

    hud.setGameForeground(true)
    expect(vi.getTimerCount()).toBe(4)
    const moves = win.moveTopCalls

    hud.setGameForeground(false)
    expect(win.visible).toBe(true)
    expect(win.showInactiveCalls).toBe(shows)
    expect(win.hideCalls).toBe(hides)
    expect(vi.getTimerCount()).toBe(0)

    vi.advanceTimersByTime(20_000)
    expect(win.moveTopCalls).toBe(moves)
    expect(win.visible).toBe(true)
    expect(win.focusCalls).toBe(0)
    hud.close()
  })

  it('clears foreground state for a deliberate preview and cancels the settle on exit', () => {
    const { hud, win } = openHud('monitor')
    vi.advanceTimersByTime(100_000)
    hud.setGameForeground(true)
    vi.advanceTimersByTime(1_300)
    expect(vi.getTimerCount()).toBe(2)
    expect(win.visible).toBe(true)

    hud.setGameForeground(null)
    expect(win.visible).toBe(true)
    expect(vi.getTimerCount()).toBe(0)

    hud.display(hudFrame('monitor'))
    expect(win.visible).toBe(true)
    const shows = win.showInactiveCalls

    hud.setGameForeground(true)
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    expect(hud.send(hudFrame('exit'))).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(30_000)
    expect(win.focusCalls).toBe(0)
    expect(win.showInactiveCalls).toBe(shows)
    expect(hud.isOpen()).toBe(true)
    hud.close()
  })

  it('ignores an on-demand re-assert before load, after close and during exit', () => {
    const hud = new KevinHudWindow({
      rendererUrl: 'https://hud.test/hud.html',
      preloadPath: join(process.cwd(), 'tests', 'kevinHud.js')
    })
    expect(hud.display(hudFrame('announce'))).not.toBeNull()
    const win = windows.at(-1)!
    // The window exists but its document has not finished loading.
    expect(hud.assertTopOrder()).toBe(false)
    expect(win.moveTopCalls).toBe(0)

    win.webContents.emit('did-finish-load')
    expect(hud.assertTopOrder()).toBe(true)
    const moves = win.moveTopCalls
    hud.send(hudFrame('exit'))
    expect(hud.assertTopOrder()).toBe(false)
    expect(win.moveTopCalls).toBe(moves)
    hud.close()
    expect(hud.assertTopOrder()).toBe(false)
  })
})
