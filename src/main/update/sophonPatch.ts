import { promises as fs, createReadStream, createWriteStream } from 'fs'
import { pipeline } from 'stream/promises'
import { createHash, randomUUID } from 'crypto'
import { gamePath, requirePlainGamePath, retryHoYo } from './hoyoFiles'
import { join, dirname } from 'path'
import { fields } from './sophonProto'
import type { HardLinkService } from '../services/hardLinkService'
import { forEachResource, resourceProgress } from './hoyoSchedule'
import { cacheHoYoResource } from './hoyoResourceCache'
import type { RecordSophonCache } from './sophonCacheOwnership'
import { md5File } from '../services/hash'
import { allowGameFileWrite } from '../services/writableGameFile'
import { requireDiskSpace } from '../services/diskSpace'
import { runTaskProcess } from '../services/taskProcess'
import { temporaryGameFile } from './hoyoTemp'
import { hpatchzArgs } from './hoyoPatchArgs'
import { downloadGameFile, downloadManifest, getHoYoMetadata, hoyoFetch } from './hoyoNetwork'

const CHUNK_API = 'https://downloader-api.mihoyo.com/downloader/sophon_chunk/api'
const LDIFF = 'ldiff'
const CACHE_DOWNLOADS = 'cache-downloads'
const PATCHES = 'patches'

export class PatchBuildNotFound extends Error {}

export interface PatchCategory {
  categoryId: string
  matchingField: string
  manifestMd5?: string
  manifestSize?: number
  manifestId: string
  manifestUrlPrefix: string
  manifestCompression: number
  manifestSuffix: string
  diffUrlPrefix: string
  diffCompression: number
  diffSuffix: string
  versions: Record<string, { compressedSize: number; fileCount: number }>
}
export interface PatchBuild {
  patchId: string
  tag: string
  categories: PatchCategory[]
}

interface PatchChunk {
  patchName: string
  patchFileSize: number
  patchFileMd5: string
  patchOffset: number
  patchLength: number
  originalFileName: string
  originalFileLength: number
  originalFileMd5: string
}
interface PatchAsset {
  assetName: string
  size: number
  md5: string
  infos: { versionTag: string; chunk: PatchChunk }[]
}
interface UnusedAsset {
  versionTag: string
  files: { fileName: string }[]
}
interface PatchProto {
  mode: number
  patchAssets: PatchAsset[]
  unusedAssets: UnusedAsset[]
}

export async function getPatchBuild(branch: {
  branch: string
  packageId: string
  password: string
}, signal?: AbortSignal): Promise<PatchBuild> {
  const url =
    `${CHUNK_API}/getPatchBuild?branch=${encodeURIComponent(branch.branch)}` +
    `&package_id=${encodeURIComponent(branch.packageId)}&password=${encodeURIComponent(branch.password)}`
  return getHoYoMetadata(`GameSophonPatchBuild_${JSON.stringify([branch.packageId, branch.branch])}`,
    async token => parsePatchBuild(await hoyoFetch(url, { signal: token, method: 'POST' })), signal)
}

async function parsePatchBuild(res: Response): Promise<PatchBuild> {
  const json = (await res.json()) as {
    retcode: number
    message: string
    data?: {
      patch_id: string
      tag: string
      manifests: {
        category_id: string
        matching_field?: string
        manifest: { id: string; uncompressed_size?: string; checksum?: string }
        manifest_download: { url_prefix: string; compression?: number; url_suffix?: string }
        diff_download: { url_prefix: string; compression?: number; url_suffix?: string }
        stats?: Record<string, { compressed_size?: string; file_count?: string }>
      }[]
    }
  }
  if (json.retcode === -202 || (json.retcode === 0 && !json.data)) throw new PatchBuildNotFound(json.message || 'patch build not found')
  if (json.retcode !== 0 || !json.data) throw new Error(json.message || 'getPatchBuild 失败')
  return {
    patchId: json.data.patch_id,
    tag: json.data.tag,
    categories: (json.data.manifests ?? []).map((m) => ({
      categoryId: m.category_id,
      matchingField: m.matching_field ?? '',
      manifestId: m.manifest.id,
      manifestMd5: m.manifest.checksum,
      manifestSize: m.manifest.uncompressed_size === undefined ? undefined : Number(m.manifest.uncompressed_size),
      manifestUrlPrefix: m.manifest_download.url_prefix,
      manifestCompression: m.manifest_download.compression ?? 1,
      manifestSuffix: m.manifest_download.url_suffix ?? '',
      diffUrlPrefix: m.diff_download.url_prefix,
      diffCompression: m.diff_download.compression ?? 1,
      diffSuffix: m.diff_download.url_suffix ?? '',
      versions: Object.fromEntries(
        Object.entries(m.stats ?? {}).map(([k, v]) => [
          k,
          { compressedSize: Number(v.compressed_size ?? 0), fileCount: Number(v.file_count ?? 0) }
        ])
      )
    }))
  }
}

const str = (b: Uint8Array): string => Buffer.from(b).toString('utf8')

function parsePatchChunk(buf: Uint8Array): PatchChunk {
  const chunk: PatchChunk = {
    patchName: '',
    patchFileSize: 0,
    patchFileMd5: '',
    patchOffset: 0,
    patchLength: 0,
    originalFileName: '',
    originalFileLength: 0,
    originalFileMd5: ''
  }
  for (const f of fields(buf)) {
    if (f.wire === 2 && f.sub) {
      if (f.field === 1) chunk.patchName = str(f.sub)
      else if (f.field === 5) chunk.patchFileMd5 = str(f.sub)
      else if (f.field === 8) chunk.originalFileName = str(f.sub)
      else if (f.field === 10) chunk.originalFileMd5 = str(f.sub)
    } else if (f.wire === 0 && f.num !== undefined) {
      if (f.field === 4) chunk.patchFileSize = Number(f.num)
      else if (f.field === 6) chunk.patchOffset = Number(f.num)
      else if (f.field === 7) chunk.patchLength = Number(f.num)
      else if (f.field === 9) chunk.originalFileLength = Number(f.num)
    }
  }
  return chunk
}

