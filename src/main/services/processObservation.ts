import { win32 } from 'path'
import { canonicalExecutable, hasProcessIdentity, sameProcess, type ProcInfo, type ProcessIdentity } from './processTree'

export interface LaunchObservation {
  requestedAt: number
  spawnedAt?: number
  rootExecutable?: string
  targetExecutable?: string
  monitorDirectory?: string
  /** The exact game binary the user confirmed for a third-party layout. */
  monitorExecutable?: string
  indirect?: boolean
}

export interface ProcessLineage {
  rootPid: number | null
  intent: LaunchObservation
  monitor: Set<string>
  seen: Map<number, { identity: ProcessIdentity; at: number; game?: boolean }>
  inspected: boolean
  /**
   * False when the launched root is a launcher/wrapper rather than the game
   * itself. The wrapper is still followed for lineage, but it must never make
   * an unconfirmed launch look like a running game (nor end a legitimate
   * hand-off when it exits before the real game appears). Undefined keeps the
   * legacy behaviour where the root is the app.
   */
  rootIsGame?: boolean
  /**
   * Lowercase executable basenames that represent the real game. When absent,
   * every verified launch process counts as the app (legacy behavior). A helper
   * launch such as Identity V's idv-login sets this so its wrapper, embedded
   * Python and WebView2 children can be followed without becoming the game.
   */
  gameExecutables?: readonly string[]
}

export interface ObservedProcesses {
  /** Verified identities that count as the running game/app. */
  game: Map<number, ProcessIdentity>
  /** Every verified identity usable as a lineage anchor; includes helpers and the game. */
  tracked: Map<number, ProcessIdentity>
}

const LINEAGE_MS = 60_000
/** A root created this soon after the request is the process we spawned. */
export const PROCESS_CREATION_TOLERANCE_MS = 25
// Do not claim a process by executable name/path long after the launch request:
// another instance started later is unrelated and must not be stopped with this app.
const MATCH_WINDOW_MS = 5 * 60_000

type ClaimSource = 'seen' | 'root' | 'chain' | 'target' | 'monitor'

function canonicalDirectory(directory: string): string {
  return canonicalExecutable(directory).replace(/\\+$/, '')
}

function insideDirectory(executable: string, directory: string): boolean {
  return canonicalExecutable(executable).startsWith(`${canonicalDirectory(directory)}\\`)
}

/**
 * The executable's own directory, not merely a descendant folder. A matching
 * basename in a sibling/backup directory is a different copy and must not be
 * mistaken for the configured game.
 */
function insideExactDirectory(executable: string, directory: string): boolean {
  return canonicalDirectory(win32.dirname(executable)) === canonicalDirectory(directory)
}

function baseName(executable: string): string {
  return win32.basename(executable).toLowerCase()
}

function isGameExecutable(entry: ProcessLineage, process: ProcessIdentity): boolean {
  return !entry.gameExecutables || entry.gameExecutables.includes(baseName(process.executable))
}

/**
 * Directory evidence for a helper-first launch. The exact directory matters:
 * a launcher root may contain a same-named copy (NTE's root or a backup
 * folder) that is not the executable the official launch starts.
 */
function isConfiguredGamePath(entry: ProcessLineage, process: ProcessIdentity): boolean {
  return !!entry.intent.monitorDirectory &&
    insideExactDirectory(process.executable, entry.intent.monitorDirectory)
}

/**
 * A game-only launch still follows every verified helper descendant, but only
 * a real game executable from that trusted chain, an explicit launch target or
 * the configured game directory may become the running game.
 */
function countsAsGame(
  entry: ProcessLineage,
  process: ProcessIdentity,
  source: ClaimSource,
  previouslyGame: boolean | undefined
): boolean {
  if (entry.intent.monitorExecutable) {
    return canonicalExecutable(process.executable) === canonicalExecutable(entry.intent.monitorExecutable)
  }
  // A verified launcher/wrapper is lineage evidence only. Counting it as the
  // game would flip the launch to "running" before the game exists and would
  // end the request as soon as the wrapper exits.
  if (entry.rootIsGame === false && source === 'root') return false
  if (!entry.gameExecutables && entry.rootIsGame !== false) return true
  if (source === 'seen') return previouslyGame === true
  // A wrapper launch without an explicit rule still knows the monitored game
  // name. Only that executable (via an explicit target, the verified chain or
  // the configured directory) may confirm it.
  const gameNames = entry.gameExecutables ?? [...entry.monitor]
  if (!gameNames.includes(baseName(process.executable))) return false
  return source === 'root' || source === 'chain' || source === 'target' || source === 'monitor'
}

