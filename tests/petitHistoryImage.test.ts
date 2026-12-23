import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyPetitHistoryOcrAssignments,
  findPetitHistoryTimeCandidate,
  normalizePetitHistoryOcrFieldValue,
  type PetitHistoryOcrAssignment,
  type PetitHistoryOcrFillRow
} from '../src/shared/gameHistoryImport'
import { normalizePetitManualSubmission } from '../src/shared/petitManual'
import {
  analyzePetitHistoryImage,
  inspectPetitImageHeader
} from '../src/main/gacha/petitHistoryImage'
import { buildPetitManualRecords } from '../src/main/gacha/petitManual'
import { GachaStore } from '../src/main/gacha/gachaStore'
import {
  getWindowsScreenshotOcrSupport,
  type ScreenshotHistoryOcrPage
} from '../src/main/gacha/screenshotHistoryOcr'
import { psDataLiteral, runPowerShell } from '../src/main/services/powershell'

const state = vi.hoisted(() => ({ root: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => state.root, getVersion: () => 'test-version', isPackaged: false }
}))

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

beforeEach(async () => {
  state.root = await fs.mkdtemp(join(tmpdir(), 'kl-petit-ocr-'))
  roots.push(state.root)
})

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })))
})

async function workRoot(): Promise<string> {
  const root = await fs.mkdtemp(join(tmpdir(), 'kl-petit-ocr-work-'))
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

/** A valid, nearly empty grayscale PNG. It intentionally contains no game UI. */
function fixturePng(width: number, height: number): Buffer {
  const scanlines = Buffer.alloc((width + 1) * height)
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 0
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(scanlines)),
    pngChunk('IEND', Buffer.alloc(0))
  ])
}

function jpegHeader(width: number, height: number): Buffer {
  const app = Buffer.from([
    0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
    0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00
  ])
  const sof = Buffer.from([
    0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01
  ])
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app, sof, Buffer.from([0xff, 0xd9])])
}

function ocrPage(
  texts: readonly string[],
  width = 1080,
  height = 1920
): ScreenshotHistoryOcrPage {
  return {
    language: 'zh-Hans-CN',
    width,
    height,
    lines: texts.map((text, index) => ({
      text,
      words: [{ text, rect: { x: 100, y: 100 + index * 60, width: 400, height: 40 } }]
    }))
  }
}

interface DraftRow extends PetitHistoryOcrFillRow {
  key: string
}

function draftRow(key: string, patch: Partial<PetitHistoryOcrFillRow> = {}): DraftRow {
  return {
    key,
    itemName: '',
    poolName: '',
    time: '',
    rarity: '',
    count: '1',
    ...patch
  }
}

function assignment(
  rowIndex: number,
  field: PetitHistoryOcrAssignment['field'],
  text: string,
  line = 1
): PetitHistoryOcrAssignment {
  return { line, rowIndex, field, text }
}

