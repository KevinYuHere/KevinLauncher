import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { win32 } from 'node:path'

/**
 * Bounds for the screenshot history importer. They apply before any image is
 * decoded and again while it is copied, so an oversized or growing file cannot
 * turn into an unbounded OCR job.
 */
export const SCREENSHOT_HISTORY_IMAGE_LIMITS = {
  maxFiles: 24,
  maxFileBytes: 25 * 1024 * 1024,
  maxTotalBytes: 120 * 1024 * 1024,
  maxDimension: 10_000,
  maxPixels: 40_000_000,
  minWidth: 960,
  minHeight: 540,
  minAspect: 1.2,
  maxAspect: 2.4,
  headerBytes: 4 * 1024 * 1024
} as const

const ALLOWED_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png'])
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/
const DRIVE_ABSOLUTE = /^[a-z]:[\\/]/i
const MAX_PATH_LENGTH = 32_767

export type ScreenshotHistoryMediaType = 'png' | 'jpeg'

export interface ScreenshotImageInfo {
  mediaType: ScreenshotHistoryMediaType
  width: number
  height: number
}

export interface SelectedScreenshot {
  path: string
  size: number
}

export interface MaterializedScreenshot {
  fingerprint: string
  bytes: number
  mediaType: ScreenshotHistoryMediaType
  width: number
  height: number
}

function invalidSelection(message: string): never {
  throw new Error(`截图选择无效：${message}`)
}

/**
 * Validate and normalize the user's file list without touching the disk.
 * Only ordinary drive-letter paths are accepted; UNC and device paths are not
 * needed for a local picker and are rejected to keep helper arguments bounded.
 */
export function normalizeScreenshotSelection(files: unknown): string[] {
  if (!Array.isArray(files)) invalidSelection('文件列表格式不正确')
  if (files.length === 0) invalidSelection('请至少选择一张 JPG 或 PNG 截图')
  if (files.length > SCREENSHOT_HISTORY_IMAGE_LIMITS.maxFiles) {
    invalidSelection(`一次最多选择 ${SCREENSHOT_HISTORY_IMAGE_LIMITS.maxFiles} 张截图`)
  }
  const result: string[] = []
  const seen = new Set<string>()
  files.forEach((raw, index) => {
    if (typeof raw !== 'string' || !raw || raw.length > MAX_PATH_LENGTH || CONTROL_CHARACTERS.test(raw)) {
      invalidSelection(`第 ${index + 1} 张截图的路径无效`)
    }
    if (!DRIVE_ABSOLUTE.test(raw) || !win32.isAbsolute(raw) || /^[\\/]{2}/.test(raw)) {
      invalidSelection(`第 ${index + 1} 张截图必须是本机绝对路径`)
    }
    const path = win32.normalize(raw)
    if (!DRIVE_ABSOLUTE.test(path) || path.endsWith('\\') || path.endsWith('/')) {
      invalidSelection(`第 ${index + 1} 张截图的路径无效`)
    }
    const extension = win32.extname(path).toLowerCase()
    if (!ALLOWED_EXTENSIONS.has(extension)) {
      invalidSelection(`第 ${index + 1} 个文件不是 JPG 或 PNG 图片`)
    }
    const key = path.toLowerCase()
    if (seen.has(key)) invalidSelection('同一张截图被选择了多次')
    seen.add(key)
    result.push(path)
  })
  return result
}

/** Stat every selected file before OCR starts, so a bad pick fails the batch early. */
export async function inspectScreenshotSelection(paths: readonly string[]): Promise<SelectedScreenshot[]> {
  let total = 0
  const result: SelectedScreenshot[] = []
  for (let index = 0; index < paths.length; index++) {
    const path = paths[index]
    let stat
    try {
      stat = await fs.stat(path)
    } catch {
      invalidSelection(`第 ${index + 1} 张截图不存在或无法访问`)
    }
    if (!stat.isFile()) invalidSelection(`第 ${index + 1} 个路径不是普通文件`)
    if (stat.size <= 0) invalidSelection(`第 ${index + 1} 张截图是空文件`)
    if (stat.size > SCREENSHOT_HISTORY_IMAGE_LIMITS.maxFileBytes) {
      invalidSelection(`第 ${index + 1} 张截图超过 ${SCREENSHOT_HISTORY_IMAGE_LIMITS.maxFileBytes / 1024 / 1024} MB`)
    }
    total += stat.size
    if (total > SCREENSHOT_HISTORY_IMAGE_LIMITS.maxTotalBytes) {
      invalidSelection(`所选截图合计超过 ${SCREENSHOT_HISTORY_IMAGE_LIMITS.maxTotalBytes / 1024 / 1024} MB`)
    }
    result.push({ path, size: stat.size })
  }
  return result
}

function pngDimensions(header: Buffer): ScreenshotImageInfo | undefined {
  if (header.length < 33 ||
      header[0] !== 0x89 || header.toString('ascii', 1, 4) !== 'PNG' ||
      header[4] !== 0x0d || header[5] !== 0x0a || header[6] !== 0x1a || header[7] !== 0x0a) return undefined
  if (header.readUInt32BE(8) !== 13 || header.toString('ascii', 12, 16) !== 'IHDR') return undefined
  const width = header.readUInt32BE(16)
  const height = header.readUInt32BE(20)
  return { mediaType: 'png', width, height }
}

