import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  analyzeScreenshotHistory,
  buildScreenshotHistoryRecords,
  filterScreenshotHistoryRecords,
  type ScreenshotHistoryDependencies
} from '../src/main/gacha/screenshotHistory'
import {
  inspectScreenshotHeader,
  normalizeScreenshotSelection,
  SCREENSHOT_HISTORY_IMAGE_LIMITS
} from '../src/main/gacha/screenshotHistoryImage'
import {
  getWindowsScreenshotOcrSupport,
  parseWindowsOcrHelperOutput,
  parseWindowsOcrSupportOutput,
  ScreenshotHistoryOcrError,
  WINDOWS_OCR_LANGUAGE_GUIDANCE,
  type ScreenshotHistoryOcrPage
} from '../src/main/gacha/screenshotHistoryOcr'
import { parseScreenshotHistoryPage } from '../src/main/gacha/screenshotHistoryParser'
import {
  NTE_SCREENSHOT_HISTORY_PROFILE,
  type ScreenshotHistoryConfirmation,
  type ScreenshotHistoryPreview
} from '../src/main/gacha/screenshotHistoryTypes'
import { psDataLiteral, runPowerShell } from '../src/main/services/powershell'

// Production accepts Windows drive-letter paths only (the picker and OCR are
// Windows-only). These tests create real fixtures in the host temporary
// directory, so on POSIX CI hosts the boundary adapter accepts those ordinary
// host paths while every hostile input still goes through production validation.
vi.mock('../src/main/gacha/screenshotHistoryImage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/gacha/screenshotHistoryImage')>()
  const { createScreenshotSelectionBoundary } = await import('./helpers/screenshotSelectionBoundary')
  return createScreenshotSelectionBoundary(actual)
})

const roots: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })))
})

async function workRoot(): Promise<string> {
  const root = await fs.mkdtemp(join(tmpdir(), 'kl-gacha-shot-'))
  roots.push(root)
  return root
}

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff
  for (const byte of buffer) {
    crc ^= byte
    for (let index = 0; index < 8; index++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer): Buffer {
  const name = Buffer.from(type, 'ascii')
  const body = Buffer.concat([name, data])
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, crc])
}

/** Build a valid, mostly empty grayscale PNG so image copying is exercised for real. */
function fixturePng(width: number, height: number, marker: string): Buffer {
  const scanlines = Buffer.alloc((width + 1) * height)
  for (let y = 0; y < height; y++) scanlines[y * (width + 1)] = 0
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 0 // grayscale
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('tEXt', Buffer.from(`marker\0${marker}`, 'latin1')),
    pngChunk('IDAT', deflateSync(scanlines)),
    pngChunk('IEND', Buffer.alloc(0))
  ])
}

function jpegHeader(width: number, height: number): Buffer {
  const app = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00])
  const sof = Buffer.from([
    0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01
  ])
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app, sof, Buffer.from([0xff, 0xd9])])
}

interface FixtureRow {
  name: string
  count: number
  time: string
}

function ocrPage(
  rows: readonly FixtureRow[],
  pageNumber: number | null,
  pageTotal: number | null,
  width = 1920,
  height = 1080
): ScreenshotHistoryOcrPage {
  const lines: ScreenshotHistoryOcrPage['lines'] = []
  rows.forEach((row, index) => {
    const y = 180 + index * 170
    const words = [
      { text: row.name, rect: { x: 260, y, width: 130, height: 34 } },
      { text: `×${row.count}`, rect: { x: 760, y, width: 70, height: 34 } },
      { text: row.time, rect: { x: 1180, y, width: 310, height: 34 } }
    ]
    lines.push({
      text: `${row.name} ×${row.count} ${row.time}`,
      words
    })
  })
  if (pageNumber !== null && pageTotal !== null) {
    lines.push({
      text: `${pageNumber}/${pageTotal}`,
      words: [
        { text: String(pageNumber), rect: { x: 1200, y: 990, width: 14, height: 32 } },
        { text: '/', rect: { x: 1218, y: 990, width: 18, height: 34 } },
        { text: String(pageTotal), rect: { x: 1242, y: 990, width: 18, height: 32 } }
      ]
    })
  }
  return { language: 'zh-Hans-CN', width, height, lines }
}

interface SplitOcrRow {
  /** Omitted when Windows OCR dropped this row's name line. */
  name?: string
  /** The raw Windows line text, including U+00B7 and full-width colons. */
  time: string
}

/** Shape observed from the real zh-Hans bridge on the synthetic history page. */
function splitOcrPage(
  rows: readonly SplitOcrRow[],
  pageNumber: number | null,
  pageTotal: number | null,
  width = 1920,
  height = 1080
): ScreenshotHistoryOcrPage {
  const lines: ScreenshotHistoryOcrPage['lines'] = []
  rows.forEach((row, index) => {
    const y = 180 + index * 170
    if (row.name) {
      const nameWords = [...row.name].map((text, characterIndex) => ({
        text,
        rect: { x: 270 + characterIndex * 45, y: y + 8, width: 45, height: 45 }
      }))
      lines.push({ text: nameWords.map((word) => word.text).join(' '), words: nameWords })
    }
    const timeWords = row.time.split(' ').map((text, wordIndex) => ({
      text,
      rect: { x: 1130 + wordIndex * 46, y: y + 12, width: Math.max(9, text.length * 40), height: 36 }
    }))
    lines.push({ text: row.time, words: timeWords })
  })
  if (pageNumber !== null && pageTotal !== null) {
    lines.push({
      text: `${pageNumber}/${pageTotal}`,
      words: [
        { text: String(pageNumber), rect: { x: 1200, y: 990, width: 14, height: 32 } },
        { text: '/', rect: { x: 1218, y: 990, width: 18, height: 34 } },
        { text: String(pageTotal), rect: { x: 1242, y: 990, width: 18, height: 32 } }
      ]
    })
  }
  return { language: 'zh-Hans-CN', width, height, lines }
}

