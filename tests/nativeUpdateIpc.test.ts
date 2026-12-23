import { beforeEach, describe, expect, it, vi } from 'vitest'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import type { AddonId, AppEntry, UpdateInfo, UpdateStatus } from '../src/shared/types'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  load: vi.fn(),
  getNative: vi.fn(),
  getHoYo: vi.fn(),
  getArknights: vi.fn(),
  invalidate: vi.fn(),
  start: vi.fn(),
  cancel: vi.fn(),
  status: vi.fn(),
  simulate: vi.fn(),
  onProgress: vi.fn()
}))

vi.mock('electron', () => ({
  app: { getPath: () => 'C:/kl-user-data' }
}))
vi.mock('../src/main/ipc/access', () => ({
  handleIpc: (channel: string, handler: (...args: unknown[]) => unknown) => mocks.handlers.set(channel, handler)
}))
vi.mock('../src/main/services/appStore', () => ({ AppStore: { findApp: mocks.load } }))
vi.mock('../src/main/services/appVersion', () => ({ currentAppVersion: () => '3.0.0' }))
vi.mock('../src/main/services/buildIdentity', () => ({ trialBuild: false }))
vi.mock('../src/main/ipc/context', () => ({
  getUpdatePreview: () => undefined,
  updates: {
    onProgress: mocks.onProgress,
    start: mocks.start,
    cancel: mocks.cancel,
    status: mocks.status,
    simulate: mocks.simulate
  }
}))
vi.mock('../src/main/update/hoyoplay', () => ({
  getHoYoUpdateInfo: mocks.getHoYo,
  invalidateHoYoUpdateInfo: mocks.invalidate
}))
vi.mock('../src/main/update/hoyoNetwork', () => ({
  withHoYoNetwork: async (
    _userData: string,
    _role: string,
    task: () => Promise<UpdateInfo>
  ) => task()
}))
vi.mock('../src/main/update/arknightsUpdate', () => ({
  getArknightsUpdateInfo: mocks.getArknights
}))
vi.mock('../src/main/update/nativeGameUpdate', () => {
  const native = new Set(['endfield', 'nte', 'identityv'])
  const hoyo = new Set(['genshin', 'starrail', 'zzz', 'petitplanet'])
  return {
    getNativeGameUpdateInfo: mocks.getNative,
    isNativeGameAddon: (value: unknown) => typeof value === 'string' && native.has(value),
    isIdentityVAddon: (value: unknown) => value === 'identityv',
    isHoYoUpdateAddon: (value: unknown) => typeof value === 'string' && hoyo.has(value),
    hoyoUpdateGame: (value: unknown) =>
      typeof value === 'string' && hoyo.has(value) ? value : null
  }
})

import { registerUpdateIpc } from '../src/main/ipc/update'
import { nativeDetailKey, scanNativeUpdateDetail } from '../src/main/update/nativeUpdateCheck'

