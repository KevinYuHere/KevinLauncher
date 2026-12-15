import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PetitManualRowInput } from '../src/shared/petitManual'
import { normalizePetitManualSubmission } from '../src/shared/petitManual'
import { buildPetitManualRecords } from '../src/main/gacha/petitManual'
import { GachaIndex } from '../src/main/gacha/gachaIndex'
import { GachaStore } from '../src/main/gacha/gachaStore'

const state = vi.hoisted(() => ({ root: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => state.root, getVersion: () => 'test-version', isPackaged: false }
}))

beforeEach(async () => {
  state.root = await fs.mkdtemp(join(tmpdir(), 'kl-petit-manual-'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(state.root, { recursive: true, force: true })
})

function row(overrides: Partial<PetitManualRowInput> = {}): PetitManualRowInput {
  return {
    itemName: '星海物品',
    poolName: '星海唤舟',
    time: '2026-12-04 12:00:00',
    ...overrides
  }
}

function submission(rows: PetitManualRowInput[], uid = '') {
  return { uid, rows }
}

describe('星布谷地手动录入格式', () => {
  it('keeps missing optional UID, category, rarity and count genuinely unrecorded', () => {
    const records = buildPetitManualRecords('pp-app', submission([row()]))
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      appId: 'pp-app',
      game: 'petitplanet',
      uid: '',
      bannerName: '星海唤舟',
      poolId: '星海唤舟',
      itemName: '星海物品',
      itemId: '',
      gachaType: 'manual',
      rankType: 0,
      time: '2026-12-04 12:00:00'
    })
    expect(records[0].count).toBeUndefined()
    expect(records[0].timestampMs).toBeUndefined()
    expect(records[0].sourceExtra).toBeUndefined()
    expect(new GachaIndex(records).stats('petitplanet')).toMatchObject({
      total: 1,
      topRank: 0,
      secondRank: null
    })
  })

  it('accepts a T separator but stores the canonical local wall clock without a timezone', () => {
    const records = buildPetitManualRecords('pp-app', submission([
      row({ time: '2026-12-04T12:00:00' })
    ]))
    expect(records[0].time).toBe('2026-12-04 12:00:00')
    expect(records[0].timestampMs).toBeUndefined()
    expect(records[0].timezone).toBeUndefined()
  })

  it('keeps a supplied row UID, category, rarity and count', () => {
    const records = buildPetitManualRecords('pp-app', submission([
      row({ uid: '200', category: '服饰', rarity: 4, count: 3 }),
      row({ itemName: '另一件物品' })
    ], '100'))
    expect(records[0]).toMatchObject({
      uid: '200',
      gachaType: '服饰',
      rankType: 4,
      count: 3
    })
    // A row without its own UID falls back to the batch UID.
    expect(records[1]).toMatchObject({ uid: '100', gachaType: 'manual' })
  })

  it('folds a count of one into the existing no-count manual shape', () => {
    const withOne = buildPetitManualRecords('pp-app', submission([row({ count: 1 })]))
    const withoutCount = buildPetitManualRecords('pp-app', submission([row()]))
    expect(withOne[0].count).toBeUndefined()
    expect(withOne.map(({ id }) => id)).toEqual(withoutCount.map(({ id }) => id))
  })

  it('keeps different same-second pulls distinct and makes retries idempotent', async () => {
    const rows = [
      row({ itemName: '物品 A' }),
      row({ itemName: '物品 B' }),
      row({ itemName: '物品 C', time: '2026-12-04 12:00:01' })
    ]
    const first = buildPetitManualRecords('pp-app', submission(rows))
    const again = buildPetitManualRecords('pp-app', submission(rows))
    expect(first).toHaveLength(3)
    expect(new Set(first.map(({ id }) => id)).size).toBe(3)
    expect(again.map(({ id }) => id)).toEqual(first.map(({ id }) => id))

    const store = new GachaStore()
    expect(await store.add('pp-app', first)).toBe(3)
    expect(await store.add('pp-app', again)).toBe(0)
    expect(await store.count('pp-app', 'petitplanet')).toBe(3)
    await store.reload()
    expect(await store.count('pp-app', 'petitplanet')).toBe(3)
    expect((await store.list('pp-app')).map(({ itemName }) => itemName).sort())
      .toEqual(['物品 A', '物品 B', '物品 C'])
  })

  it('keeps identical same-second rows distinct within one confirmation and on retry', async () => {
    const rows = [row(), row()]
    const first = buildPetitManualRecords('pp-app', submission(rows))
    const again = buildPetitManualRecords('pp-app', submission(rows))
    expect(first).toHaveLength(2)
    expect(new Set(first.map(({ id }) => id)).size).toBe(2)
    expect(again.map(({ id }) => id)).toEqual(first.map(({ id }) => id))

    const store = new GachaStore()
    expect(await store.add('pp-app', first)).toBe(2)
    expect(await store.add('pp-app', again)).toBe(0)

    // Re-confirming the full three-row set only adds the newly visible row.
    const extended = buildPetitManualRecords('pp-app', submission([row(), row(), row()]))
    expect(await store.add('pp-app', extended)).toBe(1)
    expect(await store.count('pp-app', 'petitplanet')).toBe(3)
  })

  it.each([
    ['no rows', []],
    ['blank item', [row({ itemName: '   ' })]],
    ['blank pool', [row({ poolName: '' })]],
    ['impossible calendar date', [row({ time: '2026-02-31 12:00:00' })]],
    ['missing seconds', [row({ time: '2026-12-04 12:00' })]],
    ['rarity above the allowed manual range', [row({ rarity: 100 })]],
    ['fractional rarity', [row({ rarity: 1.5 })]],
    ['count zero', [row({ count: 0 })]],
    ['count above the allowed manual range', [row({ count: 10_000 })]],
    ['fractional count', [row({ count: '1.5' })]],
    ['UID too long', [row({ uid: '1'.repeat(129) })]],
    ['category too long', [row({ category: '类'.repeat(65) })]],
    ['control character in the item name', [row({ itemName: 'bad\u0001name' })]],
    ['newline in the pool name', [row({ poolName: 'bad\nname' })]],
    ['non-object row', ['not a row'] as unknown as PetitManualRowInput[]]
  ])('rejects malformed input before it reaches the store (%s)', (_label, rows) => {
    const result = normalizePetitManualSubmission(submission(rows))
    expect(result.ok).toBe(false)
    expect(() => buildPetitManualRecords('pp-app', submission(rows))).toThrow()
  })

  it('caps a single confirmation at the documented row limit', () => {
    const rows = Array.from({ length: 5001 }, () => row())
    const result = normalizePetitManualSubmission(submission(rows))
    expect(result).toEqual({ ok: false, error: expect.stringContaining('5000') })
  })
})
