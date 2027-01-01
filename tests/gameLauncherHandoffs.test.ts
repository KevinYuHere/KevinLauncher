import { describe, expect, it, vi } from 'vitest'
import {
  BACKGROUND_POLL_INTERVAL_MS,
  FOREGROUND_POLL_INTERVAL_MS,
  Runtime
} from '../src/main/services/runtime'
import type { ProcessIdentity } from '../src/main/services/processTree'

const at = Date.parse('2026-12-03T01:02:03Z')
const item = (pid: number, ppid: number, executable: string, createdAt: number): ProcessIdentity => ({
  pid, ppid, executable, createdAt, name: executable.split('\\').at(-1)!
})

const ENDFIELD_ROOT = 'D:\\Games\\Endfield Game'
const ENDFIELD_LAUNCHER = 'D:\\Games\\Hypergryph Launcher\\Launcher.exe'
const ENDFIELD_GAME = `${ENDFIELD_ROOT}\\Endfield.exe`
const NTE_ROOT = 'D:\\Games\\NTE'
const NTE_LAUNCHER = `${NTE_ROOT}\\NTELauncher.exe`
const NTE_GAME_DIR = `${NTE_ROOT}\\Client\\WindowsNoEditor\\HT\\Binaries\\Win64`
const NTE_GAME = `${NTE_GAME_DIR}\\HTGame.exe`

function harness(initial: ProcessIdentity[]) {
  const state = { processes: initial }
  const terminate = vi.fn(async (process: ProcessIdentity) => {
    state.processes = state.processes.filter(({ pid }) => pid !== process.pid)
    return 'stopped' as const
  })
  const snapshot = vi.fn(async () => state.processes)
  const runtime = new Runtime(
    { snapshot, dispose: vi.fn(async () => {}) },
    terminate
  )
  return { runtime, state, terminate, snapshot }
}

function startEndfield(runtime: Runtime, launcher: ProcessIdentity): void {
  runtime.start('endfield', launcher.pid, false, ['Endfield.exe'], true, {
    requestedAt: at,
    rootExecutable: ENDFIELD_LAUNCHER,
    monitorDirectory: ENDFIELD_ROOT,
    indirect: true
  }, 'endfield')
}

function startNte(runtime: Runtime, launcher: ProcessIdentity): void {
  runtime.start('nte', launcher.pid, false, ['HTGame.exe'], true, {
    requestedAt: at,
    rootExecutable: NTE_LAUNCHER,
    monitorDirectory: NTE_ROOT,
    indirect: true
  }, 'nte')
}