function parsePatchProto(buf: Uint8Array): PatchProto {
  const proto: PatchProto = { mode: 0, patchAssets: [], unusedAssets: [] }
  for (const f of fields(buf)) {
    if (f.field === 3 && f.wire === 0) proto.mode = Number(f.num)
    if (f.wire !== 2 || !f.sub) continue
    if (f.field === 1) {
      const asset: PatchAsset = { assetName: '', size: 0, md5: '', infos: [] }
      for (const af of fields(f.sub)) {
        if (af.field === 2 && af.wire === 0) asset.size = Number(af.num)
        if (af.wire === 2 && af.sub) {
          if (af.field === 1) asset.assetName = str(af.sub)
          else if (af.field === 3) asset.md5 = str(af.sub)
          else if (af.field === 4) {
            const info = { versionTag: '', chunk: parsePatchChunk(new Uint8Array()) }
            for (const inf of fields(af.sub)) {
              if (inf.wire === 2 && inf.sub) {
                if (inf.field === 1) info.versionTag = str(inf.sub)
                else if (inf.field === 2) info.chunk = parsePatchChunk(inf.sub)
              }
            }
            asset.infos.push(info)
          }
        }
      }
      proto.patchAssets.push(asset)
    } else if (f.field === 2) {
      const unused: UnusedAsset = { versionTag: '', files: [] }
      for (const uf of fields(f.sub)) {
        if (uf.wire === 2 && uf.sub) {
          if (uf.field === 1) unused.versionTag = str(uf.sub)
          else if (uf.field === 2) {
            for (const inf of fields(uf.sub)) {
              if (inf.field === 1 && inf.wire === 2 && inf.sub) {
                for (const filef of fields(inf.sub)) {
                  if (filef.field === 1 && filef.wire === 2 && filef.sub) {
                    unused.files.push({ fileName: str(filef.sub) })
                  }
                }
              }
            }
          }
        }
      }
      proto.unusedAssets.push(unused)
    }
  }
  return proto
}

/**
 * Resource names come from remote manifests. Turn them into one strict form
 * before any path comparison and keep the original case for actual I/O:
 * forward slashes, no empty/`.`/`..` segments, and Windows-equivalent keys.
 */
function resourceSegments(name: string): string[] {
  if (typeof name !== 'string' || !name || name.includes('\0') || name.includes(':') || /^[\\/]/.test(name)) {
    throw new Error('无效的游戏资源路径')
  }
  const segments: string[] = []
  for (const part of name.replaceAll('\\', '/').split('/')) {
    if (!part || part === '.') continue
    if (part === '..' || /[<>:"|?*\u0000-\u001f]/.test(part) || /[. ]$/.test(part) ||
        /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)) {
      throw new Error('无效的游戏资源路径')
    }
    segments.push(part)
  }
  if (!segments.length) throw new Error('无效的游戏资源路径')
  return segments
}

function resourcePath(name: string): string {
  return resourceSegments(name).join('/')
}

/** Windows paths are case-insensitive and accept either separator. */
function resourceKey(name: string): string {
  return resourceSegments(name).map(part => part.toLowerCase()).join('/')
}

function blobPath(dir: string, name: string): string {
  return gamePath(join(dir, LDIFF), resourcePath(name))
}

function slicePath(dir: string, name: string, offset: number): string {
  return gamePath(join(dir, LDIFF), resourcePath(name + '_' + offset))
}

