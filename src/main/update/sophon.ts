import { createReadStream, promises as fs } from 'fs'
import type { FileHandle } from 'fs/promises'
import { Readable } from 'stream'
import { pipeline } from 'stream/promises'
import { createZstdDecompress, zstdDecompressSync } from 'zlib'
import { createHash, randomUUID } from 'crypto'
import { fields } from './sophonProto'
import { dirname, join } from 'path'
import { allowGameFileWrite, openWritableGameFile } from '../services/writableGameFile'
import { requireDiskSpace } from '../services/diskSpace'
import type { HardLinkService } from '../services/hardLinkService'
import { forEachResource } from './hoyoSchedule'
import { cacheHoYoResource } from './hoyoResourceCache'
import type { RecordSophonCache } from './sophonCacheOwnership'
import { gamePath, requirePlainGamePath, retryHoYo } from './hoyoFiles'
import { temporaryGameFile } from './hoyoTemp'

import { md5File } from '../services/hash'
import {
  downloadGameBytes, downloadGameFile, streamGameBytes, downloadManifest, getHoYoMetadata, hoyoFetch
} from './hoyoNetwork'

const CHUNK_API = 'https://downloader-api.mihoyo.com/downloader/sophon_chunk/api'


export class BuildNotFound extends Error {}

export interface SophonCategory {
  categoryId: string
  categoryName: string
  /** `game`, a numeric resource field, or an audio language (`zh-cn`, …). */
  matchingField: string
  manifestMd5?: string
  manifestSize?: number
  manifestId: string
  manifestUrlPrefix: string
  manifestCompression: number
  manifestSuffix: string
  chunkUrlPrefix: string
  chunkCompression: number
  chunkSuffix: string
  compressedSize: number
}

export interface SophonBuild {
  buildId: string
  tag: string
  categories: SophonCategory[]
}

export interface SophonChunk {
  name: string
  /** Uncompressed chunk MD5 — used to reuse unchanged chunks from the local file. */
  uncompressedMd5: string
  /** Compressed (on-the-wire) chunk MD5 — used to verify the cache. */
  compressedMd5: string
  offset: number
  size: number
  sizeDecompressed: number
}
export interface SophonAsset {
  directory?: boolean
  name: string
  size: number
  md5: string
  chunks: SophonChunk[]
}

export async function getSophonBuild(
  branch: {
    branch: string
    packageId: string
    password: string
  },
  tag?: string,
  signal?: AbortSignal
): Promise<SophonBuild> {
  const url =
    `${CHUNK_API}/getBuild?branch=${encodeURIComponent(branch.branch)}` +
    `&package_id=${encodeURIComponent(branch.packageId)}&password=${encodeURIComponent(branch.password)}` +
    (tag ? `&tag=${encodeURIComponent(tag)}` : '')
  return getHoYoMetadata(`GameSophonChunkBuild_${JSON.stringify([branch.packageId, branch.branch, tag ?? ''])}`,
    async token => parseSophonBuild(await hoyoFetch(url, { signal: token })), signal)
}

async function parseSophonBuild(res: Response): Promise<SophonBuild> {
  const json = (await res.json()) as {
    retcode: number
    message: string
    data?: {
      build_id: string
      tag: string
      manifests: {
        category_id: string
        category_name: string
        matching_field?: string
        manifest: { id: string; compressed_size: string; uncompressed_size?: string; checksum?: string }
        manifest_download: { url_prefix: string; compression?: number; url_suffix?: string }
        chunk_download: { url_prefix: string; compression?: number; url_suffix?: string }
        stats?: { compressed_size?: string }
      }[]
    }
  }
  if (typeof json.retcode === 'number' && json.retcode !== 0) throw new BuildNotFound(json.message || 'getBuild 失败')
  if (json.retcode !== 0 || !json.data) throw new Error(json.message || 'getBuild failed')
  return {
    buildId: json.data.build_id,
    tag: json.data.tag,
    categories: (json.data.manifests ?? []).map((m) => ({
      categoryId: m.category_id,
      categoryName: m.category_name,
      matchingField: m.matching_field ?? '',
      manifestId: m.manifest.id,
      manifestMd5: m.manifest.checksum,
      manifestSize: m.manifest.uncompressed_size === undefined ? undefined : Number(m.manifest.uncompressed_size),
      manifestUrlPrefix: m.manifest_download.url_prefix,
      manifestCompression: m.manifest_download.compression ?? 1,
      manifestSuffix: m.manifest_download.url_suffix ?? '',
      chunkUrlPrefix: m.chunk_download.url_prefix,
      chunkCompression: m.chunk_download.compression ?? 1,
      chunkSuffix: m.chunk_download.url_suffix ?? '',
      compressedSize: Number(m.stats?.compressed_size ?? 0)
    }))
  }
}

