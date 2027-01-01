import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { GachaRecord } from '../src/shared/types'
import { decodeGachaArchive, exportGachaArchive } from '../src/main/gacha/gachaFormats'
import { GachaIndex } from '../src/main/gacha/gachaIndex'
import { GachaStore } from '../src/main/gacha/gachaStore'
import { asGachaGame } from '../src/main/gacha/newGames'

const state = vi.hoisted(() => ({ root: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => state.root, getVersion: () => 'test-version', isPackaged: false }
}))

beforeEach(async () => {
  state.root = await fs.mkdtemp(join(tmpdir(), 'kl-gacha-new-'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(state.root, { recursive: true, force: true })
})

const endfieldKwer = {
  info: {
    export_app: 'endgacha',
    export_type: 'gacha',
    verify: 'fixture-verify-token',
    uid: '100',
    channel: 'official'
  },
  data: {
    '1767225600': {
      p: '春雷动，万物生',
      pi: 'special_1_2_1',
      seq: '10',
      c: [
        ['六星角色', 5, true, false],
        ['五星武器', 4, true, false]
      ]
    },
    '1767225700': {
      p: '熔铸申领',
      pi: 'weponbox_1_0_1',
      c: [['四星武器', 3, true, false]]
    }
  }
}

const nteDocument = {
  info: { schema: 'nte-gacha-export', schema_version: '2.1', locale: 'zh-Hans' },
  nte: {
    list: [
      {
        record_id: 'a'.repeat(64),
        source_order: 0,
        record_type: 'monopoly',
        time: '2026-04-30 17:02:15',
        pool_id: 'CardPool_Character',
        lottery_id: 'Lottery_Nanali',
        pool_name: '王牌一代目',
        banner_id: 'Lottery_Nanali',
        item_id: 'Fashion_vehicle_1010_V008',
        item_name: '改装件·萌虎来袭-涂装',
        rarity: 5,
        count: 1,
        roll_points: 2,
        roll_label: '2'
      },
      {
        record_id: 'b'.repeat(64),
        source_order: 1,
        record_type: 'fork',
        time: '2026-04-30T17:02:16.123456',
        pool_id: 'ForkLottery_X',
        pool_name: '弧盘研募',
        item_id: 'fork_item',
        item_name: '弧盘物品',
        rarity: 3
      }
    ]
  }
}

const manualDocument = {
  format: 'kevinlauncher-gacha-manual',
  version: 1,
  game: 'petitplanet',
  uid: '',
  records: [
    {
      time: '2026-12-04 12:00:00',
      pool: '星海唤舟',
      name: '记录 A',
      rarity: null,
      category: '角色'
    },
    {
      time: '2026-12-04 12:00:00',
      pool: '星海唤舟',
      name: '记录 A',
      rarity: null,
      category: '角色'
    },
    {
      time: '2026-12-04 12:05:00',
      pool: '星海唤舟',
      name: '记录 B',
      rarity: null,
      category: '角色'
    }
  ]
}

function decodeNte(): GachaRecord[] {
  return decodeGachaArchive(JSON.stringify(nteDocument), 'nte-app', asGachaGame('nte'))
}

describe('新游戏记录格式', () => {
  it('imports endgacha.kwer.top verified JSON without inventing account or rarity data', () => {
    const records = decodeGachaArchive(JSON.stringify(endfieldKwer), 'ef-app', asGachaGame('endfield'))
    expect(records).toHaveLength(3)
    expect(records.map((record) => record.uid)).toEqual(['100', '100', '100'])
    expect(records.map((record) => record.gachaType)).toEqual(['character', 'character', 'weapon'])
    expect(records.map((record) => record.rankType)).toEqual([6, 5, 4])
    expect(records[0]).toMatchObject({
      poolId: 'special_1_2_1',
      itemId: '',
      itemName: '六星角色',
      bannerName: '春雷动，万物生',
      seq: '9',
      timestampMs: 1_767_225_600_000,
      sourceExtra: { is_new: true, is_free: false, free_status_known: true }
    })
    expect(records[1].seq).toBe('10')
    expect(records[2]).toMatchObject({ poolId: 'weponbox_1_0_1', gachaId: 'weponbox_1_0_1' })
    expect(records[0].time).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)

    const again = decodeGachaArchive(JSON.stringify(endfieldKwer), 'ef-app', asGachaGame('endfield'))
    expect(again.map((record) => record.id)).toEqual(records.map((record) => record.id))
  })

  it('imports the plain endgacha JSON without a fabricated UID', () => {
    const plain = JSON.parse(JSON.stringify(endfieldKwer.data))
    const records = decodeGachaArchive(JSON.stringify(plain), 'ef-app', asGachaGame('endfield'))
    expect(records).toHaveLength(3)
    expect(records.every((record) => record.uid === '')).toBe(true)
    expect(new GachaIndex(records).stats(asGachaGame('endfield'))).toMatchObject({
      total: 3, topRank: 6, secondRank: 5
    })
  })

  it('imports EndfieldGachaHelper JSON and keeps character and weapon pools isolated', () => {
    const helper = {
      accounts: [{ roleId: { roleId: '200', nickName: '测试' } }],
      records: [{
        poolId: 'special_2',
        poolName: '角色池',
        gachaTs: '2026-06-20T00:00:00.000000',
        charName: '六星角色',
        charId: 'char_1',
        rarity: 6,
        seqId: '1'
      }],
      weaponRecords: [{
        poolId: 'weaponbox_constant_2',
        poolName: '武库申领',
        pulledAt: '2026-06-20 00:01:00',
        weaponName: '五星武器',
        weaponId: 'weapon_1',
        rarity: 5,
        seqId: '2'
      }]
    }
    const records = decodeGachaArchive(JSON.stringify(helper), 'ef-app', asGachaGame('endfield'))
    expect(records).toHaveLength(2)
    expect(records.map((record) => record.uid)).toEqual(['200', '200'])
    expect(records.map((record) => record.gachaType)).toEqual(['character', 'weapon'])
    expect(records.map((record) => record.seq)).toEqual(['1', '2'])
    expect(records[0]).toMatchObject({ itemId: 'char_1', itemName: '六星角色', rankType: 6 })
    expect(records[1]).toMatchObject({ itemId: 'weapon_1', itemName: '五星武器', rankType: 5 })
  })

  it('imports nte-gacha-export 2.1 records and leaves UID unrecorded', () => {
    const records = decodeNte()
    expect(records).toHaveLength(2)
    expect(records.every((record) => record.uid === '')).toBe(true)
    expect(records[0]).toMatchObject({
      game: 'nte',
      gachaType: 'monopoly',
      poolId: 'Lottery_Nanali',
      bannerName: '王牌一代目',
      itemId: 'Fashion_vehicle_1010_V008',
      itemName: '改装件·萌虎来袭-涂装',
      rankType: 5,
      time: '2026-04-30 17:02:15',
      seq: '0',
      count: 1,
      sourceExtra: { roll_points: 2, roll_label: '2' }
    })
    expect(records[1]).toMatchObject({
      gachaType: 'fork',
      poolId: 'ForkLottery_X',
      time: '2026-04-30 17:02:16',
      rankType: 3,
      seq: '1'
    })
    expect(new Set(records.map((record) => record.id)).size).toBe(2)
    expect(decodeNte().map((record) => record.id)).toEqual(records.map((record) => record.id))
  })

  it('accepts named NTE items without an ID while retaining the source record ID', () => {
    const file = structuredClone(nteDocument)
    file.nte.list[0].item_id = ''
    const [first] = decodeGachaArchive(JSON.stringify(file), 'nte-app', 'nte')
    expect(first).toMatchObject({
      itemId: '', itemName: file.nte.list[0].item_name,
      sourceExtra: { record_id: file.nte.list[0].record_id }
    })
  })

  it('never labels Endfield or NTE records as UIGF', () => {
    const records = decodeNte()
    const archive = exportGachaArchive(records, 'test-version')
    expect(archive.format).toBe('native')
    const document = JSON.parse(archive.text)
    expect(document.format).toBe('kevinlauncher-gacha')
    expect(document.info).toBeUndefined()
    expect(document.hk4e).toBeUndefined()
    expect(decodeGachaArchive(archive.text, 'nte-app', asGachaGame('nte'))).toEqual(records)
  })

  it('imports a local manual record file with no guessed UID, rarity or pity', () => {
    const records = decodeGachaArchive(JSON.stringify(manualDocument), 'pp-app', asGachaGame('petitplanet'))
    expect(records).toHaveLength(3)
    expect(records[0]).toMatchObject({ itemId: '', itemName: '记录 A' })
    expect(records.every((record) => record.uid === '' && record.rankType === 0)).toBe(true)
    expect(records[0].id).not.toBe(records[1].id)
    expect(records[0].id).toBe(decodeGachaArchive(
      JSON.stringify(manualDocument), 'pp-app', asGachaGame('petitplanet')
    )[0].id)

    const stats = new GachaIndex(records).stats(asGachaGame('petitplanet'))
    expect(stats).toMatchObject({ total: 3, topRank: 0, secondRank: null })
    expect(stats.pools).toHaveLength(1)
    expect(stats.pools[0]).toMatchObject({
      count: 3, pityKnown: false, topPityKnown: false, secondPityKnown: false, uid: ''
    })
    const group = stats.pools[0].group
    const page = new GachaIndex(records).page(group, true, 0, 20)
    expect(page.records).toHaveLength(3)
    expect(page.records.every((record) => record.pityAtPull === undefined)).toBe(true)
  })

  it('deduplicates repeated imports and keeps the new game records in the existing store', async () => {
    const store = new GachaStore()
    const first = decodeGachaArchive(JSON.stringify(manualDocument), 'pp-app', asGachaGame('petitplanet'))
    expect(await store.add('pp-app', first)).toBe(3)
    expect(await store.add('pp-app', first)).toBe(0)
    expect(await store.count('pp-app', asGachaGame('petitplanet'))).toBe(3)
    await store.reload()
    expect(await store.count('pp-app', asGachaGame('petitplanet'))).toBe(3)
    const archive = await store.exportArchive('pp-app')
    expect(archive.format).toBe('native')
  })

  it('shows every provided Endfield row and reports pity as unknown', () => {
    const records = decodeGachaArchive(JSON.stringify(endfieldKwer), 'ef-app', asGachaGame('endfield'))
    const index = new GachaIndex(records)
    const stats = index.stats(asGachaGame('endfield'))
    expect(stats.total).toBe(3)
    expect(stats.pools).toHaveLength(2)
    expect(stats.pools.every((pool) => !pool.pityKnown && pool.topPity === 0)).toBe(true)
    const character = stats.pools.find((pool) => pool.poolType === 'character')!
    const page = index.page(character.group, false, 0, 20)
    // Both character rows are returned even though the second is not top rarity.
    expect(page.matched).toBe(2)
    expect(page.records.map((record) => record.rankType).sort()).toEqual([5, 6])
    expect(page.records.every((record) => record.pityAtPull === undefined)).toBe(true)
  })

  it('keeps the same pool name under different UIDs separate', () => {
    const base = decodeGachaArchive(JSON.stringify(manualDocument), 'pp-app', asGachaGame('petitplanet'))
    const other = base.map((record) => ({
      ...record,
      id: record.id.replace('petitplanet::', 'petitplanet:200:'),
      uid: '200'
    }))
    const stats = new GachaIndex([...base, ...other]).stats(asGachaGame('petitplanet'))
    expect(stats.total).toBe(6)
    expect(stats.pools).toHaveLength(2)
    expect(stats.pools.map((pool) => pool.uid).sort()).toEqual(['', '200'])
  })

  it.each([
    ['wrong NTE schema version', { ...nteDocument, info: { ...nteDocument.info, schema_version: '2.0' } }],
    ['NTE record without time', {
      ...nteDocument,
      nte: { list: [{ ...nteDocument.nte.list[0], time: undefined }] }
    }],
    ['NTE unknown record type', {
      ...nteDocument,
      nte: { list: [{ ...nteDocument.nte.list[0], record_type: 'unknown' }] }
    }],
    ['manual file for another game', { ...manualDocument, game: 'nte' }],
    ['Endfield UIGF is not supported', {
      info: { version: 'v4.2' }, hk4e: []
    }]
  ])('rejects malformed or unsupported input (%s)', (_label, document) => {
    expect(() => decodeGachaArchive(
      JSON.stringify(document),
      'target',
      asGachaGame('endfield')
    )).toThrow()
  })
})
