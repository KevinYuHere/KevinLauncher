import { win32 } from 'path'
import type { RunningApp, StopResult } from '@shared/types'
import {
  observeLaunch, PROCESS_CREATION_TOLERANCE_MS,
  type LaunchObservation, type ProcessLineage
} from './processObservation'
import {
  canonicalExecutable, hasProcessIdentity, sameProcess,
  ProcessTree, type ProcInfo, type ProcessIdentity
} from './processTree'
import { ProcessScanner } from './processScanner'
import type { PlaySessionRecord } from './playTimeStore'
import { log } from './logger'

interface TrackedEntry extends ProcessLineage {
  appId: string
  /** Identity of this one launch; a relaunch of the same app gets a new value. */
  launchToken: number
  /** Stable add-on marker of a bound game; `null` for ordinary apps/tasks. */
  gameId: string | null
  elevated: boolean
  startedAt: string
  settledAt: string
  elapsedSec: number
  resumePending: boolean
  processes: Map<number, ProcessIdentity>
  armed: boolean
  recordSession: boolean
  /**
   * The bounded "starting" presentation already expired. Tracking keeps going
   * so a genuinely slow launcher hand-off can still be adopted, but the button
   * is no longer held hostage by a request that produced no game process.
   */
  startingExpired: boolean
}

export const FOREGROUND_POLL_INTERVAL_MS = 4_000
export const BACKGROUND_POLL_INTERVAL_MS = 15_000
/**
 * How long a launch may present as "starting" without confirmed game evidence.
 * Launcher/wrapper and no-PID hand-offs use this short window; a direct root
 * that is still listed but cannot be identity-checked uses the longer one.
 * Passing this bound only hides the starting label: the lineage stays tracked
 * until MATCH_GRACE_MS, so a slow start still becomes a real running session.
 */
export const LAUNCH_STARTING_WINDOW_MS = 20_000
export const UNVERIFIED_ROOT_STARTING_WINDOW_MS = 60_000
const MATCH_GRACE_MS = 5 * 60_000

interface GameProcessRule {
  /** Lowercase executable basenames that may represent the real game. */
  executables: readonly string[]
  /**
   * Official executable directory relative to the configured game root. When
   * present, directory-based confirmation must match this exact path; a
   * same-named copy in a sibling/backup folder is a different file and must
   * not be claimed. A verified launcher chain and an explicit launch target are
   * still matched by executable name.
   */
  executableDirectory?: readonly string[]
}

/**
 * Launcher-first launches whose wrapper/control tool is not the game itself.
 * Only a real game executable may confirm the play session, while the verified
 * launcher tree is followed solely to discover it:
 * - Identity V starts through idv-login (BAT + embedded Python + WebView2) and
 *   docs/GAME-ADAPTER-REFERENCES.md §4.4 records the real game `dwrg.exe`.
 * - Endfield starts through the official Hypergryph Launcher and the real game
 *   is `Endfield.exe` at the verified game root.
 * - NTE may be started directly from its verified game binary, or from the
 *   launcher; only `HTGame.exe` in the exact nested
 *   `Client/WindowsNoEditor/HT/Binaries/Win64` folder confirms a session.
 */
const GAME_PROCESS_RULES: Readonly<Partial<Record<string, GameProcessRule>>> = {
  identityv: { executables: ['dwrg.exe'] },
  endfield: { executables: ['endfield.exe'] },
  nte: {
    executables: ['htgame.exe'],
    executableDirectory: ['Client', 'WindowsNoEditor', 'HT', 'Binaries', 'Win64']
  }
}

function gameProcessRuleFor(gameId: string | null): GameProcessRule | undefined {
  return gameId ? GAME_PROCESS_RULES[gameId] : undefined
}

/**
 * Directory-based confirmation uses the executable's own directory. NTE nests
 * its real game below the install root, so point the check at the exact
 * official folder instead of letting a same-named copy elsewhere match.
 */
function officialGameDirectory(
  intent: LaunchObservation,
  rule: GameProcessRule | undefined
): string | undefined {
  if (!intent.monitorDirectory || !rule?.executableDirectory?.length) return intent.monitorDirectory
  return win32.join(intent.monitorDirectory, ...rule.executableDirectory)
}