function parseChunk(input: Uint8Array): SophonChunk {
  const chunk: SophonChunk = { name: '', uncompressedMd5: '', compressedMd5: '', size: 0, sizeDecompressed: 0, offset: 0 }
  for (const { field, sub, num } of fields(input)) {
    if (sub) {
      const value = Buffer.from(sub).toString('utf8')
      if (field === 1) chunk.name = value
      if (field === 2) chunk.uncompressedMd5 = value
      if (field === 7) chunk.compressedMd5 = value
    } else if (num !== undefined) {
      if (field === 3) chunk.offset = Number(num)
      if (field === 4) chunk.size = Number(num)
      if (field === 5) chunk.sizeDecompressed = Number(num)
    }
  }
  return chunk
}

function parseAsset(input: Uint8Array): SophonAsset {
  const asset: SophonAsset = { name: '', size: 0, md5: '', chunks: [] }
  for (const { field, sub, num } of fields(input)) {
    if (sub) {
      if (field === 1) asset.name = Buffer.from(sub).toString('utf8')
      if (field === 2) asset.chunks.push(parseChunk(sub))
      if (field === 5) asset.md5 = Buffer.from(sub).toString('utf8')
    } else if (num !== undefined) {
      if (field === 3) asset.directory = num === 0x40n
      if (field === 4) asset.size = Number(num)
    }
  }
  return asset
}

function parseManifest(input: Uint8Array): SophonAsset[] {
  const assets: SophonAsset[] = []
  for (const { field, sub } of fields(input)) if (field === 1 && sub) assets.push(parseAsset(sub))
  return assets
}

export async function fetchManifest(category: SophonCategory, signal?: AbortSignal): Promise<SophonAsset[]> {
  return retryHoYo(async () => {
    const plain = await downloadManifest({
      id: category.manifestId,
      url: `${category.manifestUrlPrefix}/${category.manifestId}${category.manifestSuffix}`,
      compressed: category.manifestCompression !== 0,
      uncompressedSize: category.manifestSize,
      md5: category.manifestMd5
    }, signal)
    return parseManifest(plain)
  }, signal)
}

function isMd5(md5: string | undefined): md5 is string {
  return !!md5 && /^[a-f0-9]{32}$/i.test(md5)
}

function validDecompressedSize(chunk: SophonChunk): boolean {
  return Number.isSafeInteger(chunk.sizeDecompressed) && chunk.sizeDecompressed >= 0
}

/** A decompressed digest plus its exact length is enough to prove a raw cache entry. */
function hasDecompressedEvidence(chunk: SophonChunk): boolean {
  return isMd5(chunk.uncompressedMd5) && validDecompressedSize(chunk)
}

function md5Buffer(buffer: Uint8Array): string {
  return createHash('md5').update(buffer).digest('hex')
}

function plainChunkMatches(data: Uint8Array, chunk: SophonChunk, compressed: boolean): boolean {
  let plain: Uint8Array
  if (compressed) {
    try { plain = zstdDecompressSync(data) } catch { return false }
  } else plain = data
  return plain.length === chunk.sizeDecompressed && md5Buffer(plain) === chunk.uncompressedMd5.toLowerCase()
}