async function fileMatches(path: string, size: number, md5: string, signal?: AbortSignal, requireMd5 = true): Promise<boolean> {
  signal?.throwIfAborted()
  try {
    const stat = await fs.stat(path)
    if (!stat.isFile() || stat.size !== size) return false
    if (!md5) return !requireMd5
    const actual = await md5File(path, signal)
    signal?.throwIfAborted()
    return actual === md5.toLowerCase()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

async function fileLength(path: string): Promise<number> {
  try {
    const stat = await fs.stat(path)
    return stat.isFile() ? stat.size : -1
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return -1
    throw error
  }
}

interface PatchTask { category: PatchCategory; asset: PatchAsset; chunk: PatchChunk; mode: number }

interface PatchGroup {
  name: string
  size: number
  md5: string
  category: PatchCategory
  tasks: PatchTask[]
}

function groupPatchTasks(tasks: readonly PatchTask[]): { groups: PatchGroup[]; byTask: Map<PatchTask, PatchGroup> } {
  const groups = new Map<string, PatchGroup>()
  const byTask = new Map<PatchTask, PatchGroup>()
  for (const task of tasks) {
    const { asset, chunk } = task
    if (typeof asset.assetName !== 'string' || typeof asset.md5 !== 'string' ||
        !Number.isSafeInteger(asset.size) || asset.size < 0 ||
        typeof chunk.patchName !== 'string' || typeof chunk.patchFileMd5 !== 'string' ||
        !Number.isSafeInteger(chunk.patchFileSize) || chunk.patchFileSize < 0 ||
        !Number.isSafeInteger(chunk.patchOffset) || chunk.patchOffset < 0 ||
        !Number.isSafeInteger(chunk.patchLength) || chunk.patchLength < 0 ||
        !Number.isSafeInteger(chunk.patchOffset + chunk.patchLength) ||
        chunk.patchOffset + chunk.patchLength > chunk.patchFileSize) {
      throw new Error('无效的补丁范围')
    }
    resourceKey(asset.assetName)
    resourceKey(chunk.patchName)
    if (chunk.originalFileName) resourceKey(chunk.originalFileName)
    const key = resourceKey(chunk.patchName)
    let group = groups.get(key)
    if (!group) {
      group = { name: chunk.patchName, size: chunk.patchFileSize, md5: chunk.patchFileMd5, category: task.category, tasks: [] }
      groups.set(key, group)
    } else if (group.size !== chunk.patchFileSize ||
      group.md5.toLowerCase() !== chunk.patchFileMd5.toLowerCase()) {
      throw new Error('补丁文件元数据不一致')
    }
    group.tasks.push(task)
    byTask.set(task, group)
  }
  for (const group of groups.values()) {
    const ranges = new Map<number, number>()
    for (const { chunk } of group.tasks) {
      const length = ranges.get(chunk.patchOffset)
      if (length !== undefined && length !== chunk.patchLength) throw new Error('补丁文件范围不一致')
      ranges.set(chunk.patchOffset, chunk.patchLength)
    }
  }
  return { groups: [...groups.values()], byTask }
}

/**
 * A normalized target must not be written by two tasks. Case-only variants are
 * the same Windows file, so identical metadata is deduplicated and different
 * content is rejected instead of letting task order decide the winner.
 */
function uniquePatchTasks(tasks: readonly PatchTask[]): PatchTask[] {
  const byTarget = new Map<string, PatchTask>()
  const result: PatchTask[] = []
  for (const task of tasks) {
    if (typeof task.asset.assetName !== 'string' || typeof task.asset.md5 !== 'string' ||
        !Number.isSafeInteger(task.asset.size) || task.asset.size < 0) {
      throw new Error('无效的补丁范围')
    }
    const key = resourceKey(task.asset.assetName)
    const previous = byTarget.get(key)
    if (previous) {
      if (previous.asset.size !== task.asset.size ||
          previous.asset.md5.toLowerCase() !== task.asset.md5.toLowerCase()) {
        throw new Error('补丁目标元数据不一致')
      }
      continue
    }
    byTarget.set(key, task)
    result.push(task)
  }
  return result
}

const WORK_ROOT = '.kevin-launcher-update'

function checkedWork(work: string | undefined): string | undefined {
  if (work !== undefined && !/^[a-f0-9]{64}$/.test(work)) throw new Error('游戏更新工作目录无效')
  return work
}

interface PatchWorkspace {
  readonly dir: string
  readonly key: string
  slice(group: PatchGroup, chunk: PatchChunk, generation: string): string
  sliceDirectory(group: PatchGroup, chunk: PatchChunk): string
  donor(key: string): string
  close(): Promise<void>
}

function createPatchWorkspace(dir: string, work?: string): PatchWorkspace {
  const key = checkedWork(work) ?? createHash('sha256').update(randomUUID()).digest('hex')
  const root = gamePath(dir, `${WORK_ROOT}/${key}`)
  const range = (group: PatchGroup, chunk: PatchChunk): string =>
    createHash('sha256').update(rangeKey(group.name, chunk.patchOffset, chunk.patchLength)).digest('hex')
  return {
    dir,
    key,
    slice(group, chunk, generation) {
      const destination = gamePath(dir, `slices/${range(group, chunk)}/${generation}`)
      return temporaryGameFile(dir, key, 'patch-slices', destination)
    },
    sliceDirectory(group, chunk) {
      const destination = gamePath(dir, `slices/${range(group, chunk)}`)
      return temporaryGameFile(dir, key, 'patch-slices', destination)
    },
    donor(sourceKey) {
      const destination = gamePath(dir, `donors/${createHash('sha256').update(sourceKey).digest('hex')}`)
      return temporaryGameFile(dir, key, 'patch-donors', destination)
    },
    async close() {
      if (work !== undefined) return
      try {
        await requirePlainGamePath(dir, root)
        await fs.rm(root, { recursive: true, force: true })
      } catch {
        // A reparse point appears after creation. Leave it alone rather than
        // deleting anything outside this task's private workspace.
      }
    }
  }
}

type SliceTrust = 'trusted' | 'untrusted' | 'invalid'

const sliceSidecar = (path: string): string => path + '.json'

async function readSliceTrust(path: string, signal: AbortSignal): Promise<SliceTrust> {
  signal.throwIfAborted()
  let text: string | undefined
  try {
    text = await fs.readFile(sliceSidecar(path), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return 'invalid'
  }
  if (text === undefined) return 'untrusted'
  try {
    const value = JSON.parse(text) as { size?: unknown; md5?: unknown }
    const info = await fs.lstat(path)
    if (!info.isFile() || info.isSymbolicLink() ||
        !Number.isSafeInteger(value.size) || value.size !== info.size ||
        typeof value.md5 !== 'string' || !/^[a-f0-9]{32}$/i.test(value.md5)) return 'invalid'
    return (await md5File(path, signal)).toLowerCase() === value.md5.toLowerCase() ? 'trusted' : 'invalid'
  } catch (error) {
    signal.throwIfAborted()
    return 'invalid'
  }
}

async function removeSliceFile(path: string): Promise<void> {
  await fs.rm(path, { force: true }).catch(() => undefined)
  await fs.rm(sliceSidecar(path), { force: true }).catch(() => undefined)
}

/** Record a slice digest only after the produced target has been authenticated. */
async function rememberSlice(path: string, size: number, signal: AbortSignal): Promise<void> {
  const digest = await md5File(path, signal)
  const sidecar = sliceSidecar(path)
  const temporary = `${sidecar}.${randomUUID()}.tmp`
  await fs.writeFile(temporary, JSON.stringify({ size, md5: digest }))
  await fs.rm(sidecar, { force: true })
  await fs.rename(temporary, sidecar)
}

async function slicePrefixLength(dir: string, path: string, length: number, signal: AbortSignal): Promise<number> {
  signal.throwIfAborted()
  const info = await fs.lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!info?.isFile() || info.isSymbolicLink() || info.size <= 0 || info.size > length) return 0
  await requirePlainGamePath(dir, path)
  // A complete slice without an authenticated sidecar is only a candidate; it
  // may be corrupt. Counting it as zero would repeat the false-zero estimate.
  if (info.size === length) return await readSliceTrust(path, signal) === 'trusted' ? length : 0
  return info.size
}

async function legacyPrefixLength(dir: string, group: PatchGroup, chunk: PatchChunk,
  signal: AbortSignal
): Promise<number> {
  signal.throwIfAborted()
  const path = slicePath(dir, group.name, chunk.patchOffset)
  const info = await fs.lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!info?.isFile() || info.isSymbolicLink() || info.size <= 0 || info.size > chunk.patchLength) return 0
  await requirePlainGamePath(dir, path)
  // Legacy slices have no digest and belong to another writer. Only a partial
  // prefix is certainly local; a complete one still needs patch validation.
  return info.size === chunk.patchLength ? 0 : info.size
}

async function listSliceFiles(directory: string): Promise<string[]> {
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return []
    throw error
  })
  return entries
    .filter(entry => entry.isFile() && !entry.name.endsWith('.json') && !entry.name.includes('.'))
    .map(entry => join(directory, entry.name))
}

