import { promises as fs } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Readable } from 'node:stream'

/**
 * Seekable ZIP64 / split-volume reader used by the game update extractor.
 *
 * The on-disk layout follows PKWARE APPNOTE 6.3.9/6.3.10 (ZIP64 end of central
 * directory locator, ZIP64 end of central directory record, and the 0x0001
 * central-directory extra field). WinZip AES metadata (0x9901, AE-2) is parsed
 * here as well; decryption lives in `zipAes.ts`.
 *
 * Split packages are presented as one virtual stream by concatenating the
 * supplied volumes in the caller-provided (official manifest) order. Offsets
 * are interpreted in that concatenated address space, matching how the
 * project's recorded public reference reads Hypergryph packages:
 * misaka10843/Hi3Helper.Plugin.Hypergryph@7ac7fdb52218a748628c17d986942f0ad09e57c1
 * (MIT). No upstream code or data is copied; this is an independent
 * implementation. Starward is not used.
 */

const EOCD_SIGNATURE = 0x06054b50
const ZIP64_EOCD_SIGNATURE = 0x06064b50
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50
const CENTRAL_SIGNATURE = 0x02014b50
const ZIP64_EXTRA_ID = 0x0001
const AES_EXTRA_ID = 0x9901
const EOCD_MIN_BYTES = 22
const EOCD_MAX_SEARCH = 66_000
const ZIP64_LOCATOR_BYTES = 20
const ZIP64_EOCD_MIN_BYTES = 56
const ZIP64_EOCD_FIXED_BYTES = 44n
const MAX_ZIP64_EOCD_BYTES = 1024 * 1024
const MAX_CENTRAL_BYTES = 128 * 1024 * 1024
const MAX_VOLUMES = 4096
const STREAM_CHUNK_BYTES = 1024 * 1024
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER)

/** Metadata for one regular or directory entry in the central directory. */
export interface ZipEntry {
  name: string
  /** Real compression method (the AES extra field hides the `99` marker). */
  method: number
  encrypted: boolean
  /** AES strength: 0 = not encrypted, otherwise 1/2/3 (128/192/256). */
  aesStrength: number
  /** WinZip AES version: 0 = not AES, 1 = AE-1, 2 = AE-2. */
  aesVersion: number
  compressedSize: number
  uncompressedSize: number
  localHeaderOffset: number
  crc: number
}

/** A single ZIP file or a byte-split ZIP supplied as ordered volumes. */
export interface ZipSourceOptions {
  /** Single-archive path. Mutually exclusive with `volumes`. */
  zipPath?: string
  /**
   * Split volumes in official manifest order. They are treated as one
   * concatenated stream; no merged copy is created.
   */
  volumes?: readonly string[]
}

export interface ZipArchive {
  entries: ZipEntry[]
  source: ZipVolumeSource
  /** Absolute offset where the central directory starts. */
  centralDirectoryOffset: number
}

interface Volume {
  path: string
  handle: FileHandle
  size: number
  /** Offset of this volume's first byte in the virtual archive. */
  start: number
}

interface DirectoryLocation {
  centralOffset: number
  centralSize: number
  totalEntries: number
  /** Exclusive upper bound for the central directory. */
  limit: number
}

function sourcePaths(options: ZipSourceOptions): string[] {
  if (!options || typeof options !== 'object') throw new Error('游戏补丁包来源无效')
  const hasPath = typeof options.zipPath === 'string'
  const hasVolumes = Array.isArray(options.volumes)
  if (hasPath === hasVolumes) throw new Error('游戏补丁包来源无效')
  const paths = hasPath ? [options.zipPath as string] : [...(options.volumes as readonly string[])]
  if (paths.length === 0 || paths.length > MAX_VOLUMES) throw new Error('游戏补丁包分卷列表无效')
  if (paths.some((path) => typeof path !== 'string' || path.length === 0)) {
    throw new Error('游戏补丁包分卷列表无效')
  }
  return paths.map((path) => resolve(path))
}

function safeNumber(value: bigint, label: string): number {
  if (value < 0n || value > MAX_SAFE_BIGINT) throw new Error(label + '超出安全范围')
  return Number(value)
}

