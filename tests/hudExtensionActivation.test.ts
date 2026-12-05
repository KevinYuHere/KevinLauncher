import { expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { EMPTY_THEME_CHOICE, type ThemePack, type ThemeRegistrySnapshot } from '../src/shared/themePack'
import { OFFICIAL_KEVIN_HUD } from '../src/shared/officialExtensions'
import { registerKevinHudIpc, prepareAppLaunchHud, prepareLinkedLaunchHud } from '../src/main/ipc/kevinHud'

const host = vi.hoisted(() => ({
  changed: null as ((lib: ThemeRegistrySnapshot) => Promise<void>) | null,
  handlers: new Map<string, (...args: any[]) => any>(),
  create: vi.fn(), window: {id: 3, isDestroyed: () => false}
}))
vi.mock('electron', () => ({app: {once: vi.fn()}, BrowserWindow: {fromWebContents: () => host.window},
  ipcMain: {handle: (name: string, handler: () => unknown) => host.handlers.set(name, handler)}}))
vi.mock('../src/main/ipc/access', () => ({handleIpc: (name: string, handler: () => unknown) => host.handlers.set(name, handler)}))
vi.mock('../src/main/services/themeRegistry', () => ({onThemeRegistryLoaded: (callback: typeof host.changed) => { host.changed = callback }}))
vi.mock('../src/main/services/kevinHudController', () => ({createKevinHudController: host.create}))
vi.mock('../src/main/services/logger', () => ({log: vi.fn()}))
vi.mock('../src/main/ipc/context', () => ({playTime: {}, runtime: {}}))

it('keeps the HUD host dormant until its trusted pack is enabled and discards its controller on disable', async () => {
  registerKevinHudIpc()
  const app = {senderId: 9, window: host.window as BrowserWindow, appId:'app', launchPid: 4}
  const linked = {...app, linkedId: 'linked'}
  const event = {sender:{id:9, isDestroyed: () => false}}
  const view = (enabled: boolean, bundled = true, safe = false): ThemeRegistrySnapshot => ({
    safe, warnings: [], choice: {...EMPTY_THEME_CHOICE, disabled:enabled ? [] : [OFFICIAL_KEVIN_HUD]},
    packs: [{manifest:{id:OFFICIAL_KEVIN_HUD, hostModule: 'kevinHud'}, ...(bundled && {source:'bundled'})} as ThemePack]
  })
  const activate = (lib: ThemeRegistrySnapshot) => host.changed!(lib)
  const create = () => ({prepareAppLaunch: vi.fn().mockResolvedValue(true), prepareLinkedLaunch: vi.fn().mockResolvedValue(true),
    preview:vi.fn(), commitLaunch:vi.fn(() => true), dispose:vi.fn().mockResolvedValue(undefined)})
  const first = create(), second = create()
  host.create.mockResolvedValueOnce(first).mockResolvedValueOnce(second)
  expect(await prepareAppLaunchHud(app)).toBe(false)
  await activate(view(true, false))
  expect(await prepareLinkedLaunchHud(linked)).toBe(false)
  await activate(view(false))
  await expect(host.handlers.get('kevinHud:preview')!(event,'app',{})).rejects.toThrow('停用')
  expect(host.create).not.toHaveBeenCalled()

  await activate(view(true))
  expect(await prepareLinkedLaunchHud(linked)).toBe(true)
  await host.handlers.get('kevinHud:preview')!(event, 'app', {})
  expect(first.preview).toHaveBeenCalledOnce()
  await activate(view(false))
  expect(first.dispose.mock.calls).toEqual([[true]])
  expect(await host.handlers.get('kevinHud:commitLaunch')!(event,'app',true)).toBe(false)
  expect(await host.handlers.get('kevinHud:ready')!(event)).toBeNull()
  expect(await prepareAppLaunchHud(app)).toBe(false)
  await activate(view(true, true, true))
  expect(await prepareLinkedLaunchHud(linked)).toBe(false)
  expect(host.create).toHaveBeenCalledTimes(1)

  await activate(view(true))
  expect(await prepareAppLaunchHud(app)).toBe(true)
  expect(second.prepareAppLaunch).toHaveBeenCalledOnce()
  expect(first.prepareAppLaunch).not.toHaveBeenCalled()
  await activate(view(false))
})