/** Replace one verified row's left column with the explicit 集点赠礼 label. */
function giftOcrPage(
  rows: readonly FixtureRow[],
  giftIndex: number,
  pageNumber: number | null,
  pageTotal: number | null,
  splitLabel = false
): ScreenshotHistoryOcrPage {
  const page = ocrPage(rows, pageNumber, pageTotal)
  const row = rows[giftIndex]
  const y = 180 + giftIndex * 170
  const labelWords = splitLabel
    ? [
        { text: '集点', rect: { x: 250, y, width: 56, height: 34 } },
        { text: '赠礼', rect: { x: 310, y, width: 60, height: 34 } }
      ]
    : [{ text: '集点赠礼', rect: { x: 250, y, width: 130, height: 34 } }]
  page.lines[giftIndex] = {
    text: `集点赠礼 ×${row.count} ${row.time}`,
    words: [
      ...labelWords,
      { text: `×${row.count}`, rect: { x: 760, y, width: 70, height: 34 } },
      { text: row.time, rect: { x: 1180, y, width: 310, height: 34 } }
    ]
  }
  return page
}

const splitOcrRows: SplitOcrRow[] = [
  { name: '阿德勒', time: '2026 · 04 · 23 14 ： 38 ： 01' },
  { name: '娜娜莉', time: '2026 · 04 · 23 14 ： 38 ： 02' },
  { name: '早雾', time: '2026 · 04 · 23 14 ： 38 ： 03' },
  { time: '2026 · 04 · 23 14 ： 38 ： 04' },
  { name: '薄荷', time: '2026 · 04 · 23 14 ： 38 ： 05' }
]

const pageOneRows: FixtureRow[] = [
  { name: '音希', count: 1, time: '2026-04-23 14:38:01' },
  { name: '音希', count: 1, time: '2026-04-23 14:38:01' },
  { name: '冷刃', count: 1, time: '2026-04-23 14:38:01' },
  { name: '阿德勒', count: 1, time: '2026-04-23 14:38:04' },
  { name: '薄荷', count: 2, time: '2026-04-23 14:38:05' }
]
const pageTwoRows: FixtureRow[] = [
  { name: '零', count: 1, time: '2026-04-23 14:38:06' },
  { name: '娜娜莉', count: 1, time: '2026-04-23 14:38:07' },
  { name: '早雾', count: 1, time: '2026-04-23 14:38:08' },
  { name: '翳', count: 1, time: '2026-04-23 14:38:09' },
  { name: '九原', count: 1, time: '2026-04-23 14:38:10' }
]

async function sourcePng(root: string, name: string, marker: string): Promise<string> {
  const path = join(root, name)
  await fs.writeFile(path, fixturePng(1920, 1080, marker))
  return path
}

async function analyzeWithPages(
  files: string[],
  pages: ScreenshotHistoryOcrPage[],
  extra: Partial<ScreenshotHistoryDependencies> = {}
): Promise<{ preview: ScreenshotHistoryPreview; calls: string[]; remove: ReturnType<typeof vi.fn> }> {
  const root = await workRoot()
  const temp = join(root, 'ocr-temp')
  await fs.mkdir(temp)
  const calls: string[] = []
  const remove = vi.fn(async (path: string) => { await fs.rm(path, { recursive: true, force: true }) })
  const dependencies: ScreenshotHistoryDependencies = {
    ocrFile: async (path) => {
      calls.push(path)
      const page = pages.shift()
      if (!page) throw new Error('unexpected OCR call')
      return page
    },
    createTempDirectory: async () => temp,
    removeTempDirectory: remove,
    ...extra
  }
  const preview = await analyzeScreenshotHistory({ game: 'nte', files }, dependencies)
  return { preview, calls, remove }
}

const confirmation: ScreenshotHistoryConfirmation = {
  category: 'monopoly',
  poolName: '限定棋盘',
  uid: '100200300',
  rankType: 0,
  acknowledgeIncompletePages: true
}

