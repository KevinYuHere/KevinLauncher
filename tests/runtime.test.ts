import { describe, expect, it, vi } from 'vitest'
import { observeLaunch, type ProcessLineage } from '../src/main/services/processObservation'
import { ProcessScanner } from '../src/main/services/processScanner'
import {
  BACKGROUND_POLL_INTERVAL_MS,
  FOREGROUND_POLL_INTERVAL_MS,
  LAUNCH_STARTING_WINDOW_MS,
  UNVERIFIED_ROOT_STARTING_WINDOW_MS,
  Runtime
} from '../src/main/services/runtime'
import type { ProcInfo, ProcessIdentity } from '../src/main/services/processTree'

const PATH = 'D:\\游戏 游戏\\game.exe'
const WRAPPER = 'D:\\游戏 游戏\\starter.exe'
const IDV_CMD = 'C:\\Windows\\System32\\cmd.exe'
const IDV_DIR = 'D:\\Games\\Identity V'
const IDV_GAME = `${IDV_DIR}\\dwrg.exe`
const IDV_HELPER = 'D:\\ProgramData\\IDV-Login\\python-embed\\python.exe'
const at = Date.parse('2026-11-25T01:02:03Z')
const item = (pid: number, ppid: number, executable: string, createdAt: number): ProcessIdentity =>
  ({ pid, ppid, executable, createdAt, name: executable.split('\\').at(-1)! })
const lineage = (): ProcessLineage => ({
  rootPid: 1000, monitor: new Set(['game.exe']),
  intent: { requestedAt: at, rootExecutable: WRAPPER, monitorDirectory: 'D:\\游戏 游戏' },
  seen: new Map(), inspected: false
})
const identityVLineage = (): ProcessLineage => ({
  rootPid: 1000,
  monitor: new Set(['identityv.exe']),
  intent: {
    requestedAt: at,
    rootExecutable: IDV_CMD,
    monitorDirectory: IDV_DIR,
    indirect: true
  },
  seen: new Map(),
  inspected: false,
  gameExecutables: ['dwrg.exe']
})