async function fileMatches(path: string, size: number, md5: string | undefined, signal?: AbortSignal): Promise<boolean> {
  try {
    const stat = await fs.stat(path)
    if (!stat.isFile() || stat.size !== size) return false
    if (!md5) return true
    return (await md5File(path, signal)) === md5.toLowerCase()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/** Size alone is never enough to skip content: the manifest must carry a usable MD5. */
async function verifiedFile(path: string, size: number, md5: string | undefined, signal?: AbortSignal): Promise<boolean> {
  return isMd5(md5) && await fileMatches(path, size, md5, signal)
}

/**
 * Validate a raw cache/workspace chunk. A compressed digest is the primary
 * evidence; a decompressed digest plus length is equally authoritative for
 * manifests that omit the compressed digest.
 */
async function rawChunkMatches(path: string, category: SophonCategory, chunk: SophonChunk,
  signal?: AbortSignal): Promise<boolean> {
  if (!await fileMatches(path, chunk.size, undefined, signal)) return false
  if (isMd5(chunk.compressedMd5)) {
    return (await md5File(path, signal)) === chunk.compressedMd5.toLowerCase()
  }
  if (!hasDecompressedEvidence(chunk)) return false
  const data = await fs.readFile(path, { signal })
  return plainChunkMatches(data, chunk, category.chunkCompression !== 0)
}

/** A freshly downloaded chunk without any manifest digest can only be checked by size. */
async function downloadedChunkMatches(path: string, category: SophonCategory, chunk: SophonChunk,
  signal?: AbortSignal): Promise<boolean> {
  if (!await fileMatches(path, chunk.size, undefined, signal)) return false
  if (isMd5(chunk.compressedMd5)) {
    return (await md5File(path, signal)) === chunk.compressedMd5.toLowerCase()
  }
  if (!hasDecompressedEvidence(chunk)) return true
  const data = await fs.readFile(path, { signal })
  return plainChunkMatches(data, chunk, category.chunkCompression !== 0)
}

function bufferChunkMatches(data: Uint8Array, category: SophonCategory, chunk: SophonChunk): boolean {
  if (data.length !== chunk.size) return false
  if (isMd5(chunk.compressedMd5)) return md5Buffer(data) === chunk.compressedMd5.toLowerCase()
  if (!hasDecompressedEvidence(chunk)) return true
  return plainChunkMatches(data, chunk, category.chunkCompression !== 0)
}

async function openRead(path: string): Promise<FileHandle | null> {
  try {
    if (!(await fs.stat(path)).isFile()) return null
    return await fs.open(path, 'r')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

export interface SophonProgress {
  downloaded: number
  total: number
  currentFile: string
}

/** Starward filters language-like fields (e.g., `zh-cn`, `mini-zh-cn`). */
export function isLanguageField(field: string): boolean {
  return (field.length === 5 || field.length === 10) && field.includes('-')
}

/** Resource categories the game config marks as deleted (`is_delete`). */
export interface SophonDownloadOptions {
  links?: HardLinkService
  finished?: Set<string>
  prepared?: PreparedChunkFiles
  work?: string
  repair?: boolean
  /** Skip files that already match in `originDir` (delta: never stage unchanged). */
  skipUnchanged?: boolean
  /** Installed game dir: delta comparison + partial-file resume source. */
  originDir?: string
  /** Installed voice languages (`zh-cn` / `en-us` / `ja-jp` / `ko-kr`). */
  audioLanguages?: string[]
  /** Matching fields to ignore (`res_category_launcher` entries with is_delete). */
  ignoreFields?: string[]
  /** The installed version's build — lets unchanged chunks be copied locally. */
  localBuild?: SophonBuild
  /** Starward raw-chunk cache (`<install>/chunk`); enables resume across runs. */
  cacheDir?: string
  /** Pre-download: only fill the chunk cache, do not assemble the game files. */
  cacheOnly?: boolean
  recordCache?: RecordSophonCache
  categoriesSelected?: boolean
  /** Files listed in the game resource blacklist — never (re)downloaded. */
  blacklist?: string[]
}

/** Raw (still compressed) chunk bytes — the cache stores these as-is. */
export async function fetchChunkRaw(
  prefix: string,
  name: string,
  signal?: AbortSignal,
  suffix = ''
): Promise<Buffer> {
  return downloadGameBytes(`${prefix}/${name}${suffix}`, signal)
}

async function writeAt(file: FileHandle, data: Uint8Array, position: number): Promise<void> {
  let offset = 0
  while (offset < data.length) {
    const { bytesWritten } = await file.write(data, offset, data.length - offset, position + offset)
    if (!bytesWritten) throw new Error('无法写入游戏分块')
    offset += bytesWritten
  }
}

/** Hash an already opened slice without allocating the whole chunk. */
async function sliceMatches(handle: FileHandle, offset: number, chunk: SophonChunk, signal?: AbortSignal): Promise<boolean> {
  signal?.throwIfAborted()
  const { sizeDecompressed, uncompressedMd5 } = chunk
  if (!isMd5(uncompressedMd5) || !Number.isSafeInteger(offset) || offset < 0 ||
      !validDecompressedSize(chunk)) return false
  const stat = await handle.stat()
  if (!stat.isFile() || stat.size < offset + sizeDecompressed) return false
  const hash = createHash('md5')
  const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, Math.max(1, sizeDecompressed)))
  let position = 0
  while (position < sizeDecompressed) {
    signal?.throwIfAborted()
    const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, sizeDecompressed - position), offset + position)
    if (!bytesRead) return false
    hash.update(buffer.subarray(0, bytesRead))
    position += bytesRead
  }
  return hash.digest('hex') === uncompressedMd5.toLowerCase()
}

async function verifiedSlice(handle: FileHandle, offset: number, chunk: SophonChunk,
  signal?: AbortSignal): Promise<Buffer | undefined> {
  signal?.throwIfAborted()
  const { sizeDecompressed, uncompressedMd5 } = chunk
  if (!isMd5(uncompressedMd5) || !Number.isSafeInteger(offset) || offset < 0 ||
      !validDecompressedSize(chunk)) return undefined
  const stat = await handle.stat()
  if (!stat.isFile() || stat.size < offset + sizeDecompressed) return undefined
  const data = Buffer.alloc(sizeDecompressed)
  let read = 0
  while (read < data.length) {
    signal?.throwIfAborted()
    const result = await handle.read(data, read, data.length - read, offset + read)
    if (!result.bytesRead) return undefined
    read += result.bytesRead
  }
  return md5Buffer(data) === uncompressedMd5.toLowerCase() ? data : undefined
}

