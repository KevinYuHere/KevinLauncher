import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setParallaxPointerTracking } from '../src/main/services/parallaxPointer'

const screen = vi.hoisted(() => ({
  screenToDipPoint: vi.fn((p: { x: number; y: number }) => ({ x: p.x / 2, y: p.y / 2 })),
  getCursorScreenPoint: vi.fn(() => ({ x: 0, y: 0 }))
}))
vi.mock('electron', () => ({ screen }))
afterEach(() => vi.clearAllMocks())

function fixture() {
  const hooks = new Map<number, (w: Buffer, l: Buffer) => void>()
  const contents = Object.assign(new EventEmitter(), { getZoomFactor: () => 1.25, send: vi.fn() })
  const window = {
    isDestroyed: () => false,
    getContentBounds: () => ({ x: -700, y: -100, width: 600, height: 450 }),
    webContents: contents,
    hookWindowMessage: (id: number, callback: (w: Buffer, l: Buffer) => void) => hooks.set(id, callback),
    unhookWindowMessage: (id: number) => hooks.delete(id)
  } as unknown as BrowserWindow
  return { window, hooks, contents }
}

describe.skipIf(process.platform !== 'win32')('wallpaper motion over Windows drag regions', () => {
  it('maps signed physical caption coordinates into CSS pixels at the window DPI and page zoom', () => {
    const { window, hooks, contents } = fixture()
    setParallaxPointerTracking(window, true)
    setParallaxPointerTracking(window, true)
    const point = Buffer.alloc(8)
    point.writeInt16LE(-1150, 0)
    point.writeInt16LE(-150, 2)
    hooks.get(0xa0)!(Buffer.alloc(8), point)
    expect(contents.send).toHaveBeenLastCalledWith('window:parallaxPointer', { x: 100, y: 20 })
    expect(screen.getCursorScreenPoint).not.toHaveBeenCalled()
    // Transitioning to a normal control keeps the same coordinates. Leaving
    // the window relays only null, never another window's cursor position.
    screen.getCursorScreenPoint.mockReturnValueOnce({ x: -325, y: 25 })
    hooks.get(0x2a2)!(Buffer.alloc(8), Buffer.alloc(8))
    expect(contents.send).toHaveBeenLastCalledWith('window:parallaxPointer', { x: 300, y: 100 })
    hooks.get(0x2a2)!(Buffer.alloc(8), Buffer.alloc(8))
    expect(contents.send).toHaveBeenLastCalledWith('window:parallaxPointer', null)
  })

  it.each(['disable', 'did-navigate', 'render-process-gone'])('releases both hooks on %s', reason => {
    const { window, hooks, contents } = fixture()
    setParallaxPointerTracking(window, true)
    if (reason === 'disable') setParallaxPointerTracking(window, false)
    else contents.emit(reason)
    expect(hooks.size).toBe(0)
    expect(contents.listenerCount('did-navigate')).toBe(0)
    expect(contents.listenerCount('render-process-gone')).toBe(0)
    setParallaxPointerTracking(window, true)
    expect([...hooks.keys()]).toEqual([0xa0, 0x2a2])
  })
})