/** Hash each relevant file at most once per plan, but never cache cancellations or failures. */
class PatchVerifier {
  private readonly targets = new Map<string, Promise<boolean>>()
  private readonly sources = new Map<string, Promise<boolean>>()
  private readonly blobs = new Map<string, Promise<boolean>>()

  constructor(private readonly dir: string, private readonly signal: AbortSignal,
    private readonly workspace: PatchWorkspace
  ) {}

  private once<T>(values: Map<string, Promise<T>>, key: string, work: () => Promise<T>): Promise<T> {
    const existing = values.get(key)
    if (existing) return existing
    const pending = work()
    values.set(key, pending)
    void pending.catch(() => {
      if (values.get(key) === pending) values.delete(key)
    })
    return pending
  }

  target(task: PatchTask): Promise<boolean> {
    const { asset } = task
    if (!asset.md5) return Promise.resolve(false)
    const key = resourceKey(asset.assetName) + '\0' + asset.size + '\0' + asset.md5.toLowerCase()
    return this.once(this.targets, key, async () => {
      this.signal.throwIfAborted()
      const path = gamePath(this.dir, resourcePath(asset.assetName))
      await requirePlainGamePath(this.dir, path)
      return fileMatches(path, asset.size, asset.md5, this.signal)
    })
  }

  source(task: PatchTask): Promise<boolean> {
    const { chunk } = task
    if (!chunk.originalFileName || !chunk.originalFileMd5) return Promise.resolve(false)
    const key = resourceKey(chunk.originalFileName) + '\0' + chunk.originalFileLength + '\0' + chunk.originalFileMd5.toLowerCase()
    return this.once(this.sources, key, async () => {
      this.signal.throwIfAborted()
      const path = gamePath(this.dir, resourcePath(chunk.originalFileName))
      await requirePlainGamePath(this.dir, path)
      return fileMatches(path, chunk.originalFileLength, chunk.originalFileMd5, this.signal)
    })
  }

  blob(group: PatchGroup): Promise<boolean> {
    if (!group.md5) return Promise.resolve(false)
    const key = resourceKey(group.name) + '\0' + group.size + '\0' + group.md5.toLowerCase()
    return this.once(this.blobs, key, async () => {
      this.signal.throwIfAborted()
      const path = blobPath(this.dir, group.name)
      await requirePlainGamePath(this.dir, path)
      return fileMatches(path, group.size, group.md5, this.signal)
    })
  }

  /** Private slices and old read-only public slices are local reads; only the suffix is traffic. */
  async sliceRemaining(group: PatchGroup, chunk: PatchChunk): Promise<number> {
    this.signal.throwIfAborted()
    if (await this.blob(group)) return 0
    let available = 0
    for (const path of await listSliceFiles(this.workspace.sliceDirectory(group, chunk))) {
      this.signal.throwIfAborted()
      available = Math.max(available, await slicePrefixLength(this.dir, path, chunk.patchLength, this.signal))
    }
    available = Math.max(available, await legacyPrefixLength(this.dir, group, chunk, this.signal))
    return Math.max(0, chunk.patchLength - available)
  }
}

interface SliceLease {
  key: string
  path: string
  refs: number
  invalid: boolean
}

/**
 * One verified private file per patch range, shared by all targets that use the
 * range. Invalidation never touches the public ldiff tree; only this task's
 * private candidate is discarded.
 */
class PatchSlicePool {
  private readonly leases = new Map<string, Promise<SliceLease>>()
  private readonly invalidPaths = new Set<string>()
  private readonly legacyBad = new Set<string>()

  constructor(private readonly dir: string, private readonly workspace: PatchWorkspace,
    private readonly verifier: PatchVerifier
  ) {}

  private key(group: PatchGroup, chunk: PatchChunk): string {
    return rangeKey(group.name, chunk.patchOffset, chunk.patchLength) + '\0' + group.md5.toLowerCase()
  }

  private async candidates(group: PatchGroup, chunk: PatchChunk): Promise<{ path: string; size: number }[]> {
    const result: { path: string; size: number }[] = []
    for (const path of await listSliceFiles(this.workspace.sliceDirectory(group, chunk))) {
      if (this.invalidPaths.has(path)) continue
      const info = await fs.lstat(path).catch(() => null)
      if (!info?.isFile() || info.isSymbolicLink() || info.size <= 0 || info.size > chunk.patchLength) continue
      result.push({ path, size: info.size })
    }
    return result.sort((left, right) =>
      right.size - left.size || Number(right.path.endsWith('current')) - Number(left.path.endsWith('current')))
  }

