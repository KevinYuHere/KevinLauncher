import { promises as fs, createWriteStream } from 'node:fs'
import { join, dirname } from 'node:path'
import { createCipheriv, createHmac, pbkdf2Sync, type Hmac } from 'node:crypto'
import { Transform, PassThrough, Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createInflateRaw, crc32 } from 'node:zlib'
import { arknightsRelativePath } from './arknightsPaths'
import {
  openZipArchive,
  type ZipArchive,
  type ZipEntry,
  type ZipSourceOptions
} from './zipAesReader'

/**
 * Reader/extractor for the AES-encrypted ZIP patches Hypergryph ships for
 * Arknights and Endfield. Windows' `bsdtar` and Node's built-in zip helpers
 * cannot open WinZip AES archives, and bundling another unzip binary would not
 * be carried over by the launcher's code-only in-app updates — so the format is
 * decoded here directly.
 *
 * Supported: stored/deflate entries, AE-1/AE-2 (any AES strength), ZIP64 end
 * records and ZIP64 central-directory extras, plus byte-split archives supplied
 * as ordered `volumes`. Split volumes are concatenated virtually for random
 * access; no merged 66 GB copy is written and no whole archive is buffered.
 *
 * ZIP64 layout follows PKWARE APPNOTE 6.3.9/6.3.10; WinZip AES follows the
 * public WinZip AES specification. Split-volume behavior was checked against
 * the project's recorded public reference
 * misaka10843/Hi3Helper.Plugin.Hypergryph@7ac7fdb52218a748628c17d986942f0ad09e57c1
 * (MIT). This is an independent implementation; no upstream code or data is
 * copied, and Starward is not used.
 */

interface ExtractBaseOptions {
  destDir: string
  password?: string
  signal?: AbortSignal
  beforeExtract?: (bytes: number) => Promise<void>
  /** Called with cumulative extracted (uncompressed) bytes and the total. */
  onProgress?: (extracted: number, total: number) => void
  /**
   * Allow an archive written with an explicit current-directory prefix, as
   * Windows `tar` produces for app payloads: skip the standalone `./` root
   * directory and strip exactly one leading `./` (or `.\`) from every other
   * entry before the normal strict path validation. Nested `././`, `..`,
   * absolute and duplicate paths are still rejected. Off by default so game
   * patch extraction stays strict.
   */
  stripCurrentDirectory?: boolean
}

export interface ExtractOptions extends ZipSourceOptions, ExtractBaseOptions {}

/** Increment a 16-byte little-endian counter in place (WinZip AES CTR). */
function incrementCounter(counter: Buffer): void {
  for (let i = 0; i < 16; i++) {
    if (counter[i] === 0xff) counter[i] = 0
    else {
      counter[i]++
      break
    }
  }
}

/**
 * Stream transform that decrypts WinZip AES data: AES-CTR where the counter is
 * a little-endian 128-bit value starting at 1. Node's `aes-*-ctr` increments
 * the counter big-endian, so the keystream is produced block by block here.
 * The ciphertext is fed into `hmac` for the trailing authentication check.
 */
class AesCtrDecryptor extends Transform {
  private readonly ecb: ReturnType<typeof createCipheriv>
  private readonly hmac: Hmac
  private readonly counter = Buffer.alloc(16)
  private pending: Buffer = Buffer.alloc(0)

  constructor(key: Buffer, hmac: Hmac) {
    super()
    this.ecb = createCipheriv(`aes-${key.length * 8}-ecb`, key, null)
    this.ecb.setAutoPadding(false)
    this.counter[0] = 1
    this.hmac = hmac
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: () => void): void {
    this.hmac.update(chunk)
    const data = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk
    const full = data.length - (data.length % 16)
    if (full > 0) {
      // Encrypt all counter blocks in one native call, then XOR.
      const blocks = full / 16
      const counters = Buffer.allocUnsafe(full)
      for (let b = 0; b < blocks; b++) {
        this.counter.copy(counters, b * 16)
        incrementCounter(this.counter)
      }
      const keystream = this.ecb.update(counters)
      const out = Buffer.allocUnsafe(full)
      for (let i = 0; i < full; i++) out[i] = data[i] ^ keystream[i]
      this.push(out)
    }
    this.pending = Buffer.from(data.subarray(full))
    callback()
  }

  override _flush(callback: () => void): void {
    if (this.pending.length > 0) {
      const keystream = this.ecb.update(this.counter)
      const out = Buffer.allocUnsafe(this.pending.length)
      for (let i = 0; i < this.pending.length; i++) out[i] = this.pending[i] ^ keystream[i]
      this.push(out)
      this.pending = Buffer.alloc(0)
    }
    callback()
  }
}

/**
 * Extract every file of an AES/plain ZIP into `destDir`. Entries are streamed
 * so the whole archive never has to be held in memory. Pass either `zipPath`
 * or `volumes` (ordered split segments), never both.
 */
