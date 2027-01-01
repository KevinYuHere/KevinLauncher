import { describe, expect, it } from 'vitest'
import {
  buildScreenshotHistoryRecords,
  filterScreenshotHistoryRecords
} from '../src/main/gacha/screenshotHistory'
import type {
  ScreenshotHistoryConfirmation,
  ScreenshotHistoryPreview,
  ScreenshotHistoryPreviewRow
} from '../src/main/gacha/screenshotHistoryTypes'

const FINGERPRINT = 'a'.repeat(64)
const OTHER_FINGERPRINT = 'b'.repeat(64)

function row(
  fingerprint: string,
  position: number,
  kind: 'pull' | 'gift',
  itemName: string,
  time: string
): ScreenshotHistoryPreviewRow {
  return {
    key: `${fingerprint}:${position}`,
    fingerprint,
    sourceIndex: 0,
    pageNumber: 1,
    pageTotal: 1,
    position,
    kind,
    itemName: kind === 'gift' ? '' : itemName,
    count: kind === 'gift' ? null : 1,
    time,
    rankType: 0,
    uid: '',
    category: null,
    poolName: null,
    review: {
      itemName: false,
      count: false,
      rank: true,
      uid: true,
      category: true,
      pool: true
    }
  }
}

function preview(fingerprint: string, rows: ScreenshotHistoryPreviewRow[]): ScreenshotHistoryPreview {
  return {
    format: 'kevinlauncher-screenshot-history-preview',
    version: 1,
    batchId: `batch-${fingerprint.slice(0, 8)}`,
    game: 'nte',
    profileId: 'nte-history-v1',
    sources: [{
      sourceIndex: 0,
      fingerprint,
      mediaType: 'png',
      width: 1920,
      height: 1080,
      bytes: 1024,
      pageNumber: 1,
      pageTotal: 1,
      rowCount: rows.length,
      ocrLanguage: 'zh-Hans-CN'
    }],
    rows,
    issues: [],
    completeness: {
      rowsPerPage: 5,
      pagesSeen: [1],
      pagesTotal: 1,
      missingPages: [],
      duplicatePages: [],
      pageSetComplete: true,
      pityComputable: false,
      pityNote: '截图不含官方保底契约或跨页来源顺序；即使页码齐全也不计算保底。'
    },
    canFinalize: true,
    requiresAcknowledgement: false,
    notes: []
  }
}

const confirmation: ScreenshotHistoryConfirmation = {
  category: 'monopoly',
  poolName: '限定棋盘',
  uid: '100200300',
  rankType: 0,
  acknowledgeIncompletePages: true
}

function rowsFor(fingerprint: string): ScreenshotHistoryPreviewRow[] {
  return [
    row(fingerprint, 0, 'pull', '音希', '2026-04-23 14:38:01'),
    row(fingerprint, 1, 'pull', '音希', '2026-04-23 14:38:01'),
    row(fingerprint, 2, 'gift', '', '2026-04-23 14:38:02'),
    row(fingerprint, 3, 'pull', '阿德勒', '2026-04-23 14:38:03'),
    row(fingerprint, 4, 'pull', '薄荷', '2026-04-23 14:38:04')
  ]
}

describe('NTE screenshot evidence and counting', () => {
  it('writes only pull rows and keeps page/row source evidence without inventing a server roll id', () => {
    const source = preview(FINGERPRINT, rowsFor(FINGERPRINT))
    const records = buildScreenshotHistoryRecords(source, 'app', confirmation)
    expect(records).toHaveLength(4)
    expect(records.map((record) => record.itemName)).toEqual(['音希', '音希', '阿德勒', '薄荷'])
    expect(records[0].sourceExtra).toMatchObject({
      source: 'nte-screenshot-history',
      screenshot_fingerprint: FINGERPRINT,
      screenshot_source_index: 1,
      screenshot_page: 1,
      screenshot_page_total: 1,
      screenshot_row: 1,
      screenshot_row_kind: 'pull',
      screenshot_ocr_language: 'zh-Hans-CN'
    })
    expect(records[1].sourceExtra).toMatchObject({ screenshot_row: 2 })
    // The labelled gift occupies page row 3 but is not written as a pull.
    expect(records[2].sourceExtra).toMatchObject({ screenshot_row: 4 })
    expect(records[3].sourceExtra).toMatchObject({ screenshot_row: 5 })
    for (const record of records) {
      expect(record.seq).toBeUndefined()
      expect(record.timestampMs).toBeUndefined()
      expect(record.gachaId).toBeUndefined()
      expect(record.pityAtPull).toBeUndefined()
      // A screenshot cannot prove a server roll label or point value.
      expect(record.sourceExtra).not.toHaveProperty('roll_label')
      expect(record.sourceExtra).not.toHaveProperty('roll_label_id')
      expect(record.sourceExtra).not.toHaveProperty('roll_points')
      expect(record.sourceExtra).not.toHaveProperty('source_order')
    }
    // Two identical same-second pulls are still two distinct rows.
    expect(records[0].time).toBe(records[1].time)
    expect(records[0].id).not.toBe(records[1].id)
    expect(new Set(records.map((record) => record.id)).size).toBe(4)
  })

  it('keeps stable IDs for the same page and deduplicates an evidence-bearing re-import', () => {
    const first = preview(FINGERPRINT, rowsFor(FINGERPRINT))
    const second = preview(FINGERPRINT, rowsFor(FINGERPRINT))
    const a = buildScreenshotHistoryRecords(first, 'app', confirmation)
    const b = buildScreenshotHistoryRecords(second, 'app', confirmation)
    expect(a.map((record) => record.id)).toEqual(b.map((record) => record.id))

    const filtered = filterScreenshotHistoryRecords(b, a)
    expect(filtered.records).toEqual([])
    expect(filtered.skippedRows).toBe(4)
    expect(filtered.skippedPages).toBe(1)
    expect(filtered.partialOverlap).toEqual([])
  })

  it('keeps different screenshot fingerprints distinct while preserving their own evidence', () => {
    const source = preview(FINGERPRINT, rowsFor(FINGERPRINT))
    const records = buildScreenshotHistoryRecords(source, 'app', confirmation)
    const again = buildScreenshotHistoryRecords(
      preview(OTHER_FINGERPRINT, rowsFor(OTHER_FINGERPRINT)),
      'app',
      confirmation
    )
    // Same visible rows and source evidence shape, but different screenshots
    // keep independent IDs; the caller's page-level filter decides overlap.
    expect(records.map((record) => record.sourceExtra?.screenshot_fingerprint))
      .toEqual(Array(4).fill(FINGERPRINT))
    expect(again.map((record) => record.sourceExtra?.screenshot_fingerprint))
      .toEqual(Array(4).fill(OTHER_FINGERPRINT))
    expect(records.map((record) => record.id))
      .not.toEqual(again.map((record) => record.id))
  })
})
