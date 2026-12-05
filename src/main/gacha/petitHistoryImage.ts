import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  PETIT_HISTORY_OCR_MAX_CHARACTERS,
  PETIT_HISTORY_OCR_MAX_LINE_LENGTH,
  PETIT_HISTORY_OCR_MAX_LINES,
  type PetitHistoryOcrLine,
  type PetitHistoryOcrResult
} from '@shared/gameHistoryImport'
import {
  inspectScreenshotSelection,
  normalizeScreenshotSelection,
  SCREENSHOT_HISTORY_IMAGE_LIMITS,
  type SelectedScreenshot
} from './screenshotHistoryImage'
import {
  recognizeScreenshotWithWindowsOcr,
  ScreenshotHistoryOcrError,
  type ScreenshotHistoryOcrPage
} from './screenshotHistoryOcr'

/**
 * Offline text extraction for the Petit Planet manual-entry form.
 *
 * Evidence boundary: public English/Japanese closed-beta material (fixed
 * sources below) shows a History/履歴 tab in the 星海唤舟 window, but no
 * official personal-history API, row format/order or screenshot-readable field
 * set has been confirmed for the live game:
 * - https://assets.st-note.com/img/1790045351-pdNRkYBg2SrIji5cUa1XQLt9.png
 * - https://petitplanetguide.net/images/articles/free-pulls-emiiary/petit-planet-galactic-dreamseeker-starsea-call-rates.webp
 *
 * Therefore this service never applies a row layout, reads an icon, or treats a
 * currency/conversion counter as an item or pull. It returns plain readable
 * lines from the player's selected image. Mapping those lines to existing draft
 * fields is explicit in the renderer, and the normal manual-entry preview must
 * still be confirmed before anything is written.
 *
 * The selected file is opened read-only and copied into a private temporary
 * directory before the existing Windows.Media.Ocr bridge runs. No image, path,
 * account field or OCR text is uploaded; the temporary copy is removed in a
 * finally block. The NTE screenshot module's row-layout validation is not used
 * here because Petit Planet's layout is unverified; only its bounded selection
 * checks and local OCR bridge are reused.
 */

const PETIT_IMAGE_MIN_DIMENSION = 64
const PETIT_IMAGE_MAX_DIMENSION = 10_000
const PETIT_IMAGE_MAX_PIXELS = 40_000_000
const COPY_BUFFER_BYTES = 1024 * 1024
const CONTROL_AND_BIDI = /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g

export interface PetitHistoryImageInput {
  /** One absolute local path returned by the native picker; validated again. */
  file: unknown
  signal?: AbortSignal
}

export interface PetitHistoryImageDependencies {
  /** Test seam; production uses Windows.Media.Ocr only. */
  ocrFile?: (path: string, signal?: AbortSignal) => Promise<ScreenshotHistoryOcrPage>
  /** Test seam for the private temporary directory. */
  createTempDirectory?: () => Promise<string>
  removeTempDirectory?: (path: string) => Promise<void>
}

function rethrowPetitImageSelection(error: unknown): never {
  if (error instanceof Error) throw new Error(error.message.replaceAll('截图', '图片'))
  throw new Error('图片选择无效，请重新选择')
}

export interface PetitHistoryImageInfo {
  mediaType: 'png' | 'jpeg'
  width: number
  height: number
}

function pngDimensions(header: Buffer): PetitHistoryImageInfo | undefined {
  if (header.length < 33 ||
      header[0] !== 0x89 || header.toString('ascii', 1, 4) !== 'PNG' ||
      header[4] !== 0x0d || header[5] !== 0x0a || header[6] !== 0x1a || header[7] !== 0x0a) return undefined
  if (header.readUInt32BE(8) !== 13 || header.toString('ascii', 12, 16) !== 'IHDR') return undefined
  return {
    mediaType: 'png',
    width: header.readUInt32BE(16),
    height: header.readUInt32BE(20)
  }
}

function isStartOfFrame(marker: number): boolean {
  return (marker >= 0xc0 && marker <= 0xc3) ||
    (marker >= 0xc5 && marker <= 0xc7) ||
    (marker >= 0xc9 && marker <= 0xcb) ||
    (marker >= 0xcd && marker <= 0xcf)
}

function jpegDimensions(header: Buffer): PetitHistoryImageInfo | undefined {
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
      return {
        mediaType: 'jpeg',
        height: header.readUInt16BE(offset + 3),
        width: header.readUInt16BE(offset + 5)
      }
    }
    offset += length
  }
  throw new Error('无法读取图片尺寸，请选择完整的 JPG 或 PNG 图片')
}

