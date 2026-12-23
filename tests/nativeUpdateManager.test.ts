import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddonId, AppEntry, UpdateStatus } from '../src/shared/types'

const mocks = vi.hoisted(() => ({
  runNative: vi.fn()
}))

const nativeIds = new Set(['endfield', 'nte', 'identityv'])
const hoyoIds = new Set(['genshin', 'starrail', 'zzz', 'petitplanet'])

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => 'C:/kl-user-data',
    getAppPath: () => '.',
    getVersion: () => '3.0.0'
  }
}))
vi.mock('../src/main/services/logger', () => ({ log: vi.fn() }))
vi.mock('../src/main/workers/sophonWorker?modulePath', () => ({ default: 'sophon' }))
vi.mock('../src/main/workers/arknightsWorker?modulePath', () => ({ default: 'arknights' }))
vi.mock('../src/main/update/nativeGameUpdate', () => ({
  isNativeGameAddon: (value: unknown) => typeof value === 'string' && nativeIds.has(value),
  isIdentityVAddon: (value: unknown) => value === 'identityv',
  isHoYoUpdateAddon: (value: unknown) => typeof value === 'string' && hoyoIds.has(value),
  hoyoUpdateGame: (value: unknown) =>
    typeof value === 'string' && hoyoIds.has(value) ? value : null,
  runNativeGameUpdate: mocks.runNative
}))

import { UpdateManager } from '../src/main/update/updateManager'

