import { describe, expect, it } from 'vitest'
import type { GachaRecord } from '../src/shared/types'
import { decodeGachaArchive, exportGachaArchive } from '../src/main/gacha/gachaFormats'
import { GachaIndex } from '../src/main/gacha/gachaIndex'
import { inspectNteArchive } from '../src/main/gacha/newGameFormats'
import { asGachaGame } from '../src/main/gacha/newGames'
import {
  NTE_GIFT_ROLL_LABEL_ID,
  countNteRolls,
  isNteGiftRecord,
  summarizeNteHistory
} from '../src/main/gacha/nteHistory'

const NTE = asGachaGame('nte')

function document(list: unknown[]): Record<string, unknown> {
  return {
    info: {
      schema: 'nte-gacha-export',
      schema_version: '2.1',
      locale: 'zh-Hans'
    },
    nte: { list }
  }
}

function decode(value: unknown): GachaRecord[] {
  return decodeGachaArchive(JSON.stringify(value), 'nte-app', NTE)
}

const actualFixedRow = {
  record_id: 'a'.repeat(64),
  source_order: 0,
  record_type: 'monopoly',
  time: '2026-04-30 17:02:15',
  pool_id: 'CardPool_Character',
  lottery_id: 'Lottery_Nanali',
  item_id: 'Fashion_vehicle_1010_V008',
  rarity: 5,
  count: 1,
  roll_points: 2
}

const giftRow = {
  record_id: 'b'.repeat(64),
  source_order: 1,
  record_type: 'monopoly',
  time: '2026-04-30 17:02:16',
  pool_id: 'CardPool_Character',
  lottery_id: 'Lottery_Nanali',
  item_id: 'Gift_Item',
  rarity: 5,
  count: 1,
  roll_label_id: NTE_GIFT_ROLL_LABEL_ID
}

