/**
 * Pure planning for official NTE lastdiff edges.
 *
 * Reference (behaviour only, no copied code):
 *   maxinglo/Hi3Helper.Plugin.NTE @ 79863eeb2daa04d7558c54e2e6dc9a733102217e
 *   NtePreload.cs (NtePatchList.Find / FindRoute)
 *   NteCNGameInstaller.Preload.cs (BuildPreloadTasks / BuildUpdateTasks)
 *
 * This module performs no I/O. Availability, cache validity, resumable partial
 * bytes and the decision to prefer a route over a full download are supplied by
 * the caller. All routes use authenticated NtePatchRecord edges only.
 */
import {
  isNteMd5,
  type NteContentIdentity,
  type NteFileEntry,
  type NtePatchRecord
} from './nteProtocol'

export interface NtePatchRoute {
  source: NteContentIdentity
  /** True only when the source is a verified content-cache entry, not installed. */
  sourceInCache: boolean
  /** Records in application order: source -> ... -> target. Empty means no work. */
  steps: readonly NtePatchRecord[]
  /**
   * Sum of not-yet-transferred bytes for the patch resources along the route.
   * It excludes the source, applying patches and writing the final game file.
   * Consumers must compare it with the full resource's remaining bytes.
   */
  remainingBytes: number
}

export type NtePatchSourceState = 'installed' | 'cached' | 'none'

export interface NtePatchRouteLookup {
  /**
   * Classify one content identity. Called at most once per distinct identity
   * during one search. 'installed' wins over a cache copy; 'cached' means a
   * verified content-cache file may be used as the source.
   */
  source(identity: NteContentIdentity): NtePatchSourceState
  /**
   * Remaining network bytes for one patch resource after validated resumable
   * partial data. Must be a safe integer in [0, patch.size]. Called at most
   * once per distinct patch resource. Omitted => patch.size.
   */
  remainingBytes?(patch: NteFileEntry): number
}

interface NtePatchGraph {
  byTarget: Map<string, readonly NtePatchRecord[]>
}

interface RouteNode {
  identity: NteContentIdentity
  key: string
  bytes: number
  steps: number
  sequence: number
  parent: RouteNode | null
  via: NtePatchRecord | null
}

// The same NteTarget.patches array is normally reused for every changed file.
// Memoising the reverse index keeps repeated planning calls linear in edges.
const graphCache = new WeakMap<readonly NtePatchRecord[], NtePatchGraph>()

function fail(reason: string): never {
  throw new TypeError(reason)
}

function identityKey(md5: string, size: number): string {
  return md5.toLowerCase() + '.' + size
}

function assertIdentity(identity: NteContentIdentity | null | undefined, what: string): void {
  if (!identity || typeof identity.md5 !== 'string' || !isNteMd5(identity.md5) ||
      !Number.isSafeInteger(identity.size) || identity.size < 0) {
    fail(`NTE 差分规划${what}无效`)
  }
}

function assertPatchRecord(record: NtePatchRecord): void {
  assertIdentity(record?.oldFile, '来源身份')
  assertIdentity(record.newFile, '目标身份')
  const patch = record.patch
  if (!patch || !isNteMd5(patch.md5) || !Number.isSafeInteger(patch.size) || patch.size < 0 ||
      patch.source?.kind !== 'resource' || !Array.isArray(patch.source.blocks)) {
    fail('NTE 差分规划补丁资源无效')
  }
}

function graphFor(patches: readonly NtePatchRecord[]): NtePatchGraph {
  const cached = graphCache.get(patches)
  if (cached) return cached
  const byTarget = new Map<string, NtePatchRecord[]>()
  for (const record of patches) {
    assertPatchRecord(record)
    const key = identityKey(record.newFile.md5, record.newFile.size)
    const entries = byTarget.get(key)
    if (entries) entries.push(record)
    else byTarget.set(key, [record])
  }
  const graph = { byTarget }
  graphCache.set(patches, graph)
  return graph
}

/**
 * Baseline direct pre-download selection, matching upstream NtePatchList.Find:
 * same target identity, same installed source identity for that path, and a
 * patch resource strictly smaller than the full target resource. Returns the
 * first official record or null. It reads no disk and verifies no cache.
 */
export function findNteDirectPreloadPatch(
  target: NteContentIdentity,
  previous: NteContentIdentity | null | undefined,
  patches: readonly NtePatchRecord[]
): NtePatchRecord | null {
  assertIdentity(target, '目标')
  if (!previous) return null
  assertIdentity(previous, '来源')
  const entries = graphFor(patches).byTarget.get(identityKey(target.md5, target.size))
  if (!entries) return null
  const previousKey = identityKey(previous.md5, previous.size)
  for (const record of entries) {
    if (identityKey(record.oldFile.md5, record.oldFile.size) !== previousKey) continue
    if (record.patch.size < target.size) return record
  }
  return null
}

function checkedAdd(left: number, right: number): number {
  const sum = left + right
  if (!Number.isSafeInteger(sum)) throw new RangeError('NTE 差分路由累计下载字节溢出')
  return sum
}