describe('screenshot history image admission', () => {
  it('accepts only bounded local JPG/PNG selections', () => {
    expect(normalizeScreenshotSelection(['C:\\截图\\one.PNG'])).toEqual(['C:\\截图\\one.PNG'])
    expect(() => normalizeScreenshotSelection([])).toThrow('至少选择')
    expect(() => normalizeScreenshotSelection(['relative.png'])).toThrow('绝对路径')
    expect(() => normalizeScreenshotSelection(['\\\\server\\share\\one.png'])).toThrow('绝对路径')
    expect(() => normalizeScreenshotSelection(['C:\\截图\\one.webp'])).toThrow('JPG 或 PNG')
    expect(() => normalizeScreenshotSelection(['C:\\a.png', 'c:\\A.png'])).toThrow('选择了多次')
    expect(() => normalizeScreenshotSelection(Array.from({ length: SCREENSHOT_HISTORY_IMAGE_LIMITS.maxFiles + 1 },
      (_, index) => `C:\\shot\\${index}.png`))).toThrow('最多')
  })

  it('reads PNG/JPEG dimensions and enforces resolution and aspect bounds', () => {
    for (const index of [1, 12]) {
      const broken = fixturePng(1920, 1080, 'corrupt')
      broken[index] |= 0x80
      expect(() => inspectScreenshotHeader(broken)).toThrow('格式')
    }
    const png = inspectScreenshotHeader(fixturePng(1920, 1080, 'header'))
    expect(png).toEqual({ mediaType: 'png', width: 1920, height: 1080 })
    const jpeg = inspectScreenshotHeader(jpegHeader(2560, 1440))
    expect(jpeg).toEqual({ mediaType: 'jpeg', width: 2560, height: 1440 })
    expect(() => inspectScreenshotHeader(Buffer.from('not an image'))).toThrow('JPG 或 PNG')
    expect(() => inspectScreenshotHeader(fixturePng(800, 450, 'small'))).toThrow('过小')
    expect(() => inspectScreenshotHeader(fixturePng(1080, 1920, 'portrait'))).toThrow('横屏')
    const huge = fixturePng(1920, 1080, 'huge')
    huge.writeUInt32BE(20_000, 16)
    expect(() => inspectScreenshotHeader(huge)).toThrow('分辨率过大')
  })

  it('rejects a file list before touching the disk when it exceeds the count bound', async () => {
    await expect(analyzeScreenshotHistory({
      game: 'nte',
      files: Array.from({ length: 25 }, (_, index) => `C:\\missing\\${index}.png`)
    })).rejects.toThrow('最多')
  })
})