/** Tracks one launch session per application using time- and path-checked processes. */
export class Runtime {
  private readonly running = new Map<string, TrackedEntry>()
  private readonly launching = new Set<string>()
  private readonly stops = new Map<string, Promise<StopResult>>()
  private timer: NodeJS.Timeout | undefined
  private timerInterval = 0
  private scan: Promise<boolean> | undefined
  /** A launch arrived while a scan was in flight; observe it immediately after. */
  private rescanPending = false
  /** Direct launches added during the current scan that it could not include. */
  private readonly pendingRescan = new Set<string>()
  private disposed = false
  private pollingPauses = 0
  private observationGeneration = 0
  private suspended = false
  private foreground = true
  private nextLaunchToken = 0
  private readonly listeners = new Set<() => void>()
  private sessionListener: ((record: PlaySessionRecord) => void) | null = null
  private endedListener?: (appId:string,start:number,end:number,durationMs:number)=>void

  constructor(
    private readonly scanner: Pick<ProcessScanner, 'snapshot' | 'dispose'> = new ProcessScanner(),
    private readonly terminate = ProcessTree.stop
  ) {}

  onChanged(callback: () => void): () => void {
    this.listeners.add(callback)
    return () => this.listeners.delete(callback)
  }

  onSessionEnded(callback: (record: PlaySessionRecord) => void): void {
    this.sessionListener = callback
  }
  onConfirmedEnd(callback:(appId:string,start:number,end:number,durationMs:number)=>void):void {
    this.endedListener = callback
  }

  /**
   * The launcher window is visible, focused, unlocked and awake. This signal
   * alone selects the shared scan cadence: while it is false (or sessions are
   * suspended) the scan uses the slow cadence. A game that keeps running after
   * the user returns to the launcher must not slow foreground polling.
   */
  setForeground(foreground: boolean): void {
    if (this.disposed || this.foreground === foreground) return
    this.foreground = foreground
    this.schedule()
    if (foreground) void this.tick()
  }

  reserveLaunch(appId: string): (() => void) | null {
    if (this.disposed || this.launching.has(appId)) return null
    const existing = this.running.get(appId)
    // A helper waiting for the user to start the game is not a running game.
    // Starting that helper again replaces its lineage instead of being blocked
    // by a stale "starting" state. A request whose bounded starting window
    // already elapsed may also be replaced: the user explicitly asked again.
    if (existing && !this.canReplace(existing)) return null
    this.launching.add(appId)
    return () => { this.launching.delete(appId) }
  }

  /**
   * An explicit new launch may replace a stale pending request after its bounded
   * window, a helper that has not produced the game yet, or a session whose
   * process was already observed gone. A confirmed running process is never
   * replaced.
   */
  private canReplace(entry: TrackedEntry): boolean {
    if (entry.processes.size > 0) return false
    if (this.waitingForGame(entry)) return true
    if (entry.startingExpired) return true
    if (entry.armed && !entry.resumePending) return true
    return this.pendingExpired(entry)
  }

  /** A wrapper/hand-off launch that has not produced its real game process yet. */
  private waitingForGame(entry: TrackedEntry): boolean {
    return !!entry.gameExecutables && entry.processes.size === 0 && !entry.armed &&
      entry.rootPid !== null && entry.rootIsGame === false
  }

  /**
   * Only a root whose executable is a monitored game may confirm a bound game.
   * When the configured launch target is an official launcher or a script, the
   * root is lineage evidence and the real game must still appear.
   */
  private rootIsGame(
    rootPid: number | null,
    rootExecutable: string | undefined,
    monitorNames: readonly string[],
    gameExecutables: readonly string[] | undefined
  ): boolean | undefined {
    if (rootPid === null || !rootExecutable) return undefined
    const name = win32.basename(rootExecutable).toLowerCase()
    if (gameExecutables) return gameExecutables.includes(name)
    if (!monitorNames.length) return true
    return monitorNames.some((monitored) => monitored.toLowerCase() === name)
  }

