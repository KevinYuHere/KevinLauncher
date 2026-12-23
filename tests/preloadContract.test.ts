import { beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  expose: vi.fn(),
  invoke: vi.fn(async () => null),
  on: vi.fn(),
  removeListener: vi.fn()
}))

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: electron.expose },
  ipcRenderer: { invoke: electron.invoke, on: electron.on, removeListener: electron.removeListener }
}))

beforeEach(() => {
  vi.resetModules()
  electron.expose.mockClear()
  electron.invoke.mockClear()
  electron.on.mockClear()
  electron.removeListener.mockClear()
})

describe('preload bridge', () => {
  it('tracks native caption motion only while there are wallpaper subscribers', async () => {
    await import('../src/preload/index')
    const [, api] = electron.expose.mock.calls[0]
    const listener = vi.fn()
    const stopFirst = api.onParallaxPointer(listener)
    const stopSecond = api.onParallaxPointer(vi.fn())
    const [channel, dispatch] = electron.on.mock.calls[0]
    expect(channel).toBe('window:parallaxPointer')
    dispatch({}, { x: 200, y: 20 })
    expect(listener.mock.calls).toEqual([[{ x: 200, y: 20 }]])
    stopFirst()
    stopFirst()
    expect(electron.invoke.mock.calls).toEqual([['window:trackParallax', true]])
    stopSecond()
    expect(electron.invoke.mock.calls.at(-1)).toEqual(['window:trackParallax', false])
  })
  it('only supplies an invalidation signal to theme and module listeners', async () => {
    await import('../src/preload/index')
    const [, api] = electron.expose.mock.calls[0]
    for (const [method, channel] of [['onThemesChanged', 'themes:changed'], ['onModuleData', 'modules:changed']]) {
      const listener = vi.fn()
      const stop = api[method](listener)
      const [registered, dispatch] = electron.on.mock.lastCall!
      expect(registered).toBe(channel)
      dispatch({fixture: 'event'}, {fixture: 'payload'})
      expect(listener.mock.calls).toEqual([[]])
      stop()
      expect(electron.removeListener).toHaveBeenLastCalledWith(channel, dispatch)
    }
  })
  it('exposes discovery, HUD and history without retired preset methods', async () => {
    await import('../src/preload/index')

    expect(electron.expose).toHaveBeenCalledTimes(1)
    const [key, api] = electron.expose.mock.calls[0] as [
      string,
      Record<string, (...args: unknown[]) => unknown>
    ]
    expect(key).toBe('api')

    const calls: Array<[string, string, unknown[]]> = [
      ['gameDiscoveryScan', 'gameDiscovery:scan', []],
      ['bootDiscoveryStatus', 'boot:discoveryStatus', []],
      [
        'kevinHudUpdateLive',
        'kevinHud:updateLive',
        ['app-1', { enabled: true, metrics: ['fps'] }]
      ],
      [
        'gachaSavePetitManual',
        'gacha:savePetitManual',
        ['app-1', {
          uid: '',
          rows: [{
            itemName: '星海物品',
            poolName: '星海唤舟',
            time: '2026-12-04 12:00:00'
          }]
        }]
      ]
    ]
    for (const [method, channel, args] of calls) {
      expect(api[method]).toBeTypeOf('function')
      await api[method](...args)
      expect(electron.invoke).toHaveBeenLastCalledWith(channel, ...args)
    }

    expect(Object.keys(api).filter(name => name.startsWith('appearancePresets'))).toEqual([])
    for (const retired of ['themeStudio', 'themeStudioOpen', 'themeAssetPick']) {
      expect(api).not.toHaveProperty(retired)
    }
    for (const method of ['themeInstall', 'themeExport', 'themeDevelop']) expect(api[method]).toBeTypeOf('function')

    expect(api.setGachaShowSecond).toBeTypeOf('function')
    expect(api.consumeUpgradeFeatures).toBeTypeOf('function')
    expect(api.completeUpgradeIntro).toBeTypeOf('function')
    expect(api.captureLaunchFrame).toBeTypeOf('function')
    await api.captureLaunchFrame()
    expect(electron.invoke).toHaveBeenLastCalledWith('window:captureLaunchFrame')
  })
})