describe('Windows process observation', () => {
  it('follows descendants after a short-lived parent and ignores a matching name elsewhere', () => {
    const session = lineage()
    const actual = item(1001, 1000, PATH, at + 5)
    const other = item(2000, 0, 'C:\\Games\\game.exe', at + 7)
    const older = item(1002, 0, PATH, at - 50_000)
    expect([...observeLaunch(session, [other, older, actual], () => true, at + 200).game.values()]).toEqual([actual])
    expect([...observeLaunch(session, [other, actual], () => true, at + 5000).game.values()]).toEqual([actual])
  })

  it('keeps a verified wrapper and its late game child in one identity set', () => {
    const session = lineage()
    const wrapper = item(1000, 1, WRAPPER, at)
    const game = item(1001, 1000, PATH, at + 5_000)
    const unrelated = item(2001, 0, 'C:\\Other\\other.exe', at + 5_000)
    expect([...observeLaunch(session, [wrapper], () => true, at + 100).game.keys()]).toEqual([1000])
    // The wrapper stays present while Runtime discovers the rendering child.
    // Both belong to the same play-time session; FPS selection may hand off
    // only within this verified set.
    expect([...observeLaunch(session, [wrapper, game, unrelated], () => true, at + 5_100).game.keys()])
      .toEqual([1000, 1001])
  })

  it('does not claim a matching executable launched after the discovery window', () => {
    const session = lineage()
    const late = item(1002, 0, PATH, at + 6 * 60_000)
    expect([...observeLaunch(session, [late], () => true, at + 6 * 60_000 + 1_000).game.values()]).toEqual([])
  })

  it('excludes a reused process ID and the new process descendants', () => {
    const session = lineage()
    const original = item(1000, 1, WRAPPER, at)
    observeLaunch(session, [original], () => true, at + 200)
    const reused = item(1000, 1, WRAPPER, at + 5_000)
    const unrelatedChild = item(1001, 1000, 'D:\\Other\\other.exe', at + 5_100)
    expect([...observeLaunch(session, [reused, unrelatedChild], () => true, at + 6_000).game]).toEqual([])
  })

  it('tracks the same runtime across a partial stop and blocks duplicate launch requests', async () => {
    const start = Date.now()
    const root = item(1000, 1, WRAPPER, start)
    const child = item(1001, 1000, PATH, start + 1)
    let processes = [root, child]
    let childMayExit = false
    const scanner = { snapshot: vi.fn(async () => processes), dispose: vi.fn(async () => {}) }
    const terminate = vi.fn(async (process: ProcessIdentity) => {
      if (process.pid === child.pid && !childMayExit) return 'failed' as const
      processes = processes.filter(({ pid }) => pid !== process.pid)
      return 'stopped' as const
    })
    const runtime = new Runtime(scanner, terminate)
    try {
      const release = runtime.reserveLaunch('game')
      expect(release).toBeTypeOf('function')
      expect(runtime.reserveLaunch('game')).toBeNull()
      runtime.start('game', root.pid, false, [], true, { requestedAt: start, rootExecutable: WRAPPER })
      release?.()
      expect(runtime.reserveLaunch('game')).toBeNull()
      expect(await runtime.stop('game')).toMatchObject({ ok: false, killed: 1, remaining: 1 })
      expect(runtime.list()).toMatchObject([{ appId: 'game', confirmed: true, pids: [child.pid] }])
      childMayExit = true
      expect(await runtime.stop('game')).toEqual({ ok: true, killed: 1 })
      expect(runtime.list()).toEqual([])
    } finally {
      await runtime.dispose()
    }
  })

  it('refuses to stop from a stale PID list while observation is paused', async () => {
    const now = Date.now()
    const process = item(1000, 1, WRAPPER, now)
    let alive = true
    const scanner = {
      snapshot: vi.fn(async () => (alive ? [process] : [])),
      dispose: vi.fn(async () => {})
    }
    const terminate = vi.fn(async () => {
      alive = false
      return 'stopped' as const
    })
    const runtime = new Runtime(scanner, terminate)
    try {
      runtime.start('paused', process.pid, false, [], true, { requestedAt: now, rootExecutable: WRAPPER })
      await vi.waitFor(() => expect(runtime.list()).toMatchObject([{ pids: [process.pid] }]))
      const release = runtime.pausePolling()
      expect(await runtime.stop('paused')).toMatchObject({
        ok: false,
        killed: 0,
        error: '无法确认进程身份，未执行停止'
      })
      expect(terminate).not.toHaveBeenCalled()
      release()
      expect(await runtime.stop('paused')).toMatchObject({ ok: true, killed: 1 })
    } finally {
      await runtime.dispose()
    }
  })

  it('reclaims a direct launch whose process was already gone before the first observation', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    const scanner = { snapshot: vi.fn(async () => []), dispose: vi.fn(async () => {}) }
    const runtime = new Runtime(scanner)
    const ended = vi.fn()
    runtime.onSessionEnded(ended)
    try {
      runtime.start('quick-close', 1000, false, [], true, { requestedAt: at, rootExecutable: PATH })
      await vi.advanceTimersByTimeAsync(0)
      // The root PID existed before the request, so a snapshot without it and
      // without a descendant means the game closed immediately. Waiting for
      // the five-minute match window would leave the launch button stuck.
      expect(runtime.list()).toEqual([])
      expect(runtime.checkpointSessions()).toEqual([])
      expect(ended).not.toHaveBeenCalled()
    } finally {
      await runtime.dispose()
      vi.useRealTimers()
    }
  })

  it('keeps an indirect launch pending without recording its grace period', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    const scanner = { snapshot: vi.fn(async () => []), dispose: vi.fn(async () => {}) }
    const runtime = new Runtime(scanner)
    const ended = vi.fn()
    runtime.onSessionEnded(ended)
    try {
      // A shell/indirect launch hands off asynchronously, so it keeps the full
      // match window instead of being reclaimed from one empty snapshot.
      runtime.start('forwarder', 1000, false, [], true, {
        requestedAt: at, rootExecutable: PATH, indirect: true
      })
      await vi.advanceTimersByTimeAsync(4_000)
      expect(runtime.list()).toMatchObject([{ confirmed: false, elapsedSec: 0, activeSince: undefined }])
      expect(runtime.checkpointSessions()).toEqual([])
      await vi.advanceTimersByTimeAsync(5 * 60_000 - 4_000)
      expect(runtime.list()).toEqual([])
      expect(ended).not.toHaveBeenCalled()

      runtime.start('forwarder', 1001, false, [], true, {
        requestedAt: Date.now(), rootExecutable: PATH, indirect: true
      })
      await vi.advanceTimersByTimeAsync(4_000)
      expect(runtime.endAll()).toEqual([])
    } finally {
      await runtime.dispose()
      vi.useRealTimers()
    }
  })

  it('does not reclaim a root that is still listed without a readable identity', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    // A protected process can lack ExecutablePath/CreationDate. Its presence
    // is not evidence that the game exited, so only the ordinary window may
    // end the request.
    const listed: ProcInfo = { pid: 1000, ppid: 1, name: 'game.exe' }
    const runtime = new Runtime({
      snapshot: vi.fn(async () => [listed]),
      dispose: vi.fn(async () => {})
    })
    try {
      runtime.start('protected', 1000, false, [], true, { requestedAt: at, rootExecutable: PATH })
      await vi.advanceTimersByTimeAsync(0)
      expect(runtime.list()).toMatchObject([{ appId: 'protected', confirmed: false, starting: true }])
      // A listed but unverifiable root keeps its ownership longer than a
      // wrapper/no-PID hand-off, then stops presenting as starting while the
      // ordinary five-minute window still tracks it.
      await vi.advanceTimersByTimeAsync(UNVERIFIED_ROOT_STARTING_WINDOW_MS)
      expect(runtime.list()).toMatchObject([{ appId: 'protected', confirmed: false, starting: false }])
      await vi.advanceTimersByTimeAsync(5 * 60_000 - UNVERIFIED_ROOT_STARTING_WINDOW_MS)
      expect(runtime.list()).toEqual([])
    } finally {
      await runtime.dispose()
      vi.useRealTimers()
    }
  })

  it('ends a confirmed session as soon as a quickly closed game is gone and allows a new launch', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    const game = item(1000, 1, PATH, at)
    let processes = [game]
    const runtime = new Runtime(
      { snapshot: vi.fn(async () => processes), dispose: vi.fn(async () => {}) }
    )
    try {
      runtime.start('quick', game.pid, false, [], true, { requestedAt: at, rootExecutable: PATH })
      await vi.advanceTimersByTimeAsync(0)
      expect(runtime.list()).toMatchObject([{ appId: 'quick', confirmed: true, pids: [game.pid] }])

      processes = []
      await vi.advanceTimersByTimeAsync(FOREGROUND_POLL_INTERVAL_MS)
      expect(runtime.list()).toEqual([])

      // The finished request must not block the next launch.
      const release = runtime.reserveLaunch('quick')
      expect(release).toBeTypeOf('function')
      const next = item(2000, 1, PATH, at + 10_000)
      processes = [next]
      runtime.start('quick', next.pid, false, [], true, {
        requestedAt: at + 10_000, rootExecutable: PATH
      })
      release?.()
      await vi.advanceTimersByTimeAsync(0)
      expect(runtime.list()).toMatchObject([{ appId: 'quick', confirmed: true, pids: [next.pid] }])
    } finally {
      await runtime.dispose()
      vi.useRealTimers()
    }
  })

  it('gives every tracked launch a new identity token, including an immediate relaunch', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    let processes: ProcessIdentity[] = []
    const runtime = new Runtime({
      snapshot: vi.fn(async () => processes),
      dispose: vi.fn(async () => {})
    })
    try {
      runtime.start('quick', 1000, false, [], true, { requestedAt: at, rootExecutable: PATH })
      const first = runtime.list()[0]
      expect(first.launchToken).toBeTypeOf('number')
      // The game closed before it ever appeared.
      await vi.advanceTimersByTimeAsync(0)
      expect(runtime.list()).toEqual([])

      // Its PID was reused by an unrelated process. The relaunch must not
      // inherit the old token even when the start timestamp and PID happen to
      // be identical.
      processes = [item(1000, 1, 'D:\\Other\\other.exe', at + 1)]
      runtime.start('quick', 1000, false, [], true, {
        requestedAt: at,
        spawnedAt: at,
        rootExecutable: PATH
      })
      const second = runtime.list()[0]
      expect(second.launchToken).toBeTypeOf('number')
      expect(second.launchToken).not.toBe(first.launchToken)
      expect(second.startedAt).toBe(first.startedAt)
    } finally {
      await runtime.dispose()
      vi.useRealTimers()
    }
  })

  it('does not replace a confirmed game with a duplicate launch request', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    const game = item(1000, 1, PATH, at)
    const duplicate = item(2000, 1, 'D:\\Other\\other.exe', at + 100)
    let processes = [game]
    const runtime = new Runtime(
      { snapshot: vi.fn(async () => processes), dispose: vi.fn(async () => {}) }
    )
    try {
      runtime.start('game', game.pid, false, [], true, { requestedAt: at, rootExecutable: PATH })
      await vi.advanceTimersByTimeAsync(0)
      expect(runtime.reserveLaunch('game')).toBeNull()

      // A second start() while the original game is confirmed is a no-op; the
      // unrelated process must not become part of the tracked session.
      processes = [game, duplicate]
      runtime.start('game', duplicate.pid, false, [], true, {
        requestedAt: at + 100, rootExecutable: duplicate.executable
      })
      await vi.advanceTimersByTimeAsync(FOREGROUND_POLL_INTERVAL_MS)
      expect(runtime.list()).toMatchObject([{ appId: 'game', confirmed: true, pids: [game.pid] }])
    } finally {
      await runtime.dispose()
      vi.useRealTimers()
    }
  })

  it('recognizes a launch started while a previous process scan is in flight', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const now = Date.now()
    const first = item(1000, 1, WRAPPER, now)
    const second = item(2000, 1, PATH, now + 1)
    let finishFirstScan!: (value: ProcessIdentity[]) => void
    const inFlight = new Promise<ProcessIdentity[]>(resolve => { finishFirstScan = resolve })
    const snapshot = vi.fn<() => Promise<ProcessIdentity[]>>()
      .mockReturnValueOnce(inFlight).mockResolvedValue([first, second])
    const runtime = new Runtime({ snapshot, dispose: async () => {} })
    try {
      runtime.start('first', first.pid, false, [], true, { requestedAt: now, rootExecutable: WRAPPER })
      runtime.start('second', second.pid, false, [], true, { requestedAt: now + 1, rootExecutable: PATH })
      expect(snapshot).toHaveBeenCalledOnce()
      finishFirstScan([first])
      // The new launch was absent from the in-flight snapshot, so one
      // immediate follow-up runs; it now sees the process and confirms it
      // instead of waiting for the next timed poll.
      await vi.waitFor(() => expect(runtime.list()).toMatchObject([
        { appId: 'first', pids: [first.pid] },
        { appId: 'second', pids: [second.pid], confirmed: true }
      ]))
      expect(snapshot).toHaveBeenCalledTimes(2)
    } finally {
      finishFirstScan([])
      await runtime.dispose()
      vi.useRealTimers()
    }
  })

  it('immediately re-observes a launch that arrived during an in-flight scan', async () => {
    const first = item(1000, 1, WRAPPER, Date.now())
    let finishFirstScan!: (value: ProcessIdentity[]) => void
    const inFlight = new Promise<ProcessIdentity[]>(resolve => { finishFirstScan = resolve })
    const snapshot = vi.fn<() => Promise<ProcessIdentity[]>>()
      .mockReturnValueOnce(inFlight).mockResolvedValue([first])
    const runtime = new Runtime({ snapshot, dispose: async () => {} })
    try {
      runtime.start('existing', first.pid, false, [], true, {
        requestedAt: Date.now(), rootExecutable: WRAPPER
      })
      expect(snapshot).toHaveBeenCalledOnce()
      // This launch shares the in-flight scan, which cannot contain its root.
      runtime.start('quick', 2000, false, [], true, {
        requestedAt: Date.now(), rootExecutable: PATH
      })
      finishFirstScan([first])
      // The follow-up scan runs without waiting for the 4 s poll and reclaims
      // the already-closed game instead of leaving it "starting".
      await vi.waitFor(() => expect(snapshot).toHaveBeenCalledTimes(2))
      await vi.waitFor(() => expect(runtime.list()).toMatchObject([
        { appId: 'existing', confirmed: true }
      ]))
    } finally {
      finishFirstScan([])
      await runtime.dispose()
    }
  })

  it('reclaims a direct launch whose root PID was already reused before the first scan', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    // Windows can reuse a just-closed PID immediately. An identity-checked
    // snapshot then lists that PID with a different executable; it is not
    // evidence that the launch is still alive.
    const reused = item(1000, 1, 'D:\\Other\\other.exe', at + 1)
    const runtime = new Runtime({
      snapshot: vi.fn(async () => [reused]),
      dispose: vi.fn(async () => {})
    })
    try {
      runtime.start('quick-close', 1000, false, [], true, { requestedAt: at, rootExecutable: PATH })
      await vi.advanceTimersByTimeAsync(0)
      expect(runtime.list()).toEqual([])
      expect(runtime.reserveLaunch('quick-close')).toBeTypeOf('function')
    } finally {
      await runtime.dispose()
      vi.useRealTimers()
    }
  })

  it('reclaims a direct launch whose reused PID is not identity-readable', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    // Even a protected process exposes its image name. A different name at our
    // root PID is enough to prove the original process exited.
    const reused: ProcInfo = { pid: 1000, ppid: 1, name: 'other.exe' }
    const runtime = new Runtime({
      snapshot: vi.fn(async () => [reused]),
      dispose: vi.fn(async () => {})
    })
    try {
      runtime.start('quick-close', 1000, false, [], true, { requestedAt: at, rootExecutable: PATH })
      await vi.advanceTimersByTimeAsync(0)
      expect(runtime.list()).toEqual([])
    } finally {
      await runtime.dispose()
      vi.useRealTimers()
    }
  })

  it('stops presenting a no-PID hand-off as starting but still adopts a late game', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    let processes: ProcessIdentity[] = []
    const runtime = new Runtime({
      snapshot: vi.fn(async () => processes),
      dispose: vi.fn(async () => {})
    })
    try {
      // A shortcut/shell launch has no PID we can verify. It cannot prove the
      // game closed quickly, so the request stays tracked; only the unbounded
      // "starting" label is bounded.
      runtime.start('shortcut', null, false, [], true, {
        requestedAt: at, targetExecutable: PATH, monitorDirectory: 'D:\\游戏 游戏', indirect: true
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(runtime.list()).toMatchObject([{ appId: 'shortcut', confirmed: false, starting: true }])

      await vi.advanceTimersByTimeAsync(LAUNCH_STARTING_WINDOW_MS)
      expect(runtime.list()).toMatchObject([{ appId: 'shortcut', confirmed: false, starting: false }])

      // A genuinely slow start is still adopted; play time begins at the real
      // game process creation, not at the end of the waiting window.
      const late = item(2000, 1, PATH, at + LAUNCH_STARTING_WINDOW_MS + 1_000)
      processes = [late]
      await vi.advanceTimersByTimeAsync(FOREGROUND_POLL_INTERVAL_MS)
      expect(runtime.list()).toMatchObject([
        { appId: 'shortcut', confirmed: true, starting: false, pids: [late.pid] }
      ])
      expect(runtime.list()[0].activeSince).toBe(new Date(late.createdAt).toISOString())
    } finally {
      await runtime.dispose()
      vi.useRealTimers()
    }
  })

  it('does not treat a launcher/wrapper root as the game or end its hand-off when it exits', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    const launcher = item(1000, 1, WRAPPER, at)
    let processes: ProcessIdentity[] = [launcher]
    const runtime = new Runtime({
      snapshot: vi.fn(async () => processes),
      dispose: vi.fn(async () => {})
    })
    try {
      runtime.start('genshin', launcher.pid, false, ['game.exe'], true, {
        requestedAt: at, rootExecutable: WRAPPER, monitorDirectory: 'D:\\游戏 游戏'
      }, 'genshin')
      await vi.advanceTimersByTimeAsync(0)
      // The wrapper is followed but must not make the launch look running,
      // including on later snapshots where it is already a "seen" process.
      expect(runtime.list()).toMatchObject([{ appId: 'genshin', confirmed: false, starting: true }])
      await vi.advanceTimersByTimeAsync(FOREGROUND_POLL_INTERVAL_MS)
      expect(runtime.list()).toMatchObject([{ appId: 'genshin', confirmed: false, starting: true }])

      // The wrapper exits before the game process appears; the launch keeps
      // tracking and only its starting presentation ends.
      processes = []
      await vi.advanceTimersByTimeAsync(FOREGROUND_POLL_INTERVAL_MS)
      expect(runtime.list()).toMatchObject([{ appId: 'genshin', confirmed: false, starting: false }])

      const game = item(2000, 1, PATH, at + 10_000)
      processes = [game]
      await vi.advanceTimersByTimeAsync(FOREGROUND_POLL_INTERVAL_MS)
      expect(runtime.list()).toMatchObject([
        { appId: 'genshin', confirmed: true, pids: [game.pid] }
      ])
      expect(runtime.list()[0].activeSince).toBe(new Date(game.createdAt).toISOString())
    } finally {
      await runtime.dispose()
      vi.useRealTimers()
    }
  })

  it('adopts a launcher root that only becomes visible on a later snapshot', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    let processes: ProcessIdentity[] = []
    const runtime = new Runtime({
      snapshot: vi.fn(async () => processes),
      dispose: vi.fn(async () => {})
    })
    try {
      runtime.start('genshin', 1000, false, ['game.exe'], true, {
        requestedAt: at, spawnedAt: at, rootExecutable: WRAPPER, monitorDirectory: 'D:\\游戏 游戏'
      }, 'genshin')
      await vi.advanceTimersByTimeAsync(0)
      expect(runtime.list()).toMatchObject([{ confirmed: false }])

      // The first CIM snapshot raced the launcher startup. A later snapshot
      // must still accept our root (createdAt proves it is the spawned one).
      const launcher = item(1000, 1, WRAPPER, at + 1)
      const bridge = item(1001, 1000, 'D:\\Tools\\bridge.exe', at + 2)
      const game = item(1002, 1001, PATH, at + 3)
      processes = [launcher, bridge, game]
      await vi.advanceTimersByTimeAsync(FOREGROUND_POLL_INTERVAL_MS)
      expect(runtime.list()).toMatchObject([
        { appId: 'genshin', confirmed: true, pids: [game.pid] }
      ])
    } finally {
      await runtime.dispose()
      vi.useRealTimers()
    }
  })

  it('lets an explicit second launch replace a pending request after the bounded window', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    let processes: ProcessIdentity[] = []
    const runtime = new Runtime({
      snapshot: vi.fn(async () => processes),
      dispose: vi.fn(async () => {})
    })
    try {
      runtime.start('shortcut', null, false, [], true, {
        requestedAt: at, targetExecutable: PATH, monitorDirectory: 'D:\\游戏 游戏', indirect: true
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(runtime.reserveLaunch('shortcut')).toBeNull()

      await vi.advanceTimersByTimeAsync(LAUNCH_STARTING_WINDOW_MS)
      const release = runtime.reserveLaunch('shortcut')
      expect(release).toBeTypeOf('function')
      const next = item(2000, 1, PATH, at + LAUNCH_STARTING_WINDOW_MS + 1_000)
      processes = [next]
      runtime.start('shortcut', next.pid, false, [], true, {
        requestedAt: at + LAUNCH_STARTING_WINDOW_MS + 1_000, rootExecutable: PATH
      })
      release?.()
      await vi.advanceTimersByTimeAsync(0)
      expect(runtime.list()).toMatchObject([
        { appId: 'shortcut', confirmed: true, pids: [next.pid] }
      ])
    } finally {
      await runtime.dispose()
      vi.useRealTimers()
    }
  })

  it('re-observes a launch when its first shared snapshot fails', async () => {
    const now = Date.now()
    let rejectFirst!: (error: Error) => void
    const firstScan = new Promise<ProcessIdentity[]>((_resolve, reject) => { rejectFirst = reject })
    const snapshot = vi.fn<() => Promise<ProcessIdentity[]>>()
      .mockReturnValueOnce(firstScan).mockResolvedValue([])
    const runtime = new Runtime({ snapshot, dispose: async () => {} })
    try {
      runtime.start('existing', 1000, false, [], true, { requestedAt: now, rootExecutable: WRAPPER })
      runtime.start('quick', 2000, false, [], true, { requestedAt: now, rootExecutable: PATH })
      rejectFirst(new Error('scan failed'))
      // The failed scan cannot include the new launch; a follow-up still
      // observes it and reclaims the already-closed direct game.
      await vi.waitFor(() => expect(snapshot.mock.calls.length).toBeGreaterThanOrEqual(2))
      await vi.waitFor(() => expect(runtime.list()).toEqual([]))
    } finally {
      await runtime.dispose()
    }
  })

  it('slows the scan while the launcher is backgrounded and ticks immediately on return', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    const snapshot = vi.fn(async () => [])
    const runtime = new Runtime({ snapshot, dispose: async () => {} })
    try {
      runtime.start('pending', 1000, false, [], true, {
        requestedAt: at, rootExecutable: PATH, indirect: true
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(snapshot).toHaveBeenCalledOnce()

      runtime.setForeground(false)
      await vi.advanceTimersByTimeAsync(FOREGROUND_POLL_INTERVAL_MS)
      expect(snapshot).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(BACKGROUND_POLL_INTERVAL_MS - FOREGROUND_POLL_INTERVAL_MS)
      expect(snapshot).toHaveBeenCalledTimes(2)

      runtime.setForeground(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(snapshot).toHaveBeenCalledTimes(3)
      await vi.advanceTimersByTimeAsync(FOREGROUND_POLL_INTERVAL_MS)
      expect(snapshot).toHaveBeenCalledTimes(4)
    } finally {
      await runtime.dispose()
      vi.useRealTimers()
    }
  })

  it('keeps the normal scan cadence in the foreground even with a confirmed game, and slows when backgrounded', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    const game = item(1000, 1, PATH, at)
    const snapshot = vi.fn(async () => [game])
    const runtime = new Runtime({ snapshot, dispose: async () => {} })
    try {
      runtime.start('game', game.pid, false, [], true, { requestedAt: at, rootExecutable: PATH }, 'genshin')
      await vi.advanceTimersByTimeAsync(0)
      expect(runtime.list()).toMatchObject([{ appId: 'game', confirmed: true }])
      expect(snapshot).toHaveBeenCalledOnce()

      // The game keeps running in the background while the user is back in the
      // launcher: foreground polling must stay at the normal cadence.
      await vi.advanceTimersByTimeAsync(FOREGROUND_POLL_INTERVAL_MS)
      expect(snapshot).toHaveBeenCalledTimes(2)

      runtime.setForeground(false)
      await vi.advanceTimersByTimeAsync(FOREGROUND_POLL_INTERVAL_MS)
      expect(snapshot).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(BACKGROUND_POLL_INTERVAL_MS - FOREGROUND_POLL_INTERVAL_MS)
      expect(snapshot).toHaveBeenCalledTimes(3)

      runtime.setForeground(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(snapshot).toHaveBeenCalledTimes(4)
      await vi.advanceTimersByTimeAsync(FOREGROUND_POLL_INTERVAL_MS)
      expect(snapshot).toHaveBeenCalledTimes(5)
    } finally {
      await runtime.dispose()
      vi.useRealTimers()
    }
  })

  it('keeps the fast cadence for confirmed non-games and an unconfirmed game marker', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    const app = item(1000, 1, WRAPPER, at)
    const linked = item(2000, 1, 'C:\\Tools\\tool.exe', at + 1)
    const snapshot = vi.fn(async () => [app, linked])
    const runtime = new Runtime({ snapshot, dispose: async () => {} })
    try {
      runtime.start('app', app.pid, false, [], true, { requestedAt: at, rootExecutable: WRAPPER })
      runtime.start('linked:task', linked.pid, false, [], true, {
        requestedAt: at + 1, rootExecutable: 'C:\\Tools\\tool.exe'
      })
      runtime.start('waiting', 9999, false, [], true, {
        requestedAt: at + 1, rootExecutable: PATH, indirect: true
      }, 'starrail')
      await vi.advanceTimersByTimeAsync(0)
      expect(runtime.list()).toMatchObject([
        { appId: 'app', confirmed: true },
        // The completed snapshot already contains this root, although the
        // entry was added while the scan was in flight.
        { appId: 'linked:task', confirmed: true },
        // This entry's root is absent from the snapshot, so it must wait for
        // the next scan instead of being marked inspected too early.
        { appId: 'waiting', confirmed: false }
      ])
      expect(snapshot).toHaveBeenCalledOnce()

      // Confirmed non-games plus the unconfirmed game marker keep the 4 s
      // cadence, so the pending marker receives another chance immediately.
      await vi.advanceTimersByTimeAsync(FOREGROUND_POLL_INTERVAL_MS)
      expect(runtime.list()).toMatchObject([
        { appId: 'app', confirmed: true },
        { appId: 'linked:task', confirmed: true },
        { appId: 'waiting', confirmed: false }
      ])
      expect(snapshot).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(FOREGROUND_POLL_INTERVAL_MS)
      expect(runtime.list()).toMatchObject([
        { appId: 'app', confirmed: true },
        { appId: 'linked:task', confirmed: true },
        { appId: 'waiting', confirmed: false }
      ])
      expect(snapshot).toHaveBeenCalledTimes(3)
    } finally {
      await runtime.dispose()
      vi.useRealTimers()
    }
  })
})