async function readExact(
  handle: FileHandle,
  buffer: Buffer,
  offset: number,
  length: number,
  position: number
): Promise<void> {
  let read = 0
  while (read < length) {
    const { bytesRead } = await handle.read(buffer, offset + read, length - read, position + read)
    if (!bytesRead) throw new Error('游戏补丁包分卷被截断')
    read += bytesRead
  }
}

/**
 * Ordered, read-only view over one or more volume files. Every read is a
 * positional read on the relevant volume; only the requested range is loaded.
 */
export class ZipVolumeSource {
  private readonly volumes: Volume[]
  readonly totalSize: number
  private closed = false

  private constructor(volumes: Volume[], totalSize: number) {
    this.volumes = volumes
    this.totalSize = totalSize
  }

  static async open(options: ZipSourceOptions, signal?: AbortSignal): Promise<ZipVolumeSource> {
    const paths = sourcePaths(options)
    const seen = new Set<string>()
    const opened: ZipVolumeSource['volumes'] = []
    let start = 0
    let total = 0n
    try {
      for (const path of paths) {
        signal?.throwIfAborted()
        const key = path.toLowerCase()
        if (seen.has(key)) throw new Error('游戏补丁包分卷列表包含重复文件')
        seen.add(key)
        const found = await fs.lstat(path)
        if (found.isSymbolicLink() || !found.isFile()) throw new Error('游戏补丁包分卷不是普通文件')
        if (!Number.isSafeInteger(found.size) || found.size < 0) {
          throw new Error('游戏补丁包分卷大小超出安全范围')
        }
        const handle = await fs.open(path, 'r')
        opened.push({ path, handle, size: found.size, start })
        start += found.size
        total += BigInt(found.size)
        if (total > MAX_SAFE_BIGINT) throw new Error('游戏补丁包大小超出安全范围')
      }
      return new ZipVolumeSource(opened, Number(total))
    } catch (error) {
      await closeVolumes(opened).catch(() => undefined)
      throw error
    }
  }

  private volumeIndex(position: number): number {
    let low = 0
    let high = this.volumes.length - 1
    while (low < high) {
      const middle = (low + high + 1) >>> 1
      if (position >= this.volumes[middle].start) low = middle
      else high = middle - 1
    }
    return low
  }

  /** Read exactly `length` bytes at virtual `position`, crossing volumes. */
  async read(position: number, length: number, signal?: AbortSignal): Promise<Buffer> {
    if (!Number.isSafeInteger(position) || position < 0 ||
        !Number.isSafeInteger(length) || length < 0 ||
        position > this.totalSize || length > this.totalSize - position) {
      throw new Error('游戏补丁包 ZIP 结构越界')
    }
    if (length === 0) return Buffer.alloc(0)
    const buffer = Buffer.alloc(length)
    let done = 0
    let index = this.volumeIndex(position)
    while (done < length) {
      signal?.throwIfAborted()
      if (index >= this.volumes.length) throw new Error('游戏补丁包 ZIP 结构越界')
      const volume = this.volumes[index]
      const localPosition = position + done - volume.start
      if (localPosition < 0 || localPosition >= volume.size) {
        index++
        continue
      }
      const part = Math.min(length - done, volume.size - localPosition)
      await readExact(volume.handle, buffer, done, part, localPosition)
      done += part
      index++
    }
    return buffer
  }

  /** Stream exactly `length` bytes at virtual `position`, one volume at a time. */
  stream(position: number, length: number, signal?: AbortSignal): Readable {
    const source = this
    let offset = position
    let remaining = length
    return Readable.from((async function* generate() {
      while (remaining > 0) {
        signal?.throwIfAborted()
        const chunk = await source.read(offset, Math.min(STREAM_CHUNK_BYTES, remaining), signal)
        offset += chunk.length
        remaining -= chunk.length
        yield chunk
      }
    })(), { objectMode: false })
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    await closeVolumes(this.volumes)
  }
}

async function closeVolumes(volumes: readonly Volume[]): Promise<void> {
  const results = await Promise.allSettled(volumes.map((volume) => volume.handle.close()))
  const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')
  if (failed) throw failed.reason
}