function remainingFor(
  patch: NteFileEntry,
  lookup: NtePatchRouteLookup,
  cache: Map<string, number>
): number {
  const key = identityKey(patch.md5, patch.size)
  const known = cache.get(key)
  if (known !== undefined) return known
  const value = lookup.remainingBytes ? lookup.remainingBytes(patch) : patch.size
  if (!Number.isSafeInteger(value) || value < 0 || value > patch.size) {
    throw new RangeError('NTE 差分补丁资源剩余字节无效')
  }
  cache.set(key, value)
  return value
}

function routeFrom(node: RouteNode, sourceInCache: boolean): NtePatchRoute {
  const steps: NtePatchRecord[] = []
  // Each parent link's via edge starts at the child identity and ends at its
  // parent, so walking source -> target already yields application order.
  for (let cursor: RouteNode | null = node; cursor?.via; cursor = cursor.parent) {
    steps.push(cursor.via)
  }
  return {
    source: { md5: node.identity.md5, size: node.identity.size },
    sourceInCache,
    steps,
    remainingBytes: node.bytes
  }
}

function less(left: RouteNode, right: RouteNode): boolean {
  if (left.bytes !== right.bytes) return left.bytes < right.bytes
  if (left.steps !== right.steps) return left.steps < right.steps
  return left.sequence < right.sequence
}

function heapPush(heap: RouteNode[], node: RouteNode): void {
  let index = heap.length
  heap.push(node)
  while (index > 0) {
    const parentIndex = (index - 1) >> 1
    const parent = heap[parentIndex]
    if (!less(node, parent)) break
    heap[index] = parent
    index = parentIndex
  }
  heap[index] = node
}

function heapPop(heap: RouteNode[]): RouteNode | undefined {
  if (heap.length === 0) return undefined
  const root = heap[0]
  const last = heap.pop()!
  if (heap.length === 0) return root
  let index = 0
  for (;;) {
    const left = index * 2 + 1
    if (left >= heap.length) break
    const right = left + 1
    const child = right < heap.length && less(heap[right], heap[left]) ? right : left
    if (!less(heap[child], last)) break
    heap[index] = heap[child]
    index = child
  }
  heap[index] = last
  return root
}

/**
 * Find the cheapest patch route from a verified installed/cached source to the
 * target, mirroring upstream NtePatchList.FindRoute:
 *  - search backwards from target.newFile;
 *  - an edge costs its patch resource's remaining bytes (partial reuse included);
 *  - stop at the first installed/cached identity;
 *  - never revisit an expanded identity (cycles/repeats are excluded);
 *  - ties: fewer steps, then official record insertion order.
 *
 * A zero-step route means the target itself is already available. It is useful
 * for availability checks, but callers choosing a patch over a full download
 * must require steps.length > 0 and remainingBytes < full remaining bytes.
 */
export function findNtePatchRoute(
  target: NteContentIdentity,
  patches: readonly NtePatchRecord[],
  lookup: NtePatchRouteLookup
): NtePatchRoute | null {
  assertIdentity(target, '目标')
  if (typeof lookup?.source !== 'function') throw new TypeError('NTE 差分规划缺少来源回调')
  const targetKey = identityKey(target.md5, target.size)
  const sourceStates = new Map<string, NtePatchSourceState>()

  const classify = (identity: NteContentIdentity, key: string): NtePatchSourceState => {
    const known = sourceStates.get(key)
    if (known !== undefined) return known
    const state = lookup.source(identity)
    if (state !== 'installed' && state !== 'cached' && state !== 'none') {
      throw new TypeError('NTE 差分来源回调返回值无效')
    }
    sourceStates.set(key, state)
    return state
  }

  const targetState = classify(target, targetKey)
  if (targetState !== 'none') {
    return {
      source: { md5: target.md5, size: target.size },
      sourceInCache: targetState === 'cached',
      steps: [],
      remainingBytes: 0
    }
  }

  const graph = graphFor(patches)
  if (!graph.byTarget.has(targetKey)) return null
  const remainingCache = new Map<string, number>()
  const visited = new Set<string>()
  const heap: RouteNode[] = []
  let sequence = 0
  heapPush(heap, {
    identity: target,
    key: targetKey,
    bytes: 0,
    steps: 0,
    sequence: 0,
    parent: null,
    via: null
  })

  while (heap.length > 0) {
    const node = heapPop(heap)!
    if (visited.has(node.key)) continue
    visited.add(node.key)
    const state = classify(node.identity, node.key)
    if (state !== 'none') return routeFrom(node, state === 'cached')
    const entries = graph.byTarget.get(node.key)
    if (!entries) continue
    for (const record of entries) {
      const oldKey = identityKey(record.oldFile.md5, record.oldFile.size)
      if (visited.has(oldKey)) continue
      const bytes = checkedAdd(node.bytes, remainingFor(record.patch, lookup, remainingCache))
      heapPush(heap, {
        identity: record.oldFile,
        key: oldKey,
        bytes,
        steps: node.steps + 1,
        sequence: ++sequence,
        parent: node,
        via: record
      })
    }
  }
  return null
}