describe('screenshot history preview and confirmation', () => {
  it('keeps duplicate same-second/name rows, reports missing pages, and never invents pity data', async () => {
    const root = await workRoot()
    const one = await sourcePng(root, 'one.png', 'one')
    const two = await sourcePng(root, 'two.png', 'two')
    const { preview, calls, remove } = await analyzeWithPages(
      [one, two],
      [ocrPage(pageOneRows, 1, 3), ocrPage(pageTwoRows, 2, 3)]
    )
    expect(calls).toHaveLength(2)
    expect(remove).toHaveBeenCalledOnce()
    expect(preview.sources.map((source) => source.pageNumber)).toEqual([1, 2])
    expect(preview.rows).toHaveLength(10)
    expect(preview.rows.filter((row) => row.time === '2026-04-23 14:38:01' && row.itemName === '音希'))
      .toHaveLength(2)
    expect(preview.completeness).toMatchObject({
      rowsPerPage: 5,
      pagesSeen: [1, 2],
      pagesTotal: 3,
      missingPages: [3],
      duplicatePages: [],
      pageSetComplete: false,
      pityComputable: false
    })
    expect(preview.requiresAcknowledgement).toBe(true)
    expect(preview.canFinalize).toBe(true)
    expect(preview.rows[0]).toMatchObject({ rankType: 0, uid: '', category: null, poolName: null })
    expect(preview.rows[0].review).toMatchObject({ rank: true, uid: true, category: true, pool: true })
    expect(() => buildScreenshotHistoryRecords(preview, 'app', {
      ...confirmation,
      acknowledgeIncompletePages: false
    })).toThrow('缺页')

    const records = buildScreenshotHistoryRecords(preview, 'app', confirmation)
    expect(records).toHaveLength(10)
    expect(new Set(records.map((record) => record.id)).size).toBe(10)
    expect(records.filter((record) => record.itemName === '音希')).toHaveLength(2)
    expect(records[0]).toMatchObject({
      appId: 'app',
      game: 'nte',
      uid: '100200300',
      gachaType: 'monopoly',
      bannerName: '限定棋盘',
      rankType: 0,
      count: 1,
      time: '2026-04-23 14:38:01',
      itemId: ''
    })
    for (const record of records) {
      expect(record.timestampMs).toBeUndefined()
      expect(record.timezone).toBeUndefined()
      expect(record.seq).toBeUndefined()
      expect(record.pityAtPull).toBeUndefined()
    }
    expect(records[0].poolId).toMatch(/^nte:screenshot:[a-f0-9]{20}$/)
    expect(records[0].poolId).toBe(records[9].poolId)
  })

  it('marks an explicit 集点赠礼 row as a gift while keeping all five page rows', async () => {
    const root = await workRoot()
    const file = await sourcePng(root, 'gift.png', 'gift')
    const rows = pageOneRows.map((row, index) => index === 2
      ? { ...row, name: '集点赠礼', count: 3 }
      : row)
    const { preview } = await analyzeWithPages([file], [giftOcrPage(rows, 2, 1, 2, true)])
    expect(preview.sources[0].rowCount).toBe(5)
    expect(preview.rows.map((row) => row.kind)).toEqual(['pull', 'pull', 'gift', 'pull', 'pull'])
    expect(preview.rows[2]).toMatchObject({
      itemName: '',
      count: 3,
      time: '2026-04-23 14:38:01',
      review: { itemName: false, count: false }
    })
    expect(preview.issues).not.toContainEqual(expect.objectContaining({
      code: 'row-name-missing',
      rowKey: `${preview.sources[0].fingerprint}:2`
    }))
    expect(preview.canFinalize).toBe(true)
    expect(preview.requiresAcknowledgement).toBe(true)

    const records = buildScreenshotHistoryRecords(preview, 'app', confirmation)
    expect(records).toHaveLength(4)
    expect(records.map((record) => record.itemName)).toEqual(['音希', '音希', '阿德勒', '薄荷'])
    expect(records.map((record) => record.time)).toEqual([
      '2026-04-23 14:38:01', '2026-04-23 14:38:01', '2026-04-23 14:38:04', '2026-04-23 14:38:05'
    ])
  })

  it('keeps a short last page valid when its remaining row is a gift', async () => {
    const root = await workRoot()
    const file = await sourcePng(root, 'last-gift.png', 'last-gift')
    const rows = pageOneRows.slice(0, 4).map((row, index) => index === 1
      ? { ...row, name: '集点赠礼', count: 2 }
      : row)
    const { preview } = await analyzeWithPages([file], [giftOcrPage(rows, 1, 3, 3)])
    expect(preview.sources[0]).toMatchObject({ pageNumber: 3, pageTotal: 3, rowCount: 4 })
    expect(preview.canFinalize).toBe(true)
    expect(preview.issues).not.toContainEqual(expect.objectContaining({ code: 'rows-missing' }))
    const records = buildScreenshotHistoryRecords(preview, 'app', confirmation)
    expect(records).toHaveLength(3)
    expect(records.map((record) => record.itemName)).toEqual(['音希', '冷刃', '阿德勒'])
  })

  it('uses the same page fingerprint and row position for stable IDs, never a field-based merge', async () => {
    const root = await workRoot()
    const file = await sourcePng(root, 'one.png', 'stable')
    const first = await analyzeWithPages([file], [ocrPage(pageOneRows, 1, 1)])
    const second = await analyzeWithPages([file], [ocrPage(pageOneRows, 1, 1)])
    expect(first.preview.rows.map((row) => row.key)).toEqual(second.preview.rows.map((row) => row.key))
    const a = buildScreenshotHistoryRecords(first.preview, 'app', { ...confirmation, acknowledgeIncompletePages: false })
    const b = buildScreenshotHistoryRecords(second.preview, 'app', { ...confirmation, acknowledgeIncompletePages: false })
    expect(a.map((record) => record.id)).toEqual(b.map((record) => record.id))
  })

  it('ignores byte-identical duplicate pages and calls OCR once', async () => {
    const root = await workRoot()
    const one = await sourcePng(root, 'one.png', 'same')
    const before = await fs.readFile(one)
    const two = join(root, 'copy.png')
    await fs.copyFile(one, two)
    const { preview, calls } = await analyzeWithPages(
      [one, two],
      [ocrPage(pageOneRows, 1, 1)]
    )
    expect(await fs.readFile(one)).toEqual(before)
    expect(calls).toHaveLength(1)
    expect(preview.sources).toHaveLength(1)
    expect(preview.rows).toHaveLength(5)
    expect(preview.issues).toContainEqual(expect.objectContaining({
      code: 'duplicate-source',
      severity: 'warning',
      sourceIndex: 1
    }))
    expect(preview.completeness.pageSetComplete).toBe(true)
    expect(() => buildScreenshotHistoryRecords(preview, 'app', {
      category: 'fork', poolName: '弧盘研募'
    })).not.toThrow()
  })

  it('skips a re-screenshot whose confirmed page content is completely identical', async () => {
    const root = await workRoot()
    const firstFile = await sourcePng(root, 'first.png', 'first')
    const secondFile = await sourcePng(root, 'second.png', 'second')
    const first = await analyzeWithPages([firstFile], [ocrPage(pageOneRows, 1, 1)])
    const second = await analyzeWithPages([secondFile], [ocrPage(pageOneRows, 1, 1)])
    expect(first.preview.sources[0].fingerprint).not.toBe(second.preview.sources[0].fingerprint)
    const existing = buildScreenshotHistoryRecords(first.preview, 'app', {
      ...confirmation,
      acknowledgeIncompletePages: false
    })
    const incoming = buildScreenshotHistoryRecords(second.preview, 'app', {
      ...confirmation,
      acknowledgeIncompletePages: false
    })
    expect(existing.filter((record) => record.itemName === '音希')).toHaveLength(2)
    expect(incoming.map((record) => record.id)).not.toEqual(existing.map((record) => record.id))

    const filtered = filterScreenshotHistoryRecords(incoming, existing)
    expect(filtered.records).toEqual([])
    expect(filtered.skippedRows).toBe(5)
    expect(filtered.skippedPages).toBe(1)
    expect(filtered.partialOverlap).toEqual([])

    // Re-importing the original file keeps the same content and must not add
    // another page even before the store's own id-level de-duplication.
    const reimported = filterScreenshotHistoryRecords(existing, existing)
    expect(reimported.records).toEqual([])
    expect(reimported.skippedRows).toBe(5)
    expect(reimported.skippedPages).toBe(1)
  })

  it('deduplicates identical re-screenshot pages inside one selected batch', async () => {
    const root = await workRoot()
    const firstFile = await sourcePng(root, 'batch-first.png', 'batch-first')
    const secondFile = await sourcePng(root, 'batch-second.png', 'batch-second')
    // Both pages have no readable indicator, so page completeness is explicitly
    // acknowledged; the two files are still the same confirmed page content.
    const { preview } = await analyzeWithPages(
      [firstFile, secondFile],
      [ocrPage(pageOneRows, null, null), ocrPage(pageOneRows, null, null)]
    )
    expect(preview.canFinalize).toBe(true)
    expect(preview.rows).toHaveLength(10)
    const records = buildScreenshotHistoryRecords(preview, 'app', confirmation)
    expect(records).toHaveLength(10)
    const filtered = filterScreenshotHistoryRecords(records, [])
    expect(filtered.records).toHaveLength(5)
    expect(filtered.skippedRows).toBe(5)
    expect(filtered.skippedPages).toBe(1)
    expect(filtered.partialOverlap).toEqual([])
  })

  it('reports a partial overlap instead of silently merging or dropping it', async () => {
    const root = await workRoot()
    const firstFile = await sourcePng(root, 'partial-first.png', 'partial-first')
    const secondFile = await sourcePng(root, 'partial-second.png', 'partial-second')
    const first = await analyzeWithPages([firstFile], [ocrPage(pageOneRows, 1, 1)])
    const changedRows = pageOneRows.map((row, index) => index === 4
      ? { ...row, count: 9 }
      : row)
    const second = await analyzeWithPages([secondFile], [ocrPage(changedRows, 1, 1)])
    const existing = buildScreenshotHistoryRecords(first.preview, 'app', {
      ...confirmation,
      acknowledgeIncompletePages: false
    })
    const incoming = buildScreenshotHistoryRecords(second.preview, 'app', {
      ...confirmation,
      acknowledgeIncompletePages: false
    })
    const filtered = filterScreenshotHistoryRecords(incoming, existing)
    expect(filtered.records.map((record) => record.id)).toEqual(incoming.map((record) => record.id))
    expect(filtered.skippedRows).toBe(0)
    expect(filtered.partialOverlap).toEqual([{
      fingerprint: second.preview.sources[0].fingerprint,
      matched: 4,
      total: 5
    }])
  })

  it('does not treat the same rows under a different confirmed UID as duplicates', async () => {
    const root = await workRoot()
    const firstFile = await sourcePng(root, 'uid-first.png', 'uid-first')
    const secondFile = await sourcePng(root, 'uid-second.png', 'uid-second')
    const first = await analyzeWithPages([firstFile], [ocrPage(pageOneRows, 1, 1)])
    const second = await analyzeWithPages([secondFile], [ocrPage(pageOneRows, 1, 1)])
    const existing = buildScreenshotHistoryRecords(first.preview, 'app', {
      ...confirmation,
      acknowledgeIncompletePages: false
    })
    const incoming = buildScreenshotHistoryRecords(second.preview, 'app', {
      ...confirmation,
      uid: 'other-uid',
      acknowledgeIncompletePages: false
    })
    const filtered = filterScreenshotHistoryRecords(incoming, existing)
    expect(filtered.records).toHaveLength(5)
    expect(filtered.skippedRows).toBe(0)
    expect(filtered.partialOverlap).toEqual([])
  })

  it('blocks two different images that both claim the same page', async () => {
    const root = await workRoot()
    const one = await sourcePng(root, 'one.png', 'a')
    const two = await sourcePng(root, 'two.png', 'b')
    const { preview } = await analyzeWithPages(
      [one, two],
      [ocrPage(pageOneRows, 1, 3), ocrPage(pageTwoRows, 1, 3)]
    )
    expect(preview.canFinalize).toBe(false)
    expect(preview.issues).toContainEqual(expect.objectContaining({
      code: 'page-duplicate',
      severity: 'error'
    }))
    expect(() => buildScreenshotHistoryRecords(preview, 'app', confirmation)).toThrow('仍有错误')
  })

  it('does not finalize a non-final page with fewer than five recognized rows', async () => {
    const root = await workRoot()
    const file = await sourcePng(root, 'short.png', 'short')
    const { preview } = await analyzeWithPages(
      [file],
      [ocrPage(pageOneRows.slice(0, 4), 1, 2)]
    )
    expect(preview.canFinalize).toBe(false)
    expect(preview.issues).toContainEqual(expect.objectContaining({ code: 'rows-missing', severity: 'error' }))
    expect(() => buildScreenshotHistoryRecords(preview, 'app', {
      category: 'monopoly', poolName: '限定棋盘'
    })).toThrow('仍有错误')
  })

  it('allows fewer rows only when the page itself proves it is the last page', async () => {
    const root = await workRoot()
    const file = await sourcePng(root, 'last.png', 'last')
    const last = await analyzeWithPages(
      [file],
      [ocrPage(pageOneRows.slice(0, 4), 3, 3)]
    )
    expect(last.preview.sources[0]).toMatchObject({ pageNumber: 3, pageTotal: 3, rowCount: 4 })
    expect(last.preview.completeness).toMatchObject({
      pagesSeen: [3],
      pagesTotal: 3,
      missingPages: [1, 2],
      pageSetComplete: false
    })
    expect(last.preview.canFinalize).toBe(true)
    expect(last.preview.issues).not.toContainEqual(expect.objectContaining({ code: 'rows-missing' }))
    const records = buildScreenshotHistoryRecords(last.preview, 'app', confirmation)
    const originalRows = pageOneRows.slice(0, 4)
    expect(records.map((record) => record.time)).toEqual(originalRows.map((row) => row.time))
    expect(records.map((record) => record.count)).toEqual(originalRows.map((row) => row.count))
    expect(records.map((record) => record.itemName)).toEqual(originalRows.map((row) => row.name))

    const other = await analyzeWithPages(
      [file],
      [ocrPage(pageOneRows.slice(0, 4), 1, 2)]
    )
    expect(other.preview.canFinalize).toBe(false)
    expect(other.preview.issues).toContainEqual(expect.objectContaining({
      code: 'rows-missing',
      severity: 'error'
    }))
  })

  it('lets the player fill OCR gaps and confirm rarity/pool per row without reading the die', async () => {
    const root = await workRoot()
    const file = await sourcePng(root, 'gap.png', 'gap')
    const page = ocrPage(pageOneRows, 1, 1)
    for (const line of page.lines) {
      line.words = line.words.filter((word) => !word.text.startsWith('×'))
    }
    const { preview } = await analyzeWithPages([file], [page])
    expect(preview.rows.every((row) => row.count === null)).toBe(true)
    expect(() => buildScreenshotHistoryRecords(preview, 'app', {
      category: 'monopoly', poolName: '限定棋盘'
    })).toThrow('数量')
    const edits = Object.fromEntries(preview.rows.map((row, index) => [row.key, {
      count: String(index + 1),
      rankType: index === 0 ? 5 : 0
    }]))
    const records = buildScreenshotHistoryRecords(preview, 'app', {
      category: '弧盘研募',
      poolName: '弧盘研募',
      rows: edits
    })
    expect(records.map((record) => record.count)).toEqual([1, 2, 3, 4, 5])
    expect(records[0]).toMatchObject({ rankType: 5, gachaType: 'fork', bannerName: '弧盘研募' })
    expect(records[1].rankType).toBe(0)
  })

  it('requires explicit acknowledgement when the bottom page indicator is unreadable', async () => {
    const root = await workRoot()
    const file = await sourcePng(root, 'nopage.png', 'nopage')
    const { preview } = await analyzeWithPages(
      [file],
      [ocrPage(pageOneRows, null, null)]
    )
    expect(preview.canFinalize).toBe(true)
    expect(preview.requiresAcknowledgement).toBe(true)
    expect(preview.completeness.pageSetComplete).toBeNull()
    expect(() => buildScreenshotHistoryRecords(preview, 'app', {
      category: 'monopoly', poolName: '限定棋盘'
    })).toThrow('页码不完整')
    expect(() => buildScreenshotHistoryRecords(preview, 'app', {
      category: 'monopoly', poolName: '限定棋盘', acknowledgeIncompletePages: true
    })).not.toThrow()
  })

  it('cancels cleanly and removes the private temporary directory', async () => {
    const root = await workRoot()
    const file = await sourcePng(root, 'cancel.png', 'cancel')
    const temp = join(root, 'ocr-temp')
    await fs.mkdir(temp)
    const controller = new AbortController()
    const remove = vi.fn(async (path: string) => { await fs.rm(path, { recursive: true, force: true }) })
    const dependencies: ScreenshotHistoryDependencies = {
      ocrFile: async () => {
        controller.abort()
        throw new Error('aborted')
      },
      createTempDirectory: async () => temp,
      removeTempDirectory: remove
    }
    await expect(analyzeScreenshotHistory({
      game: 'nte', files: [file], signal: controller.signal
    }, dependencies)).rejects.toThrow('已取消')
    expect(remove).toHaveBeenCalledOnce()
  })
})