  async acquire(group: PatchGroup, task: PatchTask, signal: AbortSignal,
    progress: (bytes: number) => void, fresh: boolean
  ): Promise<SliceLease> {
    const chunk = task.chunk
    const key = this.key(group, chunk)
    for (let attempt = 0; attempt < 3; attempt++) {
      signal.throwIfAborted()
      let pending = this.leases.get(key)
      if (!pending) {
        pending = this.create(key, group, chunk, signal, progress, fresh || attempt > 0)
        this.leases.set(key, pending)
        void pending.catch(() => {
          if (this.leases.get(key) === pending) this.leases.delete(key)
        })
      }
      const lease = await pending
      if (!lease.invalid && !this.invalidPaths.has(lease.path)) {
        lease.refs++
        return lease
      }
      if (this.leases.get(key) === pending) this.leases.delete(key)
      fresh = true
    }
    throw new Error('补丁片段重试次数过多')
  }

  invalidate(lease: SliceLease): void {
    if (lease.invalid) return
    lease.invalid = true
    this.invalidPaths.add(lease.path)
    this.legacyBad.add(lease.key)
    this.leases.delete(lease.key)
  }

  async release(lease: SliceLease): Promise<void> {
    lease.refs--
    if (lease.refs <= 0 && lease.invalid) await removeSliceFile(lease.path)
  }

  private async create(key: string, group: PatchGroup, chunk: PatchChunk, signal: AbortSignal,
    progress: (bytes: number) => void, fresh: boolean
  ): Promise<SliceLease> {
    const length = chunk.patchLength
    const current = this.workspace.slice(group, chunk, 'current')
    let path = current
    if (!fresh) {
      const best = (await this.candidates(group, chunk))[0]
      if (best) path = best.path
    } else {
      path = this.workspace.slice(group, chunk, `retry-${randomUUID()}`)
    }
    await requirePlainGamePath(this.dir, path)
    await fs.mkdir(dirname(path), { recursive: true })
    let info = await fs.lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (info && (!info.isFile() || info.isSymbolicLink() || info.size > length)) {
      await removeSliceFile(path)
      info = null
    }
    if (info?.isFile() && info.size === length) {
      const trust = await readSliceTrust(path, signal)
      if (trust === 'invalid') {
        await removeSliceFile(path)
        info = null
      } else {
        return { key, path, refs: 0, invalid: false }
      }
    }
    if (await this.verifier.blob(group)) {
      await this.copyBlob(group, chunk, path, signal)
      return { key, path, refs: 0, invalid: false }
    }
    if (!fresh && !this.legacyBad.has(key) && path === current) {
      await this.seedFromLegacy(group, chunk, path, signal)
    }
    await downloadGameFile({
      url: group.category.diffUrlPrefix + '/' + group.name + group.category.diffSuffix,
      path, size: length, offset: chunk.patchOffset, signal, onProgress: progress
    })
    if (await fileLength(path) !== length) {
      await removeSliceFile(path)
      throw new Error('补丁片段不完整')
    }
    return { key, path, refs: 0, invalid: false }
  }

  /** Copy the verified full blob range. The public blob is opened read-only. */
  private async copyBlob(group: PatchGroup, chunk: PatchChunk, path: string, signal: AbortSignal): Promise<void> {
    const blob = blobPath(this.dir, group.name)
    await requirePlainGamePath(this.dir, blob)
    const temporary = `${path}.${randomUUID()}.copy`
    try {
      if (chunk.patchLength === 0) await fs.writeFile(temporary, '')
      else await pipeline(
        createReadStream(blob, { start: chunk.patchOffset, end: chunk.patchOffset + chunk.patchLength - 1 }),
        createWriteStream(temporary),
        { signal }
      )
      if (await fileLength(temporary) !== chunk.patchLength) throw new Error('补丁片段复制不完整')
      await fs.rm(path, { force: true })
      await fs.rename(temporary, path)
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => undefined)
    }
  }

  /** Old public slices are read-only donors. They seed a private copy, never replace one. */
  private async seedFromLegacy(group: PatchGroup, chunk: PatchChunk, path: string, signal: AbortSignal): Promise<void> {
    const legacy = slicePath(this.dir, group.name, chunk.patchOffset)
    try {
      const info = await fs.lstat(legacy)
      if (!info.isFile() || info.isSymbolicLink() || info.size <= 0 || info.size > chunk.patchLength) return
      await requirePlainGamePath(this.dir, legacy)
      const current = await fileLength(path)
      if (current >= info.size) return
      const temporary = `${path}.${randomUUID()}.seed`
      try {
        await fs.copyFile(legacy, temporary)
        if (await fileLength(temporary) !== info.size) throw new Error('旧补丁片段复制不完整')
        await fs.rm(path, { force: true })
        await fs.rename(temporary, path)
      } finally {
        await fs.rm(temporary, { force: true }).catch(() => undefined)
      }
    } catch (error) {
      signal.throwIfAborted()
      // A third-party slice may be missing, locked or a reparse point. That
      // only means there is no seed; it never authorizes modifying it.
    }
  }
}

async function targetNeeded(verifier: PatchVerifier, task: PatchTask): Promise<boolean> {
  return !(await verifier.target(task))
}

async function sourceReady(verifier: PatchVerifier, task: PatchTask): Promise<boolean> {
  if (!task.chunk.originalFileName) return true
  return verifier.source(task)
}

function rangeKey(name: string, offset: number, length: number): string {
  return resourceKey(name) + '\0' + offset + '\0' + length
}

