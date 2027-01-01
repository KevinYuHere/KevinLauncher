import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { GachaRecord } from '../src/shared/types'
import { decodeGachaArchive } from '../src/main/gacha/gachaFormats'
import { fetchEndfieldHistory, type EndfieldHistoryInput } from '../src/main/gacha/endfieldHistoryApi'
import { GachaIndex, recordIdentity } from '../src/main/gacha/gachaIndex'
import { GachaStore } from '../src/main/gacha/gachaStore'
import { manualTemplate } from '../src/main/gacha/newGameFormats'
import { asGachaGame } from '../src/main/gacha/newGames'

const state = vi.hoisted(() => ({ root: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => state.root, getVersion: () => 'test-version', isPackaged: false }
}))

beforeEach(async () => {
  state.root = await fs.mkdtemp(join(tmpdir(), 'kl-endfield-identity-'))
})
afterEach(async () => {
  await fs.rm(state.root, { recursive: true, force: true })
})

const TOKEN = 'fixture-token-not-real'
const UID = '1000000001'
const SPECIAL = 'E_CharacterGachaPoolType_Special'
const POOL = 'special_1_2_1'
const NOW = 1_760_000_000_000
const APP = 'ef-app'
const GAME = asGachaGame('endfield')

type FetchImpl = NonNullable<EndfieldHistoryInput['fetchImpl']>

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8' }
  })
}

function officialLink(serverId: string): string {
  const query = new URLSearchParams({
    lang: 'zh-cn',
    u8_token: TOKEN,
    server: serverId
  })
  return `https://ef-webview.hypergryph.com/page/gacha_char?${query.toString()}`
}

function onlineRow(seq: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    seqId: seq,
    charId: `chr_${seq}`,
    charName: `角色${seq}`,
    gachaTs: String(NOW - Number(seq) * 1000),
    rarity: 6,
    poolId: POOL,
    poolName: '春雷动，万物生',
    kind: 'draw',
    isFree: false,
    isNew: true,
    poolVersion: '2',
    ...overrides
  }
}

function fetchRows(rows: readonly Record<string, unknown>[]): FetchImpl {
  return async (input, init) => {
    expect(init?.redirect).toBe('error')
    expect(init?.credentials).toBe('omit')
    const url = new URL(String(input))
    expect(url.hostname).toBe('ef-webview.hypergryph.com')
    if (url.pathname === '/api/record/char/meta') {
      return json({ code: 0, data: { tabs: [{ key: 'special', poolType: SPECIAL }] } })
    }
    if (url.pathname === '/api/record/weapon/pool') return json({ code: 0, data: [] })
    if (url.pathname === '/api/record/char') {
      expect(url.searchParams.get('pool_type')).toBe(SPECIAL)
      return json({ code: 0, data: { list: rows, hasMore: false } })
    }
    throw new Error(`unexpected request ${url.pathname}`)
  }
}

async function sync(serverId: string, rows: readonly Record<string, unknown>[]): Promise<GachaRecord[]> {
  const result = await fetchEndfieldHistory({
    appId: APP,
    url: officialLink(serverId),
    mode: 'full',
    uid: UID,
    serverId,
    fetchImpl: fetchRows(rows),
    requestDelayMs: 0,
    retries: 0,
    now: () => NOW
  })
  return result.records
}

function kwerDocument(overrides: Record<string, unknown> = {}, info: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    info: {
      export_app: 'endgacha',
      export_type: 'gacha',
      verify: 'fixture-verify',
      uid: UID,
      channel: 'official',
      ...info
    },
    data: {
      '1767225600': {
        p: '春雷动，万物生',
        pi: POOL,
        seq: '10',
        poolVersion: '2',
        c: [
          ['六星角色', 5, true, false],
          ['五星角色', 4, true, false]
        ],
        ...overrides
      }
    }
  }
}

function decodeEndfield(document: unknown): GachaRecord[] {
  return decodeGachaArchive(JSON.stringify(document), APP, GAME)
}

function record(overrides: Partial<GachaRecord>): GachaRecord {
  return {
    id: 'endfield:1000000001:character:special_1_2_1:1',
    appId: APP,
    game: GAME,
    uid: UID,
    gachaType: 'character',
    poolId: POOL,
    bannerName: '春雷动，万物生',
    itemId: 'chr_1',
    itemName: '角色1',
    rankType: 6,
    time: '2026-01-01 00:00:00',
    timestampMs: NOW,
    seq: '1',
    count: 1,
    ...overrides
  }
}