describe('NTE 2.1 JSON counting and evidence', () => {
  it('imports only real rolls from the fixed snake_case shape and keeps ordinary labels', () => {
    const ordinaryReadmeAlias = {
      record_id: 'c'.repeat(64),
      source_order: 2,
      record_type: 'monopoly',
      time: '2026-04-30 17:02:17',
      pool_id: 'CardPool_Character',
      lottery_id: 'Lottery_Nanali',
      item_id: 'Item_ordinary',
      rarity: 5,
      count: 1,
      roll_label: '2',
      roll_points: 2
    }
    const secondaryLabel = {
      record_id: 'd'.repeat(64),
      source_order: 3,
      record_type: 'monopoly',
      time: '2026-04-30 17:02:18',
      pool_id: 'CardPool_Character',
      lottery_id: 'Lottery_Nanali',
      item_id: 'Item_secondary',
      rarity: 5,
      count: 1,
      roll_label_id: 'BPUI_LotteryResult_chenmiandi',
      roll_points: 4294967295
    }
    const forkRow = {
      record_id: 'e'.repeat(64),
      source_order: 4,
      record_type: 'fork',
      time: '2026-04-30 17:02:19',
      pool_id: 'ForkLottery_X',
      item_id: 'fork_item',
      count: 1
    }
    const wrongCase = {
      record_id: 'f'.repeat(64),
      source_order: 5,
      record_type: 'monopoly',
      time: '2026-04-30 17:02:20',
      pool_id: 'CardPool_Character',
      lottery_id: 'Lottery_Nanali',
      item_id: 'Item_wrong_case',
      rarity: 3,
      count: 1,
      RollLabelId: NTE_GIFT_ROLL_LABEL_ID,
      roll_points: 2
    }
    const input = document([
      actualFixedRow,
      giftRow,
      ordinaryReadmeAlias,
      secondaryLabel,
      forkRow,
      wrongCase
    ])
    const inspection = inspectNteArchive(input, 'nte-app')
    expect(inspection.gifts).toHaveLength(1)
    expect(inspection.gifts[0]).toMatchObject({
      recordId: `nte::${giftRow.record_id}`,
      sourceOrder: '1',
      sourceField: 'roll_label_id',
      label: NTE_GIFT_ROLL_LABEL_ID
    })
    expect(inspection.records).toHaveLength(5)

    const records = decode(input)
    expect(records.map((record) => record.id)).toEqual(inspection.records.map((record) => record.id))
    expect(records.map((record) => record.itemId)).toEqual([
      actualFixedRow.item_id,
      ordinaryReadmeAlias.item_id,
      secondaryLabel.item_id,
      forkRow.item_id,
      wrongCase.item_id
    ])
    // The fixed writer has no pool_name/item_name; the old sample aliases are
    // optional and must not be required or invented.
    expect(records[0]).toMatchObject({
      bannerName: 'Lottery_Nanali',
      itemName: '',
      rankType: 5,
      seq: '0'
    })
    expect(records[0].sourceExtra).toMatchObject({
      source: 'nte-gacha-export',
      record_id: actualFixedRow.record_id,
      source_order: 0,
      record_type: 'monopoly',
      pool_id: 'CardPool_Character',
      lottery_id: 'Lottery_Nanali',
      roll_points: 2,
      order_source: 'export_source_order'
    })
    expect(records[0].sourceExtra).not.toHaveProperty('roll_label')
    expect(records[0].sourceExtra).not.toHaveProperty('roll_label_id')
    expect(records[1].sourceExtra).toMatchObject({ roll_label: '2', roll_points: 2 })
    expect(records[2].sourceExtra).toMatchObject({
      roll_label_id: 'BPUI_LotteryResult_chenmiandi',
      roll_points: 4294967295
    })
    // Wrong field casing is not the documented field: it must not turn an
    // ordinary row into a gift.
    expect(records[4].sourceExtra).not.toHaveProperty('RollLabelId')
    expect(records[4].sourceExtra).toMatchObject({ roll_points: 2 })

    const summary = summarizeNteHistory(records)
    expect(summary).toMatchObject({
      totalRecords: 5,
      rolls: 4,
      giftRows: 0,
      forkItemRows: 1,
      forkItemQuantity: 1,
      forkDraws: null,
      fiveStarRows: 3,
      sCharacterCount: null,
      officialPityComputable: false
    })
    expect(summary.pools.find((pool) => pool.recordType === 'fork')).toMatchObject({
      poolId: 'ForkLottery_X',
      forkItemRows: 1,
      forkItemQuantity: 1,
      rolls: 0
    })
    expect(summary.fiveStarItems.map((item) => item.kind).sort())
      .toEqual(['unknown', 'unknown', 'vehicle-paint'])
    expect(summary.warnings.join('\n')).toContain('不能把任意 5★ 当作 S 级角色')

    // A second import of the same file keeps every ID stable.
    expect(decode(input).map((record) => record.id)).toEqual(records.map((record) => record.id))
    expect(countNteRolls(records)).toBe(4)
    expect(isNteGiftRecord(records[0])).toBe(false)
  })

  it('treats only the documented zero roll_points sentinel as a legacy gift', () => {
    const sentinelGift = {
      record_id: '1'.repeat(64),
      source_order: 0,
      record_type: 'monopoly',
      time: '2026-04-30 18:00:00',
      pool_id: 'CardPool_Character',
      lottery_id: 'Lottery_Nanali',
      item_id: 'Gift_sentinel',
      count: 1,
      roll_points: 0
    }
    const ordinaryPoints = {
      record_id: '2'.repeat(64),
      source_order: 1,
      record_type: 'monopoly',
      time: '2026-04-30 18:00:01',
      pool_id: 'CardPool_Character',
      lottery_id: 'Lottery_Nanali',
      item_id: 'Item_ordinary',
      count: 1,
      roll_points: 1
    }
    const ordinaryLabelZero = {
      record_id: '3'.repeat(64),
      source_order: 2,
      record_type: 'monopoly',
      time: '2026-04-30 18:00:02',
      pool_id: 'CardPool_Character',
      lottery_id: 'Lottery_Nanali',
      item_id: 'Item_label_zero',
      count: 1,
      roll_label: '0',
      roll_points: 1
    }
    const specialSentinel = {
      record_id: '4'.repeat(64),
      source_order: 3,
      record_type: 'monopoly',
      time: '2026-04-30 18:00:03',
      pool_id: 'CardPool_Character',
      lottery_id: 'Lottery_Nanali',
      item_id: 'Item_special',
      count: 1,
      roll_points: 4294967295
    }
    // A supplied ordinary label wins over the zero sentinel: do not delete the
    // row merely because a legacy point field is zero.
    const ordinaryLabelWins = {
      record_id: '5'.repeat(64),
      source_order: 4,
      record_type: 'monopoly',
      time: '2026-04-30 18:00:04',
      pool_id: 'CardPool_Character',
      lottery_id: 'Lottery_Nanali',
      item_id: 'Item_label_wins',
      count: 1,
      roll_label: '2',
      roll_points: 0
    }
    const input = document([
      sentinelGift,
      ordinaryPoints,
      ordinaryLabelZero,
      specialSentinel,
      ordinaryLabelWins
    ])
    const inspection = inspectNteArchive(input, 'nte-app')
    expect(inspection.gifts).toHaveLength(1)
    expect(inspection.gifts[0]).toMatchObject({
      itemId: 'Gift_sentinel',
      sourceField: 'roll_points',
      label: NTE_GIFT_ROLL_LABEL_ID
    })
    expect(decode(input).map((record) => record.itemId)).toEqual([
      'Item_ordinary',
      'Item_label_zero',
      'Item_special',
      'Item_label_wins'
    ])
  })

  it('keeps an old native backup gift row and excludes it from real rolls', () => {
    const native = {
      format: 'kevinlauncher-gacha',
      version: 1,
      records: [
        {
          id: `nte::${'a'.repeat(64)}`,
          appId: 'old-app',
          game: 'nte',
          uid: '',
          gachaType: 'monopoly',
          poolId: 'Lottery_Nanali',
          bannerName: '王牌一代目',
          itemId: 'Gift_old',
          itemName: '赠礼',
          rankType: 5,
          time: '2026-04-30 17:02:15',
          seq: '0',
          sourceExtra: { roll_label: NTE_GIFT_ROLL_LABEL_ID }
        },
        {
          id: `nte::${'b'.repeat(64)}`,
          appId: 'old-app',
          game: 'nte',
          uid: '',
          gachaType: 'monopoly',
          poolId: 'Lottery_Nanali',
          bannerName: '王牌一代目',
          itemId: 'Character_known',
          itemName: '角色',
          rankType: 5,
          time: '2026-04-30 17:02:16',
          seq: '1',
          sourceExtra: { roll_points: 2 }
        }
      ]
    }
    const records = decode(native)
    expect(records).toHaveLength(2)
    const summary = summarizeNteHistory(records)
    expect(summary).toMatchObject({
      totalRecords: 2,
      rolls: 1,
      giftRows: 1,
      fiveStarRows: 1,
      sCharacterCount: null
    })
    expect(summary.giftEvidence[0]).toMatchObject({
      recordId: `nte::${'a'.repeat(64)}`,
      sourceField: 'roll_label'
    })
    // The shared index must expose the same real counts and keep the old gift
    // row in its record list so a native backup/export cannot lose history.
    const index = new GachaIndex(records)
    const stats = index.stats(NTE)
    expect(stats.total).toBe(1)
    expect(stats.nte).toMatchObject({
      rolls: 1,
      forkItemRows: 0,
      forkItemQuantity: 0,
      giftRows: 1,
      unclassifiedRows: 0
    })
    expect(stats.rankCounts['5']).toBe(1)
    expect(stats.pools).toHaveLength(1)
    expect(stats.pools[0].count).toBe(1)
    expect(index.records).toHaveLength(2)

    // A backup containing only a gift row stays readable and exportable but
    // contributes no effective pool, roll or rarity count.
    const giftOnly = records.filter((record) => isNteGiftRecord(record))
    const giftOnlyIndex = new GachaIndex(giftOnly)
    const giftOnlyStats = giftOnlyIndex.stats(NTE)
    expect(giftOnlyStats.total).toBe(0)
    expect(giftOnlyStats.pools).toEqual([])
    expect(giftOnlyStats.nte).toMatchObject({
      rolls: 0,
      giftRows: 1
    })
    expect(giftOnlyIndex.records).toHaveLength(1)

    // The native backup remains lossless: the old gift row is still exported.
    const exported = JSON.parse(exportGachaArchive(records, 'test-version').text)
    expect(exported.records).toHaveLength(2)
    expect(exported.records[0].sourceExtra.roll_label).toBe(NTE_GIFT_ROLL_LABEL_ID)
  })

  it('never turns fork item rows into 研募 draws or rarity 5 into characters', () => {
    const records: GachaRecord[] = [
      {
        id: 'nte::real', appId: 'app', game: 'nte', uid: '', gachaType: 'monopoly',
        poolId: 'Lottery_Nanali', bannerName: '棋盘', itemId: 'Fashion_vehicle_1010_V008',
        itemName: '改装件', rankType: 5, time: '2026-05-01 10:00:00', count: 1,
        sourceExtra: { roll_points: 2 }
      },
      {
        id: 'nte::outfit', appId: 'app', game: 'nte', uid: '', gachaType: 'monopoly',
        poolId: 'Lottery_Nanali', bannerName: '棋盘', itemId: 'Fashion_outfit_1',
        itemName: '时装', rankType: 5, time: '2026-05-01 10:00:01', count: 1,
        sourceExtra: { roll_points: 3 }
      },
      {
        id: 'nte::unknown', appId: 'app', game: 'nte', uid: '', gachaType: 'monopoly',
        poolId: 'Lottery_Nanali', bannerName: '棋盘', itemId: 'Unknown_item',
        itemName: '名称不明', rankType: 5, time: '2026-05-01 10:00:02', count: 1,
        sourceExtra: { roll_points: 4 }
      }
    ]
    for (let index = 0; index < 10; index++) {
      records.push({
        id: `nte::fork-${index}`,
        appId: 'app',
        game: 'nte',
        uid: '',
        gachaType: 'fork',
        poolId: 'ForkLottery_X',
        bannerName: '弧盘研募',
        itemId: index === 0 ? 'fork_wushoutieyu' : `fork_item_${index}`,
        itemName: `弧盘 ${index}`,
        rankType: index === 0 ? 5 : 3,
        time: `2026-05-01 10:01:${String(index).padStart(2, '0')}`,
        count: 2
      })
    }
    const summary = summarizeNteHistory(records)
    expect(summary).toMatchObject({
      totalRecords: 13,
      rolls: 3,
      giftRows: 0,
      forkItemRows: 10,
      forkItemQuantity: 20,
      forkDraws: null,
      fiveStarRows: 4,
      sCharacterCount: null,
      officialPityComputable: false
    })
    expect(summary.fiveStarItems.map((item) => item.kind).sort())
      .toEqual(['arc', 'outfit', 'unknown', 'vehicle-paint'])
    expect(summary.fiveStarItems.find((item) => item.kind === 'arc')).toMatchObject({
      itemId: 'fork_wushoutieyu',
      character: false
    })
    expect(summary.fiveStarItems.find((item) => item.kind === 'unknown')?.character).toBeNull()
    expect(summary.fiveStarItems.find((item) => item.kind === 'vehicle-paint')?.character).toBe(false)
    expect(summary.warnings.join('\n')).toContain('单件不能算一次研募')
    expect(summary.warnings.join('\n')).toContain('不承诺官方保底')
  })
})
