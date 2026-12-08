/**
 * NTE pre-download/update transfer planning and execution.
 *
 * Behaviour reference only (no copied code):
 *   maxinglo/Hi3Helper.Plugin.NTE @ 79863eeb2daa04d7558c54e2e6dc9a733102217e
 *   Management/Game/NteUpdateOperation.cs
 *   Management/Game/NteCNGameInstaller.Preload.cs
 *   Management/Game/NteDownloadSpace.cs
 *   Management/Game/NteFileVerificationCache.cs
 *
 * The planner never hashes the installation and the executor never writes a
 * live game file. Pre-downloads cache signed patch/full payloads; formal updates
 * verify a patch source, apply signed routes through the bundled hpatchz into the
 * content cache, and fall back to the verified full resource on any patch error.
 */
import { promises as fs } from 'node:fs'
import type { Stats } from 'node:fs'
import { dirname, join } from 'node:path'
import { requireDiskSpace, type SpaceNeed } from '../services/diskSpace'
import { md5File } from '../services/hash'
import { runTaskProcess } from '../services/taskProcess'
import {
  NTE_CACHE_DIR,
  assertNoNteLinks,
  ensureNteDirectory,
  markNteCacheVerified,
  nteCachePath,
  nteCacheRelativePath,
  nteCacheStatus
} from './nteInstall'
import type { NteInstall, NteLocalManifest } from './nteInstall'
import type { NteContentIdentity, NteFileEntry, NteTarget } from './nteProtocol'
import {
  findNteDirectPreloadPatch,
  findNtePatchRoute,
  type NtePatchRoute
} from './ntePatchPlan'
import { downloadNteEntry } from './nteDownload'
import { readNteCommitJournal } from './nteCommit'
import { hpatchzArgs } from './hoyoPatchArgs'

export const NTE_TRANSFER_RESERVE_BYTES = 512 * 1024 * 1024

export type NteTransferMode = 'update' | 'preDownload'

export interface NteTransferArtifact {
  md5: string
  size: number
  /** Cache-relative path, always `.kl-nte/cache/<md5>.<size>`. */
  cache: string
  path: string
  entry: NteFileEntry
  purpose: 'patch' | 'full'
  remainingBytes: number
}

export interface NteTransferOperation {
  path: string
  md5: string
  size: number
  /** Full-target cache path consumed by C's createNteCommit. */
  pathCache: string
  route: NtePatchRoute | null
  /** Patch artifacts in route-step order (identities may repeat). */
  patches: NteTransferArtifact[]
  /** Full target resource: selected for full ops, fallback for route ops. */
  full: NteTransferArtifact
}

export interface NteTransferSpace {
  targetBytes: number
  selectedBytes: number
  remainingBytes: number
  additionalBytes: number
  peakBytes: number
  reserveBytes: number
}

export interface NteTransferPlan {
  schema: 1
  mode: NteTransferMode
  branch: string
  version: string
  listHash: string
  diffHash: string
  operations: NteTransferOperation[]
  artifacts: NteTransferArtifact[]
  fallbackArtifacts: NteTransferArtifact[]
  targetBytes: number
  selectedBytes: number
  remainingBytes: number
  fallbackBytes: number
  space: NteTransferSpace
}

export interface NteTransferPrepareOptions {
  findRoute?: typeof findNtePatchRoute
  findPreloadPatch?: typeof findNteDirectPreloadPatch
  cacheStatus?: (entry: NteFileEntry) => Promise<{ remainingBytes: number; present: boolean }>
}

export interface NteTransferProgress {
  phase: 'checking' | 'downloading' | 'applying' | 'verifying' | 'fallback' | 'done'
  completed: number
  total: number
  downloadedBytes: number
  totalDownloadBytes: number
  current?: string
  fallback?: boolean
}

export interface NteTransferExecuteOptions {
  hpatchzPath?: string
  applyPatch?: (source: string, patch: string, output: string, signal: AbortSignal) => Promise<void>
  requireSpace?: (needs: readonly SpaceNeed[]) => Promise<void>
  downloadArtifact?: (artifact: NteTransferArtifact, signal: AbortSignal) => Promise<void>
}

export interface NteTransferResult {
  mode: NteTransferMode
  completedBytes: number
  totalBytes: number
  downloadedBytes: number
  verifiedTargets: number
  fallbackPaths: string[]
  appliedPatches: string[]
}

interface CacheRemaining {
  remainingBytes: number
  present: boolean
}

const PATCH_TEMP_SUFFIX = '.patchtmp'

function fail(reason: string): never {
  throw new Error(reason)
}

function keyOf(identity: NteContentIdentity): string {
  return `${identity.md5.toLowerCase()}.${identity.size}`
}

function entryIdentity(entry: Pick<NteFileEntry, 'md5' | 'size'>): NteContentIdentity {
  return { md5: entry.md5.toLowerCase(), size: entry.size }
}

function sameIdentity(left: NteContentIdentity, right: NteContentIdentity): boolean {
  return left.size === right.size && left.md5.toLowerCase() === right.md5.toLowerCase()
}

function assertIdentity(identity: NteContentIdentity, what: string): void {
  if (!identity || !/^[a-f0-9]{32}$/i.test(identity.md5) ||
      !Number.isSafeInteger(identity.size) || identity.size < 0) {
    fail(`NTE ${what}身份无效`)
  }
}