describe('Petit Planet local image text helper', () => {
  it('finds only a complete, unique, calendar-valid local time and never invents seconds', () => {
    expect(findPetitHistoryTimeCandidate('星海小灯 2026-12-04 12:00:00'))
      .toBe('2026-12-04 12:00:00')
    expect(findPetitHistoryTimeCandidate('2026/1/2 03:04:05')).toBe('2026-01-02 03:04:05')
    expect(findPetitHistoryTimeCandidate('2026年12月4日 12:00:00')).toBe('2026-12-04 12:00:00')
    expect(findPetitHistoryTimeCandidate('２０２６/１２/０４ １２：００：００'))
      .toBe('2026-12-04 12:00:00')
    expect(findPetitHistoryTimeCandidate('2026-12-04 12:00')).toBeNull()
    expect(findPetitHistoryTimeCandidate('2026-02-31 12:00:00')).toBeNull()
    expect(findPetitHistoryTimeCandidate('2026-12-04 12:00:00 与 2026-12-04 12:00:01')).toBeNull()
    expect(findPetitHistoryTimeCandidate('兑换代币 ×300')).toBeNull()
  })

  it('applies only explicitly mapped values to existing rows, atomically and without mutation', () => {
    const rows = [
      draftRow('row-a'),
      draftRow('row-b', { itemName: '已有物品', count: '1' })
    ]
    const result = applyPetitHistoryOcrAssignments(rows, [
      assignment(0, 'itemName', '星海小灯', 1),
      assignment(0, 'poolName', '星海唤舟', 2),
      assignment(0, 'time', '获得于 2026-12-04 12:00:00', 3),
      assignment(1, 'count', '2', 4),
      assignment(1, 'rarity', '5★', 5)
    ])
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.applied).toBe(5)
    expect(result.rows).toEqual([
      draftRow('row-a', {
        itemName: '星海小灯',
        poolName: '星海唤舟',
        time: '2026-12-04 12:00:00'
      }),
      draftRow('row-b', { itemName: '已有物品', count: '2', rarity: '5' })
    ])
    expect(rows[0]).toEqual(draftRow('row-a'))
    expect(rows[1]).toEqual(draftRow('row-b', { itemName: '已有物品', count: '1' }))
  })

  it('rejects ambiguous values and duplicate targets instead of partially filling the draft', () => {
    const rows = [draftRow('row-a'), draftRow('row-b')]
    const duplicate = applyPetitHistoryOcrAssignments(rows, [
      assignment(0, 'itemName', '物品 A', 1),
      assignment(0, 'itemName', '物品 B', 2)
    ])
    expect(duplicate).toEqual({ ok: false, error: expect.stringContaining('重复') })

    for (const bad of [
      assignment(0, 'time', '2026-12-04 12:00'),
      assignment(0, 'time', '2026-02-31 12:00:00'),
      assignment(0, 'rarity', '100'),
      assignment(0, 'count', '兑换代币 300'),
      assignment(0, 'count', '0'),
      assignment(0, 'itemName', '有\n换行'),
      assignment(0, 'itemName', '   '),
      assignment(2, 'itemName', '越界行')
    ]) {
      const result = applyPetitHistoryOcrAssignments(rows, [bad])
      expect(result.ok).toBe(false)
    }
    expect(applyPetitHistoryOcrAssignments(rows, [])).toEqual({
      ok: false,
      error: '请先选择要填入的字段。'
    })
    expect(rows).toEqual([draftRow('row-a'), draftRow('row-b')])
  })

  it('canonicalises an explicitly chosen field but never derives item or pull values from text', () => {
    expect(normalizePetitHistoryOcrFieldValue('time', '时间：2026/12/04 12:00:00'))
      .toEqual({ ok: true, value: '2026-12-04 12:00:00' })
    expect(normalizePetitHistoryOcrFieldValue('rarity', '5★'))
      .toEqual({ ok: true, value: '5' })
    expect(normalizePetitHistoryOcrFieldValue('count', '300'))
      .toEqual({ ok: true, value: '300' })
    expect(normalizePetitHistoryOcrFieldValue('count', '兑换代币 300').ok).toBe(false)
  })

  it('accepts bounded PNG/JPEG headers without imposing the NTE landscape ratio', () => {
    const broken = fixturePng(1080, 1920)
    broken[1] |= 0x80
    expect(() => inspectPetitImageHeader(broken)).toThrow('图片格式')
    expect(inspectPetitImageHeader(fixturePng(1080, 1920)))
      .toEqual({ mediaType: 'png', width: 1080, height: 1920 })
    expect(inspectPetitImageHeader(jpegHeader(1920, 1080)))
      .toEqual({ mediaType: 'jpeg', width: 1920, height: 1080 })
    expect(() => inspectPetitImageHeader(Buffer.from('not an image'))).toThrow('图片格式')
    expect(() => inspectPetitImageHeader(fixturePng(32, 32))).toThrow('过小')
  })

  it('copies to a private temp path, returns text lines only, and cleans up without writing the original', async () => {
    const root = await workRoot()
    const source = join(root, '我的 历史页.png')
    const original = fixturePng(1080, 1920)
    await fs.writeFile(source, original)
    const tempRoot = join(root, 'private-temp')
    await fs.mkdir(tempRoot)
    const controller = new AbortController()
    let seenPath = ''
    let removed = ''

    const result = await analyzePetitHistoryImage({ file: source, signal: controller.signal }, {
      createTempDirectory: async () => tempRoot,
      removeTempDirectory: async (path) => {
        removed = path
        await fs.rm(path, { recursive: true, force: true })
      },
      ocrFile: async (path, signal) => {
        seenPath = path
        expect(signal).toBe(controller.signal)
        expect(signal?.aborted).toBe(false)
        expect(path.startsWith(tempRoot)).toBe(true)
        expect(path).not.toBe(source)
        return ocrPage([
          '星海唤舟',
          '  ',
          '星海小灯  2026-12-04 12:00:00',
          '兑换代币 ×300'
        ])
      }
    })

    expect(seenPath).toMatch(/[\\/]page\.png$/)
    expect(result).toEqual({
      language: 'zh-Hans-CN',
      lines: [
        { line: 1, text: '星海唤舟' },
        { line: 2, text: '星海小灯 2026-12-04 12:00:00' },
        { line: 3, text: '兑换代币 ×300' }
      ]
    })
    expect(result).not.toHaveProperty('file')
    expect(result).not.toHaveProperty('path')
    expect(JSON.stringify(result)).not.toContain(root)
    expect(await fs.readFile(source)).toEqual(original)
    expect(removed).toBe(tempRoot)
    await expect(fs.access(tempRoot)).rejects.toThrow()
  })

  it('rejects OCR size mismatch or an empty result and still removes the temp copy', async () => {
    const root = await workRoot()
    const source = join(root, 'history.png')
    await fs.writeFile(source, fixturePng(1080, 1920))
    let tempRoot = join(root, 'temp-one')
    await fs.mkdir(tempRoot)

    await expect(analyzePetitHistoryImage({ file: source }, {
      createTempDirectory: async () => tempRoot,
      removeTempDirectory: async (path) => fs.rm(path, { recursive: true, force: true }),
      ocrFile: async () => ocrPage(['2026-12-04 12:00:00'], 1920, 1080)
    })).rejects.toThrow('尺寸')
    await expect(fs.access(tempRoot)).rejects.toThrow()

    tempRoot = join(root, 'temp-two')
    await fs.mkdir(tempRoot)
    await expect(analyzePetitHistoryImage({ file: source }, {
      createTempDirectory: async () => tempRoot,
      removeTempDirectory: async (path) => fs.rm(path, { recursive: true, force: true }),
      ocrFile: async () => ocrPage(['   ', ''], 1080, 1920)
    })).rejects.toThrow('没有识别到可读文字')
    await expect(fs.access(tempRoot)).rejects.toThrow()
  })

  it('rejects a bad image before OCR and never writes the selected source', async () => {
    const root = await workRoot()
    const source = join(root, 'not-an-image.png')
    await fs.writeFile(source, 'plain text, not an image')
    const ocrFile = vi.fn(async () => ocrPage(['unused'], 1080, 1920))
    let failure = ''
    try {
      await analyzePetitHistoryImage({ file: source }, { ocrFile })
    } catch (error) {
      failure = String(error)
    }
    expect(failure).toContain('图片格式')
    expect(failure).not.toContain(root)
    expect(failure).not.toContain('not-an-image.png')
    expect(ocrFile).not.toHaveBeenCalled()
    expect(await fs.readFile(source, 'utf8')).toBe('plain text, not an image')
  })

  it('cancels a running OCR and preserves a usable draft by changing nothing itself', async () => {
    const root = await workRoot()
    const source = join(root, 'cancel.png')
    await fs.writeFile(source, fixturePng(1080, 1920))
    const tempRoot = join(root, 'temp-cancel')
    await fs.mkdir(tempRoot)
    const controller = new AbortController()
    // The OCR seam aborts after the copy has been made, so cleanup is exercised.
    const pending = analyzePetitHistoryImage({ file: source, signal: controller.signal }, {
      createTempDirectory: async () => tempRoot,
      removeTempDirectory: async (path) => fs.rm(path, { recursive: true, force: true }),
      ocrFile: async () => {
        controller.abort()
        throw new Error('aborted by test')
      }
    })
    await expect(pending).rejects.toThrow('已取消')
    await expect(fs.access(tempRoot)).rejects.toThrow()
  })

  it('fills a confirmed multi-row draft end-to-end from OCR text through the existing manual store', async () => {
    const root = await workRoot()
    const source = join(root, 'synthetic-petit.png')
    await fs.writeFile(source, fixturePng(1080, 1920))
    const result = await analyzePetitHistoryImage({ file: source }, {
      createTempDirectory: async () => fs.mkdtemp(join(root, 'temp-e2e-')),
      removeTempDirectory: async (path) => fs.rm(path, { recursive: true, force: true }),
      ocrFile: async () => ocrPage([
        '星海唤舟',
        '星海小灯 2026-12-04 12:00:00',
        '星海徽记 2026-12-04 12:00:01',
        '兑换代币 ×300',
        '服饰 2026-12-04 12:00:02'
      ])
    })
    expect(result.lines).toHaveLength(5)

    // The player reviews the text and explicitly maps only the values they
    // verified. The "兑换代币" line is deliberately not mapped to any field.
    const drafts = [draftRow('a'), draftRow('b'), draftRow('c')]
    const rows = [
      { rowIndex: 0, itemName: '星海小灯', poolName: '星海唤舟', time: '2026-12-04 12:00:00' },
      { rowIndex: 1, itemName: '星海徽记', poolName: '星海唤舟', time: '2026-12-04 12:00:01' },
      { rowIndex: 2, itemName: '服饰', poolName: '星海唤舟', time: '2026-12-04 12:00:02' }
    ]
    const itemLines = [2, 3, 5]
    const assignments: PetitHistoryOcrAssignment[] = rows.flatMap((row) => [
      assignment(row.rowIndex, 'itemName', row.itemName, itemLines[row.rowIndex]),
      assignment(row.rowIndex, 'poolName', row.poolName, 1),
      assignment(row.rowIndex, 'time', row.time, itemLines[row.rowIndex])
    ])
    const filled = applyPetitHistoryOcrAssignments(drafts, assignments)
    expect(filled.ok).toBe(true)
    if (!filled.ok) return

    const normalized = normalizePetitManualSubmission({
      uid: '100',
      rows: filled.rows.map(({ itemName, poolName, time, rarity, count }) => ({
        itemName,
        poolName,
        time,
        rarity,
        count
      }))
    })
    expect(normalized.ok).toBe(true)
    if (!normalized.ok) return

    const store = new GachaStore()
    try {
      const records = buildPetitManualRecords('pp-app', normalized.value)
      expect(records).toHaveLength(3)
      expect(records.map((record) => record.itemName)).toEqual(['星海小灯', '星海徽记', '服饰'])
      expect(records.some((record) => record.itemName.includes('代币'))).toBe(false)
      expect(await store.add('pp-app', records)).toBe(3)
      expect(await store.count('pp-app', 'petitplanet')).toBe(3)
      expect(await store.add('pp-app', records)).toBe(0)
      await store.reload()
      expect(await store.count('pp-app', 'petitplanet')).toBe(3)
    } finally {
      await store.dispose()
    }
  })
})