export async function collectPatchFiles(build: PatchBuild, version: string, blacklist: string[], signal: AbortSignal) {
  const tasks: PatchTask[] = []
  const deletes: string[] = []
  await forEachResource(build.categories, signal, async (category, token) => {
    const manifest = await retryHoYo(async () => {
      const plain = await downloadManifest({
        id: category.manifestId,
        url: category.manifestUrlPrefix + '/' + category.manifestId + category.manifestSuffix,
        compressed: category.manifestCompression !== 0,
        uncompressedSize: category.manifestSize,
        md5: category.manifestMd5
      }, token)
      return parsePatchProto(plain)
    }, token)
    for (const asset of manifest.patchAssets) {
      const info = asset.infos.find(item => item.versionTag === version)
      if (info && !blacklist.includes(asset.assetName)) tasks.push({ category, asset, chunk: info.chunk, mode: manifest.mode })
    }
    const removed = manifest.unusedAssets.find(item => item.versionTag === version)
    for (const file of removed?.files ?? []) deletes.push(file.fileName)
  }, false)
  return { tasks, deletes }
}

export interface PatchEstimateOptions {
  /** Same job workspace used by predownload; only its temporary prefixes are trusted. */
  work?: string
  /** Exact remaining bytes from the target CHUNK manifest for targets whose base cannot be patched. */
  repair?: (targets: readonly string[], signal: AbortSignal) => Promise<number>
  /** Reports targets that only the final CHUNK verification can estimate and repair. */
  onNeedsVerification?: (targets: readonly string[]) => void
}

async function trustedTemporaryPrefix(dir: string, work: string, group: PatchGroup,
  signal: AbortSignal
): Promise<number> {
  try {
    const path = temporaryGameFile(dir, work, CACHE_DOWNLOADS, blobPath(dir, group.name))
    signal.throwIfAborted()
    const info = await fs.lstat(path)
    if (!info.isFile() || info.isSymbolicLink() || info.size <= 0 || info.size > group.size) return 0
    await requirePlainGamePath(dir, path)
    if (info.size === group.size) {
      if (!group.md5) return 0
      return (await md5File(path, signal)).toLowerCase() === group.md5.toLowerCase() ? info.size : 0
    }
    return info.size
  } catch (error) {
    signal.throwIfAborted()
    // An unreadable or unusual temporary file is not a trusted prefix. Count
    // the whole resource instead of failing the estimate or the disk check.
    return 0
  }
}

/**
 * Estimate the bytes this patch would transfer, without writing anything to the
 * game directory. Predownload needs whole diff files (one per blob, and only
 * when at least one target served by that blob is not locally verified).
 * A normal update needs just the ranges for missing targets, reusing complete
 * ldiff files and private/public resume prefixes.
 *
 * A target whose base no longer verifies cannot be produced by its patch. It is
 * reported for final CHUNK verification instead of being counted as free: the
 * caller may supply the exact target-chunk estimate, or the conservative target
 * size is used so a damaged install never looks like a zero-byte update.
 */
export async function estimatePatchTransfer(build: PatchBuild, version: string, dir: string,
  blacklist: string[], predownload: boolean, signal: AbortSignal,
  options?: string | PatchEstimateOptions): Promise<number> {
  const settings: PatchEstimateOptions = typeof options === 'string' ? { work: options } : options ?? {}
  const work = checkedWork(settings.work)
  signal.throwIfAborted()
  const { tasks: collected } = await collectPatchFiles(build, version, blacklist, signal)
  const tasks = uniquePatchTasks(collected)
  const { groups } = groupPatchTasks(tasks)
  const workspace = createPatchWorkspace(dir, work)
  const verifier = new PatchVerifier(dir, signal, workspace)
  let bytes = 0
  const repairs = new Map<string, PatchTask>()
  for (const group of groups) {
    signal.throwIfAborted()
    if (predownload) {
      let needed = false
      for (const task of group.tasks) {
        if (await targetNeeded(verifier, task)) { needed = true; break }
      }
      if (needed && !await verifier.blob(group)) {
        bytes += group.size - (work ? await trustedTemporaryPrefix(dir, work, group, signal) : 0)
      }
      continue
    }
    const ranges = new Map<string, PatchChunk>()
    for (const task of group.tasks) {
      signal.throwIfAborted()
      if (!await targetNeeded(verifier, task)) continue
      if (!await sourceReady(verifier, task)) {
        repairs.set(resourceKey(task.asset.assetName), task)
        continue
      }
      const { patchOffset, patchLength } = task.chunk
      ranges.set(rangeKey(group.name, patchOffset, patchLength), task.chunk)
    }
    if (!ranges.size || await verifier.blob(group)) continue
    for (const chunk of ranges.values()) {
      signal.throwIfAborted()
      bytes += await verifier.sliceRemaining(group, chunk)
    }
  }
  if (repairs.size) {
    const targets = [...repairs.values()].map(task => task.asset.assetName)
    settings.onNeedsVerification?.(targets)
    if (settings.repair) {
      const exact = await settings.repair(targets, signal)
      if (!Number.isFinite(exact) || exact < 0) throw new Error('无法统计待修复资产的剩余大小')
      bytes += exact
    } else {
      // Exact compressed chunks require the target build manifest. Until the
      // caller supplies it, never claim these targets need no traffic.
      for (const task of repairs.values()) bytes += Math.max(1, task.asset.size, task.chunk.patchLength)
    }
  }
  signal.throwIfAborted()
  return bytes
}

const MAX_PATCH_ATTEMPTS = 2

interface DonorSnapshot {
  path: string
  size: number
  md5: string
}

interface PatchApplyContext {
  dir: string
  workspace: PatchWorkspace
  slices: PatchSlicePool
  hpatchz: string
  group: PatchGroup
  task: PatchTask
  source: string | null
  signal: AbortSignal
  count: (bytes: number) => void
}

/**
 * Apply one patch range. Only this task's private slice and private target
 * temporary are ever discarded. A failed attempt falls back after two bounded
 * tries; the final CHUNK verification then rebuilds that target without
 * touching its donor.
 */