describe('screenshot history OCR parsing and guidance', () => {
  it('validates helper JSON and normalizes the real Windows OCR separators', () => {
    const payload = {
      ok: true,
      language: 'zh-Hans-CN',
      width: 1920,
      height: 1080,
      lines: [{
        text: '音希 ×1 2026 一 04 一 23 14 ： 38 ： 01',
        words: [
          { text: '音希', x: 260, y: 180, width: 130, height: 34 },
          { text: '×1', x: 760, y: 180, width: 70, height: 34 },
          { text: '2026 一 04 一 23 14 ： 38 ： 01', x: 1180, y: 180, width: 310, height: 34 }
        ]
      }, {
        text: '1 / 3',
        words: [
          { text: '1', x: 1200, y: 990, width: 14, height: 32 },
          { text: '/', x: 1218, y: 990, width: 18, height: 34 },
          { text: '3', x: 1242, y: 990, width: 18, height: 32 }
        ]
      }]
    }
    const encoded = Buffer.from(JSON.stringify(payload)).toString('base64')
    const page = parseWindowsOcrHelperOutput(`warning line\nKLOCR1:${encoded}\n`)
    expect(page.language).toBe('zh-Hans-CN')
    expect(page.lines[0].words[0].text).toBe('音希')

    const parsed = parseScreenshotHistoryPage({
      ocr: {
        ...page,
        lines: [
          ...page.lines,
          ...Array.from({ length: 4 }, (_, index) => {
            const y = 350 + index * 170
            return {
              text: `冷刃 ×1 2026 一 04 一 23 14 ： 38 ： 0${index + 2}`,
              words: [
                { text: '冷刃', rect: { x: 260, y, width: 130, height: 34 } },
                { text: '×1', rect: { x: 760, y, width: 70, height: 34 } },
                {
                  text: `2026 一 04 一 23 14 ： 38 ： 0${index + 2}`,
                  rect: { x: 1180, y, width: 310, height: 34 }
                }
              ]
            }
          })
        ]
      },
      profile: NTE_SCREENSHOT_HISTORY_PROFILE,
      fingerprint: 'a'.repeat(64),
      sourceIndex: 0
    })
    expect(parsed.rows.map((row) => row.time)).toEqual([
      '2026-04-23 14:38:01', '2026-04-23 14:38:02', '2026-04-23 14:38:03',
      '2026-04-23 14:38:04', '2026-04-23 14:38:05'
    ])
    expect(parsed.source.pageNumber).toBe(1)
    expect(parsed.source.pageTotal).toBe(3)
  })

  it('accepts slash and dot date separators from independently constructed OCR rows', () => {
    const rows = pageOneRows.map((row, index) => ({
      ...row,
      time: index % 2 === 0
        ? `2026/04/23 14:38:0${index + 1}`
        : `2026.04.23 14:38:0${index + 1}`
    }))
    const parsed = parseScreenshotHistoryPage({
      ocr: ocrPage(rows, 1, 1),
      profile: NTE_SCREENSHOT_HISTORY_PROFILE,
      fingerprint: 'b'.repeat(64),
      sourceIndex: 2
    })
    expect(parsed.rows.map((row) => row.time)).toEqual([
      '2026-04-23 14:38:01', '2026-04-23 14:38:02', '2026-04-23 14:38:03',
      '2026-04-23 14:38:04', '2026-04-23 14:38:05'
    ])
    expect(parsed.rows.every((row) => row.itemName.length > 0)).toBe(true)
    expect(parsed.rows.every((row) => row.count !== null)).toBe(true)
  })

  it('parses U+00B7 and full-width time lines that Windows OCR split from names', () => {
    const fingerprint = 'c'.repeat(64)
    const parsed = parseScreenshotHistoryPage({
      ocr: splitOcrPage(splitOcrRows, 1, 1),
      profile: NTE_SCREENSHOT_HISTORY_PROFILE,
      fingerprint,
      sourceIndex: 0
    })
    expect(parsed.source).toMatchObject({ pageNumber: 1, pageTotal: 1, rowCount: 5 })
    expect(parsed.rows.map((row) => row.time)).toEqual([
      '2026-04-23 14:38:01', '2026-04-23 14:38:02', '2026-04-23 14:38:03',
      '2026-04-23 14:38:04', '2026-04-23 14:38:05'
    ])
    expect(parsed.rows.map((row) => row.itemName)).toEqual(['阿德勒', '娜娜莉', '早雾', '', '薄荷'])
    expect(parsed.issues).not.toContainEqual(expect.objectContaining({ code: 'rows-missing' }))
    expect(parsed.issues).not.toContainEqual(expect.objectContaining({ code: 'page-indicator-missing' }))
  })

  it('recovers date and clock lines split on the same baseline', () => {
    const lines: ScreenshotHistoryOcrPage['lines'] = []
    pageOneRows.forEach((row, index) => {
      const y = 180 + index * 170
      lines.push({
        text: `${row.name} ×${row.count}`,
        words: [
          { text: row.name, rect: { x: 260, y, width: 130, height: 34 } },
          { text: `×${row.count}`, rect: { x: 760, y, width: 70, height: 34 } }
        ]
      })
      const [date, clock] = row.time.split(' ')
      const [year, month, day] = date.split('-')
      lines.push({
        text: `${year} · ${month} · ${day}`,
        words: [
          { text: year, rect: { x: 1130, y, width: 80, height: 34 } },
          { text: '·', rect: { x: 1215, y: y + 14, width: 10, height: 5 } },
          { text: month, rect: { x: 1230, y, width: 40, height: 34 } },
          { text: '·', rect: { x: 1275, y: y + 14, width: 10, height: 5 } },
          { text: day, rect: { x: 1290, y, width: 40, height: 34 } }
        ]
      })
      lines.push({
        text: `${clock.slice(0, 2)} ： ${clock.slice(3, 5)} ： ${clock.slice(6, 8)}`,
        words: [
          { text: clock.slice(0, 2), rect: { x: 1400, y, width: 40, height: 34 } },
          { text: '：', rect: { x: 1445, y, width: 10, height: 34 } },
          { text: clock.slice(3, 5), rect: { x: 1460, y, width: 40, height: 34 } },
          { text: '：', rect: { x: 1505, y, width: 10, height: 34 } },
          { text: clock.slice(6, 8), rect: { x: 1520, y, width: 40, height: 34 } }
        ]
      })
    })
    lines.push({
      text: '1/1',
      words: [
        { text: '1', rect: { x: 1200, y: 990, width: 14, height: 32 } },
        { text: '/', rect: { x: 1218, y: 990, width: 18, height: 34 } },
        { text: '1', rect: { x: 1242, y: 990, width: 18, height: 32 } }
      ]
    })
    const parsed = parseScreenshotHistoryPage({
      ocr: { language: 'zh-Hans-CN', width: 1920, height: 1080, lines },
      profile: NTE_SCREENSHOT_HISTORY_PROFILE,
      fingerprint: 'e'.repeat(64),
      sourceIndex: 0
    })
    expect(parsed.source).toMatchObject({ pageNumber: 1, pageTotal: 1, rowCount: 5 })
    expect(parsed.rows.map((row) => row.time)).toEqual(pageOneRows.map((row) => row.time))
    expect(parsed.rows.map((row) => row.itemName)).toEqual(pageOneRows.map((row) => row.name))
    expect(parsed.rows.map((row) => row.count)).toEqual(pageOneRows.map((row) => row.count))
  })

  it('keeps a name and quantity that Windows OCR missed unknown instead of guessing', () => {
    const fingerprint = 'd'.repeat(64)
    const parsed = parseScreenshotHistoryPage({
      ocr: splitOcrPage(splitOcrRows, 1, 1),
      profile: NTE_SCREENSHOT_HISTORY_PROFILE,
      fingerprint,
      sourceIndex: 0
    })
    expect(parsed.rows[3]).toMatchObject({ itemName: '', count: null })
    expect(parsed.rows.every((row) => row.count === null)).toBe(true)
    expect(parsed.issues).toContainEqual(expect.objectContaining({
      code: 'row-name-missing',
      severity: 'warning',
      rowKey: `${fingerprint}:3`
    }))
    expect(parsed.issues.filter((issue) => issue.code === 'row-count-missing')).toHaveLength(5)
  })

  it('does not treat the die or set-point gift labels as item rows', () => {
    const fingerprint = 'f'.repeat(64)
    const rows: SplitOcrRow[] = [
      { name: '阿德勒', time: '2026 · 04 · 23 14 ： 38 ： 01' },
      { name: '骰子', time: '2026 · 04 · 23 14 ： 38 ： 02' },
      { name: '早雾', time: '2026 · 04 · 23 14 ： 38 ： 03' },
      { name: '集点赠礼', time: '2026 · 04 · 23 14 ： 38 ： 04' },
      { name: '薄荷', time: '2026 · 04 · 23 14 ： 38 ： 05' }
    ]
    const parsed = parseScreenshotHistoryPage({
      ocr: splitOcrPage(rows, 1, 1),
      profile: NTE_SCREENSHOT_HISTORY_PROFILE,
      fingerprint,
      sourceIndex: 0
    })
    expect(parsed.rows.map((row) => row.itemName)).toEqual(['阿德勒', '', '早雾', '', '薄荷'])
    expect(parsed.rows.map((row) => row.kind)).toEqual(['pull', 'pull', 'pull', 'gift', 'pull'])
    expect(parsed.issues.filter((issue) => issue.code === 'row-name-missing').map((issue) => issue.rowKey))
      .toEqual([`${fingerprint}:1`])
    expect(parsed.rows.every((row) => row.rankType === 0)).toBe(true)
  })

  it('guides the player to install a Chinese OCR language instead of installing it automatically', () => {
    const unavailable = Buffer.from(JSON.stringify({
      ok: false,
      code: 'ocr-language-unavailable',
      message: 'No Simplified Chinese OCR language',
      languages: ['en-US']
    })).toString('base64')
    expect(() => parseWindowsOcrHelperOutput(`KLOCR1:${unavailable}`))
      .toThrow(WINDOWS_OCR_LANGUAGE_GUIDANCE)
    try {
      parseWindowsOcrHelperOutput(`KLOCR1:${unavailable}`)
    } catch (error) {
      expect(error).toBeInstanceOf(ScreenshotHistoryOcrError)
      expect((error as ScreenshotHistoryOcrError).code).toBe('ocr-language-unavailable')
      expect((error as ScreenshotHistoryOcrError).message).toContain('不会自动')
    }
    const support = Buffer.from(JSON.stringify({
      ok: true, language: 'zh-Hans-CN', languages: ['en-US', 'zh-Hans-CN']
    })).toString('base64')
    expect(parseWindowsOcrSupportOutput(`KLOCR1:${support}`)).toMatchObject({
      available: true,
      language: 'zh-Hans-CN',
      installedLanguages: ['en-US', 'zh-Hans-CN']
    })
    expect(() => parseWindowsOcrHelperOutput('KLOCR1:not-base64!!!'))
      .toThrow('无法读取')
  })
})