describe.skipIf(process.platform !== 'win32')('Windows.Media.Ocr Petit Planet synthetic verification', () => {
  it('reads a synthetic Chinese image that is not a game screenshot', async (context) => {
    const support = await getWindowsScreenshotOcrSupport()
    if (!support.available) {
      context.skip()
      return
    }
    const root = await workRoot()
    const image = join(root, 'synthetic-petit-ocr.png')
    const script = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$bitmap = [System.Drawing.Bitmap]::new(1920, 1080)
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
try {
  $graphics.Clear([System.Drawing.Color]::FromArgb(24, 28, 34))
  $title = [System.Drawing.Font]::new('Microsoft YaHei UI', 76, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
  $body = [System.Drawing.Font]::new('Microsoft YaHei UI', 62, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
  try {
    $graphics.DrawString('星海唤舟', $title, [System.Drawing.Brushes]::White, 180, 160)
    $graphics.DrawString('星海小灯', $body, [System.Drawing.Brushes]::White, 180, 420)
    $graphics.DrawString('2026-12-04 12:00:00', $body, [System.Drawing.Brushes]::White, 700, 420)
    $graphics.DrawString('兑换代币 300', $body, [System.Drawing.Brushes]::White, 180, 650)
    $bitmap.Save(${psDataLiteral(image)}, [System.Drawing.Imaging.ImageFormat]::Png)
  } finally {
    $title.Dispose()
    $body.Dispose()
  }
} finally {
  $graphics.Dispose()
  $bitmap.Dispose()
}
`
    await runPowerShell(script)
    const result = await analyzePetitHistoryImage({ file: image })
    expect(result.language).toMatch(/^zh/i)
    expect(result.lines.length).toBeGreaterThan(0)
    expect(result.lines.map((line) => line.text).join(' ')).toContain('2026')
  }, 120_000)
})