  /** A pending request past its bounded starting window may be replaced. */
  private pendingExpired(entry: TrackedEntry, now = Date.now()): boolean {
    if (entry.armed || entry.processes.size > 0) return false
    if (entry.startingExpired) return true
    const requestAt = entry.intent.spawnedAt ?? entry.intent.requestedAt
    const window = entry.rootPid !== null && entry.rootIsGame !== false
      ? UNVERIFIED_ROOT_STARTING_WINDOW_MS
      : LAUNCH_STARTING_WINDOW_MS
    return now - requestAt >= window
  }

  private launchStarting(entry: TrackedEntry, now = Date.now()): boolean {
    return !entry.armed && entry.processes.size === 0 &&
      !entry.startingExpired && !this.pendingExpired(entry, now)
  }

  /** Publish the end of the bounded starting presentation once per entry. */
  private expireStartingPresentation(now = Date.now()): boolean {
    let changed = false
    for (const entry of this.running.values()) {
      if (!entry.startingExpired && this.pendingExpired(entry, now)) {
        entry.startingExpired = true
        changed = true
      }
    }
    return changed
  }

  private emit(): void {
    for (const listener of this.listeners) listener()
  }

  private endEntry(entry: TrackedEntry): void {
    this.running.delete(entry.appId)
    this.pendingRescan.delete(entry.appId)
    const end = Date.now()
    const segment = this.settleSession(entry, end)
    if (segment) this.sessionListener?.(segment)
    if (entry.armed && entry.recordSession) this.endedListener?.(entry.appId,Date.parse(entry.startedAt),end,entry.elapsedSec*1000)
  }

  private settleSession(entry: TrackedEntry, end: number): PlaySessionRecord | null {
    if (!entry.armed || !entry.recordSession || entry.resumePending) return null
    const start = Date.parse(entry.settledAt)
    const durationSec = Math.floor((end - start) / 1000)
    if (durationSec <= 0) return null
    const startUtc = entry.settledAt
    const endUtc = new Date(start + durationSec * 1000).toISOString()
    entry.settledAt = endUtc
    entry.elapsedSec += durationSec
    return { appId: entry.appId, startUtc, endUtc, durationSec }
  }

  start(
    appId: string,
    rootPid: number | null,
    elevated: boolean,
    monitorNames: string[],
    recordSession = true,
    intent: LaunchObservation = { requestedAt: Date.now() },
    gameId: string | null = null
  ): void {
    if (this.disposed) return
    const rule = gameProcessRuleFor(gameId)
    const gameExecutables = intent.monitorExecutable ? [win32.basename(intent.monitorExecutable).toLowerCase()] : rule?.executables
    const monitorDirectory = intent.monitorExecutable ? win32.dirname(intent.monitorExecutable) : officialGameDirectory(intent, rule)
    const effectiveIntent = monitorDirectory === intent.monitorDirectory
      ? intent
      : { ...intent, monitorDirectory }
    if (rootPid === null && !effectiveIntent.targetExecutable &&
        !(effectiveIntent.monitorDirectory && (monitorNames.length || gameExecutables))) return
    const existing = this.running.get(appId)
    if (existing) {
      if (!this.canReplace(existing)) return
      // The previous pending/ended state belongs to the earlier request. Keep
      // any helper/wrapper process alive, settle an observed-ended session and
      // start a fresh, evidence-checked lineage. A confirmed game is never
      // replaced here.
      this.endEntry(existing)
    }
    const startedAt = new Date(effectiveIntent.spawnedAt ?? Date.now()).toISOString()
    this.running.set(appId, {
      appId, launchToken: ++this.nextLaunchToken, gameId, rootPid, elevated, intent: effectiveIntent,
      startedAt, settledAt: startedAt, elapsedSec: 0, resumePending: false,
      processes: new Map(), seen: new Map(), inspected: false,
      monitor: new Set(monitorNames.map((name) => name.toLowerCase()).filter(Boolean)),
      gameExecutables,
      // Only bound games distinguish a launcher/wrapper from the game itself.
      // Ordinary apps and linked tasks keep the legacy root-is-app behavior.
      rootIsGame: intent.monitorExecutable
        ? !!effectiveIntent.rootExecutable && canonicalExecutable(effectiveIntent.rootExecutable) === canonicalExecutable(intent.monitorExecutable)
        : gameId === null
        ? undefined
        : this.rootIsGame(rootPid, effectiveIntent.rootExecutable, monitorNames, gameExecutables),
      armed: false,
      recordSession,
      startingExpired: false
    })
    this.schedule()
    // A direct launch that arrived while a scan was already running cannot be
    // in that snapshot. Ask for one immediate follow-up even when the first
    // scan is later discarded (generation change). Indirect/no-PID launches
    // are observed through their own bounded pending window instead.
    if (this.scan && !effectiveIntent.indirect) this.pendingRescan.add(appId)
    void this.tick()
    this.emit()
  }

