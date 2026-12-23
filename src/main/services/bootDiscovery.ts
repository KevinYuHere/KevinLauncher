import { app } from 'electron'
import { join } from 'node:path'
import {
  isGameDiscoveryResult,
  type GameDiscoveryResult
} from '@shared/gameDiscovery'
import type { BootDiscoveryState } from '@shared/bootDiscovery'
import { currentAppVersion } from './appVersion'
import { AppStore } from './appStore'
import { loadJsonSafe, writeFileAtomic } from './atomicFile'
import { knownPicturesDirectories } from './gameScreenshots'
import { scanInstalledGames } from './installedGameScan'
import { log } from './logger'

/**
 * First-use game lookup on a genuinely fresh profile.
 *
 * Only `quick` discovery is ever started here: registry, installed-program
 * records and fixed known paths. No volume/disk enumeration happens unless the
 * user explicitly asks for a deep scan later. Candidates are never imported
 * automatically; the durable receipt lets an interrupted selection continue
 * without turning a legitimate empty app list into a repeated first-run scan.
 */

const FILE = 'first-use-discovery.json'
const MAX_ERROR = 2000

interface BootJournal {
  schema: 1
  version: string
  phase: 'scanning' | 'ready' | 'failed' | 'done' | 'skipped'
  message: string
  result: GameDiscoveryResult | null
  error: string | null
  reviewed: boolean
  createdAt: string
  updatedAt: string
}

interface ActiveBoot {
  dataDir: string
  version: string
  journal: BootJournal
}

let active: ActiveBoot | null = null
let preparation: Promise<BootDiscoveryState> | undefined
let scanning: Promise<void> | undefined
let queue = Promise.resolve()
const listeners = new Set<(state: BootDiscoveryState) => void>()

export function onBootDiscoveryChanged(listener: (state: BootDiscoveryState) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function now(): string {
  return new Date().toISOString()
}

function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, MAX_ERROR)
}

function inactive(): BootDiscoveryState {
  return {
    active: false,
    phase: 'inactive',
    message: '无需首次使用查找',
    result: null,
    error: null,
    reviewed: false
  }
}

function pending(journal: BootJournal): boolean {
  return !journal.reviewed &&
    (journal.phase === 'scanning' || journal.phase === 'ready' || journal.phase === 'failed')
}

function publicState(): BootDiscoveryState {
  if (!active || !pending(active.journal)) return inactive()
  const journal = active.journal
  return {
    active: true,
    phase: journal.phase,
    message: journal.message,
    result: journal.result,
    error: journal.error,
    reviewed: journal.reviewed
  }
}

function serial<T>(action: () => Promise<T>): Promise<T> {
  const next = queue.then(action)
  queue = next.then(() => undefined, () => undefined)
  return next
}

function broadcast(): void {
  if (!listeners.size) return
  const state = publicState()
  for (const listener of listeners) listener(state)
}

async function writeReceipt(dataDir: string, journal: BootJournal): Promise<void> {
  journal.updatedAt = now()
  await writeFileAtomic(join(dataDir, FILE), JSON.stringify(journal, null, 2))
}

async function writeJournal(boot: ActiveBoot): Promise<void> {
  await writeReceipt(boot.dataDir, boot.journal)
  broadcast()
}

function validJournal(value: unknown): value is BootJournal {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const journal = value as Partial<BootJournal>
  return journal.schema === 1 &&
    typeof journal.version === 'string' &&
    (journal.phase === 'scanning' || journal.phase === 'ready' ||
      journal.phase === 'failed' || journal.phase === 'done' || journal.phase === 'skipped') &&
    typeof journal.message === 'string' && journal.message.length <= 2000 &&
    (journal.result === null || isGameDiscoveryResult(journal.result)) &&
    (journal.error === null || (typeof journal.error === 'string' && journal.error.length <= MAX_ERROR)) &&
    typeof journal.reviewed === 'boolean' &&
    typeof journal.createdAt === 'string' && typeof journal.updatedAt === 'string'
}