/** Read the EOCD and, when its fields are sentinels, the ZIP64 EOCD. */
async function readDirectoryLocation(
  source: ZipVolumeSource,
  signal?: AbortSignal
): Promise<DirectoryLocation> {
  if (source.totalSize < EOCD_MIN_BYTES) throw new Error('游戏补丁包格式异常（未找到 ZIP 目录）')
  const tailLength = Math.min(source.totalSize, EOCD_MAX_SEARCH)
  const tailStart = source.totalSize - tailLength
  const tail = await source.read(tailStart, tailLength, signal)

  let eocd = -1
  for (let index = tail.length - EOCD_MIN_BYTES; index >= 0; index--) {
    if (tail.readUInt32LE(index) !== EOCD_SIGNATURE) continue
    const commentLength = tail.readUInt16LE(index + 20)
    if (index + EOCD_MIN_BYTES + commentLength !== tail.length) continue
    eocd = index
    break
  }
  if (eocd < 0) throw new Error('游戏补丁包格式异常（未找到 ZIP 目录）')

  const eocdOffset = BigInt(tailStart + eocd)
  const disk = tail.readUInt16LE(eocd + 4)
  const centralDisk = tail.readUInt16LE(eocd + 6)
  const entriesThisDisk = tail.readUInt16LE(eocd + 8)
  const entriesTotal = tail.readUInt16LE(eocd + 10)
  const centralSize32 = tail.readUInt32LE(eocd + 12)
  const centralOffset32 = tail.readUInt32LE(eocd + 16)
  const zip64 = disk === 0xffff || centralDisk === 0xffff ||
    entriesThisDisk === 0xffff || entriesTotal === 0xffff ||
    centralSize32 === 0xffffffff || centralOffset32 === 0xffffffff

  if (!zip64) {
    const centralOffset = BigInt(centralOffset32)
    const centralSize = BigInt(centralSize32)
    if (centralOffset + centralSize > eocdOffset || centralOffset + centralSize > BigInt(source.totalSize)) {
      throw new Error('游戏补丁包 ZIP 目录越界')
    }
    if (centralSize > BigInt(MAX_CENTRAL_BYTES)) throw new Error('游戏补丁包 ZIP 目录过大')
    return {
      centralOffset: safeNumber(centralOffset, '游戏补丁包 ZIP 目录偏移'),
      centralSize: safeNumber(centralSize, '游戏补丁包 ZIP 目录大小'),
      totalEntries: entriesTotal,
      limit: safeNumber(eocdOffset, '游戏补丁包 ZIP 目录偏移')
    }
  }

  if (eocdOffset < BigInt(ZIP64_LOCATOR_BYTES)) {
    throw new Error('游戏补丁包 ZIP64 目录定位失败')
  }
  const locatorOffset = safeNumber(eocdOffset - BigInt(ZIP64_LOCATOR_BYTES), '游戏补丁包 ZIP64 目录偏移')
  const locator = await source.read(locatorOffset, ZIP64_LOCATOR_BYTES, signal)
  if (locator.readUInt32LE(0) !== ZIP64_LOCATOR_SIGNATURE) {
    throw new Error('游戏补丁包 ZIP64 目录定位失败')
  }
  const locatorDisk = locator.readUInt32LE(4)
  const totalDisks = locator.readUInt32LE(16)
  if (totalDisks < 1 || locatorDisk >= totalDisks) throw new Error('游戏补丁包 ZIP64 目录定位失败')

  const zip64Offset = locator.readBigUInt64LE(8)
  const zip64Limit = safeNumber(zip64Offset, '游戏补丁包 ZIP64 目录偏移')
  if (zip64Offset + BigInt(ZIP64_EOCD_MIN_BYTES) > BigInt(locatorOffset)) {
    throw new Error('游戏补丁包 ZIP64 目录越界')
  }
  const record = await source.read(zip64Limit, ZIP64_EOCD_MIN_BYTES, signal)
  if (record.readUInt32LE(0) !== ZIP64_EOCD_SIGNATURE) {
    throw new Error('游戏补丁包 ZIP64 目录无效')
  }
  const recordSize = record.readBigUInt64LE(4)
  if (recordSize < ZIP64_EOCD_FIXED_BYTES || recordSize > BigInt(MAX_ZIP64_EOCD_BYTES) ||
      zip64Offset + 12n + recordSize > BigInt(locatorOffset)) {
    throw new Error('游戏补丁包 ZIP64 目录越界')
  }

  const zip64Disk = record.readUInt32LE(16)
  const zip64CentralDisk = record.readUInt32LE(20)
  if (zip64Disk >= totalDisks || zip64CentralDisk >= totalDisks) {
    throw new Error('游戏补丁包 ZIP64 目录无效')
  }
  const centralOffset = record.readBigUInt64LE(48)
  const centralSize = record.readBigUInt64LE(40)
  const totalEntries = record.readBigUInt64LE(32)
  if (centralOffset + centralSize > zip64Offset ||
      centralOffset + centralSize > BigInt(source.totalSize)) {
    throw new Error('游戏补丁包 ZIP 目录越界')
  }
  if (centralSize > BigInt(MAX_CENTRAL_BYTES)) throw new Error('游戏补丁包 ZIP 目录过大')
  return {
    centralOffset: safeNumber(centralOffset, '游戏补丁包 ZIP 目录偏移'),
    centralSize: safeNumber(centralSize, '游戏补丁包 ZIP 目录大小'),
    totalEntries: safeNumber(totalEntries, '游戏补丁包 ZIP 目录条目数'),
    limit: zip64Limit
  }
}

