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
    if (!DRIVE_ABSOLUTE.test(raw)) {
      invalidSelection(`第 ${index + 1} 张截图必须是本机绝对路径`)
    }
    const path = win32.normalize(raw)
    if (path.endsWith('\\')) invalidSelection(`第 ${index + 1} 张截图的路径无效`)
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

const PNG_HEADER = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

function pngDimensions(header: Buffer): ScreenshotImageInfo | undefined {
  if (header.length < 33 || !header.subarray(0, PNG_HEADER.length).equals(PNG_HEADER)) return undefined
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

function jpegDimensions(header: Buffer, kind: '截图' | '图片'): ScreenshotImageInfo | undefined {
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
  throw new Error(`无法读取${kind}尺寸，请选择完整的 JPG 或 PNG ${kind}`)
}

export function imageDimensions(header: Buffer, kind: '截图' | '图片'): ScreenshotImageInfo | undefined {
  return pngDimensions(header) ?? jpegDimensions(header, kind)
}

/** Parse only enough image structure to obtain dimensions; decoding is left to Windows OCR. */
export function inspectScreenshotHeader(header: Buffer): ScreenshotImageInfo {
  const dimensions = imageDimensions(header, '截图')
  if (!dimensions) throw new Error('无法识别截图格式，请选择 JPG 或 PNG 原件')
  if (!dimensions.width || !dimensions.height) {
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

/** Copy only the admitted bytes. Keep just the header needed by the decoder. */
export async function copySelectedImage(
  selected: SelectedScreenshot,
  destination: string,
  kind: '截图' | '图片',
  signal?: AbortSignal,
  onChunk?: (chunk: Buffer) => void
): Promise<Buffer> {
  signal?.throwIfAborted()
  const unreadable = (): never => { throw new Error(`无法读取所选${kind}，请重新选择`) }
  const source = await fs.open(selected.path, 'r').catch(unreadable)
  let output: fs.FileHandle | undefined
  try {
    const stat = await source.stat().catch(unreadable)
    if (!stat.isFile() || stat.size !== selected.size || stat.size <= 0 ||
        stat.size > SCREENSHOT_HISTORY_IMAGE_LIMITS.maxFileBytes) {
      throw new Error(`${kind}在读取前发生变化，请重新选择`)
    }
    output = await fs.open(destination, 'wx', 0o600).catch(() => {
      throw new Error(`无法创建${kind}文字识别的临时文件`)
    })
    const buffer = Buffer.allocUnsafe(Math.min(stat.size, 1024 * 1024))
    let header: Buffer | undefined
    let total = 0
    for (;;) {
      signal?.throwIfAborted()
      const { bytesRead } = await source.read(buffer, 0, buffer.length, null)
      if (!bytesRead) break
      if (total + bytesRead > stat.size) throw new Error(`${kind}在读取过程中发生变化，请重新选择`)
      const chunk = buffer.subarray(0, bytesRead)
      // PNG dimensions are fixed in IHDR. JPEG may have a large metadata prefix.
      header ??= Buffer.allocUnsafe(Math.min(stat.size, chunk[0] === 0x89 ? 33 : SCREENSHOT_HISTORY_IMAGE_LIMITS.headerBytes))
      if (total < header.length) chunk.copy(header, total)
      total += bytesRead
      onChunk?.(chunk)
      await output.writeFile(chunk)
    }
    if (!header || total !== stat.size) throw new Error(`${kind}在读取过程中发生变化，请重新选择`)
    signal?.throwIfAborted()
    return header
  } finally {
    await output?.close().catch(() => undefined)
    await source.close().catch(() => undefined)
  }
}

export async function materializeScreenshot(
  selected: SelectedScreenshot,
  destination: string,
  signal?: AbortSignal
): Promise<MaterializedScreenshot> {
  const hash = createHash('sha256')
  const header = await copySelectedImage(selected, destination, '截图', signal, chunk => hash.update(chunk))
  return { ...inspectScreenshotHeader(header), fingerprint: hash.digest('hex'), bytes: selected.size }
}