/**
 * Generic image validation for this helper. Unlike the NTE profile it does not
 * impose a landscape/history-page ratio, because no Petit Planet layout is
 * verified; it only bounds the decoded size before OCR.
 */
export function inspectPetitImageHeader(header: Buffer): PetitHistoryImageInfo {
  const info = pngDimensions(header) ?? jpegDimensions(header)
  if (!info) throw new Error('无法识别图片格式，请选择完整的 JPG 或 PNG 图片')
  if (!Number.isSafeInteger(info.width) || !Number.isSafeInteger(info.height) ||
      info.width < PETIT_IMAGE_MIN_DIMENSION || info.height < PETIT_IMAGE_MIN_DIMENSION) {
    throw new Error(`图片尺寸过小，至少需要 ${PETIT_IMAGE_MIN_DIMENSION}×${PETIT_IMAGE_MIN_DIMENSION}`)
  }
  if (info.width > PETIT_IMAGE_MAX_DIMENSION || info.height > PETIT_IMAGE_MAX_DIMENSION ||
      info.width * info.height > PETIT_IMAGE_MAX_PIXELS) {
    throw new Error('图片分辨率过大，请先缩小或只截取历史记录区域后重试')
  }
  return info
}

async function writeAll(handle: fs.FileHandle, buffer: Buffer): Promise<void> {
  let offset = 0
  while (offset < buffer.length) {
    const { bytesWritten } = await handle.write(buffer, offset, buffer.length - offset)
    if (bytesWritten <= 0) throw new Error('无法写入图片文字识别的临时文件')
    offset += bytesWritten
  }
}

/**
 * Copy exactly the validated player-selected file to a private temporary path
 * while hashing nothing and never touching the source. A size change aborts.
 */
async function materializeImage(
  selected: SelectedScreenshot,
  destination: string,
  signal?: AbortSignal
): Promise<PetitHistoryImageInfo> {
  signal?.throwIfAborted()
  let source: fs.FileHandle
  try {
    source = await fs.open(selected.path, 'r')
  } catch {
    throw new Error('无法读取所选图片，请重新选择')
  }
  let destinationHandle: fs.FileHandle | undefined
  try {
    let stat
    try {
      stat = await source.stat()
    } catch {
      throw new Error('无法读取所选图片，请重新选择')
    }
    if (!stat.isFile() || stat.size !== selected.size || stat.size <= 0 ||
        stat.size > SCREENSHOT_HISTORY_IMAGE_LIMITS.maxFileBytes) {
      throw new Error('图片在读取前发生变化，请重新选择')
    }
    try {
      destinationHandle = await fs.open(destination, 'wx', 0o600)
    } catch {
      throw new Error('无法创建图片文字识别的临时文件')
    }
    const buffer = Buffer.allocUnsafe(COPY_BUFFER_BYTES)
    const header: Buffer[] = []
    let headerLength = 0
    let total = 0
    for (;;) {
      signal?.throwIfAborted()
      const { bytesRead } = await source.read(buffer, 0, buffer.length, null)
      if (bytesRead === 0) break
      total += bytesRead
      if (total > selected.size || total > SCREENSHOT_HISTORY_IMAGE_LIMITS.maxFileBytes) {
        throw new Error('图片在读取过程中发生变化，请重新选择')
      }
      const chunk = buffer.subarray(0, bytesRead)
      if (headerLength < SCREENSHOT_HISTORY_IMAGE_LIMITS.headerBytes) {
        const take = Math.min(bytesRead, SCREENSHOT_HISTORY_IMAGE_LIMITS.headerBytes - headerLength)
        if (take > 0) {
          header.push(Buffer.from(chunk.subarray(0, take)))
          headerLength += take
        }
      }
      await writeAll(destinationHandle, chunk)
    }
    if (total !== selected.size) throw new Error('图片在读取过程中发生变化，请重新选择')
    signal?.throwIfAborted()
    return inspectPetitImageHeader(Buffer.concat(header, headerLength))
  } finally {
    await destinationHandle?.close().catch(() => undefined)
    await source.close().catch(() => undefined)
  }
}