interface Zip64Values {
  uncompressed: bigint
  compressed: bigint
  localOffset: bigint
  diskStart: bigint
}

function readZip64Extra(
  extra: Buffer,
  fieldStart: number,
  fieldLength: number,
  uncompressed32: number,
  compressed32: number,
  localOffset32: number,
  diskStart16: number
): Zip64Values {
  const end = fieldStart + fieldLength
  let cursor = fieldStart
  const values: Zip64Values = {
    uncompressed: BigInt(uncompressed32),
    compressed: BigInt(compressed32),
    localOffset: BigInt(localOffset32),
    diskStart: BigInt(diskStart16)
  }
  const need = (bytes: number): void => {
    if (cursor + bytes > end) throw new Error('补丁 ZIP64 字段缺失')
  }
  if (uncompressed32 === 0xffffffff) {
    need(8)
    values.uncompressed = extra.readBigUInt64LE(cursor)
    cursor += 8
  }
  if (compressed32 === 0xffffffff) {
    need(8)
    values.compressed = extra.readBigUInt64LE(cursor)
    cursor += 8
  }
  if (localOffset32 === 0xffffffff) {
    need(8)
    values.localOffset = extra.readBigUInt64LE(cursor)
    cursor += 8
  }
  if (diskStart16 === 0xffff) {
    need(4)
    values.diskStart = BigInt(extra.readUInt32LE(cursor))
    cursor += 4
  }
  return values
}