function foundMessage(result: GameDiscoveryResult): string {
  const available = result.candidates.filter(candidate => !candidate.alreadyAdded).length
  if (!available) return '快速查找完成，没有发现可以添加的游戏。'
  return `快速查找发现 ${available} 个可添加的游戏，请勾选要导入的项目。`
}

/**
 * Publish a scan outcome only after its receipt is durable.
 *
 * Mutating the shared journal before the write used to make the UI report
 * `ready` while the persisted receipt still said `scanning`; closing in that
 * window lost the result. The whole transition runs on the serial queue and
 * re-checks that this scan still owns the active boot and that no skip/review
 * won the race before replacing the published journal.
 */
function publishScanOutcome(
  boot: ActiveBoot,
  build: (journal: BootJournal) => BootJournal
): Promise<boolean> {
  return serial(async () => {
    if (!active || active !== boot) return false
    const current = boot.journal
    if (current.phase !== 'scanning' || current.reviewed) return false
    const journal = build(current)
    await writeReceipt(boot.dataDir, journal)
    if (!active || active !== boot || boot.journal !== current) return false
    boot.journal = journal
    broadcast()
    return true
  })
}

async function runScan(boot: ActiveBoot, refresh: boolean): Promise<void> {
  try {
    const existingApps = await AppStore.load().then(
      config => config.apps,
      error => {
        log('firstUseDiscovery: could not read the app list before scanning: ' + messageOf(error))
        return []
      }
    )
    const result = await scanInstalledGames({
      mode: 'quick',
      existingApps,
      picturesDirectories: knownPicturesDirectories(),
      // A manual retry bypasses a cached registry result; a normal first run
      // reuses the short-lived cache.
      refresh
    })
    const published = await publishScanOutcome(boot, journal => ({
      ...journal,
      phase: 'ready',
      result,
      error: null,
      message: foundMessage(result)
    }))
    if (published) log(`firstUseDiscovery: ${result.candidates.length} verified candidate(s)`)
  } catch (error) {
    const failure = messageOf(error)
    try {
      const published = await publishScanOutcome(boot, journal => ({
        ...journal,
        phase: 'failed',
        error: failure,
        message: '快速查找未能完成：' + failure
      }))
      if (published) log('firstUseDiscovery: failed: ' + failure)
    } catch (writeError) {
      // The durable receipt still says scanning. Do not publish a failure that
      // was never saved; the next launch resumes from that receipt.
      log('firstUseDiscovery: could not save the failure: ' + messageOf(writeError))
    }
  }
}

function startScan(boot: ActiveBoot, refresh = false): Promise<void> {
  if (scanning) return scanning
  scanning = runScan(boot, refresh)
    .catch(error => log('firstUseDiscovery: could not start the scan: ' + messageOf(error)))
    .finally(() => { scanning = undefined })
  return scanning
}

function createJournal(version: string): BootJournal {
  const at = now()
  return {
    schema: 1,
    version,
    phase: 'scanning',
    message: '正在核对 Windows 安装记录和常见安装路径…',
    result: null,
    error: null,
    reviewed: false,
    createdAt: at,
    updatedAt: at
  }
}

type Receipt =
  | { status: 'ok'; journal: BootJournal }
  | { status: 'missing' }
  /** An unreadable/corrupt receipt must never be replaced by an automatic scan. */
  | { status: 'blocked' }

async function readReceipt(dataDir: string): Promise<Receipt> {
  const loaded = await loadJsonSafe<unknown>(join(dataDir, FILE))
  if (loaded.status === 'read-error' || loaded.status === 'parse-error') {
    // Preserve an unreadable/corrupt receipt. Do not start another automatic
    // scan that could overwrite the only copy of the user's pending choice.
    log('firstUseDiscovery: receipt is unreadable; automatic lookup skipped')
    return { status: 'blocked' }
  }
  if (loaded.status !== 'ok') return { status: 'missing' }
  if (!validJournal(loaded.value)) {
    log('firstUseDiscovery: unsupported receipt retained; automatic lookup skipped')
    return { status: 'blocked' }
  }
  return { status: 'ok', journal: loaded.value }
}