  stop(appId: string): Promise<StopResult> {
    const active = this.stops.get(appId)
    if (active) return active
    const stop = this.stopTracked(appId).finally(() => this.stops.delete(appId))
    this.stops.set(appId, stop)
    return stop
  }

  private async stopTracked(appId: string): Promise<StopResult> {
    const entry = this.running.get(appId)
    if (!entry) return { ok: true, killed: 0 }
    // A stop must be based on a fresh identity-checked observation. When polling
    // is paused/suspended or the scan failed, the stored PIDs may be stale; do
    // not fall back to them just because the process tree cannot be verified.
    if (!(await this.tick())) {
      return { ok: false, killed: 0, error: '无法确认进程身份，未执行停止' }
    }
    if (!this.running.has(appId)) return { ok: true, killed: 0 }
    const targets = [...entry.processes.values()]
    if (targets.length === 0) return { ok: false, killed: 0, error: '尚未确认可停止的进程' }
    let killed = 0
    let failed = 0
    for (const process of targets) {
      const outcome = await this.terminate(process).catch(() => 'failed' as const)
      if (outcome === 'failed') failed++
      else {
        if (outcome === 'stopped') killed++
        entry.processes.delete(process.pid)
      }
    }
    // A descendant may have appeared while stopping its parent.
    const refreshed = await this.tick()
    const remaining = this.running.get(appId)?.processes.size ?? 0
    if (failed || remaining || !refreshed) {
      log(`runtime: stop ${appId} left ${remaining} observed process(es), ${failed} failed`)
      this.emit()
      return { ok: false, killed, remaining, error: '部分进程无法确认已退出，可以重试' }
    }
    if (this.running.get(appId) === entry) this.endEntry(entry)
    this.schedule()
    this.emit()
    return { ok: true, killed }
  }

  isRunning(appId: string): boolean {
    return this.running.has(appId) || this.launching.has(appId)
  }

  /** Includes the interval between reserving a launch and observing its first process. */
  occupiedIds(): Set<string> {
    return new Set([...this.running.keys(), ...this.launching])
  }

  list(): RunningApp[] {
    const now = Date.now()
    return [...this.running.values()].map((entry) => ({
      appId: entry.appId, launchToken: entry.launchToken, rootPid: entry.rootPid,
      elevated: entry.elevated, startedAt: entry.startedAt,
      pids: [...entry.processes.keys()], confirmed: entry.processes.size > 0,
      starting: this.launchStarting(entry, now),
      elapsedSec: entry.elapsedSec, activeSince: entry.armed && !entry.resumePending ? entry.settledAt : undefined
    }))
  }

  checkpointSessions(end = Date.now()): PlaySessionRecord[] {
    const records: PlaySessionRecord[] = []
    for (const entry of this.running.values()) {
      const segment = this.settleSession(entry, end)
      if (segment) records.push(segment)
    }
    return records
  }

  suspendSessions(end = Date.now()): PlaySessionRecord[] {
    if (this.suspended) return []
    const records = this.checkpointSessions(end)
    this.suspended = true
    this.observationGeneration += 1
    this.schedule()
    for (const entry of this.running.values()) entry.resumePending = true
    if (this.running.size) this.emit()
    return records
  }

  resumeObservations(): void {
    if (!this.suspended) return
    this.suspended = false
    this.schedule()
    void this.tick()
  }

  endAll(): PlaySessionRecord[] {
    const records = this.checkpointSessions()
    this.running.clear()
    this.pendingRescan.clear()
    this.stopTimer()
    return records
  }