export async function extractZip(options: ExtractOptions): Promise<void> {
  options.signal?.throwIfAborted()
  const archive = await openZipArchive(
    { zipPath: options.zipPath, volumes: options.volumes },
    options.signal
  )
  try {
    const total = extractionBudget(archive.entries)
    await options.beforeExtract?.(total)
    let extracted = 0
    const paths = new Map<string, boolean>()

    for (const entry of archive.entries) {
      if (options.signal?.aborted) throw new Error('已取消')
      const directory = /[\\/]$/.test(entry.name)
      if (options.stripCurrentDirectory && /^\.[\\/]$/.test(entry.name)) continue
      const relative = directory ? entry.name.slice(0, -1) : entry.name
      const prefixless = options.stripCurrentDirectory
        ? relative.replace(/^\.[\\/]/, '')
        : relative
      const name = arknightsRelativePath(prefixless)
      const key = name.toLowerCase()
      if (paths.has(key) && (!directory || !paths.get(key))) throw new Error('补丁包路径重复：' + name)
      paths.set(key, directory)
      const dest = join(options.destDir, name)
      if (directory) {
        await fs.mkdir(dest, { recursive: true })
        continue
      }
      await fs.mkdir(dirname(dest), { recursive: true })

      // Local header: skip the name + extra fields to reach the file data.
      const dataStart = await localDataStart(archive, entry, options.signal)
      if (entry.compressedSize === 0 && entry.uncompressedSize === 0 && !entry.encrypted) {
        await fs.writeFile(dest, Buffer.alloc(0))
        continue
      }

      if (!entry.encrypted || entry.aesStrength === 0) {
        const source = archive.source.stream(dataStart, entry.compressedSize, options.signal)
        await pipeEntry(source, entry, dest, options.signal)
      } else {
        if (typeof options.password !== 'string' || options.password.length === 0) {
          throw new Error('缺少补丁解密口令')
        }
        // Strength 1/2/3 maps to AES-128/192/256 → 8/12/16-byte salts and
        // 16/24/32-byte keys.
        const saltLength = entry.aesStrength * 4 + 4
        const keyLength = entry.aesStrength * 8 + 8
        if (entry.compressedSize < saltLength + 12) throw new Error('补丁加密内容不完整')
        const salt = await archive.source.read(dataStart, saltLength, options.signal)
        const verify = await archive.source.read(dataStart + saltLength, 2, options.signal)
        const encryptedLength = entry.compressedSize - saltLength - 2 - 10
        const encryptedStart = dataStart + saltLength + 2
        const storedMac = await archive.source.read(
          encryptedStart + encryptedLength,
          10,
          options.signal
        )

        const derived = pbkdf2Sync(Buffer.from(options.password, 'utf8'), salt, 1000, keyLength * 2 + 2, 'sha1')
        const encKey = derived.subarray(0, keyLength)
        const macKey = derived.subarray(keyLength, keyLength * 2)
        if (!verify.equals(derived.subarray(keyLength * 2, keyLength * 2 + 2))) {
          throw new Error('补丁解密失败（口令不匹配）')
        }

        const hmac = createHmac('sha1', macKey)
        const source = archive.source.stream(encryptedStart, encryptedLength, options.signal)
        await pipeEntry(source, entry, dest, options.signal, new AesCtrDecryptor(encKey, hmac), () => {
          const mac = hmac.digest().subarray(0, 10)
          if (!mac.equals(storedMac)) throw new Error(`补丁校验失败：${entry.name}`)
        })
      }

      extracted += entry.uncompressedSize
      options.onProgress?.(extracted, total)
    }
  } finally {
    await archive.source.close()
  }
}

/** Sum declared uncompressed bytes without leaving the safe-integer range. */
function extractionBudget(entries: readonly ZipEntry[]): number {
  let total = 0
  for (const entry of entries) {
    total += entry.uncompressedSize
    if (!Number.isSafeInteger(total)) throw new Error('游戏补丁包解压大小超出安全范围')
  }
  return total
}

/** Validate and return the absolute start of an entry's file data. */
async function localDataStart(
  archive: ZipArchive,
  entry: ZipEntry,
  signal?: AbortSignal
): Promise<number> {
  const header = await archive.source.read(entry.localHeaderOffset, 30, signal)
  if (header.readUInt32LE(0) !== 0x04034b50) throw new Error('补丁 ZIP 文件头无效')
  const nameLength = header.readUInt16LE(26)
  const extraLength = header.readUInt16LE(28)
  const dataStart = entry.localHeaderOffset + 30 + nameLength + extraLength
  if (!Number.isSafeInteger(dataStart) ||
      dataStart > archive.centralDirectoryOffset ||
      entry.compressedSize > archive.centralDirectoryOffset - dataStart) {
    throw new Error('补丁文件目录越界')
  }
  return dataStart
}

/** Pipe a (possibly encrypted) entry through the right decompressor. */
async function pipeEntry(
  source: Readable,
  entry: ZipEntry,
  dest: string,
  signal?: AbortSignal,
  transform?: Transform,
  verify?: () => void
): Promise<void> {
  const decompressor = entry.method === 8 ? createInflateRaw() : new PassThrough()
  let bytes = 0
  let checksum = 0
  const check = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length
      if (bytes > entry.uncompressedSize) callback(new Error('补丁解压大小超过清单：' + entry.name))
      else {
        checksum = crc32(chunk, checksum)
        callback(null, chunk)
      }
    }
  })
  if (transform) await pipeline(source, transform, decompressor, check, createWriteStream(dest), { signal })
  else await pipeline(source, decompressor, check, createWriteStream(dest), { signal })
  if (bytes !== entry.uncompressedSize || ((!entry.encrypted || entry.crc !== 0) && checksum !== entry.crc)) {
    throw new Error('补丁解压数据校验失败：' + entry.name)
  }
  verify?.()
}