function readableLines(page: ScreenshotHistoryOcrPage): PetitHistoryOcrLine[] {
  const lines: PetitHistoryOcrLine[] = []
  let characters = 0
  for (const raw of page.lines) {
    const text = raw.text
      .normalize('NFKC')
      .replace(CONTROL_AND_BIDI, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (!text) continue
    if (text.length > PETIT_HISTORY_OCR_MAX_LINE_LENGTH) {
      throw new Error(
        `识别到的单行文字超过 ${PETIT_HISTORY_OCR_MAX_LINE_LENGTH} 个字符，请只截取历史记录区域后重试`
      )
    }
    characters += text.length
    if (characters > PETIT_HISTORY_OCR_MAX_CHARACTERS) {
      throw new Error(`识别到的文字超过 ${PETIT_HISTORY_OCR_MAX_CHARACTERS} 个字符，请只截取历史记录区域后重试`)
    }
    if (lines.length >= PETIT_HISTORY_OCR_MAX_LINES) {
      throw new Error(`识别到的文字行超过 ${PETIT_HISTORY_OCR_MAX_LINES} 行，请只截取历史记录区域后重试`)
    }
    lines.push({ line: lines.length + 1, text })
  }
  if (lines.length === 0) {
    throw new Error('没有识别到可读文字；请确认图片清晰、是玩家自己的个人历史页图片后重试')
  }
  return lines
}

async function defaultCreateTempDirectory(): Promise<string> {
  return fs.mkdtemp(join(tmpdir(), 'kl-petit-history-ocr-'))
}

async function defaultRemoveTempDirectory(path: string): Promise<void> {
  await fs.rm(path, { recursive: true, force: true })
}

/**
 * Recognise one player-selected JPG/PNG into readable text lines.
 *
 * This function never writes to the selected file, reads the screen/clipboard,
 * calls a network API, or returns the image path. It is deliberately only a
 * text extraction step; draft filling and storage happen elsewhere after the
 * player reviews the normal manual-entry preview.
 */
export async function analyzePetitHistoryImage(
  input: PetitHistoryImageInput,
  dependencies: PetitHistoryImageDependencies = {}
): Promise<PetitHistoryOcrResult> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('图片文字识别参数无效')
  const signal = input.signal
  if (signal?.aborted) throw new Error('已取消图片文字识别。')
  let paths: string[]
  try {
    paths = normalizeScreenshotSelection([input.file])
  } catch (error) {
    rethrowPetitImageSelection(error)
  }
  const path = paths[0]
  let selected: SelectedScreenshot
  try {
    selected = (await inspectScreenshotSelection([path]))[0]
  } catch (error) {
    rethrowPetitImageSelection(error)
  }
  if (signal?.aborted) throw new Error('已取消图片文字识别。')

  const createTempDirectory = dependencies.createTempDirectory ?? defaultCreateTempDirectory
  const removeTempDirectory = dependencies.removeTempDirectory ?? defaultRemoveTempDirectory
  let tempRoot: string | undefined
  try {
    try {
      tempRoot = await createTempDirectory()
    } catch {
      throw new Error('无法创建图片文字识别的临时目录')
    }
    const copiedPath = join(tempRoot, 'page.bin')
    const info = await materializeImage(selected, copiedPath, signal)
    const ocrPath = join(tempRoot, info.mediaType === 'png' ? 'page.png' : 'page.jpg')
    if (ocrPath !== copiedPath) {
      try {
        await fs.rename(copiedPath, ocrPath)
      } catch {
        throw new Error('无法准备图片文字识别的临时文件')
      }
    }
    signal?.throwIfAborted()

    let page: ScreenshotHistoryOcrPage
    try {
      page = dependencies.ocrFile
        ? await dependencies.ocrFile(ocrPath, signal)
        : await recognizeScreenshotWithWindowsOcr(ocrPath, { signal })
    } catch (error) {
      if (signal?.aborted) throw new Error('已取消图片文字识别。')
      if (error instanceof ScreenshotHistoryOcrError) {
        if (error.code === 'ocr-cancelled') throw new Error('已取消图片文字识别。')
        // The shared bridge predates this feature and says "截图"; keep its
        // guidance but use the correct noun for a generic selected image.
        throw new Error(error.message.replaceAll('截图', '图片'))
      }
      throw error
    }
    signal?.throwIfAborted()
    if (page.width !== info.width || page.height !== info.height) {
      throw new Error('图片文字识别返回的尺寸与所选图片不一致，请重试')
    }
    return { language: page.language, lines: readableLines(page) }
  } catch (error) {
    if (signal?.aborted) throw new Error('已取消图片文字识别。')
    throw error
  } finally {
    if (tempRoot) await removeTempDirectory(tempRoot).catch(() => undefined)
  }
}