async function verifiedPathSlice(path: string, offset: number, chunk: SophonChunk,
  signal?: AbortSignal): Promise<Buffer | undefined> {
  const handle = await openRead(path)
  if (!handle) return undefined
  try { return await verifiedSlice(handle, offset, chunk, signal) } finally { await handle.close() }
}

async function pathSliceMatches(path: string, offset: number, chunk: SophonChunk,
  signal?: AbortSignal): Promise<boolean> {
  const handle = await openRead(path)
  if (!handle) return false
  try { return await sliceMatches(handle, offset, chunk, signal) } finally { await handle.close() }
}

/**
 * A compressed digest proves a raw cache file belongs to this chunk. When only
 * a decompressed digest is available, decompress the entry and check both its
 * length and digest. Size alone is never treated as reuse evidence.
 */
async function cachedChunkPath(cacheDir: string | undefined, category: SophonCategory, chunk: SophonChunk,
  signal?: AbortSignal): Promise<string | undefined> {
  if (!cacheDir) return undefined
  const path = gamePath(cacheDir, chunk.name)
  return await rawChunkMatches(path, category, chunk, signal) ? path : undefined
}

function oldChunkSource(originDir: string | undefined, oldChunks: Map<string, MapEntry>,
  chunk: SophonChunk): { path: string; offset: number } | undefined {
  const previous = oldChunks.get(chunk.name)
  return previous && originDir ? { path: gamePath(originDir, previous.file), offset: previous.offset } : undefined
}

type RawChunk = Buffer | string

async function writeChunk(category: SophonCategory, chunk: SophonChunk, file: FileHandle, signal: AbortSignal,
  source: RawChunk): Promise<void> {
  const readable = typeof source === 'string'
    ? createReadStream(source)
    : Readable.from([source], { objectMode: false })
  let position = chunk.offset
  async function save(data: AsyncIterable<Uint8Array>): Promise<void> {
    for await (const bytes of data) {
      signal.throwIfAborted()
      await writeAt(file, bytes, position)
      position += bytes.length
    }
  }
  if (category.chunkCompression) await pipeline(readable, createZstdDecompress(), save, { signal })
  else await pipeline(readable, save, { signal })
}

/**
 * Download one raw chunk and prove it before sharing it with any target.
 * Trusted chunks keep a deterministic workspace name so an interrupted update
 * can resume; a chunk without any digest gets a fresh name on every request.
 */
async function downloadRawChunk(category: SophonCategory, chunk: SophonChunk, destDir: string, work: string | undefined,
  signal: AbortSignal, progress: (bytes: number) => void): Promise<RawChunk> {
  const url = category.chunkUrlPrefix + '/' + chunk.name + category.chunkSuffix
  if (!work) {
    const parts: Buffer[] = []
    for await (const bytes of streamGameBytes(url, signal, progress)) parts.push(Buffer.from(bytes))
    const data = Buffer.concat(parts)
    if (!bufferChunkMatches(data, category, chunk)) throw new Error('分块校验失败：' + chunk.name)
    return data
  }
  const trusted = isMd5(chunk.compressedMd5) || hasDecompressedEvidence(chunk)
  const name = createHash('sha256').update(trusted ? chunk.name : chunk.name + ':' + randomUUID()).digest('hex')
  const path = temporaryGameFile(destDir, work, 'shared-chunks', gamePath(destDir, 'chunk/' + name))
  await requirePlainGamePath(destDir, path)
  await fs.mkdir(dirname(path), { recursive: true })
  await downloadGameFile({ url, path, size: chunk.size, signal, onProgress: progress })
  if (!await downloadedChunkMatches(path, category, chunk, signal)) {
    await fs.rm(path, { force: true })
    throw new Error('分块校验失败：' + chunk.name)
  }
  return path
}

export async function runPool<T>(items: T[], concurrency: number, fn: (item: T) => Promise<void>): Promise<void> {
  let index = 0
  const workers = Array.from({ length: Math.min(concurrency, Math.max(1, items.length)) }, async () => {
    for (;;) {
      const i = index++
      if (i >= items.length) return
      await fn(items[i])
    }
  })
  const results = await Promise.allSettled(workers)
  for (const result of results) if (result.status === 'rejected') throw result.reason
}
export interface PreparedChunkFiles {
  files: { category: SophonCategory; asset: SophonAsset }[]
  oldChunks: Map<string, MapEntry>
  oldFiles: Map<string, string>
}