describe('Endfield cross-source record identity', () => {
  it('keeps the same UID on different servers in separate index groups', async () => {
    const one = await sync('1', [onlineRow('10'), onlineRow('9')])
    const two = await sync('2', [onlineRow('10'), onlineRow('9')])

    expect(one.map(recordIdentity)).toEqual([
      JSON.stringify(['endfield', UID, '1', 'character', POOL, '10']),
      JSON.stringify(['endfield', UID, '1', 'character', POOL, '9'])
    ])
    expect(new Set([...one, ...two].map(recordIdentity)).size).toBe(4)

    const stats = new GachaIndex([...one, ...two]).stats(GAME)
    expect(stats.total).toBe(4)
    expect(stats.pools).toHaveLength(2)
    expect(stats.pools.map((pool) => pool.uid)).toEqual([UID, UID])
    expect(new Set(stats.pools.map((pool) => pool.group)).size).toBe(2)
    expect(stats.pools.map((pool) => pool.count)).toEqual([2, 2])
  })

  it('de-duplicates a confirmed Kwer import against the official-page sync', async () => {
    const imported = decodeEndfield(kwerDocument())
    const online = await sync('1', [onlineRow('10'), onlineRow('9')])

    expect(imported.map((row) => row.seq)).toEqual(['9', '10'])
    const importedKeys = new Set(imported.map(recordIdentity))
    expect(online.every((row) => importedKeys.has(recordIdentity(row)))).toBe(true)
    expect(new Set([...imported, ...online].map(recordIdentity)).size).toBe(2)
  })

  it('stores a confirmed Kwer import and the same online rows only once', async () => {
    const store = new GachaStore()
    const imported = decodeEndfield(kwerDocument())
    const online = await sync('1', [onlineRow('10'), onlineRow('9')])

    expect(await store.add(APP, imported)).toBe(2)
    expect(await store.add(APP, online)).toBe(0)
    expect(await store.count(APP, GAME)).toBe(2)
    await store.reload()
    expect(await store.count(APP, GAME)).toBe(2)
  })

  it('never merges official and Bilibili channels or an unconfirmed account', () => {
    const official = decodeEndfield(kwerDocument({}, { channel: 'official' }))
    const bilibili = decodeEndfield(kwerDocument({}, { channel: 'bilibili' }))
    const unknown = decodeEndfield(kwerDocument({}, { channel: undefined }))
    const plain = decodeEndfield(
      JSON.parse(JSON.stringify(kwerDocument().data)) as Record<string, unknown>
    )

    expect(official[0].sourceExtra).toMatchObject({
      source: 'endgacha_kwer_top',
      channel_name: 'official',
      server_id: '1'
    })
    expect(bilibili[0].sourceExtra).toMatchObject({
      source: 'endgacha_kwer_top',
      channel_name: 'bilibili',
      server_id: 'bilibili'
    })
    expect(recordIdentity(official[0])).not.toBe(recordIdentity(bilibili[0]))

    expect(unknown[0].sourceExtra).toMatchObject({ identity_uncertain: true })
    expect(unknown[0].sourceExtra?.server_id).toBeUndefined()
    expect(recordIdentity(unknown[0])).not.toBe(recordIdentity(official[0]))

    expect(plain.every((row) => row.uid === '')).toBe(true)
    expect(plain.every((row) => row.sourceExtra?.identity_uncertain === true)).toBe(true)
    expect(plain.every((row) => row.sourceExtra?.server_id === undefined)).toBe(true)
  })

  it('scopes uncertain source ids when the server alone is known', () => {
    const row = record({ id:'same-source', seq:undefined, sourceExtra:{ server_id:'1', identity_uncertain:true } })
    const other = { ...row, sourceExtra:{ ...row.sourceExtra, server_id:'2' } }
    expect(recordIdentity(row)).not.toBe(recordIdentity(other))
    expect(recordIdentity(row)).not.toBe(recordIdentity({ ...row, sourceExtra:undefined }))
  })

  it('keeps legacy records stable without pretending their server is known', () => {
    const legacy = record({
      id: `endfield:${UID}:character:${POOL}:9`,
      seq: '9',
      sourceExtra: { is_new: true, is_free: false }
    })
    const identity = recordIdentity(legacy)

    expect(identity).toBe(JSON.stringify(['endfield', UID, `character:${POOL}:9`]))
    expect(recordIdentity({ ...legacy })).toBe(identity)

    const archive = decodeGachaArchive(JSON.stringify({
      format: 'kevinlauncher-gacha',
      version: 1,
      records: [legacy]
    }), APP, GAME)
    expect(archive).toHaveLength(1)
    expect(recordIdentity(archive[0])).toBe(identity)

    expect(identity).not.toBe(recordIdentity(record({
      seq: '9',
      sourceExtra: { server_id: '1' }
    })))
  })

  it('preserves isFree/isNew, poolVersion and source on both import paths', async () => {
    const imported = decodeEndfield(kwerDocument())
    const online = await sync('1', [
      onlineRow('9', { isFree: true, isNew: false, poolVersion: '2026-11-01' })
    ])

    expect(imported[0].sourceExtra).toMatchObject({
      source: 'endgacha_kwer_top',
      channel_name: 'official',
      server_id: '1',
      is_new: true,
      is_free: false,
      free_status_known: true,
      pool_version: '2'
    })
    expect(online[0].sourceExtra).toMatchObject({
      source: 'endfield_official_page',
      server_id: '1',
      pool_type: SPECIAL,
      is_new: false,
      is_free: true,
      free_status_known: true,
      pool_version: '2026-11-01'
    })
  })

  it('maps an Endfield helper account server and channel without guessing', () => {
    const helper = {
      accounts: [{
        roleId: { roleId: UID, serverId: '3' },
        channelName: 'official'
      }],
      records: [{
        poolId: POOL,
        poolName: '春雷动，万物生',
        gachaTs: '2026-01-01 00:00:00',
        charName: '六星角色',
        charId: 'char_1',
        rarity: 6,
        seqId: '9',
        poolVersion: '2',
        isFree: true
      }]
    }
    const records = decodeEndfield(helper)

    expect(records[0].sourceExtra).toMatchObject({
      source: 'endfield_gacha_helper',
      channel_name: 'official',
      server_id: '3',
      pool_version: '2',
      is_free: true,
      free_status_known: true
    })
    expect(recordIdentity(records[0])).toBe(
      JSON.stringify(['endfield', UID, '3', 'character', POOL, '9'])
    )
    expect(records[0].sourceExtra?.identity_uncertain).toBeUndefined()
  })

  it('separates restructured pool versions in statistics and paging', () => {
    const first = record({
      id: 'endfield:1',
      seq: '1',
      sourceExtra: { server_id: '1', pool_version: '1' }
    })
    const second = record({
      id: 'endfield:2',
      seq: '2',
      sourceExtra: { server_id: '1', pool_version: '2' }
    })
    const noVersion = record({
      id: 'endfield:3',
      seq: '3',
      sourceExtra: { server_id: '1' }
    })
    const index = new GachaIndex([first, second, noVersion])
    const stats = index.stats(GAME)

    expect(stats.total).toBe(3)
    expect(stats.pools).toHaveLength(3)
    expect(new Set(stats.pools.map((pool) => pool.group)).size).toBe(3)
    const versionOne = stats.pools.find((pool) => pool.group.includes('version:1'))
    const versionTwo = stats.pools.find((pool) => pool.group.includes('version:2'))
    expect(versionOne).toBeDefined()
    expect(versionTwo).toBeDefined()
    expect(index.page(versionOne!.group, false, 0, 10).records.map((row) => row.seq)).toEqual(['1'])
    expect(index.page(versionTwo!.group, false, 0, 10).records.map((row) => row.seq)).toEqual(['2'])
  })

  it('does not prefill a Petit Planet category in the manual template', () => {
    const petit = manualTemplate('petitplanet')
    const petitRow = (petit.records as Record<string, unknown>[])[0]
    expect(petitRow).not.toHaveProperty('category')
    expect(petitRow.pool).toBe('星海唤舟')

    const endfield = manualTemplate('endfield')
    expect((endfield.records as Record<string, unknown>[])[0]).toMatchObject({
      category: 'character'
    })
  })
})
