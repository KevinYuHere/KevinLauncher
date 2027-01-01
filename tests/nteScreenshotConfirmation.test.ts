import { describe, expect, it } from 'vitest'
import type {
  GameHistoryScreenshotAnalysis,
  GameHistoryScreenshotRow
} from '../src/shared/gameHistoryImport'
import { buildConfirmation, createDraft } from '../src/renderer/src/components/NewGameHistoryActions'

const FINGERPRINT = 'a'.repeat(64)

function row(position: number, kind: 'pull' | 'gift'): GameHistoryScreenshotRow {
  return {
    key: `${FINGERPRINT}:${position}`,
    fingerprint: FINGERPRINT,
    sourceIndex: 0,
    pageNumber: 1,
    pageTotal: 1,
    position,
    kind,
    itemName: kind === 'gift' ? '' : `物品${position + 1}`,
    count: kind === 'gift' ? null : 1,
    time: `2026-04-23 14:38:0${position + 1}`,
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

function analysis(rows: GameHistoryScreenshotRow[]): GameHistoryScreenshotAnalysis {
  return {
    preview: {
      format: 'kevinlauncher-screenshot-history-preview',
      version: 1,
      batchId: 'batch',
      game: 'nte',
      profileId: 'nte-history-v1',
      sources: [{
        sourceIndex: 0,
        fingerprint: FINGERPRINT,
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
        pityNote: ''
      },
      canFinalize: true,
      requiresAcknowledgement: false,
      notes: []
    },
    categories: [
      { id: 'monopoly', label: '棋盘研募' },
      { id: 'fork', label: '弧盘研募' }
    ]
  }
}

function filledDraft(data: GameHistoryScreenshotAnalysis): ReturnType<typeof createDraft> {
  const draft = createDraft(data)
  draft.batch.uid = '100'
  draft.batch.category = 'monopoly'
  draft.batch.poolName = '限定棋盘'
  return draft
}

describe('NTE screenshot confirmation', () => {
  it('preserves explicit ranks, including unconfirmed, when a batch rank changes', () => {
    const data = analysis([row(0, 'pull'), row(1, 'pull'), row(2, 'pull')])
    const draft = filledDraft(data)
    Object.assign(draft.rows[0], { rankTouched: true, rankType: '3' })
    Object.assign(draft.rows[1], { rankTouched: true, rankType: '0' })
    for (const rank of [4, 5, 0]) {
      draft.batch.rankType = String(rank)
      const result = buildConfirmation(data, draft)
      expect(result.error).toBeUndefined()
      const written = Object.values(result.confirmation!.rows!)
      expect(written.map(record => record.rankType)).toEqual([3, 0, rank])
    }
  })

  it('does not require or submit a labelled gift row as a pull', () => {
    const data = analysis([
      row(0, 'pull'),
      row(1, 'gift'),
      row(2, 'pull'),
      row(3, 'pull'),
      row(4, 'pull')
    ])
    const result = buildConfirmation(data, filledDraft(data))
    expect(result.error).toBeUndefined()
    expect(Object.keys(result.confirmation?.rows ?? {})).toHaveLength(4)
    expect(result.confirmation?.rows).not.toHaveProperty(`${FINGERPRINT}:1`)
    expect(result.confirmation?.rows?.[`${FINGERPRINT}:0`]).toMatchObject({
      itemName: '物品1',
      time: '2026-04-23 14:38:01'
    })
  })

  it('refuses a confirmation with no pull rows at all', () => {
    const data = analysis([row(0, 'gift'), row(1, 'gift')])
    const result = buildConfirmation(data, filledDraft(data))
    expect(result.error).toContain('没有可写入的抽卡记录')
    expect(result.confirmation).toBeUndefined()
  })
})
