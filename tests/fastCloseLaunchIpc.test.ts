import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { Runtime, BACKGROUND_POLL_INTERVAL_MS, FOREGROUND_POLL_INTERVAL_MS } from '../src/main/services/runtime'
import type { ProcessIdentity } from '../src/main/services/processTree'

/**
 * Exercises the real launch entry point (`apps:launch`) against the real
 * Runtime. Launcher.launch and AppStore are the only fakes: everything between
 * the IPC handler, Runtime.start, listRunning and the second launch is the
 * production path, including the wrapper/hand-off classification.
 */

const at = Date.parse('2026-12-05T10:00:00Z')
const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  load: vi.fn(),
  launch: vi.fn(),
  processes: [] as unknown[],
  runtime: null as unknown
}))
const tempDirs: string[] = []

vi.mock('electron', () => ({
  app: { getPath: () => '' },
  BrowserWindow: { fromWebContents: vi.fn() },
  ipcMain: { handle: vi.fn() },
  shell: { openPath: vi.fn() }
}))
vi.mock('../src/main/ipc/access', () => ({
  handleIpc: (channel: string, handler: (...args: unknown[]) => unknown) => mocks.handlers.set(channel, handler)
}))
vi.mock('../src/main/ipc/context', () => ({
  get runtime() { return mocks.runtime },
  updates: { isUpdatingInstall: vi.fn(async () => false) },
  playTime: { load: vi.fn(), totalsMap: vi.fn(() => ({})), summary: vi.fn(() => ({})) }
}))
vi.mock('../src/main/ipc/kevinHud', () => ({
  prepareAppLaunchHud: vi.fn(async () => false),
  prepareLinkedLaunchHud: vi.fn(async () => false)
}))
vi.mock('../src/main/services/appStore', () => ({
  AppStore: { load: mocks.load, linkedLaunches: vi.fn(async () => []) }
}))
vi.mock('../src/main/services/launcher', () => ({
  Launcher: { launch: mocks.launch }
}))
vi.mock('../src/main/services/logger', () => ({ log: vi.fn() }))

import { registerLaunchIpc } from '../src/main/ipc/launch'

const item = (pid: number, ppid: number, executable: string, createdAt: number): ProcessIdentity =>
  // Native basename keeps the fixture portable: on POSIX the temp path uses
  // forward slashes, while production basename checks use the Windows ABI.
  ({ pid, ppid, executable, createdAt, name: basename(executable) })

beforeEach(() => {
  mocks.processes = []
  mocks.runtime = new Runtime({
    snapshot: vi.fn(async () => mocks.processes as ProcessIdentity[]),
    dispose: vi.fn(async () => {})
  })
})

afterEach(async () => {
  await (mocks.runtime as Runtime | null)?.dispose()
  mocks.runtime = null
  vi.useRealTimers()
  vi.clearAllMocks()
  for (const dir of tempDirs.splice(0)) await fs.rm(dir, { recursive: true, force: true })
})

async function tempRoot(prefix = 'kl-fastclose-'): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), prefix)))
  tempDirs.push(root)
  return root
}

function entryFor(root: string, addonId: string, target: string, monitor: string[]): unknown {
  return {
    id: 'app-1',
    name: '游戏',
    addonId,
    gameDirectory: root,
    monitorProcessNames: monitor,
    environmentVariables: {},
    launchMethods: [{
      id: 'm1', name: '默认', targetPath: target, arguments: '', workingDirectory: root, runAsAdmin: false
    }],
    defaultLaunchMethodId: 'm1'
  }
}

async function invokeLauncher(): Promise<{ result: unknown; list: () => Promise<unknown> }> {
  registerLaunchIpc()
  const launch = mocks.handlers.get('apps:launch')!
  const list = mocks.handlers.get('runtime:list')!
  const event = { sender: { isDestroyed: () => true } }
  const result = await launch(event, 'app-1')
  return { result, list: () => Promise.resolve(list(event)) }
}

