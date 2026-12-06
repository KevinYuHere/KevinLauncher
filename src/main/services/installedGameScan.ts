import type { GameDiscoveryMode, GameDiscoveryProgress, GameDiscoveryResult } from '@shared/gameDiscovery'
import { discoverGames, gameDiscoveryFilenames, verifyIndexedGames, type GameDiscoveryOptions } from './gameDiscovery'
import { readGameRegistryCandidates, type RegistryGameCandidate } from './gameRegistry'
import { indexGameVolumes, windowsGameVolumes, type GameVolumeIndex, type VolumeFileHint, type VolumeInventory } from './gameVolumeIndex'

interface ScanOptions extends GameDiscoveryOptions {
  mode?: GameDiscoveryMode
  refresh?: boolean
  onProgress?: (progress: GameDiscoveryProgress) => void
}
type Report = (root: string, directories: number, hints: readonly VolumeFileHint[]) => void
interface ActiveIndex {
  controller: AbortController
  readers: Set<Report>
  done: Promise<GameVolumeIndex>
  last?: Parameters<Report>
  stop?: NodeJS.Timeout
}

const cacheDuration = 10 * 60_000

/** Cancel one reader without interrupting the shared Windows lookup. */
function waitForRegistry<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const abort = (): void => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

/** Share registry locations and the opt-in volume index. Verify each request's candidates afresh. */
export class InstalledGameScanner {
  private active?: ActiveIndex
  private cached?: { time: number; value: GameVolumeIndex }
  private registry?: { time: number; rows: readonly RegistryGameCandidate[] }
  private readingRegistry?: Promise<readonly RegistryGameCandidate[]>

  constructor(
    private readonly inventory: (signal: AbortSignal) => Promise<VolumeInventory> = windowsGameVolumes,
    private readonly defaults: GameDiscoveryOptions = {}
  ) {}

  private registryRows(refresh: boolean): Promise<readonly RegistryGameCandidate[]> {
    if (this.readingRegistry) return this.readingRegistry
    if (!refresh && this.registry && Date.now() - this.registry.time < cacheDuration) {
      return Promise.resolve(this.registry.rows)
    }
    this.readingRegistry = Promise.resolve().then(() =>
      this.defaults.registry ? this.defaults.registry.readCandidates() : readGameRegistryCandidates()
    ).then(rows => {
      this.registry = { time: Date.now(), rows }
      return rows
    }).finally(() => { this.readingRegistry = undefined })
    return this.readingRegistry
  }

  private index(refresh: boolean, signal: AbortSignal, report: Report): Promise<GameVolumeIndex> {
    signal.throwIfAborted()
    if (!this.active && !refresh && this.cached && Date.now() - this.cached.time < cacheDuration) {
      return Promise.resolve(this.cached.value)
    }
    if (!this.active || this.active.controller.signal.aborted) {
      const controller = new AbortController()
      const readers = new Set<Report>()
      const done = indexGameVolumes(gameDiscoveryFilenames, controller.signal, (...args) => {
        if (this.active?.controller === controller) this.active.last = args
        for (const listener of readers) listener(...args)
      }, this.inventory)
      const running: ActiveIndex = { controller, readers, done }
      this.active = running
      void done.then(value => {
        if (this.active === running && !controller.signal.aborted) this.cached = { time: Date.now(), value }
      }, () => {}).finally(() => {
        if (this.active === running) this.active = undefined
        clearTimeout(running.stop)
      })
    }
    const active = this.active
    clearTimeout(active.stop)
    active.readers.add(report)
    if (active.last) report(...active.last)
    return new Promise<GameVolumeIndex>((resolve, reject) => {
      const detach = (): void => {
        signal.removeEventListener('abort', abort)
        active.readers.delete(report)
        if (this.active === active && !active.readers.size) {
          // Let the next module selection attach before interrupting the shared disk reader.
          active.stop = setTimeout(() => active.controller.abort(), 800)
          active.stop.unref()
        }
      }
      const abort = (): void => { detach(); reject(signal.reason) }
      signal.addEventListener('abort', abort, { once: true })
      void active.done.then(value => { detach(); resolve(value) }, error => { detach(); reject(error) })
    })
  }

  async scan(options: ScanOptions = {}): Promise<GameDiscoveryResult> {
    const settings = { ...this.defaults, ...options }
    const signal = settings.signal ?? new AbortController().signal
    signal.throwIfAborted()
    const mode = options.mode === 'deep' ? 'deep' : 'quick'
    const read = options.registry ? options.registry.readCandidates() : this.registryRows(options.refresh === true)
    const rows = waitForRegistry(read, signal)
    const quick = await discoverGames({ ...settings, registry: {readCandidates: () => rows} })
    signal.throwIfAborted()
    const registered = await rows.catch(() => [])
    let candidates = await verifyIndexedGames(quick.candidates, [], registered, settings)
    signal.throwIfAborted()
    settings.onProgress?.({ phase: 'quick', candidates, directories: 0 })
    signal.throwIfAborted()
    if (mode === 'quick') return { ...quick, mode, candidates }
    const warnings = quick.warnings.map(message => message.replace('已仅检查常见安装路径', '已继续检查常见路径和已挂载磁盘'))
    let checkedHints = 0
    let verifying: Promise<void> | undefined
    let scanning = true
    const report: Report = (root, directories, hints) => {
      if (!scanning || signal.aborted || !settings.onProgress) return
      const update = (): void => {
        if (scanning && !signal.aborted) settings.onProgress?.({ phase:'volumes', root, directories, candidates })
      }
      update()
      if (verifying || hints.length === checkedHints) return
      const snapshot = hints.slice()
      checkedHints = snapshot.length
      verifying = verifyIndexedGames(quick.candidates, snapshot, registered, settings).then(result => {
        candidates = result
        update()
      }, () => {}).finally(() => { verifying = undefined })
    }
    let index: GameVolumeIndex
    try { index = await this.index(options.refresh === true, signal, report) }
    finally { scanning = false }
    await verifying
    signal.throwIfAborted()
    candidates = await verifyIndexedGames(quick.candidates, index.hints, registered, settings)
    signal.throwIfAborted()
    settings.onProgress?.({ phase:'volumes', directories: index.directories, candidates })
    return { mode, candidates, warnings, coverage: index.coverage, scannedAt: new Date().toISOString() }
  }
}

const scanner = new InstalledGameScanner()
export function scanInstalledGames(options: ScanOptions = {}): Promise<GameDiscoveryResult> {
  return scanner.scan(options)
}
