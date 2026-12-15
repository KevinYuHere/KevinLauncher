import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { GachaRecord } from '../src/shared/types'
import { GachaStore } from '../src/main/gacha/gachaStore'

let root: string
vi.mock('electron', () => ({
  app: { getPath: () => root, getVersion: () => '2.0.4' }
}))

beforeEach(async () => { root = await fs.mkdtemp(join(tmpdir(), 'kl-gacha-store-')) })
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(root, { recursive: true, force: true })
})

function record(id: string, poolId: string): GachaRecord {
  return {
    id, appId: 'old', game: 'arknights', gachaType: 'limited', poolId,
    bannerName: poolId, uid: '0', itemId: 'fixture', itemName: 'fixture',
    rankType: 4, time: '2026-01-01 00:00:00'
  }
}

describe('GachaStore', () => {
  it('retains separate limited pools after export and import', async () => {
    const store = new GachaStore()
    await store.add('old', [record('1', 'first'), record('2', 'second')])
    const archive = await store.exportArchive('old')
    expect(archive.format).toBe('native')
    await store.importRecords('new', archive.text)
    const before = await store.stats('old')
    const after = await store.stats('new')
    const byGroup = (a: { group: string }, b: { group: string }) => a.group.localeCompare(b.group)
    expect(after.pools.sort(byGroup)).toEqual(before.pools.sort(byGroup))
    expect(after.pools).toHaveLength(2)
  })

  it('writes successful additions before signalling completion and preserves them on reload', async () => {
    const store = new GachaStore()
    await Promise.all([store.add('old', [record('1', 'first')]), store.add('old', [record('2', 'second')])])
    const file = join(root, 'gacha', 'old.json')
    expect(JSON.parse(await fs.readFile(file, 'utf8')).records).toHaveLength(2)
    await store.reload()
    expect(await store.list('old')).toHaveLength(2)
  })

  it('reports failed writes and retries pending records when flushed', async () => {
    const store = new GachaStore()
    const file = join(root, 'gacha', 'old.json')
    const rename = fs.rename.bind(fs)
    const spy = vi.spyOn(fs, 'rename').mockImplementation((source, target) =>
      target === file ? Promise.reject(new Error('locked')) : rename(source, target)
    )
    await expect(store.add('old', [record('1', 'first')])).rejects.toThrow('locked')
    spy.mockRestore()
    await store.flush()
    expect(JSON.parse(await fs.readFile(file, 'utf8')).records).toHaveLength(1)
  })

  it('does not clear a store whose current file could not be read', async () => {
    const store = new GachaStore()
    const file = join(root, 'gacha', 'old.json')
    await fs.mkdir(dirname(file), { recursive: true })
    await fs.mkdir(file)
    await expect(store.clear('old')).rejects.toThrow('无法读取现有抽卡记录')
    expect((await fs.stat(file)).isDirectory()).toBe(true)
  })

  it('uses the source ordering for same-second AK pulls and keeps account histories separate', async () => {
    const store = new GachaStore()
    await store.add('old', [
      { ...record('char1', 'normal'), gachaType: 'normal', uid: '100', seq: '2', rankType: 4 },
      { ...record('char999', 'normal'), gachaType: 'normal', uid: '100', seq: '1', rankType: 5 },
      { ...record('char1', 'normal'), gachaType: 'normal', uid: '200', seq: '2', rankType: 5 },
      { ...record('historical', 'normal'), gachaType: 'normal', uid: '', rankType: 5 }
    ])
    expect(await store.count('old')).toBe(4)
    const { pools } = await store.stats('old', 'arknights')
    expect(pools.find(({ uid }) => uid === '100')).toMatchObject({ count: 2, topPity: 1, pityKnown: true })
    expect(pools.find(({ uid }) => uid === '200')).toMatchObject({ count: 1, topPity: 0, pityKnown: true })
    expect(pools.find(({ uid }) => uid === '')).toMatchObject({ count: 1, pityKnown: false })
    const group = pools.find(({ uid }) => uid === '100')!.group
    const first = await store.page('old', group, true, 0, 1)
    expect(first).toMatchObject({ offset: 0, limit: 1, matched: 2, records: [{ id: 'char1', pityAtPull: 2 }] })
    expect((await store.page('old', group, true, 1, 1)).records[0].id).toBe('char999')
  })

  it('uses the service timestamp in an older AK record ID when merging two clocks', async () => {
    const store = new GachaStore()
    const timestampMs = Date.parse('2026-01-02T00:00:00Z')
    const original = { ...record(`arknights:100:${timestampMs}:1:fixture`, 'normal'),
      gachaType: 'normal', uid: '100', seq: '1', rankType: 5 }
    const newer = { ...original, id: `arknights:100:${timestampMs}:2:fixture`,
      seq: '2', rankType: 4, time: '2026-01-02 08:00:00', timestampMs }
    await store.add('old', [newer, original])
    expect((await store.stats('old', 'arknights')).pools[0]).toMatchObject({ pityKnown: true, topPity: 1 })
    expect((await store.load('old'))[1]).toEqual(original)
  })

  it('enriches the same pull without replacing its original wall clock with the import offset', async () => {
    const store = new GachaStore()
    const time = '2026-01-08 08:00:00'
    const legacy = { ...record('1', ''), game: 'genshin' as const, uid: '100', gachaType: '301',
      itemId: '10000001', rankType: 5, time }
    await store.add('old', [legacy])
    const incoming = (id: string, time: string, rank_type: string) => JSON.stringify({
      info: { version: 'v4.2' },
      hk4e: [{ uid: '100', timezone: 0, list: [{
        id, item_id: '10000001', time, rank_type, gacha_type: '301', uigf_gacha_type: '301'
      }] }]
    })
    expect(await store.importRecords('old', incoming('2', '2026-01-08 00:01:00', '3'), 'genshin')).toBe(1)
    // Pull 1 has no timezone yet, but both pulls carry service IDs, so the
    // current top-rarity window is already trustworthy.
    expect((await store.stats('old', 'genshin')).pools[0]).toMatchObject({ pityKnown: true, topPity: 1 })
    expect(await store.importRecords('old', incoming('1', '2026-01-08 00:00:00', '5'), 'genshin')).toBe(0)
    const [original] = await store.load('old')
    expect(original).toMatchObject({ time, timestampMs: Date.parse('2026-01-08T00:00:00Z') })
    expect(original.timezone).toBeUndefined()
    expect((await store.stats('old', 'genshin')).pools[0]).toMatchObject({
      pityKnown: true, secondPityKnown: true, topPity: 1
    })
    expect((await store.exportArchive('old')).format).toBe('native')
  })

  it('round-trips named wishes and fills a missing item ID without duplicating or overwriting a pull', async () => {
    const store = new GachaStore()
    const pull: GachaRecord = {
      ...record('genshin:100:123', ''), game: 'genshin', uid: '100', gachaType: '301',
      itemId: '', itemName: '测试物品', timezone: 8
    }
    await store.add('old', [pull])
    const archive = await store.exportArchive('old')
    expect(archive.format).toBe('native')
    expect(await store.importRecords('restored', archive.text, 'genshin')).toBe(1)
    expect(await store.list('restored')).toMatchObject([{ itemId: '', itemName: pull.itemName }])
    const known = { ...pull, itemId: '10101' }
    expect(await store.add('restored', [known])).toBe(0)
    expect(await store.add('restored', [pull, { ...known, itemId: '99999' }])).toBe(0)
    await store.reload()
    expect(await store.list('restored')).toMatchObject([{ itemId: known.itemId, itemName: pull.itemName }])
    expect((await store.exportArchive('restored')).format).toBe('uigf')
  })

  it('persists records and trusted boundaries together and restores them after reload', async () => {
    const store = new GachaStore()
    const pull = { ...record('4', ''), game: 'genshin' as const, uid: '100', gachaType: '301',
      itemId: '10000001', rankType: 5 }
    const checkpoint = {
      game: 'genshin' as const, uid: '100', pool: '301', boundaryId: '4', completedAt: 10, pages: 2
    }
    await store.addWithSync('old', [pull], [checkpoint])
    const saved = JSON.parse(await fs.readFile(join(root, 'gacha', 'old.json'), 'utf8'))
    expect(saved.records).toHaveLength(1)
    expect(saved.sync).toMatchObject({ [JSON.stringify(['genshin', '100', '301'])]: { boundaryId: '4' } })
    await store.reload()
    expect(await store.checkpoints('old', 'genshin')).toEqual([checkpoint])
    expect(await store.checkpoints('old', 'starrail')).toEqual([])
  })

  it('keeps checkpoints through imports but drops them with an explicit clear', async () => {
    const store = new GachaStore()
    const checkpoint = {
      game: 'genshin' as const, uid: '100', pool: '301', boundaryId: '4', completedAt: 10, pages: 2
    }
    await store.addWithSync('old', [{ ...record('4', ''), game: 'genshin' as const, uid: '100',
      gachaType: '301', itemId: '10000001', rankType: 5 }], [checkpoint])
    const archive = await store.exportArchive('old')
    await store.add('old', [record('5', '')])
    await store.importRecords('old', archive.text, 'genshin')
    expect(await store.checkpoints('old')).toHaveLength(1)
    await store.clear('old')
    await store.reload()
    expect(await store.checkpoints('old')).toEqual([])
    expect(await store.list('old')).toEqual([])
  })

  it.each(['flush', 'add'])('retries the records and their checkpoint together via %s', async (retry) => {
    const store = new GachaStore()
    const pull = { ...record('4', ''), game: 'genshin' as const, uid: '100', gachaType: '301' }
    const checkpoint = {
      game: 'genshin' as const, uid: '100', pool: '301', boundaryId: '4', completedAt: 10, pages: 2
    }
    const rename = vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('disk full'))
    await expect(store.addWithSync('old', [pull], [checkpoint])).rejects.toThrow('disk full')
    rename.mockRestore()
    if (retry === 'add') await store.add('old', [record('5', 'normal')])
    else await store.flush()
    const reloaded = new GachaStore()
    expect(await reloaded.checkpoints('old')).toEqual([checkpoint])
    expect(await reloaded.count('old', 'genshin')).toBe(1)
  })

  it('keeps valid records when the optional sync section is malformed', async () => {
    const store = new GachaStore()
    const file = join(root, 'gacha', 'old.json')
    await fs.mkdir(dirname(file), { recursive: true })
    await fs.writeFile(file, JSON.stringify({
      version: 1,
      records: [{ ...record('1', ''), game: 'genshin', uid: '100', gachaType: '301',
        itemId: '10000001', rankType: 5, timezone: 8 }],
      sync: { bad: { game: 'genshin', uid: '100', pool: '301', boundaryId: 'not-decimal' } }
    }))
    expect(await store.list('old')).toHaveLength(1)
    expect(await store.checkpoints('old')).toEqual([])
  })
})