async function applyPatchTask(context: PatchApplyContext): Promise<boolean> {
  const { dir, workspace, slices, hpatchz, group, task, source, signal, count } = context
  const { asset, chunk } = task
  const target = gamePath(dir, resourcePath(asset.assetName))
  const temporary = temporaryGameFile(dir, workspace.key, PATCHES, target)
  for (let attempt = 0; attempt < MAX_PATCH_ATTEMPTS; attempt++) {
    signal.throwIfAborted()
    let lease: SliceLease | undefined
    try {
      lease = await slices.acquire(group, task, signal, bytes => count(bytes), attempt > 0)
    } catch (error) {
      signal.throwIfAborted()
      throw error
    }
    try {
      signal.throwIfAborted()
      await requirePlainGamePath(dir, temporary)
      await fs.mkdir(dirname(target), { recursive: true })
      await fs.mkdir(dirname(temporary), { recursive: true })
      await fs.rm(temporary, { force: true })
      if (!source && (task.mode === 0 || task.mode === 1)) await fs.copyFile(lease.path, temporary)
      else await runTaskProcess(hpatchz, hpatchzArgs(source ?? '', lease.path, temporary), { signal })
      if (!await fileMatches(temporary, asset.size, asset.md5, signal, false)) {
        throw new Error('补丁结果校验失败')
      }
      await rememberSlice(lease.path, chunk.patchLength, signal).catch(() => {
        signal.throwIfAborted()
      })
      await allowGameFileWrite(target)
      await fs.rename(temporary, target)
      return true
    } catch (error) {
      signal.throwIfAborted()
      // A corrupt private prefix, a failed hpatch or a mismatched result all
      // invalidate only this private candidate. The public ldiff tree and the
      // donor stay untouched.
      slices.invalidate(lease)
    } finally {
      if (lease) await slices.release(lease)
      await fs.rm(temporary, { force: true }).catch(() => undefined)
    }
  }
  return false
}