/**
 * Persist first-use eligibility **before** startup code can create `config.json`
 * (the appearance snapshot imports the legacy pointer through `AppStore`).
 *
 * This only records the pending lookup; `prepareBootDiscovery` still starts the
 * scan from its normal startup position. On the next launch the durable receipt
 * resumes an interrupted initialization even though `config.json` now exists.
 * Existing or unreadable receipts are left untouched.
 */
export function markFirstUseEligibility(fresh: boolean): Promise<void> {
  if (!app.isPackaged || !fresh) return Promise.resolve()
  return serial(async () => {
    if (active && app.getPath('userData') === active.dataDir) return
    const dataDir = app.getPath('userData')
    if ((await readReceipt(dataDir)).status !== 'missing') return
    await writeReceipt(dataDir, createJournal(currentAppVersion()))
  })
}

/**
 * Prepare the one-time first-use lookup. `fresh` must be computed **before**
 * the app store creates a new config for a fresh profile.
 */
export function prepareBootDiscovery(fresh: boolean): Promise<BootDiscoveryState> {
  if (preparation) return preparation
  preparation = serial(async () => {
    if (!app.isPackaged) return inactive()
    if (active && app.getPath('userData') === active.dataDir) return publicState()
    const dataDir = app.getPath('userData')
    const version = currentAppVersion()
    const receipt = await readReceipt(dataDir)
    if (receipt.status === 'blocked') return inactive()
    if (receipt.status === 'ok') {
      const journal = receipt.journal
      if (!pending(journal)) return inactive()
      active = { dataDir, version, journal }
      if (journal.phase === 'scanning') startScan(active, true)
      return publicState()
    }
    if (!fresh) return inactive()
    const journal = createJournal(version)
    const boot = { dataDir, version, journal }
    active = boot
    try {
      await writeReceipt(dataDir, journal)
    } catch (error) {
      // Do not leave an in-memory "scanning" state that can never start.
      if (active === boot) active = null
      throw error
    }
    startScan(boot)
    return publicState()
  }).finally(() => { preparation = undefined })
  return preparation
}

export async function bootDiscoveryStatus(): Promise<BootDiscoveryState> {
  if (!active) return prepareBootDiscovery(false)
  return publicState()
}

export async function bootDiscoveryRetry(): Promise<BootDiscoveryState> {
  if (!active) return prepareBootDiscovery(false)
  const boot = active
  return serial(async () => {
    if (!pending(boot.journal) || boot.journal.phase !== 'failed') return publicState()
    boot.journal.phase = 'scanning'
    boot.journal.error = null
    boot.journal.message = '正在重试快速查找…'
    await writeJournal(boot)
    startScan(boot, true)
    return publicState()
  })
}

export async function bootDiscoveryReview(): Promise<BootDiscoveryState> {
  if (!active) return inactive()
  const boot = active
  return serial(async () => {
    if (!pending(boot.journal)) return inactive()
    boot.journal.reviewed = true
    boot.journal.phase = 'done'
    boot.journal.message = boot.journal.result
      ? '首次使用查找已完成，未勾选的游戏不会自动添加。'
      : '首次使用查找已完成。'
    await writeJournal(boot)
    return inactive()
  })
}

export async function bootDiscoverySkip(): Promise<BootDiscoveryState> {
  if (!active) return inactive()
  const boot = active
  return serial(async () => {
    if (!pending(boot.journal)) return inactive()
    boot.journal.reviewed = true
    boot.journal.phase = 'skipped'
    boot.journal.message = '已跳过首次使用查找，可稍后在欢迎页手动添加游戏。'
    await writeJournal(boot)
    return inactive()
  })
}

/**
 * The one-time introduction and the fresh-profile welcome card share exactly
 * one discovery scan and one review decision. The migration adopts this
 * service's durable receipt instead of starting a parallel lookup.
 */