async function lstatOrNull(path: string): Promise<Stats | null> {
  try {
    return await fs.lstat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

async function cacheRemaining(root: string, entry: Pick<NteFileEntry, 'md5' | 'size'>): Promise<CacheRemaining> {
  const cache = nteCachePath(root, entry.md5, entry.size)
  const status = await nteCacheStatus(root, entry)
  if (status.present) return { remainingBytes: 0, present: true }
  const part = await lstatOrNull(cache + '.part')
  if (part && (part.isSymbolicLink() || !part.isFile())) fail('更新缓存分片被链接或不是普通文件')
  const partial = part && part.size <= entry.size ? part.size : 0
  return { remainingBytes: Math.max(0, entry.size - partial), present: false }
}

function makeArtifact(
  root: string,
  entry: NteFileEntry,
  purpose: 'patch' | 'full',
  remaining: number
): NteTransferArtifact {
  const identity = entryIdentity(entry)
  assertIdentity(identity, '资源')
  return {
    md5: identity.md5,
    size: identity.size,
    cache: nteCacheRelativePath(identity.md5, identity.size),
    path: nteCachePath(root, identity.md5, identity.size),
    entry,
    purpose,
    remainingBytes: remaining
  }
}

function registerArtifact(
  map: Map<string, NteTransferArtifact>,
  artifact: NteTransferArtifact
): NteTransferArtifact {
  const key = `${artifact.md5}.${artifact.size}`
  const known = map.get(key)
  if (known) return known
  map.set(key, artifact)
  return artifact
}

/**
 * Build a transfer plan. `changed` are the full target entries selected by
 * planNteTarget; local is the authenticated installed manifest (or null).
 * No file is hashed, downloaded, created or modified here.
 */
export async function prepareNteTransfers(
  install: NteInstall,
  target: NteTarget,
  changed: readonly NteFileEntry[],
  local: NteLocalManifest | null,
  mode: NteTransferMode,
  signal: AbortSignal,
  options: NteTransferPrepareOptions = {}
): Promise<NteTransferPlan> {
  signal.throwIfAborted()
  if (!install || typeof install.root !== 'string' || !target || typeof target.manifest !== 'object') {
    fail('NTE 传输规划上下文无效')
  }
  if (mode !== 'update' && mode !== 'preDownload') fail('NTE 传输模式无效')
  const root = install.root
  const patches = target.patches ?? []
  const findRoute = options.findRoute ?? findNtePatchRoute
  const findPreload = options.findPreloadPatch ?? findNteDirectPreloadPatch
  const cacheStatus = options.cacheStatus ?? ((entry: NteFileEntry) => cacheRemaining(root, entry))

  const localByPath = new Map(
    (local?.manifest.files ?? []).map((entry) => [
      entry.path.toLowerCase(),
      { md5: entry.md5.toLowerCase(), size: entry.size }
    ])
  )

  // Pre-compute cheap identity state once. A's planner and route lookup are
  // synchronous, so all disk probes must already be available to their callbacks.
  const cacheByIdentity = new Map<string, boolean>()
  const patchRemaining = new Map<string, number>()
  const probeCache = async (identity: NteContentIdentity): Promise<boolean> => {
    const key = keyOf(identity)
    const known = cacheByIdentity.get(key)
    if (known !== undefined) return known
    const cache = nteCachePath(root, identity.md5, identity.size)
    const stat = await lstatOrNull(cache)
    if (stat && (stat.isSymbolicLink() || !stat.isFile())) fail('更新缓存被链接或不是普通文件')
    const present = !!stat && stat.size === identity.size
    cacheByIdentity.set(key, present)
    return present
  }
  if (mode === 'update' && patches.length > 0) {
    for (const record of patches) {
      for (const identity of [record.oldFile, record.newFile]) {
        assertIdentity(identity, '差分')
        await probeCache(identity)
      }
    }
    for (const record of patches) {
      const identity = entryIdentity(record.patch)
      assertIdentity(identity, '补丁')
      const key = keyOf(identity)
      if (!patchRemaining.has(key)) {
        patchRemaining.set(key, (await cacheStatus(record.patch)).remainingBytes)
      }
    }
  }

  const changedIdentities = new Set(changed.map((entry) => keyOf(entryIdentity(entry))))
  const artifacts = new Map<string, NteTransferArtifact>()
  const fallbackArtifacts = new Map<string, NteTransferArtifact>()
  const operations: NteTransferOperation[] = []
  const targetCacheMissing = new Map<string, number>()
  const intermediateMissing = new Map<string, number>()
  let targetBytes = 0
  let selectedBytes = 0
  let remainingBytes = 0
  let fallbackBytes = 0

  for (const entry of changed) {
    signal.throwIfAborted()
    const identity = entryIdentity(entry)
    assertIdentity(identity, '目标')
    if (!target.manifest.byPath.has(entry.path.toLowerCase())) {
      fail('NTE 传输目标不在官方资源清单中：' + entry.path)
    }
    const targetCache = options.cacheStatus
      ? await options.cacheStatus(entry)
      : await cacheRemaining(root, entry)
    targetCacheMissing.set(keyOf(identity), targetCache.remainingBytes)
    targetBytes += entry.size

    let route: NtePatchRoute | null = null
    if (mode === 'update' && patches.length > 0) {
      const localIdentity = localByPath.get(entry.path.toLowerCase())
      const live = await lstatOrNull(join(root, ...entry.path.split('/')))
      if (live && (live.isSymbolicLink() || !live.isFile())) {
        fail('游戏文件被链接或不是普通文件：' + entry.path)
      }
      route = findRoute(identity, patches, {
        source: (candidate) => {
          if (sameIdentity(candidate, identity)) {
            return cacheByIdentity.get(keyOf(candidate)) ? 'cached' : 'none'
          }
          if (live && live.size === candidate.size) {
            const proven = localIdentity
              ? sameIdentity(localIdentity, candidate)
              : true
            if (proven) return 'installed'
          }
          return cacheByIdentity.get(keyOf(candidate)) ? 'cached' : 'none'
        },
        remainingBytes: (patch) => patchRemaining.get(keyOf(entryIdentity(patch))) ?? patch.size
      })
      if (route && (route.steps.length === 0 || route.remainingBytes >= targetCache.remainingBytes)) {
        route = null
      }
    }

    const fullArtifact = makeArtifact(root, entry, 'full', targetCache.remainingBytes)
    const operation: NteTransferOperation = {
      path: entry.path,
      md5: identity.md5,
      size: identity.size,
      pathCache: nteCachePath(root, identity.md5, identity.size),
      route,
      patches: [],
      full: fullArtifact
    }

    if (mode === 'preDownload') {
      const previous = localByPath.get(entry.path.toLowerCase()) ?? null
      const live = await lstatOrNull(join(root, ...entry.path.split('/')))
      const sourceExists = !!live && live.isFile() && !live.isSymbolicLink() &&
        !!previous && live.size === previous.size
      const direct = targetCache.present
        // A verified complete target already satisfies pre-download. Do not
        // select and fetch a missing direct patch just to cache a redundant
        // payload; the executor still hashes the target before the record.
        ? null
        : sourceExists ? findPreload(identity, previous, patches) : null
      if (direct) {
        const patchInfo = await cacheStatus(direct.patch)
        const patchArtifact = registerArtifact(
          artifacts,
          makeArtifact(root, direct.patch, 'patch', patchInfo.remainingBytes)
        )
        operation.route = {
          source: { ...previous! },
          sourceInCache: false,
          steps: [direct],
          remainingBytes: patchInfo.remainingBytes
        }
        operation.patches = [patchArtifact]
      } else {
        registerArtifact(artifacts, fullArtifact)
      }
    } else if (route) {
      if (!route.steps.length || route.steps[route.steps.length - 1].newFile.md5 !== identity.md5 ||
          route.steps[route.steps.length - 1].newFile.size !== identity.size) {
        fail('NTE 差分路由未到达目标：' + entry.path)
      }
      let current = route.source
      for (const step of route.steps) {
        if (!sameIdentity(step.oldFile, current)) {
          fail('NTE 差分路由步骤不连续：' + entry.path)
        }
        const patchInfo = await cacheStatus(step.patch)
        operation.patches.push(registerArtifact(
          artifacts,
          makeArtifact(root, step.patch, 'patch', patchInfo.remainingBytes)
        ))
        const nextKey = keyOf(step.newFile)
        if (!changedIdentities.has(nextKey) && !cacheByIdentity.get(nextKey)) {
          intermediateMissing.set(nextKey, step.newFile.size)
        }
        current = step.newFile
      }
      if (!sameIdentity(current, identity)) fail('NTE 差分路由终点不符：' + entry.path)
      operation.full = registerArtifact(
        fallbackArtifacts,
        makeArtifact(root, entry, 'full', targetCache.remainingBytes)
      )
    } else {
      registerArtifact(artifacts, fullArtifact)
    }
    operations.push(operation)
  }
  signal.throwIfAborted()

  for (const artifact of artifacts.values()) {
    selectedBytes += artifact.size
    remainingBytes += artifact.remainingBytes
  }
  for (const artifact of fallbackArtifacts.values()) fallbackBytes += artifact.remainingBytes

  // Pre-download only fills selected patch/full artifacts. Formal update also
  // needs the final target cache and any intermediate route outputs.
  let additionalBytes = 0
  for (const artifact of artifacts.values()) additionalBytes += artifact.remainingBytes
  if (mode === 'update') {
    const countedTargets = new Set<string>()
    for (const operation of operations) {
      if (!operation.route) continue
      const key = `${operation.md5}.${operation.size}`
      if (countedTargets.has(key)) continue
      countedTargets.add(key)
      additionalBytes += targetCacheMissing.get(key) ?? 0
    }
    for (const bytes of intermediateMissing.values()) additionalBytes += bytes
  }
  if (!Number.isSafeInteger(additionalBytes) || additionalBytes < 0) fail('NTE 传输磁盘需求溢出')
  const peakBytes = additionalBytes + NTE_TRANSFER_RESERVE_BYTES
  if (!Number.isSafeInteger(peakBytes)) fail('NTE 传输磁盘需求溢出')

  return {
    schema: 1,
    mode,
    branch: target.branch,
    version: target.version,
    listHash: target.listHash.toLowerCase(),
    diffHash: target.diffHash.toLowerCase(),
    operations,
    artifacts: [...artifacts.values()],
    fallbackArtifacts: [...fallbackArtifacts.values()],
    targetBytes,
    selectedBytes,
    remainingBytes,
    fallbackBytes,
    space: {
      targetBytes,
      selectedBytes,
      remainingBytes,
      additionalBytes,
      peakBytes,
      reserveBytes: NTE_TRANSFER_RESERVE_BYTES
    }
  }
}

interface Stamp {
  size: number
  mtimeMs: number
  ctimeMs: number
  ino: string
}

function stampOf(stat: Stats): Stamp {
  return {
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    ctimeMs: stat.ctimeMs,
    ino: String(stat.ino)
  }
}

function sameStamp(left: Stamp, right: Stamp): boolean {
  return left.size === right.size && left.mtimeMs === right.mtimeMs &&
    left.ctimeMs === right.ctimeMs && left.ino === right.ino
}

/**
 * Session hash cache. A file is hashed on its first use and only reused while
 * the size/write/creation/inode stamp stays identical, mirroring the upstream
 * verification cache without trusting a marker alone for a patch source.
 */
class NteFileVerifier {
  private readonly digests = new Map<string, { stamp: Stamp; digest: string }>()

  async verify(path: string, identity: NteContentIdentity, signal: AbortSignal): Promise<boolean> {
    signal.throwIfAborted()
    const stat = await lstatOrNull(path)
    if (!stat || stat.isSymbolicLink() || !stat.isFile() || stat.size !== identity.size) return false
    const stamp = stampOf(stat)
    const known = this.digests.get(path)
    if (known && sameStamp(known.stamp, stamp)) {
      return known.digest === identity.md5.toLowerCase()
    }
    const digest = (await md5File(path, signal)).toLowerCase()
    signal.throwIfAborted()
    const after = await lstatOrNull(path)
    if (!after || after.isSymbolicLink() || !after.isFile() || after.size !== identity.size ||
        !sameStamp(stamp, stampOf(after))) {
      return false
    }
    this.digests.set(path, { stamp: stampOf(after), digest })
    return digest === identity.md5.toLowerCase()
  }

  remember(path: string, identity: NteContentIdentity, stat: Stats): void {
    if (stat.size !== identity.size) return
    this.digests.set(path, { stamp: stampOf(stat), digest: identity.md5.toLowerCase() })
  }

  forget(path: string): void {
    this.digests.delete(path)
  }
}

class PatchFallbackError extends Error {}

function isAbort(error: unknown, signal: AbortSignal): boolean {
  return signal.aborted || (error instanceof Error && error.name === 'AbortError')
}

async function hpatchzExecutable(override?: string): Promise<string> {
  if (override) return override
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  const candidates = [
    resourcesPath ? join(resourcesPath, 'hpatchz.exe') : '',
    join(process.cwd(), 'resources', 'hpatchz.exe'),
    join(dirname(process.execPath), 'resources', 'hpatchz.exe')
  ].filter(Boolean)
  for (const candidate of candidates) {
    const stat = await lstatOrNull(candidate)
    if (stat?.isFile() && !stat.isSymbolicLink()) return candidate
  }
  throw new Error('未找到 hpatchz.exe，无法应用 NTE 增量补丁')
}

async function applyHdiff(
  source: string,
  patch: string,
  output: string,
  signal: AbortSignal,
  options: NteTransferExecuteOptions
): Promise<void> {
  if (options.applyPatch) {
    await options.applyPatch(source, patch, output, signal)
    return
  }
  const executable = await hpatchzExecutable(options.hpatchzPath)
  await runTaskProcess(executable, hpatchzArgs(source, patch, output), { signal })
}

async function removeFile(path: string): Promise<void> {
  await fs.rm(path, { force: true }).catch(() => undefined)
}

function isChecksumFailure(error: unknown): boolean {
  return /(?:校验失败|MD5\s*不匹配|checksum)/i.test(String((error as Error)?.message ?? error))
}

function waitForRetry(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal.reason ?? new Error('已取消'))
    }
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Ensure one content-addressed cache artifact is present and verified. The
 * default transfer reuses the existing range/block/whole downloader, so Pak
 * ranges and direct resources keep their current resumable semantics.
 */
async function ensureArtifact(
  root: string,
  artifact: NteTransferArtifact,
  target: NteTarget,
  signal: AbortSignal,
  options: NteTransferExecuteOptions,
  verifier: NteFileVerifier,
  onExpected: (bytes: number) => void,
  onDownloaded: (bytes: number) => void
): Promise<void> {
  signal.throwIfAborted()
  const cache = artifact.path
  const identity = entryIdentity(artifact.entry)
  const stat = await lstatOrNull(cache)
  if (stat && (stat.isSymbolicLink() || !stat.isFile())) fail('更新缓存被链接或不是普通文件')
  if (stat && stat.size === artifact.size) {
    const status = await nteCacheStatus(root, artifact.entry)
    if (status.verified && await verifier.verify(cache, identity, signal)) return
    if (await verifier.verify(cache, identity, signal)) {
      await markNteCacheVerified(root, artifact.entry, signal)
      return
    }
    // A stale/corrupt same-size file (and any stale marker) is not reusable.
    // Remove it first so the resumable prefix and expected network bytes below
    // reflect what can actually be kept.
    await fs.rm(cache, { force: true })
    await fs.rm(cache + '.verified', { force: true })
    verifier.forget(cache)
  }
  signal.throwIfAborted()
  const resume = await cacheRemaining(root, artifact.entry)
  const prefix = Math.max(0, Math.min(artifact.size, artifact.size - resume.remainingBytes))
  const expectedNow = Math.max(0, artifact.size - prefix)
  if (expectedNow > artifact.remainingBytes) {
    // Planning may have trusted a same-size placeholder that verification just
    // rejected. Grow the denominator before the bytes arrive so a corrupt
    // "already cached" artifact cannot look like free progress.
    onExpected(expectedNow - artifact.remainingBytes)
  }
  let previousDone = prefix
  let served = 0
  const onBytes = (done: number): void => {
    const value = Number.isFinite(done) ? Math.max(0, Math.min(artifact.size, Math.floor(done))) : 0
    if (value < previousDone) {
      // A retry discarded a prefix (for example after a block checksum failed).
      // Those bytes must be transferred again and counted as network bytes.
      const discarded = previousDone - value
      previousDone = value
      if (discarded > 0) onExpected(discarded)
      return
    }
    if (value <= previousDone) return
    const delta = value - previousDone
    previousDone = value
    served += delta
    onDownloaded(delta)
  }
  if (options.downloadArtifact) {
    await options.downloadArtifact(artifact, signal)
  } else {
    for (let attempt = 0; ; attempt++) {
      try {
        await downloadNteEntry(root, artifact.entry, target.resourceRoots, target.branch, signal, onBytes)
        break
      } catch (error) {
        if (isAbort(error, signal)) throw signal.reason ?? error
        // A corrupt payload is a patch fallback decision, not a transient retry.
        if (isChecksumFailure(error) || attempt >= 2) throw error
        await waitForRetry(500 * (attempt + 1), signal)
      }
    }
  }
  const after = await lstatOrNull(cache)
  if (!after || after.isSymbolicLink() || !after.isFile() || after.size !== artifact.size ||
      !await verifier.verify(cache, identity, signal)) {
    await fs.rm(cache, { force: true })
    await fs.rm(cache + '.verified', { force: true })
    fail('NTE 更新缓存校验失败：' + artifact.cache)
  }
  await markNteCacheVerified(root, artifact.entry, signal)
  if (served === 0) {
    // Seam-based downloads do not expose chunk callbacks; count the bytes that
    // the verified cache still needed at the time this artifact was checked.
    onDownloaded(expectedNow)
  }
}

async function verifyTargetCache(
  root: string,
  entry: NteFileEntry,
  signal: AbortSignal,
  verifier: NteFileVerifier
): Promise<boolean> {
  const cache = nteCachePath(root, entry.md5, entry.size)
  const status = await nteCacheStatus(root, entry)
  if (!status.present) return false
  const stat = await lstatOrNull(cache)
  if (!stat || stat.isSymbolicLink() || !stat.isFile() || stat.size !== entry.size) return false
  if (status.verified && await verifier.verify(cache, entryIdentity(entry), signal)) return true
  if (await verifier.verify(cache, entryIdentity(entry), signal)) {
    await markNteCacheVerified(root, entry, signal)
    return true
  }
  await fs.rm(cache, { force: true })
  await fs.rm(cache + '.verified', { force: true })
  return false
}

interface ExecutionState {
  root: string
  plan: NteTransferPlan
  target: NteTarget
  signal: AbortSignal
  verifier: NteFileVerifier
  options: NteTransferExecuteOptions
  requireSpace: (needs: readonly SpaceNeed[]) => Promise<void>
  totalDownloadBytes: number
  downloadedBytes: number
  completed: number
  total: number
  onProgress: (progress: NteTransferProgress) => void
  downloadSizes: Map<string, number>
  downloadedIdentities: Set<string>
}

function report(
  state: ExecutionState,
  phase: NteTransferProgress['phase'],
  current?: string,
  fallback?: boolean
): void {
  state.onProgress({
    phase,
    completed: state.completed,
    total: state.total,
    downloadedBytes: state.downloadedBytes,
    totalDownloadBytes: state.totalDownloadBytes,
    ...(current ? { current } : {}),
    ...(fallback ? { fallback: true } : {})
  })
}

async function downloadArtifact(
  state: ExecutionState,
  artifact: NteTransferArtifact,
  label: string
): Promise<void> {
  const identity = `${artifact.md5}.${artifact.size}`
  if (!state.downloadSizes.has(identity)) {
    // The denominator is the expected network payload, not the final target
    // size. Resumable prefixes are excluded until verification proves them
    // unusable, at which point ensureArtifact grows this amount.
    state.downloadSizes.set(identity, artifact.remainingBytes)
    state.totalDownloadBytes += artifact.remainingBytes
  }
  if (artifact.purpose === 'full' && artifact.remainingBytes === 0) {
    // Planning saw a same-size full-target cache. Only a measured marker makes
    // that free; an unproven cache is admitted conservatively here because the
    // executor may have to remove it as corrupt and download the full file.
    const status = await nteCacheStatus(state.root, artifact.entry)
    const need = status.present ? (status.verified ? 0 : artifact.size) : artifact.size
    if (need > 0) {
      await state.requireSpace([{ path: state.root, bytes: need }])
      state.signal.throwIfAborted()
    }
  }
  report(state, 'downloading', label)
  const countExpected = (bytes: number): void => {
    if (!(bytes > 0)) return
    const known = state.downloadSizes.get(identity) ?? 0
    state.downloadSizes.set(identity, known + bytes)
    state.totalDownloadBytes += bytes
    report(state, 'downloading', label)
  }
  await ensureArtifact(
    state.root,
    artifact,
    state.target,
    state.signal,
    state.options,
    state.verifier,
    countExpected,
    (bytes) => {
      if (state.downloadedIdentities.has(identity)) return
      if (bytes > 0) state.downloadedBytes += bytes
      report(state, 'downloading', label)
    }
  )
  state.downloadedIdentities.add(identity)
  report(state, 'verifying', label)
}

/** Apply every signed step into cache; throws PatchFallbackError on any bad base/delta. */
async function applyRoute(
  state: ExecutionState,
  operation: NteTransferOperation
): Promise<void> {
  const root = state.root
  const route = operation.route
  if (!route || route.steps.length === 0) throw new PatchFallbackError('没有可用的差量路线')
  if (operation.patches.length !== route.steps.length) {
    throw new PatchFallbackError('差量补丁资源与步骤数量不一致')
  }
  const targetPath = join(root, ...operation.path.split('/'))
  let sourcePath: string
  if (route.sourceInCache) {
    sourcePath = nteCachePath(root, route.source.md5, route.source.size)
  } else {
    // Never follow a junction/symlink planted in a live path component when
    // reading the base for a signed delta.
    await assertNoNteLinks(root, operation.path)
    sourcePath = targetPath
  }
  state.signal.throwIfAborted()
  report(state, 'verifying', operation.path)
  if (!await state.verifier.verify(sourcePath, route.source, state.signal)) {
    throw new PatchFallbackError('差量来源与官方校验不符')
  }
  let source = route.source
  for (let index = 0; index < route.steps.length; index++) {
    state.signal.throwIfAborted()
    const step = route.steps[index]
    if (!sameIdentity(step.oldFile, source)) throw new PatchFallbackError('差量来源链不连续')
    const patchArtifact = operation.patches[index]
    if (!sameIdentity(entryIdentity(patchArtifact.entry), entryIdentity(step.patch))) {
      throw new PatchFallbackError('差量补丁身份不符')
    }
    try {
      await downloadArtifact(state, patchArtifact, operation.path)
    } catch (error) {
      if (isAbort(error, state.signal)) throw state.signal.reason ?? error
      if (isChecksumFailure(error)) {
        throw new PatchFallbackError('差量补丁下载校验失败：' + String((error as Error)?.message ?? error))
      }
      // A network/disk failure is not evidence that the signed route is bad.
      throw error
    }
    if (!await state.verifier.verify(patchArtifact.path, entryIdentity(step.patch), state.signal)) {
      throw new PatchFallbackError('差量补丁校验失败')
    }
    const targetIdentity = entryIdentity(step.newFile)
    const targetCache = nteCachePath(root, targetIdentity.md5, targetIdentity.size)
    const existing = await lstatOrNull(targetCache)
    if (existing && (existing.isSymbolicLink() || !existing.isFile())) {
      fail('更新缓存被链接或不是普通文件')
    }
    if (existing && existing.size === targetIdentity.size &&
        await state.verifier.verify(targetCache, targetIdentity, state.signal)) {
      await markNteCacheVerified(root, targetIdentity, state.signal).catch(() => undefined)
      source = targetIdentity
      sourcePath = targetCache
      state.verifier.remember(targetCache, targetIdentity, existing)
      continue
    }
    if (!await state.verifier.verify(sourcePath, source, state.signal)) {
      throw new PatchFallbackError('差量来源在应用前发生变化')
    }
    if (existing) {
      // An exact-size but unproven cache is corrupt (verify returned false).
      // Remove it before writing the temporary output so the patch scratch does
      // not need a second full-size allocation beside a useless file.
      await removeFile(targetCache)
      await removeFile(targetCache + '.verified')
      state.verifier.forget(targetCache)
    }
    await ensureNteDirectory(root, NTE_CACHE_DIR)
    const temporary = targetCache + PATCH_TEMP_SUFFIX
    const tempStat = await lstatOrNull(temporary)
    if (tempStat && (tempStat.isSymbolicLink() || !tempStat.isFile())) {
      fail('NTE 补丁临时路径被链接或不是普通文件')
    }
    await removeFile(temporary)
    state.signal.throwIfAborted()
    report(state, 'applying', operation.path)
    try {
      await applyHdiff(sourcePath, patchArtifact.path, temporary, state.signal, state.options)
    } catch (error) {
      await removeFile(temporary)
      if (isAbort(error, state.signal)) throw state.signal.reason ?? error
      throw new PatchFallbackError('应用差量补丁失败：' + String((error as Error)?.message ?? error))
    }
    state.signal.throwIfAborted()
    const produced = await lstatOrNull(temporary)
    if (!produced || produced.isSymbolicLink() || !produced.isFile() ||
        produced.size !== targetIdentity.size) {
      await removeFile(temporary)
      throw new PatchFallbackError('差量补丁输出大小不符')
    }
    if (!await state.verifier.verify(temporary, targetIdentity, state.signal)) {
      await removeFile(temporary)
      throw new PatchFallbackError('差量补丁输出校验失败')
    }
    state.signal.throwIfAborted()
    await fs.rename(temporary, targetCache)
    const final = await lstatOrNull(targetCache)
    if (!final || final.isSymbolicLink() || !final.isFile() || final.size !== targetIdentity.size) {
      throw new PatchFallbackError('差量补丁输出发布失败')
    }
    await markNteCacheVerified(root, targetIdentity, state.signal).catch(() => undefined)
    state.verifier.remember(targetCache, targetIdentity, final)
    source = targetIdentity
    sourcePath = targetCache
  }
  if (!sameIdentity(source, { md5: operation.md5, size: operation.size })) {
    throw new PatchFallbackError('差量路线未生成目标内容')
  }
  const finalCheck = await verifyTargetCache(root, operation.full.entry, state.signal, state.verifier)
  if (!finalCheck) throw new PatchFallbackError('差量目标缓存校验失败')
  report(state, 'verifying', operation.path)
}

/** Recompute every cache path from its identity before a plan can write. */
function validatePlan(root: string, plan: NteTransferPlan): void {
  if (!Array.isArray(plan.artifacts) || !Array.isArray(plan.fallbackArtifacts) ||
      !Array.isArray(plan.operations) || !plan.space) {
    fail('NTE 传输计划结构无效')
  }
  const seen = new Set<string>()
  for (const artifact of [...plan.artifacts, ...plan.fallbackArtifacts]) {
    assertIdentity({ md5: artifact.md5, size: artifact.size }, '缓存')
    if (artifact.md5 !== artifact.md5.toLowerCase() ||
        artifact.entry.md5 !== artifact.md5 || artifact.entry.size !== artifact.size ||
        artifact.path !== nteCachePath(root, artifact.md5, artifact.size) ||
        artifact.cache !== nteCacheRelativePath(artifact.md5, artifact.size) ||
        !Number.isSafeInteger(artifact.remainingBytes) || artifact.remainingBytes < 0 ||
        artifact.remainingBytes > artifact.size) {
      fail('NTE 传输缓存路径无效')
    }
    if (seen.has(`${artifact.md5}.${artifact.size}.${artifact.purpose}`)) {
      fail('NTE 传输计划包含重复缓存')
    }
    seen.add(`${artifact.md5}.${artifact.size}.${artifact.purpose}`)
  }
  for (const operation of plan.operations) {
    assertIdentity({ md5: operation.md5, size: operation.size }, '操作')
    if (operation.md5 !== operation.md5.toLowerCase() ||
        operation.pathCache !== nteCachePath(root, operation.md5, operation.size)) {
      fail('NTE 传输操作缓存路径无效')
    }
    if (operation.full.md5 !== operation.md5 || operation.full.size !== operation.size) {
      fail('NTE 传输回退资源身份不符')
    }
    for (const patch of operation.patches) {
      if (patch.path !== nteCachePath(root, patch.md5, patch.size) ||
          patch.cache !== nteCacheRelativePath(patch.md5, patch.size)) {
        fail('NTE 传输补丁缓存路径无效')
      }
    }
    if (operation.route) {
      if (operation.route.steps.length !== operation.patches.length) {
        fail('NTE 传输差量步骤与补丁数量不符')
      }
      for (let index = 0; index < operation.route.steps.length; index++) {
        if (operation.route.steps[index].patch.md5 !== operation.patches[index].md5 ||
            operation.route.steps[index].patch.size !== operation.patches[index].size) {
          fail('NTE 传输差量补丁身份不符')
        }
      }
    } else if (operation.patches.length !== 0) {
      fail('NTE 传输计划包含无路线的补丁')
    }
  }
  for (const value of [plan.targetBytes, plan.selectedBytes, plan.remainingBytes,
    plan.fallbackBytes, plan.space.targetBytes, plan.space.selectedBytes,
    plan.space.remainingBytes, plan.space.additionalBytes, plan.space.peakBytes,
    plan.space.reserveBytes]) {
    if (!Number.isSafeInteger(value) || value < 0) fail('NTE 传输计划统计无效')
  }
}

async function cleanupPatchArtifacts(state: ExecutionState): Promise<void> {
  if (state.plan.mode !== 'update') return
  const keepTargets = new Set<string>()
  for (const operation of state.plan.operations) keepTargets.add(`${operation.md5}.${operation.size}`)
  const keepArtifacts = new Set<string>()
  for (const artifact of [...state.plan.artifacts, ...state.plan.fallbackArtifacts]) {
    keepArtifacts.add(`${artifact.md5}.${artifact.size}`)
  }
  for (const artifact of state.plan.artifacts) {
    if (artifact.purpose !== 'patch') continue
    const identity = `${artifact.md5}.${artifact.size}`
    if (keepTargets.has(identity)) continue
    await fs.rm(artifact.path, { force: true }).catch(() => undefined)
    await fs.rm(artifact.path + '.verified', { force: true }).catch(() => undefined)
    await fs.rm(artifact.path + '.part', { force: true }).catch(() => undefined)
    await fs.rm(artifact.path + '.part.identity', { force: true }).catch(() => undefined)
  }
  // Multi-step routes may have produced intermediate full-content caches that
  // no target or selected artifact owns. They are not needed after success and
  // would otherwise accumulate; targets and patch payloads are preserved.
  for (const operation of state.plan.operations) {
    for (const step of operation.route?.steps ?? []) {
      const identity = keyOf(step.newFile)
      if (keepTargets.has(identity) || keepArtifacts.has(identity)) continue
      const cache = nteCachePath(state.root, step.newFile.md5, step.newFile.size)
      await fs.rm(cache, { force: true }).catch(() => undefined)
      await fs.rm(cache + '.verified', { force: true }).catch(() => undefined)
      await fs.rm(cache + '.part', { force: true }).catch(() => undefined)
      await fs.rm(cache + '.part.identity', { force: true }).catch(() => undefined)
    }
  }
}

/**
 * Execute a prepared plan. Pre-downloads only fill content cache; formal updates
 * verify/apply signed routes into the full-target cache, fall back to the full
 * resource on patch failure, and never touch a live game file.
 */
export async function executeNteTransfers(
  install: NteInstall,
  target: NteTarget,
  plan: NteTransferPlan,
  mode: NteTransferMode,
  signal: AbortSignal,
  onProgress?: (progress: NteTransferProgress) => void,
  options: NteTransferExecuteOptions = {}
): Promise<NteTransferResult> {
  signal.throwIfAborted()
  if (!install || typeof install.root !== 'string') fail('NTE 传输执行上下文无效')
  if (!plan || plan.schema !== 1 || plan.mode !== mode || mode !== 'update' && mode !== 'preDownload') {
    fail('NTE 传输计划无效')
  }
  if (plan.branch !== target.branch || plan.version !== target.version ||
      plan.listHash !== target.listHash.toLowerCase() || plan.diffHash !== target.diffHash.toLowerCase()) {
    fail('NTE 传输计划与更新目标不一致')
  }
  validatePlan(install.root, plan)
  if (mode === 'preDownload' && await readNteCommitJournal(install.root)) {
    throw new Error('请先完成上次中断的更新，再预下载')
  }
  await ensureNteDirectory(install.root, NTE_CACHE_DIR)
  const requireSpace = options.requireSpace ?? requireDiskSpace
  if (plan.space.additionalBytes > 0) {
    await requireSpace([{ path: install.root, bytes: plan.space.peakBytes }])
  }
  signal.throwIfAborted()

  const verifier = new NteFileVerifier()
  const total = mode === 'preDownload' ? plan.selectedBytes : plan.targetBytes
  const state: ExecutionState = {
    root: install.root,
    plan,
    target,
    signal,
    verifier,
    options,
    requireSpace,
    totalDownloadBytes: 0,
    downloadedBytes: 0,
    completed: 0,
    total,
    onProgress: onProgress ?? (() => undefined),
    downloadSizes: new Map(),
    downloadedIdentities: new Set()
  }
  for (const artifact of plan.artifacts) {
    const identity = `${artifact.md5}.${artifact.size}`
    if (!state.downloadSizes.has(identity)) {
      state.downloadSizes.set(identity, artifact.remainingBytes)
      state.totalDownloadBytes += artifact.remainingBytes
    }
  }
  report(state, 'checking')

  const result: NteTransferResult = {
    mode,
    completedBytes: 0,
    totalBytes: total,
    downloadedBytes: 0,
    verifiedTargets: 0,
    fallbackPaths: [],
    appliedPatches: []
  }

  try {
    if (mode === 'preDownload') {
      for (const artifact of plan.artifacts) {
        signal.throwIfAborted()
        await downloadArtifact(state, artifact, artifact.cache)
        state.completed += artifact.size
        result.completedBytes = state.completed
        report(state, 'verifying', artifact.cache)
      }
      signal.throwIfAborted()
      report(state, 'done')
      result.downloadedBytes = state.downloadedBytes
      return result
    }

    for (const operation of plan.operations) {
      signal.throwIfAborted()
      const targetEntry = target.manifest.byPath.get(operation.path.toLowerCase())
      if (!targetEntry || targetEntry.md5 !== operation.md5 || targetEntry.size !== operation.size) {
        fail('NTE 传输操作与官方资源清单不符：' + operation.path)
      }
      if (operation.full.path !== operation.pathCache ||
          operation.md5 !== targetEntry.md5 || operation.size !== targetEntry.size) {
        fail('NTE 传输目标缓存身份不符：' + operation.path)
      }
      const already = await verifyTargetCache(install.root, targetEntry, signal, verifier)
      if (!already) {
        let fellBack = false
        if (operation.route) {
          try {
            await applyRoute(state, operation)
          } catch (error) {
            if (isAbort(error, signal)) throw signal.reason ?? error
            if (!(error instanceof PatchFallbackError)) throw error
            fellBack = true
            result.fallbackPaths.push(operation.path)
            report(state, 'fallback', operation.path, true)
            const fullRemaining = await cacheRemaining(install.root, operation.full.entry)
            await requireSpace([{
              path: install.root,
              bytes: fullRemaining.remainingBytes + NTE_TRANSFER_RESERVE_BYTES
            }])
            signal.throwIfAborted()
          }
        }
        if (!operation.route || fellBack) {
          await downloadArtifact(state, operation.full, operation.path)
        }
        if (!await verifyTargetCache(install.root, targetEntry, signal, verifier)) {
          fail('NTE 更新目标缓存校验失败：' + operation.path)
        }
        if (operation.route && !fellBack) {
          for (const step of operation.route.steps) {
            result.appliedPatches.push(`${keyOf(step.oldFile)}>${keyOf(step.newFile)}`)
          }
        }
      }
      result.verifiedTargets++
      state.completed += operation.size
      result.completedBytes = state.completed
      report(state, 'verifying', operation.path)
    }
    signal.throwIfAborted()
    await cleanupPatchArtifacts(state)
    report(state, 'done')
    result.downloadedBytes = state.downloadedBytes
    return result
  } finally {
    // No live game file or official SDK state is ever written by this executor.
  }
}