describe('apps:launch fast-close recovery', () => {
  it('returns the button to idle after a confirmed direct game closes immediately', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    const root = await tempRoot()
    const gamePath = join(root, 'YuanShen.exe')
    const game = item(1000, 1, gamePath, at)
    mocks.processes = [game]
    mocks.load.mockResolvedValue({ apps: [entryFor(root, 'genshin', gamePath, ['YuanShen.exe'])] })
    mocks.launch.mockResolvedValue({
      ok: true, pid: game.pid, elevated: false, confirmation: 'started',
      observation: { requestedAt: at, spawnedAt: at, rootExecutable: gamePath, monitorDirectory: root, indirect: false }
    })

    const { result, list } = await invokeLauncher()
    expect(result).toMatchObject({ ok: true, pid: game.pid })
    await vi.advanceTimersByTimeAsync(0)
    expect(await list()).toMatchObject([{ appId: 'app-1', confirmed: true, starting: false }])

    mocks.processes = []
    // A confirmed bound game uses the slower background cadence.
    await vi.advanceTimersByTimeAsync(BACKGROUND_POLL_INTERVAL_MS)
    expect(await list()).toEqual([])

    // An explicit relaunch after the quick close must be accepted.
    const next = item(2000, 1, gamePath, at + 10_000)
    mocks.processes = [next]
    mocks.launch.mockResolvedValue({
      ok: true, pid: next.pid, elevated: false, confirmation: 'started',
      observation: { requestedAt: at + 10_000, spawnedAt: at + 10_000, rootExecutable: gamePath, monitorDirectory: root }
    })
    const second = await invokeLauncher()
    expect(second.result).toMatchObject({ ok: true, pid: next.pid })
  })

  it('keeps an official launcher hand-off alive and hides only its starting label', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    const root = await tempRoot()
    const launcherPath = join(root, 'Launcher.exe')
    const gamePath = join(root, 'Endfield.exe')
    const launcher = item(3000, 1, launcherPath, at)
    mocks.processes = [launcher]
    mocks.load.mockResolvedValue({ apps: [entryFor(root, 'endfield', launcherPath, ['Endfield.exe'])] })
    mocks.launch.mockResolvedValue({
      ok: true, pid: launcher.pid, elevated: false, confirmation: 'started',
      observation: { requestedAt: at, spawnedAt: at, rootExecutable: launcherPath, monitorDirectory: root, indirect: false }
    })

    const { result, list } = await invokeLauncher()
    expect(result).toMatchObject({ ok: true, pid: launcher.pid })
    await vi.advanceTimersByTimeAsync(0)
    // The wrapper is not the game: no false "running", only "starting".
    expect(await list()).toMatchObject([{ appId: 'app-1', confirmed: false, starting: true }])

    // The user closed the game before any scan saw it, and the launcher exited
    // too. The pending presentation ends immediately; the hand-off still waits
    // for a late real game instead of being cancelled.
    mocks.processes = []
    await vi.advanceTimersByTimeAsync(FOREGROUND_POLL_INTERVAL_MS)
    expect(await list()).toMatchObject([{ appId: 'app-1', confirmed: false, starting: false }])

    const game = item(3001, 3000, gamePath, at + 2_000)
    mocks.processes = [game]
    await vi.advanceTimersByTimeAsync(FOREGROUND_POLL_INTERVAL_MS)
    expect(await list()).toMatchObject([{ appId: 'app-1', confirmed: true, starting: false, pids: [game.pid] }])
  })

  it('replaces a no-PID hand-off after its bounded starting window', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    const root = await tempRoot()
    const gamePath = join(root, '游戏 游戏.exe')
    mocks.processes = []
    mocks.load.mockResolvedValue({ apps: [entryFor(root, 'genshin', join(root, 'start.lnk'), ['游戏 游戏.exe'])] })
    mocks.launch.mockResolvedValue({
      ok: true, pid: null, elevated: false, confirmation: 'requested',
      observation: { requestedAt: at, spawnedAt: at, targetExecutable: gamePath, monitorDirectory: root, indirect: true }
    })

    const { result, list } = await invokeLauncher()
    expect(result).toMatchObject({ ok: true, pid: null })
    await vi.advanceTimersByTimeAsync(0)
    expect(await list()).toMatchObject([{ appId: 'app-1', confirmed: false, starting: true }])

    await vi.advanceTimersByTimeAsync(20_000)
    expect(await list()).toMatchObject([{ appId: 'app-1', confirmed: false, starting: false }])

    const game = item(4000, 1, gamePath, at + 21_000)
    mocks.processes = [game]
    mocks.launch.mockResolvedValue({
      ok: true, pid: game.pid, elevated: false, confirmation: 'started',
      observation: { requestedAt: at + 21_000, spawnedAt: at + 21_000, rootExecutable: gamePath, monitorDirectory: root }
    })
    const second = await invokeLauncher()
    expect(second.result).toMatchObject({ ok: true, pid: game.pid })
    await vi.advanceTimersByTimeAsync(0)
    expect(await list()).toMatchObject([{ appId: 'app-1', confirmed: true, pids: [game.pid] }])
  })
})
