import { describe, expect, it } from 'vitest'
import type { GachaRecord } from '../src/shared/types'
import { GachaIndex } from '../src/main/gacha/gachaIndex'

const SPECIAL = 'E_CharacterGachaPoolType_Special'
const RERUN = 'E_CharacterGachaPoolType_Rerun'
const JOINT = 'E_CharacterGachaPoolType_Joint'
const STANDARD = 'E_CharacterGachaPoolType_Standard'
const BEGINNER = 'E_CharacterGachaPoolType_Beginner'
const BASE_MS = Date.UTC(2026, 0, 1)

interface RecordOptions {
  free?: boolean
  coverage?: [number, number]
  source?: string
  server?: string
  category?: 'character' | 'weapon'
  legacy?: boolean
}

function record(
  seq: number,
  rank: number,
  poolType: string,
  poolId: string,
  options: RecordOptions = {}
): GachaRecord {
  const category = options.category ?? (poolType === 'weapon' ? 'weapon' : 'character')
  const coverage = options.coverage ?? [1, seq]
  return {
    id: `endfield:100:${category}:${poolId}:${seq}`,
    appId: 'ef',
    game: 'endfield',
    uid: '100',
    gachaType: category,
    poolId,
    bannerName: poolId,
    itemId: `item-${seq}`,
    itemName: `item-${seq}`,
    rankType: rank,
    time: '2026-01-01 00:00:00',
    timestampMs: BASE_MS + seq * 1000,
    seq: String(seq),
    sourceExtra: {
      source: options.source ?? 'endfield_official_page',
      server_id: options.server ?? '1',
      pool_type: poolType,
      is_free: options.free ?? false,
      free_status_known: true,
      ...(options.legacy
        ? {}
        : {
            coverage_start_seq: String(coverage[0]),
            coverage_end_seq: String(coverage[1])
          })
    }
  }
}

function paidRange(start: number, end: number, poolType: string, poolId: string): GachaRecord[] {
  return Array.from({ length: end - start + 1 }, (_, index) =>
    record(start + index, 4, poolType, poolId, { coverage: [1, end] })
  )
}

function stats(records: GachaRecord[], game: 'endfield' = 'endfield') {
  return new GachaIndex(records).stats(game)
}

