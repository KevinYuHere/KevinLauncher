import { beforeEach, describe, expect, it, vi } from 'vitest'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import type { AddonId, AppEntry, UpdateInfo, UpdateStatus } from '../src/shared/types'

const adapters = vi.hoisted(() => ({
  endfieldInfo: vi.fn(),
  endfieldRun: vi.fn(),
  nteInfo: vi.fn(),
  nteRun: vi.fn(),
  identityInfo: vi.fn(),
  identityRun: vi.fn()
}))

vi.mock('../src/main/update/endfieldUpdate', () => ({
  getEndfieldUpdateInfo: adapters.endfieldInfo,
  runEndfieldUpdate: adapters.endfieldRun
}))
vi.mock('../src/main/update/nteUpdate', () => ({
  getNteUpdateInfo: adapters.nteInfo,
  runNteUpdate: adapters.nteRun
}))
vi.mock('../src/main/update/identityVUpdate', () => ({
  getIdentityVUpdateInfo: adapters.identityInfo,
  runIdentityVUpdate: adapters.identityRun
}))

import {
  getNativeGameUpdateInfo,
  hoyoUpdateGame,
  isHoYoUpdateAddon,
  isNativeGameAddon,
  runNativeGameUpdate,
  type NativeGameUpdateContext
} from '../src/main/update/nativeGameUpdate'

function app(addonId: AddonId, targetPath: string, gameDirectory: string | null = null): AppEntry {
  return {
    id: `app-${addonId}`,
    name: `fixture-${addonId}`,
    moduleLabel: null,
    gameDirectory,
    launchMethods: [{
      id: 'default',
      name: '启动',
      targetPath,
      arguments: '',
      workingDirectory: '',
      runAsAdmin: false
    }],
    defaultLaunchMethodId: 'default',
    addonId
  } as unknown as AppEntry
}

function info(game: AddonId, overrides: Partial<UpdateInfo> = {}): UpdateInfo {
  return {
    game,
    currentVersion: '1.0.0',
    latestVersion: '2.0.0',
    preDownloadVersion: null,
    hasUpdate: true,
    supported: true,
    mainSizeBytes: 1024,
    preDownloadSizeBytes: 0,
    ...overrides
  }
}

const userData = join(tmpdir(), 'kl-native-update-userdata')

beforeEach(() => {
  vi.clearAllMocks()
  adapters.endfieldInfo.mockResolvedValue(info('endfield'))
  adapters.nteInfo.mockResolvedValue(info('nte'))
  adapters.identityInfo.mockResolvedValue(info('identityv'))
  adapters.endfieldRun.mockResolvedValue(undefined)
  adapters.nteRun.mockResolvedValue(undefined)
  adapters.identityRun.mockResolvedValue(undefined)
})