interface MapEntry { file: string; offset: number }

export async function prepareChunkFiles(build: SophonBuild, options: SophonDownloadOptions, signal: AbortSignal): Promise<PreparedChunkFiles> {
  const { audioLanguages = [], ignoreFields = [], localBuild, blacklist = [] } = options
  const installedAudio = new Set(audioLanguages)
  const ignored = new Set(ignoreFields)
  const wanted = (field: string): boolean =>
    !ignored.has(field) && !(isLanguageField(field) && !installedAudio.has(field))

  const allowed = (category: SophonCategory): boolean => options.categoriesSelected === true || wanted(category.matchingField)
  const oldChunks = new Map<string, { file: string; offset: number }>()
  const oldFiles = new Map<string, string>()
  if (localBuild) {
    await forEachResource(localBuild.categories.filter(allowed), signal, async (category, token) => {
      for (const asset of await fetchManifest(category, token)) {
        // Directory records describe the tree, not installable files. Their
        // (usually empty) digest must never be compared with a real file.
        if (asset.directory || blacklist.includes(asset.name)) continue
        if (!oldFiles.has(asset.name)) oldFiles.set(asset.name, asset.md5)
        for (const chunk of asset.chunks) {
          if (!oldChunks.has(chunk.name)) oldChunks.set(chunk.name, { file: asset.name, offset: chunk.offset })
        }
      }
    }, false)
  }

  const files: { category: SophonCategory; asset: SophonAsset }[] = []
  await forEachResource(build.categories.filter(allowed), signal, async (category, token) => {
    for (const asset of await fetchManifest(category, token)) {
      if (!asset.directory && !blacklist.includes(asset.name)) files.push({ category, asset })
    }
  }, false)
  return { oldChunks, oldFiles, files }
}

interface TransferPlan {
  /** Unique compressed bytes that must still come from the network. */
  total: number
  network: Map<string, { category: SophonCategory; chunk: SophonChunk }>
  /** How many target chunks need each network chunk (shared downloads are fetched once). */
  references: Map<string, number>
  /** Whole target files already proven correct. */
  present: Set<string>
  /** Network chunk names planned for each target file. */
  networkByAsset: Map<string, string[]>
  /** Raw cache entries proven reusable, including their paths for ownership records. */
  cacheHits: Map<string, string>
}

interface TransferOptions {
  destDir: string
  originDir?: string
  cacheDir?: string
  skipUnchanged?: boolean
  repair?: boolean
  /** Resume from a previous temp file before planning network traffic. */
  tempFor?: (file: string) => string
}

function unchangedAsset(asset: SophonAsset, oldFiles: Map<string, string>, repair: boolean | undefined): boolean {
  return !repair && !asset.directory && isMd5(asset.md5) &&
    oldFiles.get(asset.name)?.toLowerCase() === asset.md5.toLowerCase()
}

/**
 * One planning pass shared by the downloader and the size estimator.
 * Manifest equality is only a hint: a file claimed unchanged is hashed before
 * it is accepted, because `predownload=` and previous manifests do not prove
 * the bytes currently on disk. Changed files are checked one chunk at a time,
 * so a corrupt slice can be repaired without re-reading the whole file per
 * chunk. Reads are cancellable; estimate mode never writes.
 */
async function planChunkTransfer(prepared: PreparedChunkFiles, options: TransferOptions,
  signal: AbortSignal): Promise<TransferPlan> {
  const { files, oldChunks, oldFiles } = prepared
  const plan: TransferPlan = {
    total: 0, network: new Map(), references: new Map(), present: new Set(),
    networkByAsset: new Map(), cacheHits: new Map()
  }
  const reusable = new Set<string>()
  const work = files.filter(({ asset }) => !asset.directory)

  await forEachResource(work.filter(({ asset }) =>
    options.skipUnchanged || options.repair || unchangedAsset(asset, oldFiles, options.repair)), signal,
  async ({ asset }, token) => {
    if (await verifiedFile(gamePath(options.destDir, asset.name), asset.size, asset.md5, token)) {
      plan.present.add(asset.name)
    }
  }, false)

  for (const { category, asset } of work) {
    signal.throwIfAborted()
    if (plan.present.has(asset.name)) continue
    const targetPath = gamePath(options.destDir, asset.name)
    const tempPath = options.tempFor?.(targetPath)
    let target: FileHandle | null | undefined
    let temp: FileHandle | null | undefined
    const networkChunks: string[] = []
    try {
      for (const chunk of asset.chunks) {
        signal.throwIfAborted()
        if (reusable.has(chunk.name)) continue
        if (tempPath) {
          if (temp === undefined) temp = await openRead(tempPath)
          if (temp && await sliceMatches(temp, chunk.offset, chunk, signal)) continue
        }
        if (target === undefined) target = await openRead(targetPath)
        if (target && await sliceMatches(target, chunk.offset, chunk, signal)) continue
        const cached = await cachedChunkPath(options.cacheDir, category, chunk, signal)
        if (cached) {
          reusable.add(chunk.name)
          plan.cacheHits.set(chunk.name, cached)
          continue
        }
        const previous = oldChunkSource(options.originDir, oldChunks, chunk)
        if (previous && previous.path !== targetPath &&
            await pathSliceMatches(previous.path, previous.offset, chunk, signal)) {
          reusable.add(chunk.name)
          continue
        }
        if (!plan.network.has(chunk.name)) {
          plan.network.set(chunk.name, { category, chunk })
          plan.total += chunk.size
        }
        plan.references.set(chunk.name, (plan.references.get(chunk.name) ?? 0) + 1)
        networkChunks.push(chunk.name)
      }
    } finally {
      await target?.close().catch(() => undefined)
      await temp?.close().catch(() => undefined)
    }
    if (networkChunks.length) plan.networkByAsset.set(asset.name, networkChunks)
  }
  return plan
}

