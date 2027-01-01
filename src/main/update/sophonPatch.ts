import { promises as fs, createReadStream, createWriteStream } from 'fs'
import { pipeline } from 'stream/promises'
import { gamePath, requirePlainGamePath, retryHoYo } from './hoyoFiles'
import { join, dirname } from 'path'
import { fields } from './sophonProto'
import type { HardLinkService } from '../services/hardLinkService'
import { forEachResource, resourceProgress } from './hoyoSchedule'
import { cacheHoYoResource } from './hoyoResourceCache'
import { removeGameFile, removeOutdatedFiles } from './hoyoCleanup'
import { md5File } from '../services/hash'
import { allowGameFileWrite } from '../services/writableGameFile'
import { stagedWrites } from '../services/diskSpace'
import { runTaskProcess } from '../services/taskProcess'
import { sophonTemporaryFile } from './hoyoTemp'
import { patchFilePath } from './hoyoPatchArgs'
import { downloadGameFile, downloadManifest, getHoYoMetadata, hoyoFetch } from './hoyoNetwork'

const CHUNK_API = 'https://downloader-api.mihoyo.com/downloader/sophon_chunk/api'
const LDIFF = 'ldiff'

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

async function fileMatches(path: string, size: number, md5: string, signal?: AbortSignal): Promise<boolean> {
  signal?.throwIfAborted()
  try {
    const stat = await fs.stat(path)
    if (!stat.isFile() || stat.size !== size) return false
    if (!md5) return false
    const actual = await md5File(path, signal, size)
    signal?.throwIfAborted()
    return actual === md5.toLowerCase()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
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


function checkedWork(work: string | undefined): string | undefined {
  if (work !== undefined && !/^[a-f0-9]{64}$/.test(work)) throw new Error('游戏更新工作目录无效')
  return work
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
  // Public legacy files can seed a partial transfer, but have no authenticated digest.
  if (!info?.isFile() || info.isSymbolicLink() || info.size <= 0 || info.size >= chunk.patchLength) return 0
  await requirePlainGamePath(dir, path)
  return info.size
}


/** Hash each relevant file at most once per plan, but never cache cancellations or failures. */
class PatchVerifier {
  private readonly targets = new Map<string, Promise<boolean>>()
  private readonly sources = new Map<string, Promise<boolean>>()
  private readonly blobs = new Map<string, Promise<boolean>>()

  constructor(private readonly dir: string, private readonly signal: AbortSignal) {}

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

export async function collectPatchFiles(build: PatchBuild, version: string, blacklist: string[], signal: AbortSignal,
  onManifest?: () => void) {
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
    onManifest?.()
  }, false)
  return { tasks, deletes }
}

export interface PatchEstimateOptions {
  /** Entries already classified in the detailed check. No second manifest pass. */
  onOutput?: (bytes: number) => void
  /** Also look for resumable files created by 3.1.5 in this job's workspace. */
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
    const path = await sophonTemporaryFile(dir, work, 'cache-downloads', blobPath(dir, group.name))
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
 * game directory. Predownload needs one whole diff file per unique blob.
 * A normal update needs just the ranges for missing targets, reusing complete
 * ldiff files and the corresponding range prefixes.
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
  const verifier = new PatchVerifier(dir, signal)
  let bytes = 0
  const repairs = new Map<string, PatchTask>()
  for (const group of groups) {
    signal.throwIfAborted()
    if (predownload) {
      if (!await verifier.blob(group)) {
        bytes += group.size - (work ? await trustedTemporaryPrefix(dir, work, group, signal) : 0)
      }
      continue
    }
    const ranges = new Map<string, PatchChunk>()
    for (const task of group.tasks) {
      signal.throwIfAborted()
      if (!await targetNeeded(verifier, task)) continue
      settings.onOutput?.(task.asset.size)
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
      bytes += chunk.patchLength - await legacyPrefixLength(dir, group, chunk, signal)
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

interface PatchApplyContext {
  dir: string
  withSpace: ReturnType<typeof stagedWrites>
  links?: HardLinkService
  patchReader: string
  group: PatchGroup
  task: PatchTask
  signal: AbortSignal
  count: (bytes: number) => void
}

/** An unencoded entry is already the output file. */
async function copyRawEntry(blob: string, output: string, chunk: PatchChunk, signal: AbortSignal): Promise<void> {
  if (!chunk.patchLength) {
    await fs.writeFile(output, '', { flag: 'wx' })
    return
  }
  await pipeline(
    createReadStream(blob, { start: chunk.patchOffset, end: chunk.patchOffset + chunk.patchLength - 1 }),
    createWriteStream(output, { flags: 'wx' }), { signal })
}

async function applyPatchTask({ dir, links, patchReader, group, task, signal, count, withSpace }: PatchApplyContext): Promise<void> {
  const { asset, chunk } = task
  const target = gamePath(dir, resourcePath(asset.assetName))
  const source = chunk.originalFileName ? gamePath(dir, resourcePath(chunk.originalFileName)) : undefined
  const separate = source && source.toLowerCase() !== target.toLowerCase()
  await requirePlainGamePath(dir, target)
  if (links && await links.tryLink(target, asset.size, asset.md5, signal)) {
    if (separate) await removeGameFile(dir, source, links)
    return
  }
  if (await fileMatches(target, asset.size, asset.md5, signal)) {
    void links?.insert(target, asset.size, asset.md5)
    return
  }
  if (source) {
    await requirePlainGamePath(dir, source)
    if (!await fileMatches(source, chunk.originalFileLength, chunk.originalFileMd5, signal)) {
      if (separate) await removeGameFile(dir, source, links)
      return
    }
  }

  const blob = blobPath(dir, group.name)
  await requirePlainGamePath(dir, blob)
  const cached = await fileMatches(blob, group.size, group.md5, signal)
  const tmp = target + '.tmp'
  const raw = !source && (task.mode === 0 || task.mode === 1)
  const input = cached ? blob : slicePath(dir, group.name, chunk.patchOffset)
  await requirePlainGamePath(dir, tmp)
  if (!cached) await requirePlainGamePath(dir, input)
  await withSpace(asset.size + (cached ? 0 : chunk.patchLength), async () => {
    if (!cached) {
      const url = group.category.diffUrlPrefix + '/' + group.name + group.category.diffSuffix
      await retryHoYo(() => downloadGameFile({
        url, path: input, size: chunk.patchLength, offset: chunk.patchOffset, signal, onProgress: count
      }), signal)
    }
    signal.throwIfAborted()
    await fs.mkdir(dirname(target), { recursive: true })
    await allowGameFileWrite(tmp)
    await fs.rm(tmp, { force: true })
    try {
      if (raw) {
        if (cached) await copyRawEntry(input, tmp, chunk, signal)
        else await fs.copyFile(input, tmp)
      } else {
        const args = [source ?? '', input, tmp].map(patchFilePath)
        if (cached) args.push(String(chunk.patchOffset), String(chunk.patchLength))
        await runTaskProcess(patchReader, args, { signal })
      }
      signal.throwIfAborted()
      // A patch exception above leaves the base intact. After successful
      // generation, even an invalid result is handled by the repair step.
      if (source) await removeGameFile(dir, source, links)
      if (!await fileMatches(tmp, asset.size, asset.md5, signal)) return
      await allowGameFileWrite(target)
      await fs.rename(tmp, target)
      void links?.insert(target, asset.size, asset.md5)
    } finally {
      await fs.rm(tmp, { force: true }).catch(() => undefined)
    }
  })
}

export async function runSophonPatch(build: PatchBuild, version: string, dir: string, predownload: boolean,
  patchReader: string, blacklist: string[], progress: (done: number, total: number) => void, signal: AbortSignal,
  links?: HardLinkService, prepared?: Awaited<ReturnType<typeof collectPatchFiles>>, finished = new Set<string>(),
  work?: string, concurrency?: number
): Promise<void> {
  const checked = checkedWork(work)
  const { tasks: collected, deletes } = prepared ?? await collectPatchFiles(build, version, blacklist, signal)
  const tasks = uniquePatchTasks(collected)
  const { groups, byTask } = groupPatchTasks(tasks)
  const withSpace = stagedWrites(dir, !!checked)
  if (predownload) {
    const total = groups.reduce((sum, group) => sum + group.size, 0)
    const report = resourceProgress(total, progress)
    await forEachResource(groups, signal, async (group, token) => {
      if (!finished.has(group.name)) {
        const path = blobPath(dir, group.name)
        const url = group.category.diffUrlPrefix + '/' + group.name + group.category.diffSuffix
        await cacheHoYoResource(dir, path, url, group.size, group.md5,
          links, token, n => report(group.name, n), checked, undefined, withSpace)
        finished.add(group.name)
      }
      report(group.name, group.size)
    }, true, concurrency)
    return
  }

  // Installation progress follows the target files, including locally reused patches.
  const outputBytes = tasks.reduce((sum, task) => sum + task.asset.size, 0)
  const total = outputBytes || tasks.reduce((sum, task) => sum + task.chunk.patchLength, 0)
  const count = resourceProgress(total, progress)
  await forEachResource(tasks, signal, async (task, token) => {
    const { asset, chunk } = task
    if (!finished.has(asset.assetName)) {
      await applyPatchTask({ dir, links, patchReader, group: byTask.get(task)!, task, signal: token,
        count: bytes => count(asset.assetName, bytes), withSpace })
      finished.add(asset.assetName)
    }
    count(asset.assetName, outputBytes ? asset.size : chunk.patchLength)
  }, true, concurrency)
  signal.throwIfAborted()
  await removeOutdatedFiles(dir, deletes.map(resourcePath), links)
}