function parseCentralDirectory(
  central: Buffer,
  location: DirectoryLocation,
  sourceSize: number
): ZipEntry[] {
  const entries: ZipEntry[] = []
  let position = 0
  while (position < central.length) {
    if (position + 46 > central.length) throw new Error('游戏补丁包 ZIP 目录不完整')
    if (central.readUInt32LE(position) !== CENTRAL_SIGNATURE) {
      throw new Error('游戏补丁包 ZIP 目录不完整')
    }
    const flags = central.readUInt16LE(position + 8)
    const method = central.readUInt16LE(position + 10)
    const crc = central.readUInt32LE(position + 16)
    const compressed32 = central.readUInt32LE(position + 20)
    const uncompressed32 = central.readUInt32LE(position + 24)
    const nameLength = central.readUInt16LE(position + 28)
    const extraLength = central.readUInt16LE(position + 30)
    const commentLength = central.readUInt16LE(position + 32)
    const diskStart16 = central.readUInt16LE(position + 34)
    const localOffset32 = central.readUInt32LE(position + 42)
    const end = position + 46 + nameLength + extraLength + commentLength
    if (end > central.length) throw new Error('补丁文件目录越界')

    const nameStart = position + 46
    const extraStart = nameStart + nameLength
    const extraEnd = extraStart + extraLength
    const name = central.toString('utf8', nameStart, extraStart)
    const extra = central.subarray(extraStart, extraEnd)

    let zip64: Zip64Values | null = null
    let aesStrength = 0
    let aesVersion = 0
    let realMethod = method
    let aesSeen = false
    for (let index = 0; index < extra.length;) {
      if (index + 4 > extra.length) throw new Error('补丁 ZIP 扩展字段越界')
      const id = extra.readUInt16LE(index)
      const length = extra.readUInt16LE(index + 2)
      if (index + 4 + length > extra.length) throw new Error('补丁 ZIP 扩展字段越界')
      if (id === ZIP64_EXTRA_ID) {
        if (zip64) throw new Error('补丁 ZIP64 字段重复')
        zip64 = readZip64Extra(
          extra,
          index + 4,
          length,
          uncompressed32,
          compressed32,
          localOffset32,
          diskStart16
        )
      } else if (id === AES_EXTRA_ID) {
        if (aesSeen || length !== 7) throw new Error('补丁 ZIP 加密信息无效')
        const version = extra.readUInt16LE(index + 4)
        const vendor = extra.toString('latin1', index + 6, index + 8)
        const strength = extra.readUInt8(index + 8)
        const actualMethod = extra.readUInt16LE(index + 9)
        if ((version !== 1 && version !== 2) || vendor !== 'AE' ||
            strength < 1 || strength > 3 || (actualMethod !== 0 && actualMethod !== 8)) {
          throw new Error('补丁 ZIP 加密信息无效')
        }
        aesVersion = version
        aesStrength = strength
        realMethod = actualMethod
        aesSeen = true
      }
      index += 4 + length
    }

    const encrypted = (flags & 1) !== 0
    if (encrypted && !aesSeen) throw new Error('游戏补丁包使用不受支持的压缩方式')
    if (!encrypted && aesSeen) throw new Error('补丁 ZIP 加密信息无效')
    if (realMethod !== 0 && realMethod !== 8) {
      throw new Error('游戏补丁包使用不受支持的压缩方式')
    }
    if (uncompressed32 === 0xffffffff || compressed32 === 0xffffffff ||
        localOffset32 === 0xffffffff || diskStart16 === 0xffff) {
      if (!zip64) throw new Error('补丁 ZIP64 字段缺失')
    }

    const values = zip64 ?? {
      uncompressed: BigInt(uncompressed32),
      compressed: BigInt(compressed32),
      localOffset: BigInt(localOffset32),
      diskStart: BigInt(diskStart16)
    }
    const compressedSize = safeNumber(values.compressed, '补丁压缩大小')
    const uncompressedSize = safeNumber(values.uncompressed, '补丁解压大小')
    const localHeaderOffset = safeNumber(values.localOffset, '补丁文件偏移')
    if (localHeaderOffset > sourceSize || localHeaderOffset + 30 > location.centralOffset) {
      throw new Error('补丁文件目录越界')
    }
    if (compressedSize > location.centralOffset - localHeaderOffset - 30) {
      throw new Error('补丁文件目录越界')
    }

    entries.push({
      name,
      method: realMethod,
      encrypted,
      aesStrength,
      aesVersion,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      crc
    })
    position = end
  }
  if (position !== central.length || BigInt(entries.length) !== BigInt(location.totalEntries)) {
    throw new Error('游戏补丁包 ZIP 目录不完整')
  }
  return entries
}

/** Open the archive and parse its central directory; the caller owns `source`. */
export async function openZipArchive(
  options: ZipSourceOptions,
  signal?: AbortSignal
): Promise<ZipArchive> {
  signal?.throwIfAborted()
  const source = await ZipVolumeSource.open(options, signal)
  try {
    signal?.throwIfAborted()
    const location = await readDirectoryLocation(source, signal)
    const central = await source.read(location.centralOffset, location.centralSize, signal)
    const entries = parseCentralDirectory(central, location, source.totalSize)
    return { entries, source, centralDirectoryOffset: location.centralOffset }
  } catch (error) {
    await source.close().catch(() => undefined)
    throw error
  }
}

/** List central-directory entries for a ZIP64 / split archive. */
export async function readZipEntries(
  options: ZipSourceOptions,
  signal?: AbortSignal
): Promise<ZipEntry[]> {
  const archive = await openZipArchive(options, signal)
  try {
    return archive.entries
  } finally {
    await archive.source.close()
  }
}