/** Follow identity-checked ancestors and expected locations across successive snapshots. */
export function observeLaunch(
  entry: ProcessLineage,
  snapshot: readonly ProcInfo[],
  available: (process: ProcessIdentity) => boolean,
  now: number
): ObservedProcesses {
  const byPid = new Map(snapshot.map((process) => [process.pid, process]))
  const children = new Map<number, ProcessIdentity[]>()
  const tracked = new Map<number, ProcessIdentity>()
  const game = new Map<number, ProcessIdentity>()
  const claimed: Array<{ identity: ProcessIdentity; source: ClaimSource }> = []
  const before = entry.intent.requestedAt - PROCESS_CREATION_TOLERANCE_MS
  const accept = (process: ProcessIdentity, source: ClaimSource): void => {
    if (tracked.has(process.pid) || !available(process)) return
    const previous = entry.seen.get(process.pid)
    const trackedBefore = previous && sameProcess(previous.identity, process) ? previous.game : undefined
    const counts = countsAsGame(entry, process, source, trackedBefore)
    tracked.set(process.pid, process)
    entry.seen.set(process.pid, { identity: process, at: now, game: counts })
    if (counts) game.set(process.pid, process)
    claimed.push({ identity: process, source })
  }
  const descendants = (pid: number, createdAt: number, beforeReuse?: number): void => {
    for (const child of children.get(pid) ?? []) {
      if (child.createdAt >= createdAt && (beforeReuse === undefined || child.createdAt < beforeReuse)) {
        accept(child, 'chain')
      }
    }
  }
  for (const process of snapshot) {
    if (!hasProcessIdentity(process)) continue
    const siblings = children.get(process.ppid) ?? []
    siblings.push(process)
    children.set(process.ppid, siblings)
    const known = entry.seen.get(process.pid)
    if (known && sameProcess(known.identity, process)) accept(process, 'seen')
  }
  const root = entry.rootPid === null ? undefined : byPid.get(entry.rootPid)
  const rootExecutable = entry.intent.rootExecutable && canonicalExecutable(entry.intent.rootExecutable)
  const knownRoot = root ? entry.seen.get(root.pid) : undefined
  if (root && hasProcessIdentity(root) && !(knownRoot && sameProcess(knownRoot.identity, root)) &&
      // A real launch reports spawnedAt: a root that becomes visible only on a
      // later snapshot is still ours (the first query may race process setup).
      // Legacy/test lineages without spawnedAt keep the one-shot gate so a
      // reused PID is never claimed late.
      (!entry.inspected || entry.intent.spawnedAt !== undefined) &&
      root.createdAt >= before && (entry.intent.spawnedAt === undefined || root.createdAt <= entry.intent.spawnedAt + PROCESS_CREATION_TOLERANCE_MS) &&
      (!rootExecutable || canonicalExecutable(root.executable) === rootExecutable)) {
    accept(root, 'root')
  }
  // A process can exit before the first query. Windows retains each child's
  // recorded parent PID, even after that parent has disappeared.
  if (entry.rootPid !== null && !entry.inspected && (!root || hasProcessIdentity(root) &&
      rootExecutable && canonicalExecutable(root.executable) !== rootExecutable)) {
    descendants(entry.rootPid, before, root?.createdAt)
  }
  entry.inspected = true

  for (const [pid, ancestor] of entry.seen) {
    const current = byPid.get(pid)
    if (current && sameProcess(ancestor.identity, current)) continue
    if (now - ancestor.at > LINEAGE_MS) {
      entry.seen.delete(pid)
      continue
    }
    descendants(pid, ancestor.identity.createdAt, current?.createdAt)
  }
  const matchDeadline = (entry.intent.spawnedAt ?? entry.intent.requestedAt) + MATCH_WINDOW_MS
  for (const process of snapshot) {
    if (!hasProcessIdentity(process) || process.createdAt < before || process.createdAt > matchDeadline) continue
    const known = entry.seen.get(process.pid)
    if (known && sameProcess(known.identity, process)) continue
    if (process.pid === entry.rootPid) continue
    const exact = entry.intent.targetExecutable &&
      canonicalExecutable(process.executable) === canonicalExecutable(entry.intent.targetExecutable)
    const configured = entry.intent.monitorDirectory && isGameExecutable(entry, process) && (
      win32.basename(process.executable).toLowerCase() === process.name.toLowerCase() && (
        entry.gameExecutables
          ? isConfiguredGamePath(entry, process)
          : entry.monitor.has(process.name.toLowerCase()) &&
            insideDirectory(process.executable, entry.intent.monitorDirectory)
      )
    )
    if (exact || configured) accept(process, exact ? 'target' : 'monitor')
  }
  for (let index = 0; index < claimed.length; index++) {
    const parent = claimed[index]
    descendants(parent.identity.pid, parent.identity.createdAt)
  }
  return { game, tracked }
}