/** Network bytes the CHUNK task would still download, without modifying the install directory. */
export async function estimateChunkTransfer(build: SophonBuild, localBuild: SophonBuild | undefined, dir: string,
  blacklist: string[], _predownload: boolean, signal: AbortSignal): Promise<number> {
  const prepared = await prepareChunkFiles(build, {
    localBuild, blacklist, categoriesSelected: true, skipUnchanged: true
  }, signal)
  return (await planChunkTransfer(prepared, {
    destDir: dir, originDir: dir, cacheDir: join(dir, 'chunk'), skipUnchanged: true
  }, signal)).total
}

/**
 * Reports network traffic while downloading. Local slices and additional
 * consumers of an already fetched chunk never add bytes. Once the task is
 * complete the final report jumps to the unique on-disk target size so the
 * caller sees a completed progress bar even when every byte came from cache.
 */
class TransferProgress {
  private readonly entries = new Map<string, { size: number; references: number; contribution: number; released: boolean }>()
  private done = 0
  private total = 0
  private file = ''

  constructor(private readonly report: (progress: SophonProgress) => void) {}

  plan(plan: TransferPlan): void {
    for (const [name, { chunk }] of plan.network) {
      this.entries.set(name, {
        size: chunk.size, references: plan.references.get(name) ?? 1, contribution: 0, released: false
      })
      this.total += chunk.size
    }
  }

  start(): void {
    this.emit()
  }

  setFile(name: string): void {
    this.file = name
  }

  begin(name: string, size: number): void {
    const existing = this.entries.get(name)
    if (existing) {
      if (existing.released) {
        existing.released = false
        existing.references = Math.max(1, existing.references)
        this.total += existing.size
      }
      return
    }
    this.entries.set(name, { size, references: 1, contribution: 0, released: false })
    this.total += size
  }

  counted(name: string): boolean {
    const entry = this.entries.get(name)
    return !!entry && entry.contribution > 0
  }

  shared(name: string): boolean {
    return (this.entries.get(name)?.references ?? 0) > 1
  }

  count(name: string, bytes: number): void {
    const entry = this.entries.get(name)
    if (!entry || entry.released) return
    // Once a chunk's bytes were fully accounted, a retry or a second consumer
    // must not count them again.
    if (entry.contribution >= entry.size) return
    const next = Math.max(0, Math.min(entry.size, bytes))
    if (next === entry.contribution) return
    this.done += next - entry.contribution
    entry.contribution = next
    this.emit()
  }

  reset(name: string): void {
    const entry = this.entries.get(name)
    if (!entry || !entry.contribution) return
    this.done -= entry.contribution
    entry.contribution = 0
    this.emit()
  }

  release(name: string): void {
    const entry = this.entries.get(name)
    if (!entry || entry.released) return
    entry.references = Math.max(0, entry.references - 1)
    if (entry.references || entry.contribution) return
    entry.released = true
    this.total = Math.max(0, this.total - entry.size)
    this.emit()
  }

  releaseAll(names: readonly string[]): void {
    for (const name of new Set(names)) this.release(name)
  }

  complete(bytes: number): void {
    this.total = Math.max(this.total, bytes)
    this.done = this.total
    this.file = ''
    this.emit()
  }

  private emit(): void {
    this.report({ downloaded: this.done, total: this.total, currentFile: this.file })
  }
}

function uniqueTargetBytes(files: readonly { asset: SophonAsset }[]): number {
  const chunks = new Map<string, number>()
  for (const { asset } of files) {
    if (asset.directory) continue
    for (const chunk of asset.chunks) if (!chunks.has(chunk.name)) chunks.set(chunk.name, chunk.size)
  }
  let total = 0
  for (const size of chunks.values()) total += size
  return total
}

