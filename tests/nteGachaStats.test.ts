import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { GachaRecord } from '../src/shared/types'
import { decodeGachaArchive, exportGachaArchive } from '../src/main/gacha/gachaFormats'
import { GachaIndex } from '../src/main/gacha/gachaIndex'
import { asGachaGame } from '../src/main/gacha/newGames'
import { NTE_GIFT_ROLL_LABEL_ID } from '../src/main/gacha/nteHistory'
import NteHistoryNotes from '../src/renderer/src/components/NteHistoryNotes'

const NTE = asGachaGame('nte')

function document(list: unknown[]): Record<string, unknown> {
  return {
    info: { schema: 'nte-gacha-export', schema_version: '2.1', locale: 'zh-Hans' },
    nte: { list }
  }
}

function panelText(stats: ReturnType<GachaIndex['stats']>): string {
  return renderToStaticMarkup(createElement(NteHistoryNotes, { stats }))
    .replace(/<!-- -->/g, '')
    .replace(/\s+/g, ' ')
}

describe('异环统计投影与公开抽卡页', () => {
  it('projects imported board rolls and fork item quantities without calling them pulls', () => {
    const input = document([
      {
        record_id: 'a'.repeat(64),
        source_order: 0,
        record_type: 'monopoly',
        time: '2026-04-30 17:02:15',
        pool_id: 'CardPool_Character',
        lottery_id: 'Lottery_Nanali',
        pool_name: '王牌一代目',
        item_id: 'Fashion_vehicle_1010_V008',
        item_name: '改装件·萌虎来袭-涂装',
        rarity: 5,
        count: 1,
        roll_points: 2
      },
      {
        record_id: 'b'.repeat(64),
        source_order: 1,
        record_type: 'monopoly',
        time: '2026-04-30 17:02:16',
        pool_id: 'CardPool_Character',
        lottery_id: 'Lottery_Nanali',
        pool_name: '王牌一代目',
        item_id: 'Item_ordinary',
        item_name: '普通物品',
        rarity: 3,
        count: 1,
        roll_points: 3
      },
      {
        record_id: 'c'.repeat(64),
        source_order: 2,
        record_type: 'fork',
        time: '2026-04-30 17:02:17',
        pool_id: 'ForkLottery_X',
        pool_name: '弧盘研募',
        item_id: 'fork_one',
        item_name: '弧盘一',
        rarity: 3,
        count: 2
      },
      {
        record_id: 'd'.repeat(64),
        source_order: 3,
        record_type: 'fork',
        time: '2026-04-30 17:02:18',
        pool_id: 'ForkLottery_X',
        pool_name: '弧盘研募',
        item_id: 'fork_two',
        item_name: '弧盘二',
        rarity: 4,
        count: 3
      }
    ])
    const records = decodeGachaArchive(JSON.stringify(input), 'nte-app', NTE)
    const index = new GachaIndex(records)
    const stats = index.stats(NTE)

    expect(stats.total).toBe(4)
    expect(stats.nte).toEqual({
      rolls: 2,
      forkItemRows: 2,
      forkItemQuantity: 5,
      giftRows: 0,
      unclassifiedRows: 0
    })
    expect(stats.rankCounts['5']).toBe(1)
    expect(stats.pools).toHaveLength(2)
    expect(stats.pools.every((pool) =>
      !pool.pityKnown && !pool.topPityKnown && pool.topPityBasis === 'unknown' && pool.topPity === 0
    )).toBe(true)

    const board = stats.pools.find((pool) => pool.poolType === 'monopoly')!
    const fork = stats.pools.find((pool) => pool.poolType === 'fork')!
    expect(board.count).toBe(2)
    expect(fork.count).toBe(2)
    expect(index.page(board.group, false, 0, 20).matched).toBe(2)
    expect(index.page(fork.group, false, 0, 20).matched).toBe(2)

    const text = panelText(stats)
    expect(text).toContain('棋盘掷骰 2 次')
    expect(text).toContain('弧盘 2 个单件条目')
    expect(text).toContain('合计 5 件')
    expect(text).toContain('5★ 物品行')
    expect(text).toContain('不能把任意 5★ 当作 S 级角色')
    expect(text).toContain('来自截图的历史只覆盖你选择的页面')
    expect(text).toContain('保留进度未知')
  })

  it('keeps an old backup gift row in storage/export while excluding it from every effective count', () => {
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
        },
        {
          id: `nte::${'c'.repeat(64)}`,
          appId: 'old-app',
          game: 'nte',
          uid: '',
          gachaType: 'fork',
          poolId: 'ForkLottery_X',
          bannerName: '弧盘研募',
          itemId: 'fork_one',
          itemName: '弧盘一',
          rankType: 3,
          time: '2026-04-30 17:02:17',
          seq: '2',
          count: 3
        }
      ]
    }
    const records: GachaRecord[] = decodeGachaArchive(JSON.stringify(native), 'old-app', NTE)
    expect(records).toHaveLength(3)

    const index = new GachaIndex(records)
    const stats = index.stats(NTE)
    expect(stats.total).toBe(2)
    expect(stats.nte).toEqual({
      rolls: 1,
      forkItemRows: 1,
      forkItemQuantity: 3,
      giftRows: 1,
      unclassifiedRows: 0
    })
    expect(stats.rankCounts['5']).toBe(1)
    expect(stats.pools).toHaveLength(2)
    const board = stats.pools.find((pool) => pool.poolType === 'monopoly')!
    expect(board.count).toBe(1)
    expect(index.page(board.group, false, 0, 20).records).toHaveLength(1)
    // The effective stats omit the gift, but a full index still carries it.
    expect(index.records).toHaveLength(3)

    // The original row never disappears from the native archive.
    const exported = JSON.parse(exportGachaArchive(records, 'test-version').text)
    expect(exported.records).toHaveLength(3)
    expect(exported.records[0].sourceExtra.roll_label).toBe(NTE_GIFT_ROLL_LABEL_ID)

    const text = panelText(stats)
    expect(text).toContain('棋盘掷骰 1 次')
    expect(text).toContain('弧盘 1 个单件条目')
    expect(text).toContain('合计 3 件')
    expect(text).toContain('另有 1 条带明确「集点赠礼」标记的记录保留在本机存储和导出备份中')
  })
})