describe('Identity V helper launches', () => {
  it('follows helper descendants only for lineage and confirms the real game by directory', () => {
    const session = identityVLineage()
    const cmd = item(1000, 1, IDV_CMD, at)
    const helper = item(1001, 1000, IDV_HELPER, at + 5)
    const webview = item(
      1002, 1001,
      'C:\\Program Files (x86)\\Microsoft\\EdgeWebView\\Application\\120.0\\msedgewebview2.exe',
      at + 10
    )
    const first = observeLaunch(session, [cmd, helper, webview], () => true, at + 100)
    expect([...first.game]).toEqual([])
    expect([...first.tracked.keys()].sort((left, right) => left - right)).toEqual([1000, 1001, 1002])

    // A same-named copy in another folder and a pre-existing game are not
    // evidence for this launch.
    const copy = item(2000, 0, 'D:\\Other\\Identity V\\dwrg.exe', at + 50)
    const older = item(2001, 0, IDV_GAME, at - 10_000)
    const second = observeLaunch(session, [cmd, helper, webview, copy, older], () => true, at + 200)
    expect([...second.game]).toEqual([])

    // The user may start the game from the tool window, so the helper did not
    // spawn it. The configured game directory still proves the real game.
    const game = item(2002, 1, IDV_GAME, at + 300)
    const third = observeLaunch(session, [cmd, helper, webview, copy, older, game], () => true, at + 400)
    expect([...third.game.values()]).toEqual([game])
    expect([...third.tracked.keys()]).toContain(game.pid)
  })

  it('accepts a game executable from the verified helper chain outside the configured directory', () => {
    const session = identityVLineage()
    const cmd = item(1000, 1, IDV_CMD, at)
    const helper = item(1001, 1000, IDV_HELPER, at + 5)
    const outside = item(1002, 1001, 'D:\\Games\\IdentityV-Beta\\dwrg.exe', at + 50)
    const result = observeLaunch(session, [cmd, helper, outside], () => true, at + 100)
    expect([...result.game.values()]).toEqual([outside])
  })

  it('does not adopt a helper or game that was already running before the request', () => {
    const session = identityVLineage()
    const existingHelper = item(900, 0, IDV_HELPER, at - 5_000)
    const existingGame = item(901, 900, IDV_GAME, at - 4_000)
    const cmd = item(1000, 1, IDV_CMD, at)
    const result = observeLaunch(session, [existingHelper, existingGame, cmd], () => true, at + 100)
    expect([...result.game]).toEqual([])
    expect([...result.tracked.keys()]).toEqual([cmd.pid])
  })

  it('keeps the helper out of running state, play time and stop targets', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    const cmd = item(1000, 1, IDV_CMD, at)
    const helper = item(1001, 1000, IDV_HELPER, at + 10)
    const game = item(1002, 1001, IDV_GAME, at + 2_000)
    let processes = [cmd, helper]
    const scanner = { snapshot: vi.fn(async () => processes), dispose: vi.fn(async () => {}) }
    const terminate = vi.fn(async () => 'stopped' as const)
    const runtime = new Runtime(scanner, terminate)
    try {
      runtime.start('idv', cmd.pid, false, ['IdentityV.exe'], true, {
        requestedAt: at, rootExecutable: IDV_CMD, monitorDirectory: IDV_DIR, indirect: true
      }, 'identityv')
      await vi.advanceTimersByTimeAsync(0)
      expect(runtime.list()).toMatchObject([{ appId: 'idv', confirmed: false, pids: [], elapsedSec: 0 }])
      expect(runtime.list()[0].activeSince).toBeUndefined()

      expect(await runtime.stop('idv')).toMatchObject({ ok: false, killed: 0 })
      expect(terminate).not.toHaveBeenCalled()
      expect(runtime.list()).toHaveLength(1)

      processes = [cmd, helper, game]
      await vi.advanceTimersByTimeAsync(FOREGROUND_POLL_INTERVAL_MS)
      expect(runtime.list()).toMatchObject([{ appId: 'idv', confirmed: true, pids: [game.pid] }])
      expect(runtime.list()[0].activeSince).toBe(new Date(game.createdAt).toISOString())

      await vi.advanceTimersByTimeAsync(10_000)
      expect(runtime.checkpointSessions()).toMatchObject([{ appId: 'idv', durationSec: 12 }])
    } finally {
      await runtime.dispose()
      vi.useRealTimers()
    }
  })

  it('ends the session when the game exits even if the helper window stays open', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    const cmd = item(1000, 1, IDV_CMD, at)
    const helper = item(1001, 1000, IDV_HELPER, at + 10)
    const game = item(1002, 1001, IDV_GAME, at)
    let processes = [cmd, helper, game]
    const terminate = vi.fn(async (process: ProcessIdentity) => {
      processes = processes.filter(({ pid }) => pid !== process.pid)
      return 'stopped' as const
    })
    const runtime = new Runtime({ snapshot: vi.fn(async () => processes), dispose: vi.fn(async () => {}) }, terminate)
    try {
      runtime.start('idv', cmd.pid, false, ['IdentityV.exe'], true, {
        requestedAt: at, rootExecutable: IDV_CMD, monitorDirectory: IDV_DIR, indirect: true
      }, 'identityv')
      await vi.advanceTimersByTimeAsync(0)
      expect(runtime.list()).toMatchObject([{ confirmed: true, pids: [game.pid] }])

      expect(await runtime.stop('idv')).toEqual({ ok: true, killed: 1 })
      expect(terminate).toHaveBeenCalledOnce()
      expect(terminate.mock.calls[0][0].pid).toBe(game.pid)
      expect(processes.map(({ pid }) => pid)).toEqual([cmd.pid, helper.pid])
      expect(runtime.list()).toEqual([])
    } finally {
      await runtime.dispose()
      vi.useRealTimers()
    }
  })

  it('does not count suspended time when resuming an Identity V game', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    const cmd = item(1000, 1, IDV_CMD, at)
    const helper = item(1001, 1000, IDV_HELPER, at + 10)
    const game = item(1002, 1001, IDV_GAME, at)
    const processes = [cmd, helper, game]
    const runtime = new Runtime({ snapshot: vi.fn(async () => processes), dispose: vi.fn(async () => {}) })
    try {
      runtime.start('idv', cmd.pid, false, ['IdentityV.exe'], true, {
        requestedAt: at, rootExecutable: IDV_CMD, monitorDirectory: IDV_DIR, indirect: true
      }, 'identityv')
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(runtime.suspendSessions()).toMatchObject([{ appId: 'idv', durationSec: 10 }])

      await vi.advanceTimersByTimeAsync(100_000)
      runtime.resumeObservations()
      await vi.advanceTimersByTimeAsync(0)
      expect(runtime.list()[0].activeSince).toBe(new Date(at + 110_000).toISOString())
      await vi.advanceTimersByTimeAsync(10_000)
      expect(runtime.checkpointSessions()).toMatchObject([{ appId: 'idv', durationSec: 10 }])
    } finally {
      await runtime.dispose()
      vi.useRealTimers()
    }
  })

  it('times out a waiting helper without killing it or recording play time', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    const cmd = item(1000, 1, IDV_CMD, at)
    const helper = item(1001, 1000, IDV_HELPER, at + 10)
    const processes = [cmd, helper]
    const terminate = vi.fn(async () => 'stopped' as const)
    const ended = vi.fn()
    const runtime = new Runtime(
      { snapshot: vi.fn(async () => processes), dispose: vi.fn(async () => {}) },
      terminate
    )
    runtime.onSessionEnded(ended)
    try {
      runtime.start('idv', cmd.pid, false, ['IdentityV.exe'], true, {
        requestedAt: at, rootExecutable: IDV_CMD, monitorDirectory: IDV_DIR, indirect: true
      }, 'identityv')
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(runtime.list()).toEqual([])
      expect(ended).not.toHaveBeenCalled()
      expect(terminate).not.toHaveBeenCalled()
      expect(processes).toEqual([cmd, helper])
    } finally {
      await runtime.dispose()
      vi.useRealTimers()
    }
  })

  it('replaces a waiting helper lineage when the helper is started again', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    const firstCmd = item(1000, 1, IDV_CMD, at)
    const firstHelper = item(1001, 1000, IDV_HELPER, at + 10)
    let processes = [firstCmd, firstHelper]
    const runtime = new Runtime({ snapshot: vi.fn(async () => processes), dispose: vi.fn(async () => {}) })
    try {
      runtime.start('idv', firstCmd.pid, false, ['IdentityV.exe'], true, {
        requestedAt: at, rootExecutable: IDV_CMD, monitorDirectory: IDV_DIR, indirect: true
      }, 'identityv')
      await vi.advanceTimersByTimeAsync(0)
      expect(runtime.list()).toMatchObject([{ confirmed: false, pids: [] }])

      await vi.advanceTimersByTimeAsync(5_000)
      const release = runtime.reserveLaunch('idv')
      expect(release).toBeTypeOf('function')
      const second = item(1100, 1, IDV_GAME, at + 5_000)
      processes = [second]
      runtime.start('idv', second.pid, false, ['IdentityV.exe'], true, {
        requestedAt: at + 5_000, rootExecutable: IDV_GAME, monitorDirectory: IDV_DIR
      }, 'identityv')
      release?.()
      await vi.advanceTimersByTimeAsync(0)
      expect(runtime.list()).toMatchObject([
        { appId: 'idv', rootPid: second.pid, confirmed: true, pids: [second.pid] }
      ])
      expect(runtime.reserveLaunch('idv')).toBeNull()
    } finally {
      await runtime.dispose()
      vi.useRealTimers()
    }
  })
})

describe('process scanner lifecycle', () => {
  it('shares slow enumeration and aborts it permanently on dispose', async () => {
    const scan = vi.fn((signal?: AbortSignal) => new Promise<ProcessIdentity[]>((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(new Error('aborted')))
    }))
    const scanner = new ProcessScanner(scan)
    const first = scanner.snapshot()
    expect(scanner.snapshot()).toBe(first)
    expect(scan).toHaveBeenCalledOnce()
    const aborted = expect(first).rejects.toThrow('aborted')
    await scanner.dispose()
    await aborted
    await expect(scanner.snapshot()).rejects.toThrow('已关闭')
    expect(scan).toHaveBeenCalledOnce()
  })
})