  /** A complete restore may remove apps while their actual processes keep running. */
  retainConfigured(keys: ReadonlySet<string>): void {
    let changed = false
    for (const appId of this.running.keys()) {
      if (!keys.has(appId)) {
        this.pendingRescan.delete(appId)
        changed = this.running.delete(appId) || changed
      }
    }
    if (changed) {
      this.schedule()
      this.emit()
    }
  }

  pausePolling(): () => void {
    this.pollingPauses += 1
    this.observationGeneration += 1
    let released = false
    return () => {
      if (released) return
      released = true
      this.pollingPauses -= 1
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.observationGeneration += 1
    this.pendingRescan.clear()
    this.stopTimer()
    await this.scanner.dispose()
    await this.scan
    this.listeners.clear()
    this.sessionListener = null
    this.endedListener = undefined
  }

  /** Reschedule the shared scan after any cadence-changing state changed. */
  private schedule(): void {
    if (this.disposed || this.running.size === 0) {
      this.stopTimer()
      return
    }
    const interval = this.pollingInterval()
    if (this.timer && this.timerInterval === interval) return
    this.stopTimer()
    this.timerInterval = interval
    this.timer = setInterval(() => { void this.tick() }, interval)
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    this.timerInterval = 0
  }

  private pollingInterval(): number {
    // Only the launcher's own foreground state (or an explicit observation
    // suspension) reduces the cadence. A confirmed game may be running in the
    // background, but once the launcher is frontmost it must poll normally.
    return !this.foreground || this.suspended
      ? BACKGROUND_POLL_INTERVAL_MS
      : FOREGROUND_POLL_INTERVAL_MS
  }

  private tick(): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false)
    // The bounded starting presentation must expire even when scanning is
    // paused, suspended or failing, otherwise the button can stay busy.
    if (this.expireStartingPresentation()) this.emit()
    if (this.pollingPauses || this.suspended) return Promise.resolve(false)
    if (this.running.size === 0) {
      this.stopTimer()
      return Promise.resolve(true)
    }
    this.scan ??= this.observe(this.observationGeneration).finally(() => {
      this.scan = undefined
      const rescan = this.rescanPending || this.pendingRescan.size > 0
      this.rescanPending = false
      if (rescan) void this.tick()
    })
    return this.scan
  }

  /**
   * A root counts as gone when the snapshot no longer lists it, when its
   * identity changed (PID reuse), or when the executable at that PID is not
   * the one this request spawned. A listed but unreadable process is not
   * treated as gone; we merely could not inspect it.
   */
  private rootGone(entry: TrackedEntry, snapshot: readonly ProcInfo[]): boolean {
    if (entry.rootPid === null) return false
    const root = snapshot.find(({ pid }) => pid === entry.rootPid)
    if (!root) return true
    // The process name is available even when ExecutablePath/CreationDate are
    // not. A different image at the same PID proves the original exited (PID
    // reuse) without needing a readable identity.
    if (entry.intent.rootExecutable && root.name &&
        root.name.toLowerCase() !== win32.basename(entry.intent.rootExecutable).toLowerCase()) return true
    if (!hasProcessIdentity(root)) return false
    const seenRoot = entry.seen.get(entry.rootPid)
    if (seenRoot && !sameProcess(seenRoot.identity, root)) return true
    if (entry.intent.rootExecutable &&
        canonicalExecutable(entry.intent.rootExecutable) !== canonicalExecutable(root.executable)) return true
    return entry.intent.spawnedAt !== undefined &&
      root.createdAt > entry.intent.spawnedAt + PROCESS_CREATION_TOLERANCE_MS
  }

  private async observe(generation: number): Promise<boolean> {
    const known = new Set(this.running.values())
    const snapshot = await this.scanner.snapshot().catch(() => null)
    if (!snapshot || generation !== this.observationGeneration || this.disposed) return false
    const now = Date.now()
    const snapshotPids = new Set(snapshot.map(({ pid }) => pid))
    // A launch added while this snapshot was being taken may already be in the
    // completed snapshot. Observe it then, but never mark a new entry inspected
    // from a snapshot that predates its root process; the next scan will do so.
    const entries = [...this.running.values()].filter((entry) =>
      known.has(entry) || entry.rootPid === null || snapshotPids.has(entry.rootPid)
    )
    for (const entry of entries) this.pendingRescan.delete(entry.appId)
    const owners = new Map<number, string>()
    for (const entry of this.running.values()) {
      for (const pid of entry.processes.keys()) owners.set(pid, entry.appId)
    }
    let updated = false
    for (const entry of entries) {
      if (this.running.get(entry.appId) !== entry) continue
      const previous = entry.processes
      const observed = observeLaunch(
        entry, snapshot, ({ pid }) => !owners.has(pid) || owners.get(pid) === entry.appId, now
      )
      const active = observed.game
      entry.processes = active
      for (const pid of active.keys()) owners.set(pid, entry.appId)
      if (active.size) {
        entry.startingExpired = false
        if (!entry.armed || entry.resumePending) {
          const directRoot = !entry.armed && !entry.resumePending && !entry.intent.indirect && entry.rootPid !== null
            ? active.get(entry.rootPid) : undefined
          // A helper/wrapper tree is not the game: start the play session at
          // the real game process's creation, not when the helper became
          // visible. After a suspend/resume the segment must restart at `now`,
          // never at the old game creation time (already checkpointed).
          const firstGame = !entry.armed && !entry.resumePending &&
            (entry.gameExecutables || entry.rootIsGame === false || entry.rootPid === null)
            ? [...active.values()].reduce((earliest, process) =>
                process.createdAt < earliest.createdAt ? process : earliest)
            : undefined
          const base = directRoot ?? firstGame
          const timestamp = new Date(base
            ? Math.max(entry.intent.requestedAt, base.createdAt)
            : now).toISOString()
          if (!entry.armed) entry.startedAt = timestamp
          entry.settledAt = timestamp
          entry.armed = true
          entry.resumePending = false
          updated = true
        }
        if (active.size !== previous.size || [...active.keys()].some((pid) => !previous.has(pid))) updated = true
        continue
      }
      // For a helper-first game, only a real game process keeps the session
      // alive. Before one appears the helper is allowed to wait, but the launch
      // state still expires after the normal matching grace period. Once the
      // game has been seen, its exit ends the session even if the helper stays
      // open (the helper is intentionally never stopped by this launcher).
      const requestAt = entry.intent.spawnedAt ?? entry.intent.requestedAt
      const pendingUntil = requestAt + MATCH_GRACE_MS
      // A root PID that is still listed but has no readable identity is not
      // evidence that the launch ended. A listed root whose identity now
      // belongs to a different process is evidence that the original exited
      // (Windows may reuse the PID immediately after a fast close).
      const rootGone = this.rootGone(entry, snapshot)
      const directRootGone = entry.rootPid !== null && !entry.intent.indirect && rootGone
      // Every bound game is classified at launch time. A launcher/wrapper root
      // must never confirm the game by itself, and its exit must not cancel a
      // legitimate hand-off: hide the bounded starting label but keep watching
      // for the real game until the ordinary matching grace period ends.
      if (!entry.armed && entry.rootIsGame === false) {
        if (rootGone && !entry.startingExpired) {
          entry.startingExpired = true
          updated = true
        }
        if (now < pendingUntil) continue
      } else if (entry.gameExecutables && !entry.armed) {
        // A direct launch reports the root PID, so that process existed before
        // the first scan. When nothing was ever observed, the user closed the
        // game right after launch (or the launch died). Reclaim it immediately
        // instead of freezing the launch button for the five-minute window.
        if (!entry.seen.size && directRootGone) {
          this.endEntry(entry)
          updated = true
          continue
        }
        if (now < pendingUntil) continue
      } else if (!entry.seen.size) {
        if (directRootGone) {
          this.endEntry(entry)
          updated = true
          continue
        }
        if (now - entry.intent.requestedAt < MATCH_GRACE_MS) continue
      }
      this.endEntry(entry)
      updated = true
    }
    // A direct launch whose root was absent from this snapshot may have been
    // started (and closed) while the scan was in flight: observe it once more
    // immediately instead of waiting for the next timed poll.
    if ([...this.running.values()].some((entry) =>
      !entry.inspected && !entry.armed && entry.rootPid !== null && !entry.intent.indirect
    )) this.rescanPending = true
    this.schedule()
    if (updated) this.emit()
    return true
  }
}
