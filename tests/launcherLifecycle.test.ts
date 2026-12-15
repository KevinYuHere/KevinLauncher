import { lifecycle } from './fixtures/rendererHooks'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppEntry, AppUpdateInfo, AppUpdateState } from '../src/shared/types'
import { useLauncherStartup } from '../src/renderer/src/useLauncherStartup'
import { useLauncherUpdate } from '../src/renderer/src/useLauncherUpdate'
import { useAppLaunch } from '../src/renderer/src/useAppLaunch'

const launch = vi.hoisted(() => ({
  effect: { prepareHud: vi.fn(), cancel: vi.fn() },
  handOff: vi.fn()
}))
vi.mock('../src/renderer/src/components/useDialogFocus', () => ({ useDialogFocus: vi.fn() }))
vi.mock('../src/renderer/src/components/toast', () => ({ showToast: vi.fn() }))
vi.mock('../src/renderer/src/useWallpaperRotation', () => ({ advanceWallpaper: vi.fn() }))
vi.mock('../src/renderer/src/theme/packRuntime', () => ({ playThemeLaunch: () => launch.effect }))
vi.mock('../src/renderer/src/useKevinHudLaunch', async (original) => ({
  ...await original<typeof import('../src/renderer/src/useKevinHudLaunch')>(),
  useKevinHudLaunch: () => ({ handOff: launch.handOff })
}))

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