describe('native update dispatch', () => {
  it('uses each game adapter with the configured directory', async () => {
    const endfieldDir = join(tmpdir(), 'kl-endfield')
    const nteDir = join(tmpdir(), 'kl-nte')
    const endfield = app('endfield', join(endfieldDir, 'Endfield.exe'), endfieldDir)
    const nte = app('nte', join(nteDir, 'HTGame.exe'), nteDir)
    const controller = new AbortController()

    await expect(getNativeGameUpdateInfo(endfield, userData, controller.signal))
      .resolves.toMatchObject({ game: 'endfield', hasUpdate: true })
    expect(adapters.endfieldInfo).toHaveBeenCalledWith(endfieldDir, controller.signal)
    expect(adapters.nteInfo).not.toHaveBeenCalled()

    await expect(getNativeGameUpdateInfo(nte, userData, controller.signal))
      .resolves.toMatchObject({ game: 'nte', hasUpdate: true })
    expect(adapters.nteInfo).toHaveBeenCalledWith(nteDir, controller.signal)
    expect(adapters.endfieldInfo).toHaveBeenCalledTimes(1)
  })

  it('forwards explicit detail/fresh/background options while keeping the third signal', async () => {
    const endfieldDir = join(tmpdir(), 'kl-endfield-options')
    const endfield = app('endfield', join(endfieldDir, 'Endfield.exe'), endfieldDir)
    const controller = new AbortController()

    await getNativeGameUpdateInfo(endfield, userData, controller.signal, {
      detail: true,
      fresh: true
    })
    expect(adapters.endfieldInfo).toHaveBeenLastCalledWith(
      endfieldDir,
      controller.signal,
      { detail: true, fresh: true }
    )

    await getNativeGameUpdateInfo(endfield, userData, undefined, { detail: false, fresh: false })
    expect(adapters.endfieldInfo).toHaveBeenLastCalledWith(
      endfieldDir,
      undefined,
      { background: true }
    )

    const idv = app('identityv', join(tmpdir(), 'idv-options', 'idv-login.exe'))
    await getNativeGameUpdateInfo(idv, userData, undefined, { detail: true, fresh: true })
    expect(adapters.identityInfo).toHaveBeenLastCalledWith(idv, userData, undefined)
  })

  it('checks Identity V with the real entry and never opens an installer during a check', async () => {
    const tool = join(tmpdir(), 'idv-login', 'idv-login.exe')
    const entry = app('identityv', tool)
    adapters.identityInfo.mockResolvedValue(info('identityv', {
      installerReady: true,
      mainRemainingBytes: 0,
      message: '安装包已下载并校验，可直接打开。'
    }))
    const controller = new AbortController()

    const result = await getNativeGameUpdateInfo(entry, userData, controller.signal)

    expect(adapters.identityInfo).toHaveBeenCalledWith(entry, userData, controller.signal)
    expect(adapters.identityRun).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      game: 'identityv', installerReady: true, mainRemainingBytes: 0
    })
  })

  it('allows Identity V when only its launcher is configured and the game directory is absent', async () => {
    const entry = app('identityv', 'idv-login.exe')
    await getNativeGameUpdateInfo(entry, userData)
    expect(adapters.identityInfo).toHaveBeenCalledWith(entry, userData, undefined)
  })

  it('turns a mismatched adapter result into an explicit unsupported result', async () => {
    const entry = app('endfield', join(tmpdir(), 'endfield', 'Endfield.exe'))
    adapters.endfieldInfo.mockResolvedValue(info('nte'))

    const result = await getNativeGameUpdateInfo(entry, userData)

    expect(result).toMatchObject({ game: 'endfield', supported: false, hasUpdate: false })
    expect(result.message).toContain('不匹配')
  })

  it('rejects impossible package sizes instead of displaying a fake total', async () => {
    const entry = app('endfield', join(tmpdir(), 'endfield', 'Endfield.exe'))
    adapters.endfieldInfo.mockResolvedValue(info('endfield', { mainSizeBytes: Number.NaN }))

    const result = await getNativeGameUpdateInfo(entry, userData)

    expect(result.supported).toBe(false)
    expect(result.message).toContain('更新包大小')
  })

  it('dispatches a run to exactly one adapter with the shared context', async () => {
    const directory = join(tmpdir(), 'kl-nte')
    const entry = app('nte', join(directory, 'HTGame.exe'), directory)
    const controller = new AbortController()
    const onProgress = vi.fn<(progress: Partial<UpdateStatus>) => void>()
    const context: NativeGameUpdateContext = {
      directory,
      userData,
      mode: 'update',
      signal: controller.signal,
      onProgress,
      entry
    }

    await runNativeGameUpdate(context)

    expect(adapters.nteRun).toHaveBeenCalledWith(context)
    expect(adapters.endfieldRun).not.toHaveBeenCalled()
    expect(adapters.identityRun).not.toHaveBeenCalled()
  })

  it('runs the Identity V updater independently so a cached installer can be opened again', async () => {
    const tool = join(tmpdir(), 'idv-login', 'idv-login.exe')
    const entry = app('identityv', tool)
    const context: NativeGameUpdateContext = {
      directory: dirname(tool),
      userData,
      mode: 'update',
      signal: new AbortController().signal,
      onProgress: vi.fn(),
      entry
    }

    await runNativeGameUpdate(context)

    expect(adapters.identityRun).toHaveBeenCalledWith(context)
    expect(adapters.endfieldRun).not.toHaveBeenCalled()
    expect(adapters.nteRun).not.toHaveBeenCalled()
  })

  it('does not touch an adapter when the task is already cancelled', async () => {
    const entry = app('endfield', join(tmpdir(), 'endfield', 'Endfield.exe'))
    const controller = new AbortController()
    controller.abort()

    await expect(runNativeGameUpdate({
      directory: dirname(entry.launchMethods[0].targetPath),
      userData,
      mode: 'update',
      signal: controller.signal,
      onProgress: vi.fn(),
      entry
    })).rejects.toThrow()

    expect(adapters.endfieldRun).not.toHaveBeenCalled()
    expect(adapters.nteRun).not.toHaveBeenCalled()
    expect(adapters.identityRun).not.toHaveBeenCalled()
  })

  it('rejects Identity V pre-download and runs without a real entry', async () => {
    const entry = app('identityv', join(tmpdir(), 'idv-login', 'idv-login.exe'))
    const controller = new AbortController()

    await expect(runNativeGameUpdate({
      directory: dirname(entry.launchMethods[0].targetPath),
      userData,
      mode: 'preDownload',
      signal: controller.signal,
      onProgress: vi.fn(),
      entry
    })).rejects.toThrow('不支持预下载')

    await expect(runNativeGameUpdate({
      directory: dirname(entry.launchMethods[0].targetPath),
      userData,
      mode: 'update',
      signal: controller.signal,
      onProgress: vi.fn()
    })).rejects.toThrow('缺少应用信息')

    expect(adapters.identityRun).not.toHaveBeenCalled()
  })

  it('keeps miHoYo/Petit Planet and native add-ons on disjoint routes', () => {
    expect(isHoYoUpdateAddon('petitplanet')).toBe(true)
    expect(hoyoUpdateGame('petitplanet')).toBe('petitplanet')
    expect(isNativeGameAddon('petitplanet')).toBe(false)

    for (const game of ['endfield', 'nte', 'identityv']) {
      expect(isNativeGameAddon(game)).toBe(true)
      expect(isHoYoUpdateAddon(game)).toBe(false)
      expect(hoyoUpdateGame(game)).toBeNull()
    }
    expect(isNativeGameAddon('arknights')).toBe(false)
    expect(isHoYoUpdateAddon('arknights')).toBe(false)
  })
})