export type DiscoveryAdoption =
  | { kind: 'result'; result: GameDiscoveryResult; reviewed: boolean }
  /** The receipt belongs to an already-reviewed/skipped lookup. */
  | { kind: 'reviewed' }
  | { kind: 'failed'; error: string }

type AdoptionSetup =
  | { reviewed: true }
  | { boot: ActiveBoot; resumed: boolean }

/**
 * Return the one durable quick-lookup result for this profile.
 *
 * If no receipt exists yet (a returning profile whose first eligible
 * introduction starts now), one is created and scanned here. `markFirstUseEligibility`
 * has already persisted the fresh-profile receipt before the appearance session
 * could create config.json, so a genuine clean install reuses that receipt.
 */
export async function adoptDiscoveryForMigration(): Promise<DiscoveryAdoption> {
  if (!app.isPackaged) throw new Error('当前环境不支持游戏查找')
  const dataDir = app.getPath('userData')
  const setup = await serial(async (): Promise<AdoptionSetup> => {
    if (active && active.dataDir !== dataDir) active = null
    if (active) return { boot: active, resumed: true }
    const receipt = await readReceipt(dataDir)
    if (receipt.status === 'blocked') {
      throw new Error('无法读取首次使用查找记录，请重试')
    }
    if (receipt.status === 'ok') {
      const journal = receipt.journal
      if (!pending(journal)) return { reviewed: true }
      active = { dataDir, version: currentAppVersion(), journal }
      return { boot: active, resumed: true }
    }
    const journal = createJournal(currentAppVersion())
    const boot: ActiveBoot = { dataDir, version: currentAppVersion(), journal }
    // Persist the pending lookup before scanning so a crash resumes the same
    // receipt instead of creating a second automatic scan.
    await writeReceipt(dataDir, journal)
    active = boot
    return { boot, resumed: false }
  })
  if ('reviewed' in setup) return { kind: 'reviewed' }
  const boot = setup.boot
  let refresh = setup.resumed
  if (boot.journal.phase === 'failed') {
    await serial(async () => {
      if (active !== boot || !pending(boot.journal)) return
      boot.journal.phase = 'scanning'
      boot.journal.error = null
      boot.journal.message = '正在重试快速查找…'
      await writeJournal(boot)
    })
    refresh = true
  }
  if (boot.journal.phase === 'scanning') {
    const running = startScan(boot, refresh)
    await running
  }
  if (boot.journal.phase === 'ready' && boot.journal.result) {
    return { kind: 'result', result: boot.journal.result, reviewed: boot.journal.reviewed }
  }
  if (boot.journal.phase === 'failed') {
    return { kind: 'failed', error: boot.journal.error ?? '快速查找失败' }
  }
  if (!pending(boot.journal)) return { kind: 'reviewed' }
  throw new Error('首次使用查找未能完成')
}

/**
 * Settle the shared lookup after the migration review/skip (or after the
 * migration proved the introduction's discovery was already completed).
 * Works even when the welcome card was never this process's active screen.
 */
export async function settleDiscoveryFromMigration(
  reviewed = true,
  message?: string
): Promise<void> {
  if (!app.isPackaged) return
  const dataDir = app.getPath('userData')
  await serial(async () => {
    let boot = active && active.dataDir === dataDir ? active : null
    if (!boot) {
      const receipt = await readReceipt(dataDir)
      if (receipt.status !== 'ok' || !pending(receipt.journal)) return
      boot = { dataDir, version: currentAppVersion(), journal: receipt.journal }
      active = boot
    }
    if (!pending(boot.journal)) return
    boot.journal.reviewed = true
    boot.journal.phase = reviewed ? 'done' : 'skipped'
    boot.journal.message = message ?? (reviewed
      ? '升级时的游戏查找已完成，未勾选的游戏不会自动添加。'
      : '已跳过升级时的游戏查找。')
    await writeJournal(boot)
    if (active === boot) active = null
  })
}