function event<T>() {
  const off = vi.fn()
  let publish: (value: T) => void
  return {
    subscribe: (listener: typeof publish) => { publish = listener; return off },
    send: (value: T) => publish(value),
    off
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('startup and release introductions', () => {
  function startup() {
    const migration = event<{ active: boolean; phase: string } | null>()
    const discovery = event<{ active: boolean }>()
    const shown = event<void>()
    const activity = event<boolean>()
    const api = {
      onUpgradeMigrationChanged: migration.subscribe,
      upgradeMigrationStatus: async () => null,
      onBootDiscoveryChanged: discovery.subscribe,
      bootDiscoveryStatus: async () => null,
      onWindowShown: shown.subscribe,
      onWindowActivity: activity.subscribe,
      confirmAppReady: vi.fn(async () => undefined),
      consumeUpgradeFeatures: vi.fn(async () => ({ title: '新功能', body: '内容' })),
      completeUpgradeIntro: vi.fn(async () => undefined)
    }
    vi.stubGlobal('window', Object.assign(new EventTarget(), { api }))
    const host = lifecycle.mount()
    return {
      api, migration, discovery, shown, activity,
      render: (visible = false) => host.render(() => useLauncherStartup(true, '', visible)),
      unmount: host.unmount
    }
  }

  it('waits for migration and discovery, fetches while hidden and records only the visible dialog', async () => {
    const { api, migration, discovery, shown, activity, render, unmount } = startup()
    expect(render().upgradeMigrationActive).toBe(true)
    await settle()
    migration.send({ active: true, phase: 'running' })
    render()
    expect(api.confirmAppReady).not.toHaveBeenCalled()
    migration.send({ active: false, phase: 'running' })
    render()
    discovery.send({ active: true })
    migration.send({ active: false, phase: 'complete' })
    render()
    expect(api.consumeUpgradeFeatures).not.toHaveBeenCalled()
    discovery.send({ active: false })
    render()
    await settle()
    expect(render().featureIntro?.title).toBe('新功能')
    expect(api.completeUpgradeIntro).not.toHaveBeenCalled()
    render(true)
    activity.send(false)
    render(true)
    expect(api.completeUpgradeIntro).toHaveBeenCalledTimes(1)
    activity.send(true)
    render(true)
    shown.send()
    render(true)
    window.dispatchEvent(new Event('focus'))
    render(true).dismissIntro()
    expect(render(true).featureIntro).toBeNull()
    expect(api.completeUpgradeIntro).toHaveBeenCalledTimes(4)
    expect(api.consumeUpgradeFeatures).toHaveBeenCalledTimes(1)
    unmount()
    for (const source of [activity, shown, migration, discovery]) expect(source.off).toHaveBeenCalledOnce()
  })

  it('allows a release without a batch and retries a failed read on the next foreground edge', async () => {
    const { api, shown, render, unmount } = startup()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    api.consumeUpgradeFeatures.mockRejectedValueOnce(new Error('busy'))
    render()
    await settle()
    expect(render().upgradeMigration).toBeNull()
    await settle()
    expect(render().featureIntro).toBeNull()
    shown.send()
    render()
    await settle()
    expect(render().featureIntro?.title).toBe('新功能')
    expect(api.consumeUpgradeFeatures).toHaveBeenCalledTimes(2)
    unmount()
  })
})

describe('launcher update offers and rail progress', () => {
  function updater() {
    const available = event<Partial<AppUpdateInfo>>()
    const state = event<Partial<AppUpdateState>>()
    const snapshot = Promise.withResolvers<Partial<AppUpdateState>>()
    const check = vi.fn()
    vi.stubGlobal('window', { api: {
      appUpdateHostNeeded: async () => false,
      appUpdateStatus: async () => ({ info: { version: '1' } }),
      onAppUpdateAvailable: available.subscribe,
      onAppUpdateState: state.subscribe,
      appUpdateState: () => snapshot.promise,
      appUpdateCheck: check
    } })
    const host = lifecycle.mount()
    const render = () => host.render(useLauncherUpdate)
    render()
    return { available, state, snapshot, check, render, unmount: host.unmount }
  }

  it('gives pushes priority over late snapshots and leaves a critical wait non-blocking', async () => {
    const { available, state, snapshot, render, unmount } = updater()
    available.send({ version: '2', critical: true })
    const waiting = { version: '2', phase: 'waitingForGame', critical: true } as const
    state.send(waiting)
    snapshot.resolve({ phase: 'idle' })
    await settle()
    expect(render().appUpdateState).toEqual(waiting)
    expect(render()).toMatchObject({ updateOffer: null, criticalUpdateError: false, completingHost: true })
    state.send({ ...waiting, phase: 'error' })
    expect(render().criticalUpdateError).toBe(true)
    unmount()
    expect(available.off).toHaveBeenCalledOnce()
    expect(state.off).toHaveBeenCalledOnce()
  })

  it('supersedes an old manual check and retries the shared check for the new channel', async () => {
    const { available, check, render, unmount } = updater()
    const old = Promise.withResolvers<unknown>()
    const stable = { channel: 'stable', hasUpdate: true, info: { version: '2' } }
    const beta = { channel: 'beta', hasUpdate: true, info: { version: '3-beta.1' } }
    check.mockReturnValueOnce(old.promise).mockResolvedValueOnce(stable).mockResolvedValueOnce(beta)
    const first = render().handleCheckUpdate('stable')
    render().changeUpdateChannel('beta')
    available.send(stable.info)
    expect(render().updateOffer).toBeNull()
    await settle()
    old.resolve(stable)
    await first
    expect(check).toHaveBeenCalledTimes(3)
    expect(render().updateOffer).toEqual(beta.info)
    render().dismissUpdate()
    expect(render()).toMatchObject({ appUpdate: beta.info, updateOffer: null, checkingUpdate: false })
    unmount()
  })
})

describe('launch handoff', () => {
  it('keeps the linked runtime key and only applies the window action to unowned ordinary launches', async () => {
    const api = {
      launchApp: vi.fn(async () => ({ ok: true, kevinHudStarted: true })),
      launchLinkedLaunch: async () => ({ ok: true, kevinHudStarted: true }),
      hideToTray: vi.fn(async () => undefined),
      stopApp: vi.fn(async () => ({ ok: true }))
    }
    vi.stubGlobal('window', { api })
    vi.stubGlobal('document', { querySelector: () => null })
    const entry = { id: 'game', launchEffect: 'none' } as AppEntry
    const host = lifecycle.mount()
    const actions = host.render(() => useAppLaunch({
      apps: [entry], current: entry, visible: true, afterLaunch: 'tray', refreshRunning: async () => []
    }))
    launch.handOff.mockResolvedValueOnce(true).mockResolvedValue(false)
    await actions.handleLaunch('game')
    await actions.handleLinkedLaunch('tool')
    await actions.handleStopLinked('tool')
    expect(launch.handOff).toHaveBeenNthCalledWith(1, launch.effect, 'game', true)
    expect(launch.handOff).toHaveBeenNthCalledWith(2, launch.effect, 'linked:tool', true)
    expect(api.stopApp).toHaveBeenCalledWith('linked:tool')
    expect(launch.effect.prepareHud).toHaveBeenCalledTimes(2)
    expect(api.hideToTray).not.toHaveBeenCalled()
    await actions.handleLaunch('game')
    expect(api.hideToTray).toHaveBeenCalledOnce()

    const pending = actions.handleLaunch('game')
    await actions.handleStop('game')
    await pending
    expect(launch.effect.cancel).toHaveBeenCalledOnce()
    expect(launch.handOff).toHaveBeenCalledTimes(3)
    expect(api.hideToTray).toHaveBeenCalledOnce()
    host.unmount()
  })
})