function isStartOfFrame(marker: number): boolean {
  return (marker >= 0xc0 && marker <= 0xc3) ||
    (marker >= 0xc5 && marker <= 0xc7) ||
    (marker >= 0xc9 && marker <= 0xcb) ||
    (marker >= 0xcd && marker <= 0xcf)
}

function jpegDimensions(header: Buffer): ScreenshotImageInfo | undefined {
  if (header.length < 4 || header[0] !== 0xff || header[1] !== 0xd8) return undefined
  let offset = 2
  while (offset + 1 < header.length) {
    if (header[offset] !== 0xff) return undefined
    while (offset < header.length && header[offset] === 0xff) offset++
    if (offset >= header.length) break
    const marker = header[offset++]
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
    if (marker === 0xd9 || marker === 0xda) break
    if (offset + 2 > header.length) break
    const length = header.readUInt16BE(offset)
    if (length < 2) return undefined
    if (offset + length > header.length) break
    if (isStartOfFrame(marker)) {
      if (length < 7) return undefined
      const height = header.readUInt16BE(offset + 3)
      const width = header.readUInt16BE(offset + 5)
      return { mediaType: 'jpeg', width, height }
    }
    offset += length
  }
  throw new Error('无法读取截图尺寸，请选择完整的 JPG 或 PNG 截图')
}

/** Parse only enough image structure to obtain dimensions; decoding is left to Windows OCR. */
export function inspectScreenshotHeader(header: Buffer): ScreenshotImageInfo {
  const dimensions = pngDimensions(header) ?? jpegDimensions(header)
  if (!dimensions) throw new Error('无法识别截图格式，请选择 JPG 或 PNG 原件')
  if (!Number.isSafeInteger(dimensions.width) || !Number.isSafeInteger(dimensions.height) ||
      dimensions.width <= 0 || dimensions.height <= 0) {
    throw new Error('截图尺寸无效')
  }
  const { width, height } = dimensions
  const limits = SCREENSHOT_HISTORY_IMAGE_LIMITS
  if (width < limits.minWidth || height < limits.minHeight) {
    throw new Error(`截图尺寸过小（至少 ${limits.minWidth}×${limits.minHeight}）`)
  }
  if (width > limits.maxDimension || height > limits.maxDimension || width * height > limits.maxPixels) {
    throw new Error('截图分辨率过大，请使用未裁切的游戏截图或降低分辨率后重试')
  }
  const aspect = width / height
  if (aspect < limits.minAspect || aspect > limits.maxAspect) {
    throw new Error('截图比例不像是横屏抽卡历史页，请选择完整的游戏历史页截图')
  }
  return dimensions
}

async function writeAll(handle: fs.FileHandle, buffer: Buffer): Promise<void> {
  let offset = 0
  while (offset < buffer.length) {
    const { bytesWritten } = await handle.write(buffer, offset, buffer.length - offset)
    if (bytesWritten <= 0) throw new Error('无法写入临时截图')
    offset += bytesWritten
  }
}

/**
 * Copy one user-selected screenshot into an isolated, private temporary file
 * while hashing the exact bytes that OCR will see. The source handle is opened
 * read-only. A size change during the copy aborts the whole batch.
 */
export async function materializeScreenshot(
  selected: SelectedScreenshot,
  destination: string,
  signal?: AbortSignal
): Promise<MaterializedScreenshot> {
  signal?.throwIfAborted()
  const source = await fs.open(selected.path, 'r')
  let destinationHandle: fs.FileHandle | undefined
  try {
    const stat = await source.stat()
    if (!stat.isFile() || stat.size !== selected.size || stat.size <= 0 ||
        stat.size > SCREENSHOT_HISTORY_IMAGE_LIMITS.maxFileBytes) {
      throw new Error('截图在读取前发生变化，请重新选择')
    }
    destinationHandle = await fs.open(destination, 'wx', 0o600)
    const hash = createHash('sha256')
    const buffer = Buffer.allocUnsafe(1024 * 1024)
    const header: Buffer[] = []
    let headerLength = 0
    let total = 0
    for (;;) {
      signal?.throwIfAborted()
      const { bytesRead } = await source.read(buffer, 0, buffer.length, null)
      if (bytesRead === 0) break
      total += bytesRead
      if (total > selected.size || total > SCREENSHOT_HISTORY_IMAGE_LIMITS.maxFileBytes) {
        throw new Error('截图在读取过程中发生变化，请重新选择')
      }
      const chunk = buffer.subarray(0, bytesRead)
      hash.update(chunk)
      if (headerLength < SCREENSHOT_HISTORY_IMAGE_LIMITS.headerBytes) {
        const take = Math.min(bytesRead, SCREENSHOT_HISTORY_IMAGE_LIMITS.headerBytes - headerLength)
        if (take > 0) {
          header.push(Buffer.from(chunk.subarray(0, take)))
          headerLength += take
        }
      }
      await writeAll(destinationHandle, chunk)
    }
    if (total !== selected.size) throw new Error('截图在读取过程中发生变化，请重新选择')
    const info = inspectScreenshotHeader(Buffer.concat(header, headerLength))
    return {
      fingerprint: hash.digest('hex'),
      bytes: total,
      mediaType: info.mediaType,
      width: info.width,
      height: info.height
    }
  } finally {
    await destinationHandle?.close().catch(() => undefined)
    await source.close().catch(() => undefined)
  }
}