describe('Endfield verified gacha statistics', () => {
  it('shares the 10/80 Special counter, counts 5★ from 6★ and ignores the free ten-pull', () => {
    const records: GachaRecord[] = [
      record(1, 6, SPECIAL, 'special_a', { coverage: [1, 22] }),
      ...Array.from({ length: 10 }, (_, index) =>
        record(2 + index, 4, SPECIAL, 'special_a', { coverage: [1, 22] })
      ),
      record(12, 5, SPECIAL, 'special_b', { coverage: [1, 22] }),
      ...Array.from({ length: 5 }, (_, index) =>
        record(13 + index, 4, SPECIAL, 'special_b', { coverage: [1, 22] })
      ),
      record(18, 6, SPECIAL, 'special_b', { free: true, coverage: [1, 22] }),
      ...Array.from({ length: 4 }, (_, index) =>
        record(19 + index, 4, SPECIAL, 'special_b', { coverage: [1, 22] })
      )
    ]
    const index = new GachaIndex(records)
    const result = index.stats('endfield')
    const cards = result.pools.filter((pool) => pool.poolType === 'character')

    expect(result.topRank).toBe(6)
    expect(result.secondRank).toBe(5)
    expect(cards).toHaveLength(2)
    for (const card of cards) {
      expect(card).toMatchObject({
        topPity: 20,
        secondPity: 9,
        topPityKnown: true,
        secondPityKnown: true,
        topPityBasis: 'official',
        secondPityBasis: 'official',
        topPityMax: 80,
        secondPityMax: 10,
        pityShared: true
      })
    }

    const specialB = cards.find((card) => card.bannerName === 'special_b')!
    const page = index.page(specialB.group, false, 0, 100)
    const fiveStar = page.records.find((row) => row.seq === '12')!
    expect(fiveStar).toMatchObject({ pityAtPull: 11, pityBasis: 'official' })

    const sixStarPage = index.page(specialB.group, false, 0, 100, 6)
    expect(sixStarPage.matched).toBe(1)
    expect(sixStarPage.records[0]).toMatchObject({ seq: '18', rankType: 6 })
    expect(sixStarPage.records[0].pityAtPull).toBeUndefined()
  })

  it('resets the 5★-or-better window on a paid 6★', () => {
    const records: GachaRecord[] = [
      record(1, 5, SPECIAL, 'special_a', { coverage: [1, 8] }),
      ...Array.from({ length: 4 }, (_, index) =>
        record(2 + index, 4, SPECIAL, 'special_a', { coverage: [1, 8] })
      ),
      record(6, 6, SPECIAL, 'special_a', { coverage: [1, 8] }),
      record(7, 4, SPECIAL, 'special_a', { coverage: [1, 8] }),
      record(8, 4, SPECIAL, 'special_a', { coverage: [1, 8] })
    ]
    expect(stats(records).pools[0]).toMatchObject({
      topPity: 2,
      secondPity: 2,
      topPityKnown: true,
      secondPityKnown: true
    })
  })

  it('shares Special and Rerun, keeps Standard/Beginner/Joint independent and gives Beginner a 40 limit', () => {
    const records: GachaRecord[] = [
      record(1, 6, SPECIAL, 'special_a', { coverage: [1, 11] }),
      record(2, 4, SPECIAL, 'special_b', { coverage: [1, 11] }),
      record(3, 4, SPECIAL, 'special_b', { coverage: [1, 11] }),
      record(4, 6, RERUN, 'rerun_a', { coverage: [1, 11] }),
      record(5, 4, RERUN, 'rerun_b', { coverage: [1, 11] }),
      record(6, 6, STANDARD, 'standard_a', { coverage: [1, 11] }),
      record(7, 4, STANDARD, 'standard_b', { coverage: [1, 11] }),
      record(8, 6, BEGINNER, 'beginner_a', { coverage: [1, 11] }),
      record(9, 4, BEGINNER, 'beginner_a', { coverage: [1, 11] }),
      record(10, 6, JOINT, 'joint_a', { coverage: [1, 11] }),
      record(11, 4, JOINT, 'joint_a', { coverage: [1, 11] })
    ]
    const result = stats(records)
    const byBanner = new Map(result.pools.map((pool) => [pool.bannerName, pool]))

    expect(byBanner.get('special_b')).toMatchObject({
      topPity: 2,
      topPityKnown: true,
      pityShared: true
    })
    expect(byBanner.get('rerun_b')).toMatchObject({
      topPity: 1,
      topPityKnown: true,
      pityShared: true
    })
    expect(byBanner.get('standard_b')).toMatchObject({
      topPity: 1,
      topPityKnown: false,
      topPityBasis: 'observed',
      pityShared: false
    })
    expect(byBanner.get('beginner_a')).toMatchObject({
      topPity: 1,
      topPityMax: 40,
      topPityKnown: true,
      pityShared: false
    })
    expect(byBanner.get('joint_a')).toMatchObject({
      topPity: 1,
      topPityMax: 80,
      topPityKnown: true,
      pityShared: false
    })
  })

  it('labels an earliest-visible observation instead of treating it as zero', () => {
    const records = paidRange(1, 5, SPECIAL, 'special_a').map((row) => ({
      ...row,
      sourceExtra: {
        ...row.sourceExtra,
        coverage_start_seq: '1',
        coverage_end_seq: '5'
      }
    }))
    const card = stats(records).pools[0]
    expect(card).toMatchObject({
      topPity: 5,
      secondPity: 5,
      topPityKnown: false,
      secondPityKnown: false,
      topPityBasis: 'observed',
      secondPityBasis: 'observed'
    })
    expect(new GachaIndex(records).page(card.group, false, 0, 20).records
      .every((row) => row.pityAtPull === undefined)).toBe(true)
  })

  it('requires one continuous source component from the last drop to the newest row', () => {
    const records: GachaRecord[] = [
      record(1, 6, SPECIAL, 'special_a', { coverage: [1, 5] }),
      record(2, 4, SPECIAL, 'special_a', { coverage: [1, 5] }),
      record(3, 4, SPECIAL, 'special_a', { coverage: [1, 5] }),
      record(4, 4, SPECIAL, 'special_a', { coverage: [1, 5] }),
      record(5, 4, SPECIAL, 'special_a', { coverage: [1, 5] }),
      record(10, 4, SPECIAL, 'special_a', { coverage: [10, 14] }),
      record(11, 4, SPECIAL, 'special_a', { coverage: [10, 14] }),
      record(12, 4, SPECIAL, 'special_a', { coverage: [10, 14] }),
      record(13, 4, SPECIAL, 'special_a', { coverage: [10, 14] }),
      record(14, 4, SPECIAL, 'special_a', { coverage: [10, 14] })
    ]
    const card = stats(records).pools[0]
    expect(card).toMatchObject({
      topPity: 9,
      topPityKnown: false,
      topPityBasis: 'observed'
    })

    const withNewDrop = records.map((row) => row.seq === '14'
      ? { ...row, rankType: 6, sourceExtra: { ...row.sourceExtra, coverage_end_seq: '14' } }
      : row)
    expect(stats(withNewDrop).pools[0]).toMatchObject({
      topPity: 0,
      topPityKnown: true,
      topPityBasis: 'official'
    })
  })

  it('keeps legacy official rows as observations instead of inventing a range', () => {
    const records: GachaRecord[] = [
      record(1, 6, SPECIAL, 'special_a', { legacy: true }),
      record(2, 4, SPECIAL, 'special_a', { legacy: true }),
      record(3, 4, SPECIAL, 'special_a', { legacy: true }),
      record(4, 4, SPECIAL, 'special_a', { legacy: true })
    ]
    const result = stats(records)
    expect(result.pools[0]).toMatchObject({
      topPity: 3,
      secondPity: 3,
      topPityKnown: false,
      secondPityKnown: false,
      topPityBasis: 'observed',
      secondPityBasis: 'observed'
    })
    expect(new GachaIndex(records).page(result.pools[0].group, false, 0, 20).records
      .every((row) => row.pityAtPull === undefined)).toBe(true)
  })

  it('does not bridge legacy rows from two separate 90-day syncs across a seq gap', () => {
    const records: GachaRecord[] = [
      record(1, 6, SPECIAL, 'special_a', { legacy: true }),
      record(2, 4, SPECIAL, 'special_a', { legacy: true }),
      record(3, 4, SPECIAL, 'special_a', { legacy: true }),
      record(100, 4, SPECIAL, 'special_a', { legacy: true }),
      record(101, 4, SPECIAL, 'special_a', { legacy: true }),
      record(102, 4, SPECIAL, 'special_a', { legacy: true })
    ]
    expect(stats(records).pools[0]).toMatchObject({
      topPity: 5,
      secondPity: 5,
      topPityKnown: false,
      secondPityKnown: false,
      topPityBasis: 'observed',
      secondPityBasis: 'observed'
    })
  })

  it('proves a zero counter from a determinate paid drop in the newest row', () => {
    const top = [
      record(1, 4, SPECIAL, 'special_a', { legacy: true }),
      record(2, 5, SPECIAL, 'special_a', { legacy: true }),
      record(3, 6, SPECIAL, 'special_a', { legacy: true })
    ]
    expect(stats(top).pools[0]).toMatchObject({
      topPity: 0,
      secondPity: 0,
      topPityKnown: true,
      secondPityKnown: true,
      topPityBasis: 'official',
      secondPityBasis: 'official'
    })

    const second = [
      record(1, 6, SPECIAL, 'special_a', { legacy: true }),
      record(2, 4, SPECIAL, 'special_a', { legacy: true }),
      record(3, 5, SPECIAL, 'special_a', { legacy: true })
    ]
    expect(stats(second).pools[0]).toMatchObject({
      topPity: 2,
      secondPity: 0,
      topPityKnown: false,
      secondPityKnown: true,
      topPityBasis: 'observed',
      secondPityBasis: 'official'
    })
  })

  it('trusts an explicit coverage range across seq numbers without a stored row', () => {
    const records: GachaRecord[] = [
      record(1, 6, SPECIAL, 'special_a', { coverage: [1, 12] }),
      record(2, 4, SPECIAL, 'special_a', { coverage: [1, 12] }),
      record(3, 4, SPECIAL, 'special_a', { coverage: [1, 12] }),
      record(10, 4, SPECIAL, 'special_a', { coverage: [1, 12] }),
      record(11, 4, SPECIAL, 'special_a', { coverage: [1, 12] }),
      record(12, 4, SPECIAL, 'special_a', { coverage: [1, 12] })
    ]
    expect(stats(records).pools[0]).toMatchObject({
      topPity: 5,
      topPityKnown: true,
      topPityBasis: 'official'
    })
  })

  it('does not present imported or unknown pool types as an official current pity', () => {
    const imported = [
      record(1, 6, SPECIAL, 'special_a', { source: 'endgacha_kwer_top' }),
      record(2, 4, SPECIAL, 'special_a', { source: 'endgacha_kwer_top' })
    ]
    expect(stats(imported).pools[0]).toMatchObject({
      topPityKnown: false,
      topPityBasis: 'observed',
      topPity: 1
    })

    const unknownType = [
      record(1, 6, 'E_CharacterGachaPoolType_Unverified', 'unknown_a'),
      record(2, 4, 'E_CharacterGachaPoolType_Unverified', 'unknown_a')
    ]
    const unknown = stats(unknownType)
    expect(unknown.pools[0]).toMatchObject({
      topPityKnown: false,
      topPityBasis: 'unknown',
      topPity: 0
    })
    expect(unknown.pools[0].pityRule).toBeUndefined()
    expect(new GachaIndex(unknownType).page(unknown.pools[0].group, false, 0, 20).matched).toBe(2)
  })

  it('counts weapon claims by complete batches of ten and never by item', () => {
    const rows: GachaRecord[] = []
    for (let seq = 1; seq <= 40; seq++) {
      const rank = seq === 3 || seq === 30 ? 6 : 4
      rows.push(record(seq, rank, 'special', 'weapon_a', {
        category: 'weapon',
        coverage: [1, 40]
      }))
    }
    const index = new GachaIndex(rows)
    const weapon = index.stats('endfield').pools[0]
    expect(weapon).toMatchObject({
      unit: 'claim',
      itemCount: 40,
      claimCount: 4,
      topPity: 1,
      topPityMax: 4,
      topPityKnown: true,
      secondRank: null,
      secondPity: null
    })
    expect(weapon.pityRule).toContain('每批 10 件')
    expect(weapon.pityRule).toContain('第 8 次 UP 保底不推断')

    const page = index.page(weapon.group, false, 0, 100)
    const newestSix = page.records.find((row) => row.seq === '30')!
    expect(newestSix).toMatchObject({ pityAtPull: 2, pityBasis: 'official' })
    expect(index.page(weapon.group, false, 0, 100, 6).matched).toBe(2)
  })

  it('accepts an incomplete oldest weapon batch only when newer complete claims exist', () => {
    const partialOldest = Array.from({ length: 35 }, (_, index) =>
      record(index + 1, index === 0 ? 6 : 4, 'special', 'weapon_a', {
        category: 'weapon',
        coverage: [1, 35]
      })
    )
    const oldest = stats(partialOldest).pools[0]
    expect(oldest).toMatchObject({
      claimCount: 3,
      topPity: 3,
      topPityKnown: true
    })

    const incompleteNewest = Array.from({ length: 5 }, (_, index) =>
      record(index + 1, index === 2 ? 6 : 4, 'special', 'weapon_a', {
        category: 'weapon',
        coverage: [1, 5]
      })
    )
    expect(stats(incompleteNewest).pools[0]).toMatchObject({
      claimCount: 0,
      topPity: 0,
      topPityKnown: false,
      topPityBasis: 'unknown'
    })
  })
})