function app(addonId: AddonId, targetPath: string, gameDirectory: string | null = null): AppEntry {
  return {
    id: `app-${addonId}-${Math.random().toString(36).slice(2)}`,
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

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

let root = ''

beforeEach(async () => {
  vi.clearAllMocks()
  mocks.runNative.mockResolvedValue(undefined)
  root = await fs.mkdtemp(join(tmpdir(), 'kl-native-manager-'))
})

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

describe('native update task orchestration', () => {
  it('routes Petit Planet through the existing HoYoPlay pipeline, never a native adapter', async () => {
    const manager = new UpdateManager()
    type HoYoRun = (id: string, mode: string, game: string, dir: string) => Promise<void>
    const runHoYo = vi.spyOn(manager as unknown as { runHoYo: HoYoRun }, 'runHoYo')
      .mockResolvedValue(undefined)
    const directory = join(root, 'petitplanet')
    await fs.mkdir(directory)

    await manager.start('petit', 'update', 'petitplanet', directory)

    expect(runHoYo).toHaveBeenCalledOnce()
    expect(runHoYo.mock.calls[0][2]).toBe('petitplanet')
    expect(mocks.runNative).not.toHaveBeenCalled()
    expect(manager.status('petit')).toMatchObject({ phase: 'done', mode: 'update' })
  })

  it('routes Endfield/NTE to the native dispatcher and never enters the HoYo downloader', async () => {
    const manager = new UpdateManager()
    type HoYoRun = (id: string, mode: string, game: string, dir: string) => Promise<void>
    const runHoYo = vi.spyOn(manager as unknown as { runHoYo: HoYoRun }, 'runHoYo')
      .mockResolvedValue(undefined)
    const directory = join(root, 'endfield')
    await fs.mkdir(directory)
    const entry = app('endfield', join(directory, 'Endfield.exe'), directory)

    await manager.start('endfield-app', 'update', 'endfield', directory, entry)

    expect(runHoYo).not.toHaveBeenCalled()
    expect(mocks.runNative).toHaveBeenCalledOnce()
    expect(mocks.runNative.mock.calls[0][0]).toMatchObject({
      directory,
      userData: 'C:/kl-user-data',
      mode: 'update',
      entry
    })
    expect(manager.status('endfield-app')).toMatchObject({ phase: 'done', progress: 1 })
  })

  it('forwards real progress but never lets an adapter change the app id or mode', async () => {
    const manager = new UpdateManager()
    const listener = vi.fn()
    manager.onProgress(listener)
    mocks.runNative.mockImplementation(async (context: {
      onProgress: (status: Record<string, unknown>) => void
    }) => {
      context.onProgress({
        appId: 'forged',
        mode: 'preDownload',
        phase: 'downloading',
        progress: 0.5,
        downloadedBytes: 50,
        totalBytes: 100,
        message: 'half'
      })
      context.onProgress({ phase: 'extracting', progress: 0.75, message: 'writing' })
    })
    const directory = join(root, 'progress')
    await fs.mkdir(directory)
    const entry = app('nte', join(directory, 'HTGame.exe'), directory)

    await manager.start('progress-app', 'update', 'nte', directory, entry)

    expect(listener).toHaveBeenCalledWith(expect.objectContaining({
      appId: 'progress-app',
      mode: 'update',
      phase: 'downloading',
      progress: 0.5,
      downloadedBytes: 50,
      totalBytes: 100,
      message: 'half'
    }))
    for (const [status] of listener.mock.calls) {
      expect((status as { appId: string }).appId).toBe('progress-app')
      expect((status as { mode?: string }).mode).toBe('update')
    }
    expect(manager.status('progress-app')).toMatchObject({
      appId: 'progress-app',
      phase: 'done',
      progress: 1,
      mode: 'update'
    })
  })

  it('surfaces the adapter checking phase and ignores an early done until the adapter returns', async () => {
    const manager = new UpdateManager()
    const events: UpdateStatus[] = []
    manager.onProgress(status => events.push({ ...status }))
    const hold = deferred()
    mocks.runNative.mockImplementation(async (context: {
      onProgress: (partial: Partial<UpdateStatus>) => void
    }) => {
      context.onProgress({
        phase: 'checking', progress: 0.25, message: '正在检查本地游戏文件…'
      })
      context.onProgress({
        phase: 'done', progress: 1, downloadedBytes: 0, totalBytes: 0, message: '完成'
      })
      await hold.promise
      context.onProgress({ phase: 'downloading', progress: 0.5, downloadedBytes: 50, totalBytes: 100 })
      context.onProgress({ phase: 'extracting', progress: 0.75, message: '正在校验更新文件…' })
    })
    const directory = join(root, 'checking')
    await fs.mkdir(directory)
    const entry = app('nte', join(directory, 'HTGame.exe'), directory)

    const task = manager.start('checking-app', 'update', 'nte', directory, entry)
    await vi.waitFor(() => expect(manager.status('checking-app')).toMatchObject({
      phase: 'checking', progress: 0.25, message: '正在检查本地游戏文件…'
    }))
    // The adapter's early done is not a task completion: the manager still owns
    // the run and keeps the checking phase visible until the adapter returns.
    expect(manager.status('checking-app').phase).not.toBe('done')

    hold.resolve()
    await task

    const phases = events.map(event => event.phase)
    expect(phases).toContain('checking')
    expect(phases).toContain('downloading')
    expect(phases).toContain('extracting')
    expect(phases.at(-1)).toBe('done')
    // The only done is the manager's final phase after the adapter returned.
    expect(phases.filter(phase => phase === 'done')).toHaveLength(1)
    expect(manager.status('checking-app')).toMatchObject({
      phase: 'done', progress: 1, mode: 'update'
    })
  })

  it('lets Identity V run without a game directory and ignores a stale install path', async () => {
    const manager = new UpdateManager()
    const tool = join(root, 'idv-login.exe')
    const entry = app('identityv', tool)

    await manager.start('idv-empty', 'update', 'identityv', '', entry)
    expect(mocks.runNative.mock.calls[0][0]).toMatchObject({
      directory: '', mode: 'update', entry
    })

    const missing = join(root, 'removed-game-directory')
    await manager.start('idv-missing', 'update', 'identityv', missing, entry)
    expect(mocks.runNative.mock.calls[1][0]).toMatchObject({
      directory: missing, mode: 'update', entry
    })
    expect(manager.status('idv-missing').phase).toBe('done')
  })

  it('rejects Identity V pre-download before creating a task', async () => {
    const manager = new UpdateManager()
    const entry = app('identityv', join(root, 'idv-login.exe'))

    await expect(manager.start('idv', 'preDownload', 'identityv', '', entry))
      .rejects.toThrow('不支持预下载')
    expect(mocks.runNative).not.toHaveBeenCalled()
    expect(manager.status('idv').phase).toBe('idle')
  })

  it('cancels and drains the same directory before starting a different mode', async () => {
    const manager = new UpdateManager()
    const firstRun = deferred()
    const signals: AbortSignal[] = []
    const events: UpdateStatus[] = []
    manager.onProgress(status => events.push({ ...status }))
    mocks.runNative.mockImplementation(async (context: { signal: AbortSignal }) => {
      signals.push(context.signal)
      if (signals.length === 1) {
        await firstRun.promise
        context.signal.throwIfAborted()
      }
    })
    const directory = join(root, 'serialized')
    await fs.mkdir(directory)
    const entry = app('endfield', join(directory, 'Endfield.exe'), directory)

    const first = manager.start('first', 'update', 'endfield', directory, entry)
    await vi.waitFor(() => expect(mocks.runNative).toHaveBeenCalledTimes(1))
    const firstTaskId = manager.status('first').taskId
    if (!firstTaskId) throw new Error('first task has no task id')
    const second = manager.start('second', 'preDownload', 'endfield', directory, entry)
    await vi.waitFor(() => expect(signals[0].aborted).toBe(true))
    expect(mocks.runNative).toHaveBeenCalledTimes(1)

    firstRun.resolve()
    await Promise.all([first, second])

    // Both launcher entries for one installation always expose the newest task,
    // so status('first') no longer describes the first run after the second
    // task has claimed the installation. Track each task by its task id.
    const secondTaskId = manager.status('second').taskId
    if (!secondTaskId) throw new Error('second task has no task id')
    expect(secondTaskId).not.toBe(firstTaskId)
    const phasesFor = (taskId: string): UpdateStatus['phase'][] =>
      events.filter(event => event.taskId === taskId).map(event => event.phase)

    const firstPhases = phasesFor(firstTaskId)
    expect(firstPhases.length).toBeGreaterThan(0)
    expect(firstPhases[0]).toBe('downloading')
    expect(firstPhases.at(-1)).toBe('paused')
    expect(firstPhases).not.toContain('done')
    const secondPhases = phasesFor(secondTaskId)
    expect(secondPhases[0]).toBe('downloading')
    expect(secondPhases).toContain('done')
    expect(secondPhases.at(-1)).toBe('done')
    expect(manager.status('first')).toMatchObject({ taskId: secondTaskId, phase: 'done' })
    expect(manager.status('second')).toMatchObject({ taskId: secondTaskId, phase: 'done' })
    expect(mocks.runNative).toHaveBeenCalledTimes(2)
  })

  it('does not mark a task done when its adapter ignores cancellation', async () => {
    const manager = new UpdateManager()
    const hold = deferred()
    const events: UpdateStatus[] = []
    manager.onProgress(status => events.push({ ...status }))
    mocks.runNative.mockImplementation(async (context: {
      onProgress: (partial: Partial<UpdateStatus>) => void
    }) => {
      await hold.promise
      // Deliberately ignore context.signal and claim done, like a
      // non-cooperative adapter that does not honour cancellation.
      context.onProgress({ phase: 'done', progress: 1, message: '完成' })
    })
    const directory = join(root, 'ignored-abort')
    await fs.mkdir(directory)
    const entry = app('endfield', join(directory, 'Endfield.exe'), directory)

    const task = manager.start('ignored-abort', 'update', 'endfield', directory, entry)
    await vi.waitFor(() => expect(mocks.runNative).toHaveBeenCalledOnce())
    const taskId = manager.status('ignored-abort').taskId
    if (!taskId) throw new Error('task has no task id')
    manager.cancel('ignored-abort')
    hold.resolve()
    await task

    expect(manager.status('ignored-abort')).toMatchObject({
      appId: 'ignored-abort', taskId, mode: 'update', phase: 'paused', message: '已暂停'
    })
    const taskEvents = events.filter(event => event.taskId === taskId)
    expect(taskEvents.some(event => event.phase === 'done')).toBe(false)
    expect(taskEvents.at(-1)?.phase).toBe('paused')
  })

  it('requires a real entry for native games and rejects unknown add-ons before any downloader', async () => {
    const manager = new UpdateManager()
    type HoYoRun = (...args: unknown[]) => Promise<void>
    const runHoYo = vi.spyOn(manager as unknown as { runHoYo: HoYoRun }, 'runHoYo')
    const directory = join(root, 'missing-entry')
    await fs.mkdir(directory)

    await expect(manager.start('no-entry', 'update', 'endfield', directory))
      .rejects.toThrow('缺少应用信息')
    await expect(manager.start('unknown', 'update', 'bogus' as AddonId, directory))
      .rejects.toThrow('暂不支持')

    expect(runHoYo).not.toHaveBeenCalled()
    expect(mocks.runNative).not.toHaveBeenCalled()
    expect(manager.status('unknown').phase).toBe('idle')
  })
})