describe.skipIf(process.platform !== 'win32')('Windows.Media.Ocr platform verification', () => {
  it('recognizes an independently drawn offline history page when zh-Hans OCR is installed', async (context) => {
    const support = await getWindowsScreenshotOcrSupport()
    if (!support.available) {
      context.skip()
      return
    }
    const root = await workRoot()
    const image = join(root, 'synthetic-history.png')
    const script = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$bitmap = [System.Drawing.Bitmap]::new(1920, 1080)
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
try {
  $graphics.Clear([System.Drawing.Color]::FromArgb(28, 30, 36))
  $font = [System.Drawing.Font]::new('Microsoft YaHei UI', 46, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
  try {
    $rows = @(
      @('阿德勒', '2026-04-23 14:38:01'),
      @('娜娜莉', '2026-04-23 14:38:02'),
      @('早雾', '2026-04-23 14:38:03'),
      @('九原', '2026-04-23 14:38:04'),
      @('薄荷', '2026-04-23 14:38:05')
    )
    for ($index = 0; $index -lt 5; $index++) {
      $y = 180 + $index * 170
      $graphics.DrawString($rows[$index][0], $font, [System.Drawing.Brushes]::White, 260, $y)
      $graphics.DrawString('x1', $font, [System.Drawing.Brushes]::White, 760, $y)
      $graphics.DrawString($rows[$index][1], $font, [System.Drawing.Brushes]::White, 1120, $y)
    }
    $graphics.DrawString('1/1', $font, [System.Drawing.Brushes]::White, 1180, 960)
    $bitmap.Save(${psDataLiteral(image)}, [System.Drawing.Imaging.ImageFormat]::Png)
  } finally {
    $font.Dispose()
  }
} finally {
  $graphics.Dispose()
  $bitmap.Dispose()
}
`
    await runPowerShell(script)
    const preview = await analyzeScreenshotHistory({ game: 'nte', files: [image] })
    expect(preview.sources).toHaveLength(1)
    expect(preview.rows).toHaveLength(5)
    expect(preview.rows.map((row) => row.time)).toEqual([
      '2026-04-23 14:38:01', '2026-04-23 14:38:02', '2026-04-23 14:38:03',
      '2026-04-23 14:38:04', '2026-04-23 14:38:05'
    ])
    expect(preview.sources[0]).toMatchObject({ pageNumber: 1, pageTotal: 1, width: 1920, height: 1080 })
    expect(preview.rows.some((row) => row.itemName.length > 0)).toBe(true)
  }, 60_000)
})