export async function downloadSophonBuild(build: SophonBuild, destDir: string, onProgress: (progress: SophonProgress) => void,
  signal: AbortSignal = new AbortController().signal, options: SophonDownloadOptions = {}): Promise<void> {
  const { cacheDir, cacheOnly, originDir, links, finished = new Set<string>(), localBuild } = options
  const { files, oldFiles, oldChunks } = options.prepared ?? await prepareChunkFiles(build, options, signal)
  const tempFor = (file: string): string => options.work
    ? temporaryGameFile(destDir, options.work, 'chunks', file)
    : file + '.tmp'
  const plan = await planChunkTransfer({ files, oldFiles, oldChunks }, {
    destDir, originDir, cacheDir, skipUnchanged: options.skipUnchanged, repair: options.repair,
    tempFor: cacheOnly ? undefined : tempFor
  }, signal)
  const doneBytes = uniqueTargetBytes(files)
  const progress = new TransferProgress(onProgress)
  progress.plan(plan)
  progress.start()

  if (cacheOnly) {
    if (!cacheDir) throw new Error('缺少预下载缓存目录')
    for (const [name, path] of plan.cacheHits) {
      signal.throwIfAborted()
      // A verified cache entry can be reused by several targets; record a
      // reference even though this task did not create the file.
      await options.recordCache?.(path, false)
      finished.add(name)
    }
    if (options.work) await requireDiskSpace([{ path: cacheDir, bytes: plan.total }])
    const network = [...plan.network.values()]
    await forEachResource(network, signal, async ({ category, chunk }, token) => {
      progress.setFile(chunk.name)
      const path = gamePath(cacheDir, chunk.name)
      const url = category.chunkUrlPrefix + '/' + chunk.name + category.chunkSuffix
      const compressedMd5 = isMd5(chunk.compressedMd5) ? chunk.compressedMd5 : ''
      // A decompressed digest is secondary evidence for a raw cache entry. With
      // no digest at all, reject existing files but accept a fresh download that
      // the later whole-file MD5 check can prove.
      const verify = !compressedMd5 && hasDecompressedEvidence(chunk)
        ? (file: string, inner: AbortSignal) => rawChunkMatches(file, category, chunk, inner)
        : undefined
      try {
        const published = await cacheHoYoResource(options.work ? destDir : cacheDir, path, url,
          chunk.size, compressedMd5, links, token, n => progress.count(chunk.name, n), options.work,
          verify)
        await options.recordCache?.(path, published)
        if (!published && !progress.counted(chunk.name)) progress.release(chunk.name)
        finished.add(chunk.name)
      } catch (error) {
        progress.reset(chunk.name)
        throw error
      }
    })
    progress.complete(doneBytes)
    return
  }

  const work = files.filter(({ asset }) => !asset.directory)
  const present = async (asset: SophonAsset, path: string, token: AbortSignal): Promise<boolean> => {
    if (asset.directory) return true
    if (finished.has(asset.name)) {
      if (await verifiedFile(path, asset.size, asset.md5, token)) return true
      finished.delete(asset.name)
    }
    if (plan.present.has(asset.name)) {
      finished.add(asset.name)
      if (isMd5(asset.md5)) void links?.insert(path, asset.size, asset.md5)
      return true
    }
    if ((options.skipUnchanged || options.repair) && await verifiedFile(path, asset.size, asset.md5, token)) {
      if (isMd5(asset.md5)) void links?.insert(path, asset.size, asset.md5)
      progress.releaseAll(plan.networkByAsset.get(asset.name) ?? [])
      finished.add(asset.name)
      return true
    }
    return false
  }
  if (options.work) {
    let required = 0
    for (const { asset } of work) {
      signal.throwIfAborted()
      if (finished.has(asset.name) || plan.present.has(asset.name)) continue
      const target = gamePath(destDir, asset.name)
      const partial = (await fs.stat(tempFor(target)).catch(() => undefined))?.size ?? 0
      required += Math.max(0, asset.size - Math.min(asset.size, partial))
    }
    for (const { chunk } of plan.network.values()) required += chunk.size
    await requireDiskSpace([{ path: destDir, bytes: required }])
  }

  const rawChunks = new Map<string, Promise<RawChunk>>()
  const takeChunk = (category: SophonCategory, chunk: SophonChunk, token: AbortSignal): Promise<RawChunk> => {
    const existing = rawChunks.get(chunk.name)
    if (existing) return existing
    const task = downloadRawChunk(category, chunk, destDir, options.work, token,
      n => progress.count(chunk.name, n)).catch(error => {
      rawChunks.delete(chunk.name)
      progress.reset(chunk.name)
      throw error
    })
    rawChunks.set(chunk.name, task)
    return task
  }
  /**
   * An asset that failed may have consumed a digest-less chunk that looked
   * valid only by size. Clear those single-consumer workspace chunks so the
   * retry fetches fresh bytes; a chunk other assets still reference is kept.
   */
  const invalidate = (asset: SophonAsset): void => {
    for (const chunk of asset.chunks) {
      const task = rawChunks.get(chunk.name)
      if (!task) continue
      rawChunks.delete(chunk.name)
      // A chunk another target still consumes keeps its progress and its
      // workspace copy; the next retry either revalidates it or fetches once
      // more. A single-consumer chunk is discarded so the retry starts clean.
      if (progress.shared(chunk.name)) continue
      progress.reset(chunk.name)
      void task.then(value => {
        if (typeof value === 'string') void fs.rm(value, { force: true })
      }, () => undefined)
    }
  }
  const staged: { tmp: string; path: string; asset: SophonAsset }[] = []
  await forEachResource(work, signal, async ({ category, asset }, token) => {
    const path = gamePath(destDir, asset.name)
    if (await present(asset, path, token)) return
    progress.setFile(asset.name)
    const tmp = tempFor(path)
    await requirePlainGamePath(destDir, path)
    await requirePlainGamePath(destDir, tmp)
    await fs.mkdir(dirname(path), { recursive: true })
    await fs.mkdir(dirname(tmp), { recursive: true })
    if (links && isMd5(asset.md5) && await links.tryLink(tmp, asset.size, asset.md5, token)) {
      // The target itself is not replaced until every file is assembled, so a
      // parallel update cannot destroy an old slice another file still needs.
      progress.releaseAll(plan.networkByAsset.get(asset.name) ?? [])
      staged.push({ tmp, path, asset })
      return
    }
    const handle = await openWritableGameFile(tmp)
    let target: FileHandle | null = null
    const assetConsumed = new Set<string>()
    const planned = new Set(plan.networkByAsset.get(asset.name) ?? [])
    const useLocal = (chunk: SophonChunk): void => {
      if (!planned.has(chunk.name) || assetConsumed.has(chunk.name)) return
      assetConsumed.add(chunk.name)
      progress.release(chunk.name)
    }
    try {
      target = await openRead(path)
      for (const chunk of asset.chunks) {
        token.throwIfAborted()
        if (await verifiedSlice(handle, chunk.offset, chunk, token)) {
          useLocal(chunk)
          continue
        }
        const previous = oldChunkSource(originDir, oldChunks, chunk)
        const fromTarget = target ? await verifiedSlice(target, chunk.offset, chunk, token) : undefined
        const data = fromTarget ?? (previous && previous.path !== path
          ? await verifiedPathSlice(previous.path, previous.offset, chunk, token) : undefined)
        if (data) {
          await writeAt(handle, data, chunk.offset)
          useLocal(chunk)
          continue
        }
        const cached = await cachedChunkPath(cacheDir, category, chunk, token)
        if (cached) {
          await options.recordCache?.(cached, false)
          await writeChunk(category, chunk, handle, token, cached)
          useLocal(chunk)
          continue
        }
        progress.begin(chunk.name, chunk.size)
        const raw = await takeChunk(category, chunk, token)
        await writeChunk(category, chunk, handle, token, raw)
      }
      await handle.truncate(asset.size)
    } catch (error) {
      if (!token.aborted) invalidate(asset)
      throw error
    } finally {
      await handle.close()
      await target?.close().catch(() => undefined)
    }
    if (!await verifiedFile(tmp, asset.size, asset.md5, token)) {
      await fs.rm(tmp, { force: true })
      invalidate(asset)
      throw new Error('文件校验失败：' + asset.name)
    }
    staged.push({ tmp, path, asset })
  })

  // Commit only after every file was assembled. Until this point all old
  // donor files are untouched, which is what makes parallel changed sources
  // safe even when one target would otherwise overwrite another's old slice.
  for (const { tmp, path, asset } of staged) {
    signal.throwIfAborted()
    await requirePlainGamePath(destDir, path)
    await requirePlainGamePath(destDir, tmp)
    await allowGameFileWrite(path)
    await fs.rename(tmp, path)
    if (isMd5(asset.md5)) void links?.insert(path, asset.size, asset.md5)
    finished.add(asset.name)
  }

  if (localBuild) {
    const currentFiles = new Set(files.map(({ asset }) => asset.name))
    for (const name of oldFiles.keys()) {
      if (currentFiles.has(name)) continue
      const path = gamePath(destDir, name)
      try { await requirePlainGamePath(destDir, path); await allowGameFileWrite(path); await fs.unlink(path) } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') continue
      }
      links?.deleteFile(path)
    }
  }
  progress.complete(doneBytes)
}