describe('official launcher handoff', () => {
  it('waits for Endfield.exe instead of timing or stopping the official launcher', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    const launcher = item(1000, 1, ENDFIELD_LAUNCHER, at)
    const { runtime, state, terminate } = harness([launcher])
    try {
      startEndfield(runtime, launcher)
      await vi.advanceTimersByTimeAsync(0)
      expect(runtime.list()).toMatchObject([
        { appId: 'endfield', confirmed: false, pids: [], elapsedSec: 0 }
      ])
      expect(runtime.list()[0].activeSince).toBeUndefined()

      await expect(runtime.stop('endfield')).resolves.toMatchObject({ ok: false, killed: 0 })
      expect(terminate).not.toHaveBeenCalled()
      expect(state.processes).toEqual([launcher])

      // The launch state expires, but the official launcher stays untouched.
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(runtime.list()).toEqual([])
      expect(terminate).not.toHaveBeenCalled()
      expect(state.processes).toEqual([launcher])
    } finally {
      await runtime.dispose()
      vi.useRealTimers()
    }
  })

  it('starts Endfield play time at the real root executable, not a same-named copy', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    const launcher = item(1000, 1, ENDFIELD_LAUNCHER, at)
    const backup = item(1100, 1, `${ENDFIELD_ROOT}\\Backup\\Endfield.exe`, at + 10)
    const elsewhere = item(1101, 1, 'D:\\Other\\Endfield.exe', at + 20)
    const game = item(1102, 1, ENDFIELD_GAME, at + 2_000)
    const { runtime, state, terminate } = harness([launcher, backup, elsewhere])
    try {
      startEndfield(runtime, launcher)
      await vi.advanceTimersByTimeAsync(0)
      expect(runtime.list()).toMatchObject([{ confirmed: false, pids: [] }])

      await vi.advanceTimersByTimeAsync(2_000)
      state.processes = [launcher, backup, elsewhere, game]
      await vi.advanceTimersByTimeAsync(FOREGROUND_POLL_INTERVAL_MS)
      expect(runtime.list()).toMatchObject([{ confirmed: true, pids: [game.pid] }])
      expect(runtime.list()[0].activeSince).toBe(new Date(game.createdAt).toISOString())
      expect(runtime.checkpointSessions()).toMatchObject([{ appId: 'endfield', durationSec: 4 }])

      await expect(runtime.stop('endfield')).resolves.toEqual({ ok: true, killed: 1 })
      expect(terminate).toHaveBeenCalledOnce()
      expect(terminate.mock.calls[0][0].pid).toBe(game.pid)
      expect(state.processes).toEqual([launcher, backup, elsewhere])
    } finally {
      await runtime.dispose()
      vi.useRealTimers()
    }
  })

  it('confirms only the official nested NTE executable, never root or sibling copies', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    const launcher = item(2000, 1, NTE_LAUNCHER, at)
    const rootCopy = item(2100, 1, `${NTE_ROOT}\\HTGame.exe`, at + 10)
    const sibling = item(2101, 1, `${NTE_GAME_DIR}\\Backup\\HTGame.exe`, at + 20)
    const elsewhere = item(2102, 1, 'D:\\Other\\HTGame.exe', at + 30)
    const game = item(2103, 1, NTE_GAME, at + 2_000)
    const { runtime, state, terminate } = harness([launcher, rootCopy, sibling, elsewhere])
    try {
      startNte(runtime, launcher)
      await vi.advanceTimersByTimeAsync(0)
      expect(runtime.list()).toMatchObject([{ confirmed: false, pids: [] }])

      await vi.advanceTimersByTimeAsync(2_000)
      state.processes = [launcher, rootCopy, sibling, elsewhere, game]
      await vi.advanceTimersByTimeAsync(FOREGROUND_POLL_INTERVAL_MS)
      expect(runtime.list()).toMatchObject([{ confirmed: true, pids: [game.pid] }])
      expect(runtime.list()[0].activeSince).toBe(new Date(game.createdAt).toISOString())

      await expect(runtime.stop('nte')).resolves.toEqual({ ok: true, killed: 1 })
      expect(terminate).toHaveBeenCalledOnce()
      expect(terminate.mock.calls[0][0].pid).toBe(game.pid)
      expect(state.processes).toEqual([launcher, rootCopy, sibling, elsewhere])
    } finally {
      await runtime.dispose()
      vi.useRealTimers()
    }
  })

  it('follows an Endfield game launched through the verified parent-child chain outside the root', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    const launcher = item(3000, 1, ENDFIELD_LAUNCHER, at)
    const helper = item(3001, 3000, 'D:\\Games\\Hypergryph Launcher\\bridge.exe', at)
    const game = item(3002, 3001, 'D:\\Games\\Endfield-Beta\\Endfield.exe', at)
    const { runtime } = harness([launcher, helper, game])
    try {
      startEndfield(runtime, launcher)
      await vi.advanceTimersByTimeAsync(0)
      expect(runtime.list()).toMatchObject([{ confirmed: true, pids: [game.pid] }])
      expect(runtime.list()[0].activeSince).toBe(new Date(game.createdAt).toISOString())
    } finally {
      await runtime.dispose()
      vi.useRealTimers()
    }
  })

  it('follows an NTE game launched through the verified parent-child chain outside the root', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    const launcher = item(3200, 1, NTE_LAUNCHER, at)
    const helper = item(3201, 3200, `${NTE_ROOT}\\NTELauncher\\bridge.exe`, at)
    const game = item(3202, 3201, 'D:\\Games\\NTE-Beta\\Client\\WindowsNoEditor\\HT\\Binaries\\Win64\\HTGame.exe', at)
    const { runtime } = harness([launcher, helper, game])
    try {
      startNte(runtime, launcher)
      await vi.advanceTimersByTimeAsync(0)
      expect(runtime.list()).toMatchObject([{ confirmed: true, pids: [game.pid] }])
      expect(runtime.list()[0].activeSince).toBe(new Date(game.createdAt).toISOString())
    } finally {
      await runtime.dispose()
      vi.useRealTimers()
    }
  })

  it('keeps Identity V helper-first behavior', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    const cmd = item(4000, 1, 'C:\\Windows\\System32\\cmd.exe', at)
    const helper = item(4001, 4000, 'D:\\ProgramData\\IDV-Login\\python-embed\\python.exe', at + 5)
    const idv = item(4002, 4001, 'D:\\Games\\Identity V\\dwrg.exe', at + 100)
    const { runtime, state } = harness([cmd, helper])
    try {
      runtime.start('idv', cmd.pid, false, ['IdentityV.exe'], true, {
        requestedAt: at,
        rootExecutable: cmd.executable,
        monitorDirectory: 'D:\\Games\\Identity V',
        indirect: true
      }, 'identityv')
      await vi.advanceTimersByTimeAsync(0)
      expect(runtime.list()).toMatchObject([{ appId: 'idv', confirmed: false, pids: [] }])

      state.processes = [cmd, helper, idv]
      await vi.advanceTimersByTimeAsync(FOREGROUND_POLL_INTERVAL_MS)
      expect(runtime.list()).toMatchObject([{ appId: 'idv', confirmed: true, pids: [idv.pid] }])
      expect(runtime.list()[0].activeSince).toBe(new Date(idv.createdAt).toISOString())
    } finally {
      await runtime.dispose()
      vi.useRealTimers()
    }
  })

  it('keeps direct launches for the original games as the game itself', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    const genshin = item(4100, 1, 'D:\\Games\\Genshin Impact\\YuanShen.exe', at)
    const { runtime } = harness([genshin])
    try {
      runtime.start('genshin', genshin.pid, false, ['YuanShen.exe'], true, {
        requestedAt: at,
        rootExecutable: genshin.executable,
        monitorDirectory: 'D:\\Games\\Genshin Impact'
      }, 'genshin')
      await vi.advanceTimersByTimeAsync(0)
      expect(runtime.list()).toMatchObject([{ appId: 'genshin', confirmed: true, pids: [genshin.pid] }])
      expect(runtime.list()[0].activeSince).toBe(new Date(genshin.createdAt).toISOString())
    } finally {
      await runtime.dispose()
      vi.useRealTimers()
    }
  })

  it('keeps the foreground cadence after another game is confirmed and slows only while backgrounded', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    const cmd = item(4200, 1, 'C:\\Windows\\System32\\cmd.exe', at)
    const helper = item(4201, 4200, 'D:\\ProgramData\\IDV-Login\\python-embed\\python.exe', at + 5)
    const idv = item(4202, 4201, 'D:\\Games\\Identity V\\dwrg.exe', at + 100)
    const genshin = item(4300, 1, 'D:\\Games\\Genshin Impact\\YuanShen.exe', at)
    const nteLauncher = item(4400, 1, NTE_LAUNCHER, at)
    const nteGame = item(4401, 1, NTE_GAME, at + 2_000)
    const { runtime, state, snapshot } = harness([cmd, helper, genshin, nteLauncher])
    try {
      runtime.start('idv', cmd.pid, false, ['IdentityV.exe'], true, {
        requestedAt: at,
        rootExecutable: cmd.executable,
        monitorDirectory: 'D:\\Games\\Identity V',
        indirect: true
      }, 'identityv')
      await vi.advanceTimersByTimeAsync(0)
      runtime.start('genshin', genshin.pid, false, ['YuanShen.exe'], true, {
        requestedAt: at,
        rootExecutable: genshin.executable,
        monitorDirectory: 'D:\\Games\\Genshin Impact'
      }, 'genshin')
      await vi.advanceTimersByTimeAsync(0)
      startNte(runtime, nteLauncher)
      await vi.advanceTimersByTimeAsync(0)
      expect(runtime.list()).toMatchObject([
        { appId: 'idv', confirmed: false, pids: [] },
        { appId: 'genshin', confirmed: true, pids: [genshin.pid] },
        { appId: 'nte', confirmed: false, pids: [] }
      ])

      // Genshin is confirmed, but the launcher stays foreground, so the shared
      // scan keeps the normal cadence and exposes the waiting Identity V game.
      state.processes = [cmd, helper, idv, genshin, nteLauncher]
      await vi.advanceTimersByTimeAsync(FOREGROUND_POLL_INTERVAL_MS)
      expect(runtime.list()).toMatchObject([
        { appId: 'idv', confirmed: true, pids: [idv.pid] },
        { appId: 'genshin', confirmed: true, pids: [genshin.pid] },
        { appId: 'nte', confirmed: false, pids: [] }
      ])
      expect(runtime.list()[0].activeSince).toBe(new Date(idv.createdAt).toISOString())

      // Only backgrounding the launcher slows the shared scan. The 4 s
      // foreground interval alone must not expose the new NTE snapshot.
      runtime.setForeground(false)
      const backgroundScans = snapshot.mock.calls.length
      state.processes = [cmd, helper, idv, genshin, nteGame]
      await vi.advanceTimersByTimeAsync(FOREGROUND_POLL_INTERVAL_MS)
      expect(snapshot.mock.calls.length).toBe(backgroundScans)
      expect(runtime.list()).toMatchObject([
        { appId: 'idv', confirmed: true, pids: [idv.pid] },
        { appId: 'genshin', confirmed: true, pids: [genshin.pid] },
        { appId: 'nte', confirmed: false, pids: [] }
      ])
      await vi.advanceTimersByTimeAsync(BACKGROUND_POLL_INTERVAL_MS - FOREGROUND_POLL_INTERVAL_MS)
      expect(runtime.list()).toMatchObject([
        { appId: 'idv', confirmed: true, pids: [idv.pid] },
        { appId: 'genshin', confirmed: true, pids: [genshin.pid] },
        { appId: 'nte', confirmed: true, pids: [nteGame.pid] }
      ])
      expect(runtime.list()[2].activeSince).toBe(new Date(nteGame.createdAt).toISOString())

      // Returning to the launcher scans immediately and restores the normal
      // cadence instead of staying on the background interval.
      runtime.setForeground(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(snapshot).toHaveBeenCalledTimes(backgroundScans + 2)
      await vi.advanceTimersByTimeAsync(FOREGROUND_POLL_INTERVAL_MS)
      expect(snapshot).toHaveBeenCalledTimes(backgroundScans + 3)
    } finally {
      await runtime.dispose()
      vi.useRealTimers()
    }
  })
})