function app(addonId: AddonId | null, target = join(tmpdir(), 'games', 'game.exe'), gameDirectory: string | null = null): AppEntry {
  return {
    id: String(addonId ?? 'plain'),
    name: `fixture-${addonId ?? 'plain'}`,
    moduleLabel: null,
    gameDirectory,
    launchMethods: [{
      id: 'default',
      name: '启动',
      targetPath: target,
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
    mainSizeBytes: 100,
    preDownloadSizeBytes: 0,
    ...overrides
  }
}

const entries = {
  petitplanet: app('petitplanet', join(tmpdir(), 'petitplanet', 'PetitPlanet.exe')),
  endfield: app('endfield', join(tmpdir(), 'endfield', 'Endfield.exe')),
  identityv: app('identityv', join(tmpdir(), 'idv-login', 'idv-login.exe')),
  arknights: app('arknights', join(tmpdir(), 'arknights', 'Arknights.exe')),
  plain: app(null)
}

const call = async (channel: string, ...args: unknown[]): Promise<unknown> =>
  mocks.handlers.get(channel)!(null, ...args)

beforeEach(() => {
  vi.clearAllMocks()
  mocks.handlers.clear()
  mocks.load.mockImplementation(async id => Object.values(entries).find(entry => entry.id === id))
  mocks.getHoYo.mockResolvedValue(info('petitplanet'))
  mocks.getNative.mockImplementation(async (entry: AppEntry) => info(entry.addonId as AddonId))
  mocks.getArknights.mockResolvedValue(info('arknights'))
  mocks.status.mockReturnValue({
    appId: 'unused', phase: 'idle', progress: 0, downloadedBytes: 0, totalBytes: 0
  } satisfies UpdateStatus)
  registerUpdateIpc()
})

describe('update IPC entry cases', () => {
  it('routes Petit Planet through the existing HoYoPlay check with only real boolean flags', async () => {
    const result = await call('update:info', 'petitplanet', true, 'yes')
    const entry = entries.petitplanet
    const directory = dirname(entry.launchMethods[0].targetPath)

    expect(mocks.getHoYo).toHaveBeenCalledWith('petitplanet', directory, {
      detail: true,
      fresh: false
    })
    expect(mocks.getNative).not.toHaveBeenCalled()
    expect(result).toMatchObject({ game: 'petitplanet' })
  })

  it('routes Endfield and NTE to their native service with the real AppStore entry', async () => {
    await call('update:info', 'endfield')
    expect(mocks.getNative).toHaveBeenCalledWith(entries.endfield, 'C:/kl-user-data')
    expect(mocks.getHoYo).not.toHaveBeenCalled()
    expect(mocks.getArknights).not.toHaveBeenCalled()
  })

  it('forwards explicit detail/fresh flags to native checks without changing the bare call', async () => {
    await call('update:info', 'endfield', true, true)
    expect(mocks.getNative).toHaveBeenLastCalledWith(
      entries.endfield,
      'C:/kl-user-data',
      undefined,
      { detail: true, fresh: true }
    )

    await call('update:info', 'endfield', false, false)
    expect(mocks.getNative).toHaveBeenLastCalledWith(
      entries.endfield,
      'C:/kl-user-data',
      undefined,
      { detail: false, fresh: false }
    )

    await call('update:info', 'endfield')
    expect(mocks.getNative).toHaveBeenLastCalledWith(entries.endfield, 'C:/kl-user-data')
  })

  it('checks Identity V even when only idv-login is configured and no game directory exists', async () => {
    mocks.getNative.mockResolvedValue(info('identityv', { installerReady: true }))
    const result = await call('update:info', 'identityv')

    expect(mocks.getNative).toHaveBeenCalledWith(entries.identityv, 'C:/kl-user-data')
    expect(result).toMatchObject({ game: 'identityv', installerReady: true })
  })

  it('reports a plain app as unsupported without consulting any game service', async () => {
    const result = await call('update:info', 'plain')
    expect(result).toMatchObject({ supported: false })
    expect(mocks.getNative).not.toHaveBeenCalled()
    expect(mocks.getHoYo).not.toHaveBeenCalled()
    expect(mocks.getArknights).not.toHaveBeenCalled()
  })

  it('keeps the Arknights pipeline separate from Petit Planet and native games', async () => {
    await call('update:info', 'arknights')
    expect(mocks.getArknights).toHaveBeenCalledWith(dirname(entries.arknights.launchMethods[0].targetPath))
    expect(mocks.getHoYo).not.toHaveBeenCalled()
    expect(mocks.getNative).not.toHaveBeenCalled()
  })

  it('starts a task from the real store entry and invalidates only a miHoYo scan', async () => {
    const entry = entries.petitplanet
    const directory = dirname(entry.launchMethods[0].targetPath)
    await call('update:start', 'petitplanet', 'update')

    expect(mocks.invalidate).toHaveBeenCalledWith(directory)
    expect(mocks.start).toHaveBeenCalledWith('petitplanet', 'update', 'petitplanet', directory, entry)

    const endfieldDir = dirname(entries.endfield.launchMethods[0].targetPath)
    await call('update:start', 'endfield', 'update')
    expect(mocks.invalidate).toHaveBeenCalledTimes(1)
    expect(mocks.start).toHaveBeenCalledWith('endfield', 'update', 'endfield', endfieldDir, entries.endfield)
  })

  it('accepts an Identity V task with only the selected launcher (missing game install is irrelevant)', async () => {
    const entry = entries.identityv
    const directory = dirname(entry.launchMethods[0].targetPath)
    await call('update:start', 'identityv', 'update')

    expect(mocks.start).toHaveBeenCalledWith('identityv', 'update', 'identityv', directory, entry)
  })

  it('rejects forged mode/app inputs without touching the task manager', async () => {
    await expect(call('update:start', 'petitplanet', 'download')).rejects.toThrow('无效的更新方式')
    await expect(call('update:start', 42, 'update')).rejects.toThrow('无效的应用')
    await expect(call('update:info', 'removed')).rejects.toThrow('应用不存在')
    expect(mocks.start).not.toHaveBeenCalled()
    expect(mocks.getHoYo).not.toHaveBeenCalled()
  })

  it('cancels a task and invalidates the remembered target only for miHoYo', async () => {
    await call('update:info', 'petitplanet')
    await call('update:cancel', 'petitplanet')
    expect(mocks.invalidate).toHaveBeenCalledWith(dirname(entries.petitplanet.launchMethods[0].targetPath))
    expect(mocks.cancel).toHaveBeenCalledWith('petitplanet')

    mocks.invalidate.mockClear()
    await call('update:info', 'identityv')
    await call('update:cancel', 'identityv')
    expect(mocks.invalidate).not.toHaveBeenCalled()
    expect(mocks.cancel).toHaveBeenCalledWith('identityv')
  })

  it('returns the task status for the requested app', async () => {
    mocks.status.mockReturnValue({
      appId: 'petitplanet', phase: 'paused', progress: 0.4,
      downloadedBytes: 4, totalBytes: 10
    } satisfies UpdateStatus)
    await expect(call('update:status', 'petitplanet')).resolves.toMatchObject({
      appId: 'petitplanet', phase: 'paused'
    })
  })

  it('preserves an unrelated installation’s verified estimate across a native update', async () => {
    const own = dirname(entries.endfield.launchMethods[0].targetPath)
    const other = join(tmpdir(), 'unrelated-nte-install')
    const scan = vi.fn(async () => ({ mainRemainingBytes: 17 }))
    const get = (game: string, directory: string) =>
      scanNativeUpdateDetail(nativeDetailKey(game, directory, 1), directory, false, undefined, scan)
    await get('endfield', own)
    await get('nte', other)
    await call('update:start', 'endfield', 'update')
    await get('nte', other)
    expect(scan).toHaveBeenCalledTimes(2)
    await get('endfield', own)
    expect(scan).toHaveBeenCalledTimes(3)
  })
})