export async function runSophonPatch(build: PatchBuild, version: string, dir: string, predownload: boolean,
  hpatchz: string, blacklist: string[], progress: (done: number, total: number) => void, signal: AbortSignal,
  links?: HardLinkService, prepared?: Awaited<ReturnType<typeof collectPatchFiles>>, finished = new Set<string>(),
  work?: string, recordCache?: RecordSophonCache, targetPaths?: Iterable<string>
): Promise<void> {
  const checked = checkedWork(work)
  const { tasks: collected, deletes } = prepared ?? await collectPatchFiles(build, version, blacklist, signal)
  const tasks = uniquePatchTasks(collected)
  const { groups, byTask } = groupPatchTasks(tasks)
  const workspace = createPatchWorkspace(dir, checked)
  const verifier = new PatchVerifier(dir, signal, workspace)
  const cache = join(dir, LDIFF)

  try {
    if (predownload) {
      const needed: { group: PatchGroup; complete: boolean }[] = []
      for (const group of groups) {
        signal.throwIfAborted()
        let wanted = false
        for (const task of group.tasks) {
          if (await targetNeeded(verifier, task)) { wanted = true; break }
        }
        if (!wanted) continue
        needed.push({ group, complete: await verifier.blob(group) })
      }
      const total = needed.reduce((sum, item) => sum + item.group.size, 0)
      if (checked) {
        let required = 0
        for (const { group, complete } of needed) {
          if (complete) continue
          const trusted = await trustedTemporaryPrefix(dir, checked, group, signal)
          required += group.size - trusted
        }
        await requireDiskSpace([{ path: cache, bytes: required }])
      }
      const report = resourceProgress(total, progress)
      await forEachResource(needed, signal, async ({ group, complete }, token) => {
        const path = blobPath(dir, group.name)
        if (!finished.has(group.name)) {
          if (complete) {
            void links?.insert(path, group.size, group.md5)
            await recordCache?.(path, false)
          } else {
            // A digest-less cache entry can only be matched by size. That is not
            // evidence of reuse, so force a fresh verified download instead.
            if (!group.md5) {
              await requirePlainGamePath(dir, path)
              await allowGameFileWrite(path)
              await fs.rm(path, { force: true })
            }
            const url = group.category.diffUrlPrefix + '/' + group.name + group.category.diffSuffix
            const published = await cacheHoYoResource(dir, path, url, group.size, group.md5,
              links, token, n => report(group.name, n), checked)
            await recordCache?.(path, published)
          }
          finished.add(group.name)
        }
        report(group.name, group.size)
      })
      return
    }

    const total = tasks.reduce((sum, task) => sum + task.chunk.patchLength, 0)
    const targetKeys = new Set<string>()
    for (const name of targetPaths ?? []) targetKeys.add(resourceKey(name))
    for (const task of tasks) targetKeys.add(resourceKey(task.asset.assetName))
    const sourceCandidates = new Map<string, string>()
    const failedSources = new Set<string>()
    const sourceKey = (task: PatchTask): string | undefined =>
      task.chunk.originalFileName ? resourceKey(task.chunk.originalFileName) : undefined
    const targetKey = (task: PatchTask): string => resourceKey(task.asset.assetName)
    const queueSource = (task: PatchTask): void => {
      const key = sourceKey(task)
      if (!key || key === targetKey(task) || targetKeys.has(key) || failedSources.has(key)) return
      sourceCandidates.set(key, task.chunk.originalFileName)
    }
    const markFailed = (task: PatchTask): void => {
      const key = sourceKey(task)
      if (!key) return
      failedSources.add(key)
      sourceCandidates.delete(key)
    }

    const writers = new Set<string>()
    for (const task of tasks) {
      signal.throwIfAborted()
      if (finished.has(task.asset.assetName)) continue
      if (!await targetNeeded(verifier, task)) continue
      writers.add(targetKey(task))
    }

    const donorTasks = new Map<string, PatchTask[]>()
    for (const task of tasks) {
      const key = sourceKey(task)
      if (!key || key === targetKey(task) || !writers.has(key)) continue
      const list = donorTasks.get(key) ?? []
      list.push(task)
      donorTasks.set(key, list)
    }

    if (checked) {
      let targetBytes = 0
      let sliceBytes = 0
      let donorBytes = 0
      const countedRanges = new Set<string>()
      const countedDonors = new Set<string>()
      for (const task of tasks) {
        signal.throwIfAborted()
        if (finished.has(task.asset.assetName)) continue
        if (!await targetNeeded(verifier, task)) continue
        if (!await sourceReady(verifier, task)) continue
        targetBytes += task.asset.size
        const range = rangeKey(task.chunk.patchName, task.chunk.patchOffset, task.chunk.patchLength)
        if (!countedRanges.has(range)) {
          countedRanges.add(range)
          sliceBytes += task.chunk.patchLength
        }
        const key = sourceKey(task)
        if (key && donorTasks.has(key) && !countedDonors.has(key)) {
          countedDonors.add(key)
          donorBytes += task.chunk.originalFileLength
        }
      }
      await requireDiskSpace([{ path: dir, bytes: targetBytes + donorBytes }, { path: cache, bytes: sliceBytes }])
    }

    // If a target overwrites a file that another task still needs as its patch
    // base, snapshot that specific old donor before any worker starts writing.
    // Everything else keeps reading the live file, exactly as before.
    const donors = new Map<string, DonorSnapshot>()
    const unsafeDonors = new Set<string>()
    try {
      for (const [key, list] of donorTasks) {
        signal.throwIfAborted()
        let task: PatchTask | undefined
        for (const candidate of list) {
          if (await verifier.source(candidate)) { task = candidate; break }
        }
        if (!task) {
          unsafeDonors.add(key)
          continue
        }
        const sourcePath = gamePath(dir, resourcePath(task.chunk.originalFileName))
        const path = workspace.donor(key)
        try {
          await requirePlainGamePath(dir, sourcePath)
          await fs.mkdir(dirname(path), { recursive: true })
          await fs.rm(path, { force: true })
          await fs.copyFile(sourcePath, path)
          if (!await fileMatches(path, task.chunk.originalFileLength, task.chunk.originalFileMd5, signal)) {
            await fs.rm(path, { force: true })
            unsafeDonors.add(key)
            continue
          }
          donors.set(key, { path, size: task.chunk.originalFileLength, md5: task.chunk.originalFileMd5.toLowerCase() })
        } catch (error) {
          signal.throwIfAborted()
          await fs.rm(path, { force: true }).catch(() => undefined)
          unsafeDonors.add(key)
        }
      }

      const sourceFor = async (task: PatchTask): Promise<{ path: string | null; ready: boolean }> => {
        const name = task.chunk.originalFileName
        if (!name) return { path: null, ready: true }
        const key = resourceKey(name)
        const snapshot = donors.get(key)
        if (snapshot) {
          const ready = snapshot.size === task.chunk.originalFileLength &&
            snapshot.md5 === task.chunk.originalFileMd5.toLowerCase()
          return { path: ready ? snapshot.path : null, ready }
        }
        if (unsafeDonors.has(key)) return { path: null, ready: false }
        return { path: gamePath(dir, resourcePath(name)), ready: await verifier.source(task) }
      }

      const slices = new PatchSlicePool(dir, workspace, verifier)
      const count = resourceProgress(total, progress)
      await forEachResource(tasks, signal, async (task, token) => {
        const { asset, chunk } = task
        const group = byTask.get(task)!
        const target = gamePath(dir, resourcePath(asset.assetName))
        await requirePlainGamePath(dir, target)
        if (!finished.has(asset.assetName)) {
          let done = false
          if (links && await links.tryLink(target, asset.size, asset.md5, token)) {
            done = true
          } else if (await verifier.target(task)) {
            void links?.insert(target, asset.size, asset.md5)
            done = true
          } else {
            const base = await sourceFor(task)
            if (!base.ready) {
              markFailed(task)
            } else {
              done = await applyPatchTask({
                dir, workspace, slices, hpatchz, group, task, source: base.path, signal: token,
                count: bytes => count(asset.assetName, bytes)
              })
            }
          }
          if (done) {
            finished.add(asset.assetName)
            queueSource(task)
            if (asset.md5) void links?.insert(target, asset.size, asset.md5)
          } else {
            markFailed(task)
          }
        } else {
          // Re-entering a failed step must still clean the donor of a target
          // completed by an earlier attempt.
          queueSource(task)
        }
        count(asset.assetName, chunk.patchLength)
      })

      // A source is a donor for every patched target. Never remove one that
      // belongs to a failed target, a protected target or a delete marker's
      // still-needed shared base.
      signal.throwIfAborted()
      for (const [key, source] of sourceCandidates) {
        if (targetKeys.has(key) || failedSources.has(key)) continue
        const path = gamePath(dir, resourcePath(source))
        await requirePlainGamePath(dir, path)
        await allowGameFileWrite(path)
        await fs.rm(path, { force: true })
        links?.deleteFile(path)
      }
      const removed = new Set<string>()
      for (const name of deletes) {
        const key = resourceKey(name)
        if (targetKeys.has(key) || failedSources.has(key) || removed.has(key)) continue
        removed.add(key)
        const path = gamePath(dir, resourcePath(name))
        await requirePlainGamePath(dir, path)
        await allowGameFileWrite(path)
        await fs.rm(path, { force: true })
        links?.deleteFile(path)
      }
    } finally {
      for (const donor of donors.values()) await fs.rm(donor.path, { force: true }).catch(() => undefined)
    }
  } finally {
    await workspace.close()
  }
}
