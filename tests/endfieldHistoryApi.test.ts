import { describe, expect, it, vi } from 'vitest'
import {
  EndfieldHistoryError,
  fetchEndfieldHistory,
  type EndfieldHistoryCheckpoint,
  type EndfieldHistoryInput,
  type EndfieldHistoryResult
} from '../src/main/gacha/endfieldHistoryApi'

type FetchImpl = NonNullable<EndfieldHistoryInput['fetchImpl']>

const TOKEN = 'fixture-token-not-real'
const UID = '1000000001'
const SERVER = '1'
const NOW = 1_760_000_000_000
const SPECIAL = 'E_CharacterGachaPoolType_Special'
const JOINT = 'E_CharacterGachaPoolType_Joint'
const SPECIAL_POOL = 'char_special_1'
const JOINT_POOL = 'char_joint_current'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' }
  })
}

function officialLink(
  overrides: Record<string, string | null> = {},
  page = 'gacha_char'
): string {
  const params: Record<string, string> = {
    lang: 'zh-cn',
    u8_token: TOKEN,
    server: SERVER
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === null) delete params[key]
    else params[key] = value
  }
  return `https://ef-webview.hypergryph.com/page/${page}?${new URLSearchParams(params).toString()}`
}

const LINK = officialLink()

function fetchFrom(
  handler: (url: URL) => Response | Promise<Response>,
  calls: URL[] = []
): FetchImpl {
  return async (input, init) => {
    expect(init?.method).toBe('GET')
    expect(init?.redirect).toBe('error')
    expect(init?.credentials).toBe('omit')
    const headers = init?.headers as Record<string, string> | undefined
    expect(headers).not.toHaveProperty('Cookie')
    expect(headers).not.toHaveProperty('Authorization')
    expect(headers).not.toHaveProperty('Referer')
    expect(headers?.Accept).toBe('application/json')
    const url = new URL(String(input))
    expect(url.protocol).toBe('https:')
    expect(url.hostname).toBe('ef-webview.hypergryph.com')
    calls.push(url)
    return handler(url)
  }
}

function utc8(instant: number): string {
  const date = new Date(instant + 8 * 3_600_000)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ` +
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`
}

function sourceTimestamp(seq: string): string {
  return String(NOW - Number(seq) * 1000)
}

function charRow(seq: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    seqId: seq,
    charId: `chr_${seq}`,
    charName: `干员${seq}`,
    gachaTs: sourceTimestamp(seq),
    rarity: 6,
    poolId: SPECIAL_POOL,
    poolName: '特许寻访',
    kind: 'draw',
    isFree: false,
    isNew: false,
    poolVersion: null,
    ...overrides
  }
}

function giftRow(seq: string, poolId = SPECIAL_POOL): Record<string, unknown> {
  return {
    seqId: seq,
    kind: 'gift_intel_book',
    poolId,
    poolName: '特许寻访'
  }
}

function weaponRow(
  seq: string,
  poolId: string,
  poolName: string,
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    seqId: seq,
    weaponId: `wpn_${seq}`,
    weaponName: `武器${seq}`,
    weaponType: 'Sword',
    rarity: 6,
    poolId,
    poolName,
    kind: 'draw',
    isNew: true,
    gachaTs: sourceTimestamp(seq),
    poolVersion: null,
    ...overrides
  }
}

const CHAR_META = {
  code: 0,
  data: {
    tabs: [
      { key: 'special', label: '特许寻访', poolType: SPECIAL },
      { key: `joint:${JOINT_POOL}`, label: '辉光庆典', poolType: JOINT, poolId: JOINT_POOL }
    ]
  }
}

const WEAPON_POOLS = {
  code: 0,
  data: [
    { poolId: 'weapon_constant_1', poolName: '基础申领', poolType: 'constant', online: true },
    { poolId: 'weapon_special_1', poolName: '限定申领', poolType: 'special', online: true },
    { poolId: 'rerun_wpn_b', poolName: '重构申领', poolType: 'rerun', online: false },
    { poolId: 'rerun_wpn_a', poolName: '重构申领', poolType: 'rerun', online: true }
  ]
}

function fullHandler(url: URL): Response {
  if (url.pathname === '/api/record/char/meta') return json(CHAR_META)
  if (url.pathname === '/api/record/weapon/pool') return json(WEAPON_POOLS)
  if (url.pathname === '/api/record/char') {
    const poolType = url.searchParams.get('pool_type')
    if (poolType === SPECIAL) {
      const seq = url.searchParams.get('seq_id')
      if (seq === null) {
        return json({ code: 0, data: { list: [giftRow('1005'), charRow('1004')], hasMore: true } })
      }
      if (seq === '1004') {
        return json({
          code: 0,
          data: { list: [charRow('1003'), charRow('1002'), charRow('1001')], hasMore: false }
        })
      }
      throw new Error(`unexpected char cursor ${seq}`)
    }
    if (poolType === JOINT && url.searchParams.get('pool_id') === JOINT_POOL) {
      return json({
        code: 0,
        data: {
          list: [charRow('900', { poolId: JOINT_POOL, poolName: '辉光庆典' })],
          hasMore: false
        }
      })
    }
    throw new Error(`unexpected char pool ${poolType}`)
  }
  if (url.pathname === '/api/record/weapon') {
    const poolId = url.searchParams.get('pool_id')
    const poolIds = url.searchParams.get('pool_ids')
    if (poolId === 'weapon_constant_1') {
      return json({
        code: 0,
        data: { list: [weaponRow('800', 'weapon_constant_1', '基础申领')], hasMore: false }
      })
    }
    if (poolId === 'weapon_special_1') {
      return json({
        code: 0,
        data: { list: [weaponRow('850', 'weapon_special_1', '限定申领')], hasMore: false }
      })
    }
    if (poolIds === 'rerun_wpn_a,rerun_wpn_b') {
      return json({
        code: 0,
        data: {
          list: [
            weaponRow('870', 'rerun_wpn_a', '重构申领'),
            weaponRow('860', 'rerun_wpn_b', '重构申领')
          ],
          hasMore: false
        }
      })
    }
    throw new Error(`unexpected weapon pool ${poolId ?? poolIds}`)
  }
  throw new Error(`unexpected path ${url.pathname}`)
}

async function runFull(url = LINK): Promise<{ result: EndfieldHistoryResult; calls: URL[] }> {
  const calls: URL[] = []
  const result = await fetchEndfieldHistory({
    appId: 'test',
    url,
    mode: 'full',
    uid: UID,
    serverId: SERVER,
    fetchImpl: fetchFrom(fullHandler, calls),
    requestDelayMs: 0,
    retries: 0,
    now: () => NOW
  })
  return { result, calls }
}

async function expectError(
  fetchImpl: FetchImpl,
  overrides: Partial<EndfieldHistoryInput> = {}
): Promise<EndfieldHistoryError> {
  try {
    await fetchEndfieldHistory({
      appId: 'test',
      url: LINK,
      mode: 'full',
      uid: UID,
      serverId: SERVER,
      fetchImpl,
      requestDelayMs: 0,
      retries: 0,
      ...overrides
    })
  } catch (error) {
    if (!(error instanceof EndfieldHistoryError)) throw error
    return error
  }
  throw new Error('expected fetchEndfieldHistory to fail')
}

function expectSafe(error: EndfieldHistoryError): void {
  expect(error.message).not.toContain(TOKEN)
  expect(error.message).not.toContain('ef-webview.hypergryph.com')
}

describe('fetchEndfieldHistory official link and mapping', () => {
  it('fetches character tabs, weapon pools and merged rerun history with explicit account binding', async () => {
    const { result, calls } = await runFull()

    expect(result.account).toEqual({
      game: 'endfield',
      uid: UID,
      serverId: SERVER,
      key: JSON.stringify(['endfield', UID, SERVER])
    })
    expect(result.records.map((record) => record.seq)).toEqual([
      '1004', '1003', '1002', '1001', '900', '870', '860', '800', '850'
    ])
    expect(result.records.map((record) => record.seq)).not.toContain('1005')
    expect(new Set(result.records.map((record) => record.id)).size).toBe(result.records.length)
    expect(result.records.every((record) => record.game === 'endfield')).toBe(true)
    expect(result.records.every((record) => record.uid === UID)).toBe(true)
    expect(result.records.every((record) => record.appId === 'test')).toBe(true)
    expect(JSON.stringify(result)).not.toContain(TOKEN)

    const first = result.records.find((record) => record.seq === '1004')
    expect(first).toMatchObject({
      appId: 'test',
      game: 'endfield',
      uid: UID,
      gachaType: 'character',
      poolId: SPECIAL_POOL,
      bannerName: '特许寻访',
      itemId: 'chr_1004',
      itemName: '干员1004',
      rankType: 6,
      timezone: 8,
      lang: 'zh-cn',
      gachaId: SPECIAL_POOL,
      seq: '1004',
      count: 1
    })
    expect(first?.timestampMs).toBe(NOW - 1_004_000)
    expect(first?.time).toBe(utc8(NOW - 1_004_000))
    expect(first?.id).toBe(`endfield:${UID}:character:${SPECIAL_POOL}:1004`)
    // The completed two-page scan proves a continuous source range from the
    // page boundary through the newest row (including the skipped gift row).
    expect(first?.sourceExtra).toMatchObject({
      coverage_start_seq: '1001',
      coverage_end_seq: '1005'
    })

    const joint = result.records.find((record) => record.seq === '900')
    expect(joint).toMatchObject({ poolId: JOINT_POOL, bannerName: '辉光庆典', gachaType: 'character' })
    const rerun = result.records.find((record) => record.seq === '870')
    expect(rerun).toMatchObject({
      gachaType: 'weapon',
      poolId: 'rerun_wpn_a',
      bannerName: '重构申领',
      itemId: 'wpn_870',
      itemName: '武器870'
    })

    expect(result.checkpoints).toHaveLength(5)
    const checkpoints = new Map(result.checkpoints.map((checkpoint) => [checkpoint.key, checkpoint]))
    expect(checkpoints.size).toBe(result.checkpoints.length)
    for (const checkpoint of result.checkpoints) {
      expect(checkpoint).toMatchObject({
        version: 1,
        game: 'endfield',
        accountKey: result.account.key,
        uid: UID,
        serverId: SERVER,
        completedAt: NOW
      })
    }
    const special = result.checkpoints.find(
      (checkpoint) => checkpoint.category === 'character' && checkpoint.poolType === SPECIAL
    )
    expect(special).toMatchObject({
      boundarySeqId: '1005',
      pages: 2,
      key: JSON.stringify(['endfield', UID, SERVER, 'character', SPECIAL, '', []])
    })
    expect(special?.poolId).toBeUndefined()
    const jointCheckpoint = result.checkpoints.find(
      (checkpoint) => checkpoint.category === 'character' && checkpoint.poolType === JOINT
    )
    expect(jointCheckpoint).toMatchObject({ poolId: JOINT_POOL, boundarySeqId: '900', pages: 1 })
    const rerunCheckpoint = result.checkpoints.find(
      (checkpoint) => checkpoint.category === 'weapon' && checkpoint.poolType === 'rerun'
    )
    expect(rerunCheckpoint).toMatchObject({
      poolIds: ['rerun_wpn_a', 'rerun_wpn_b'],
      boundarySeqId: '870',
      pages: 1
    })
    expect(rerunCheckpoint?.poolId).toBeUndefined()

    expect(calls).toHaveLength(8)
    for (const url of calls) {
      expect(url.searchParams.get('lang')).toBe('zh-cn')
      expect(url.searchParams.get('token')).toBe(TOKEN)
      expect(url.searchParams.get('server_id')).toBe(SERVER)
      expect(url.searchParams.has('u8_token')).toBe(false)
    }
    expect(calls.filter((url) => url.pathname === '/api/record/char/meta')).toHaveLength(1)
    expect(calls.filter((url) => url.pathname === '/api/record/weapon/pool')).toHaveLength(1)

    const characterCalls = calls.filter((url) => url.pathname === '/api/record/char')
    expect(characterCalls).toHaveLength(3)
    const specialCalls = characterCalls.filter(
      (url) => url.searchParams.get('pool_type') === SPECIAL
    )
    expect(specialCalls.map((url) => url.searchParams.get('seq_id'))).toEqual([null, '1004'])
    expect(specialCalls.every((url) => !url.searchParams.has('pool_id'))).toBe(true)
    const jointCall = characterCalls.find((url) => url.searchParams.get('pool_type') === JOINT)
    expect(jointCall?.searchParams.get('pool_id')).toBe(JOINT_POOL)
    expect(jointCall?.searchParams.has('seq_id')).toBe(false)

    const weaponCalls = calls.filter((url) => url.pathname === '/api/record/weapon')
    expect(weaponCalls).toHaveLength(3)
    const rerunCall = weaponCalls.find((url) => url.searchParams.has('pool_ids'))
    expect(rerunCall?.searchParams.get('pool_ids')).toBe('rerun_wpn_a,rerun_wpn_b')
    expect(rerunCall?.searchParams.has('pool_id')).toBe(false)
    expect(weaponCalls.every((url) => !url.searchParams.has('pool_type'))).toBe(true)
    expect(weaponCalls.filter((url) => url.searchParams.has('pool_id')).map(
      (url) => url.searchParams.get('pool_id')
    )).toEqual(['weapon_constant_1', 'weapon_special_1'])
  })

  it('accepts the hash form with token/server_id/role_id and defaults the API language independently', async () => {
    const calls: URL[] = []
    const fetchImpl = fetchFrom((url) => {
      if (url.pathname === '/api/record/char/meta') {
        return json({
          code: 0,
          data: { tabs: [{ key: 'standard', label: '基础寻访', poolType: 'E_CharacterGachaPoolType_Standard' }] }
        })
      }
      if (url.pathname === '/api/record/char') {
        return json({
          code: 0,
          data: {
            list: [charRow('10', { poolId: 'char_standard', poolName: '基础寻访' })],
            hasMore: false
          }
        })
      }
      if (url.pathname === '/api/record/weapon/pool') return json({ code: 0, data: [] })
      throw new Error(`unexpected path ${url.pathname}`)
    }, calls)
    const url = `https://ef-webview.hypergryph.com/page/gacha_weapon#/gacha?lang=en-us&token=${TOKEN}&server_id=2&role_id=${UID}`

    const result = await fetchEndfieldHistory({
      appId: 'test',
      url,
      mode: 'full',
      fetchImpl,
      requestDelayMs: 0,
      retries: 0,
      now: () => NOW
    })

    expect(result.account).toMatchObject({ uid: UID, serverId: '2' })
    expect(result.records).toHaveLength(1)
    expect(result.records[0]).toMatchObject({ lang: 'en-us', poolId: 'char_standard', timezone: 8 })
    expect(calls).toHaveLength(3)
    for (const call of calls) {
      expect(call.searchParams.get('lang')).toBe('en-us')
      expect(call.searchParams.get('token')).toBe(TOKEN)
      expect(call.searchParams.get('server_id')).toBe('2')
      expect(call.searchParams.has('u8_token')).toBe(false)
    }
  })

  it('derives a missing character tab pool type from an official tab key', async () => {
    const calls: URL[] = []
    const fetchImpl = fetchFrom((url) => {
      if (url.pathname === '/api/record/char/meta') {
        return json({ code: 0, data: { tabs: [{ key: 'special', label: '特许寻访' }] } })
      }
      if (url.pathname === '/api/record/char') {
        return json({
          code: 0,
          data: { list: [charRow('12')], hasMore: false }
        })
      }
      if (url.pathname === '/api/record/weapon/pool') return json({ code: 0, data: [] })
      throw new Error(`unexpected path ${url.pathname}`)
    }, calls)

    const result = await fetchEndfieldHistory({
      appId: 'test',
      url: LINK,
      mode: 'full',
      uid: UID,
      serverId: SERVER,
      fetchImpl,
      requestDelayMs: 0,
      retries: 0,
      now: () => NOW
    })

    expect(result.records.map((record) => record.seq)).toEqual(['12'])
    const characterCall = calls.find((url) => url.pathname === '/api/record/char')
    expect(characterCall?.searchParams.get('pool_type')).toBe(SPECIAL)
  })
})

describe('fetchEndfieldHistory link validation', () => {
  const noFetch = vi.fn(async () => {
    throw new Error('network must not run for an invalid link')
  })
  const invalid = [
    {
      name: 'non-HTTPS scheme',
      url: 'http://ef-webview.hypergryph.com/page/gacha_char?u8_token=x&server=1',
      code: 'invalid-link'
    },
    {
      name: 'foreign host',
      url: 'https://ef-webview.hypergryph.com.evil.test/page/gacha_char?u8_token=x&server=1',
      code: 'invalid-link'
    },
    {
      name: 'non-default port',
      url: 'https://ef-webview.hypergryph.com:444/page/gacha_char?u8_token=x&server=1',
      code: 'invalid-link'
    },
    {
      name: 'credentials in URL',
      url: 'https://user:pass@ef-webview.hypergryph.com/page/gacha_char?u8_token=x&server=1',
      code: 'invalid-link'
    },
    {
      name: 'API endpoint instead of page',
      url: 'https://ef-webview.hypergryph.com/api/record/char?u8_token=x&server=1',
      code: 'invalid-link'
    },
    {
      name: 'other page path',
      url: 'https://ef-webview.hypergryph.com/page/gacha_other?u8_token=x&server=1',
      code: 'invalid-link'
    },
    {
      name: 'nested page path',
      url: 'https://ef-webview.hypergryph.com/page/gacha_char/extra?u8_token=x&server=1',
      code: 'invalid-link'
    },
    {
      name: 'missing token',
      url: officialLink({ u8_token: null }),
      code: 'invalid-link'
    },
    {
      name: 'empty token',
      url: officialLink({ u8_token: '' }),
      code: 'invalid-link'
    },
    {
      name: 'token with whitespace',
      url: officialLink({ u8_token: 'bad token' }),
      code: 'invalid-link'
    },
    {
      name: 'conflicting query/hash token',
      url: `${LINK}#token=other-token`,
      code: 'invalid-link'
    },
    {
      name: 'conflicting server aliases',
      url: `${LINK}&server_id=2`,
      code: 'invalid-link'
    },
    {
      name: 'missing uid when the link has no role_id',
      url: LINK,
      uid: undefined,
      serverId: SERVER,
      code: 'invalid-input'
    },
    {
      name: 'missing server',
      url: officialLink({ server: null }),
      uid: UID,
      serverId: undefined,
      code: 'invalid-input'
    },
    {
      name: 'uid conflicting with the explicit role_id',
      url: officialLink({ role_id: UID }),
      uid: '9999999999',
      serverId: SERVER,
      code: 'invalid-input'
    },
    {
      name: 'server conflicting with the link',
      url: officialLink(),
      uid: UID,
      serverId: '2',
      code: 'invalid-input'
    },
    {
      name: 'invalid mode',
      url: LINK,
      uid: UID,
      serverId: SERVER,
      mode: 'everything' as EndfieldHistoryInput['mode'],
      code: 'invalid-input'
    }
  ]

  for (const item of invalid) {
    it(item.name, async () => {
      noFetch.mockClear()
      await expect(fetchEndfieldHistory({
        appId: 'test',
        url: item.url,
        mode: item.mode ?? 'full',
        uid: item.uid,
        serverId: item.serverId,
        fetchImpl: noFetch as unknown as FetchImpl,
        requestDelayMs: 0,
        retries: 0
      })).rejects.toMatchObject({ code: item.code })
      expect(noFetch).not.toHaveBeenCalled()
    })
  }
})

describe('fetchEndfieldHistory incremental checkpoints', () => {
  async function minimalFull(): Promise<{ result: EndfieldHistoryResult; calls: URL[] }> {
    const calls: URL[] = []
    const fetchImpl = fetchFrom((url) => {
      if (url.pathname === '/api/record/char/meta') {
        return json({ code: 0, data: { tabs: [{ poolType: SPECIAL }] } })
      }
      if (url.pathname === '/api/record/char') {
        return json({
          code: 0,
          data: { list: [charRow('1004'), charRow('1003'), charRow('1002')], hasMore: false }
        })
      }
      if (url.pathname === '/api/record/weapon/pool') return json({ code: 0, data: [] })
      throw new Error(`unexpected path ${url.pathname}`)
    }, calls)
    const result = await fetchEndfieldHistory({
      appId: 'test',
      url: LINK,
      mode: 'full',
      uid: UID,
      serverId: SERVER,
      fetchImpl,
      requestDelayMs: 0,
      retries: 0,
      now: () => NOW
    })
    return { result, calls }
  }

  it('stops at the trusted boundary and still full-fetches a scope without a checkpoint', async () => {
    const { result: full } = await minimalFull()
    expect(full.checkpoints).toHaveLength(1)
    expect(full.checkpoints[0]).toMatchObject({ boundarySeqId: '1004', pages: 1 })

    const calls: URL[] = []
    let characterRequests = 0
    const fetchImpl = fetchFrom((url) => {
      if (url.pathname === '/api/record/char/meta') {
        return json({ code: 0, data: { tabs: [{ poolType: SPECIAL }] } })
      }
      if (url.pathname === '/api/record/char') {
        characterRequests++
        return json({
          code: 0,
          data: {
            list: [charRow('1006'), charRow('1005'), charRow('1004'), charRow('1003')],
            hasMore: true
          }
        })
      }
      if (url.pathname === '/api/record/weapon/pool') {
        return json({
          code: 0,
          data: [{ poolId: 'weapon_constant_1', poolName: '基础申领', poolType: 'constant' }]
        })
      }
      if (url.pathname === '/api/record/weapon') {
        return json({
          code: 0,
          data: { list: [weaponRow('800', 'weapon_constant_1', '基础申领')], hasMore: false }
        })
      }
      throw new Error(`unexpected path ${url.pathname}`)
    }, calls)

    const incremental = await fetchEndfieldHistory({
      appId: 'test',
      url: LINK,
      mode: 'incremental',
      uid: UID,
      serverId: SERVER,
      checkpoints: full.checkpoints,
      fetchImpl,
      requestDelayMs: 0,
      retries: 0,
      now: () => NOW
    })

    expect(characterRequests).toBe(1)
    expect(incremental.records.map((record) => record.seq)).toEqual(['1006', '1005', '800'])
    const characterCall = calls.find((url) => url.pathname === '/api/record/char')
    expect(characterCall?.searchParams.has('seq_id')).toBe(false)
    expect(incremental.checkpoints).toHaveLength(2)
    const characterCheckpoint = incremental.checkpoints.find(
      (checkpoint) => checkpoint.category === 'character'
    )
    expect(characterCheckpoint).toMatchObject({ boundarySeqId: '1006', pages: 1 })
    const weaponCheckpoint = incremental.checkpoints.find(
      (checkpoint) => checkpoint.category === 'weapon'
    )
    expect(weaponCheckpoint).toMatchObject({ boundarySeqId: '800', pages: 1, poolId: 'weapon_constant_1' })
  })

  it('treats a gift row at the newest boundary as already covered', async () => {
    const { result: full } = await runFull()
    const special = full.checkpoints.find(
      (checkpoint) => checkpoint.category === 'character' && checkpoint.poolType === SPECIAL
    )
    expect(special).toMatchObject({ boundarySeqId: '1005', pages: 2 })

    let characterRequests = 0
    const calls: URL[] = []
    const fetchImpl = fetchFrom((url) => {
      if (url.pathname === '/api/record/char/meta') {
        return json({ code: 0, data: { tabs: [{ poolType: SPECIAL }] } })
      }
      if (url.pathname === '/api/record/char') {
        characterRequests++
        return json({
          code: 0,
          data: {
            list: [charRow('1006'), giftRow('1005'), charRow('1004')],
            hasMore: true
          }
        })
      }
      if (url.pathname === '/api/record/weapon/pool') return json({ code: 0, data: [] })
      throw new Error(`unexpected path ${url.pathname}`)
    }, calls)

    const result = await fetchEndfieldHistory({
      appId: 'test',
      url: LINK,
      mode: 'incremental',
      uid: UID,
      serverId: SERVER,
      checkpoints: special ? [special] : [],
      fetchImpl,
      requestDelayMs: 0,
      retries: 0,
      now: () => NOW
    })

    expect(characterRequests).toBe(1)
    expect(result.records.map((record) => record.seq)).toEqual(['1006'])
    expect(result.checkpoints[0]).toMatchObject({ boundarySeqId: '1006', pages: 1 })
  })

  it('fetches the entire scope in explicit full mode even when a checkpoint exists', async () => {
    const { result: full } = await minimalFull()
    const calls: URL[] = []
    let characterRequests = 0
    const fetchImpl = fetchFrom((url) => {
      if (url.pathname === '/api/record/char/meta') {
        return json({ code: 0, data: { tabs: [{ poolType: SPECIAL }] } })
      }
      if (url.pathname === '/api/record/char') {
        characterRequests++
        if (url.searchParams.get('seq_id') === null) {
          return json({
            code: 0,
            data: { list: [charRow('1006'), charRow('1005'), charRow('1004')], hasMore: true }
          })
        }
        expect(url.searchParams.get('seq_id')).toBe('1004')
        return json({
          code: 0,
          data: { list: [charRow('1003'), charRow('1002')], hasMore: false }
        })
      }
      if (url.pathname === '/api/record/weapon/pool') return json({ code: 0, data: [] })
      throw new Error(`unexpected path ${url.pathname}`)
    }, calls)

    const result = await fetchEndfieldHistory({
      appId: 'test',
      url: LINK,
      mode: 'full',
      uid: UID,
      serverId: SERVER,
      checkpoints: full.checkpoints,
      fetchImpl,
      requestDelayMs: 0,
      retries: 0,
      now: () => NOW
    })

    expect(characterRequests).toBe(2)
    expect(result.records.map((record) => record.seq)).toEqual([
      '1006', '1005', '1004', '1003', '1002'
    ])
    expect(result.checkpoints[0]).toMatchObject({ boundarySeqId: '1006', pages: 2 })
  })

  it('ignores checkpoints belonging to another account and rejects malformed own checkpoints', async () => {
    const { result: full } = await minimalFull()
    const own = full.checkpoints[0]
    const foreign = { ...own, uid: 'other-uid', serverId: '2', accountKey: 'other', key: 'other' }
    const calls: URL[] = []
    const fetchImpl = fetchFrom((url) => {
      if (url.pathname === '/api/record/char/meta') {
        return json({ code: 0, data: { tabs: [{ poolType: SPECIAL }] } })
      }
      if (url.pathname === '/api/record/char') {
        return json({ code: 0, data: { list: [charRow('1004'), charRow('1003')], hasMore: false } })
      }
      if (url.pathname === '/api/record/weapon/pool') return json({ code: 0, data: [] })
      throw new Error(`unexpected path ${url.pathname}`)
    }, calls)
    const fromForeign = await fetchEndfieldHistory({
      appId: 'test',
      url: LINK,
      mode: 'incremental',
      uid: UID,
      serverId: SERVER,
      checkpoints: [foreign],
      fetchImpl,
      requestDelayMs: 0,
      retries: 0,
      now: () => NOW
    })
    expect(fromForeign.records.map((record) => record.seq)).toEqual(['1004', '1003'])
    expect(calls.some((url) => url.pathname === '/api/record/char')).toBe(true)

    const noFetch = vi.fn(async () => {
      throw new Error('network must not run for a malformed checkpoint')
    })
    for (const broken of [
      { ...own, key: 'bad' },
      { ...own, boundarySeqId: 'not-a-number' },
      { ...own, pages: 0 },
      { ...own, version: 2 }
    ]) {
      noFetch.mockClear()
      await expect(fetchEndfieldHistory({
        appId: 'test',
        url: LINK,
        mode: 'incremental',
        uid: UID,
        serverId: SERVER,
        checkpoints: [broken as EndfieldHistoryCheckpoint],
        fetchImpl: noFetch as unknown as FetchImpl,
        requestDelayMs: 0,
        retries: 0
      })).rejects.toMatchObject({ code: 'checkpoint' })
      expect(noFetch).not.toHaveBeenCalled()
    }
  })

  it('ignores old checkpoint state in explicit full mode and rejects duplicate checkpoints', async () => {
    const { result: full } = await minimalFull()
    const own = full.checkpoints[0]
    const calls: URL[] = []
    const fetchImpl = fetchFrom((url) => {
      if (url.pathname === '/api/record/char/meta') {
        return json({ code: 0, data: { tabs: [{ poolType: SPECIAL }] } })
      }
      if (url.pathname === '/api/record/char') {
        return json({ code: 0, data: { list: [charRow('1004'), charRow('1003')], hasMore: false } })
      }
      if (url.pathname === '/api/record/weapon/pool') return json({ code: 0, data: [] })
      throw new Error(`unexpected path ${url.pathname}`)
    }, calls)
    const result = await fetchEndfieldHistory({
      appId: 'test',
      url: LINK,
      mode: 'full',
      uid: UID,
      serverId: SERVER,
      checkpoints: [{ ...own, key: 'bad' } as EndfieldHistoryCheckpoint],
      fetchImpl,
      requestDelayMs: 0,
      retries: 0,
      now: () => NOW
    })
    expect(result.records).toHaveLength(2)

    await expect(fetchEndfieldHistory({
      appId: 'test',
      url: LINK,
      mode: 'incremental',
      uid: UID,
      serverId: SERVER,
      checkpoints: [own, own],
      fetchImpl,
      requestDelayMs: 0,
      retries: 0
    })).rejects.toMatchObject({ code: 'checkpoint' })
  })
})

describe('fetchEndfieldHistory response and transport safety', () => {
  it('maps 40100 and unknown business codes to safe Chinese errors without echoing the token', async () => {
    const auth = await expectError(fetchFrom(() => json({
      code: 40100,
      msg: `Token is invalid ${TOKEN}`,
      data: {}
    })))
    expect(auth.code).toBe('auth')
    expect(auth.message).toContain('失效')
    expectSafe(auth)

    const business = await expectError(fetchFrom(() => json({
      code: 12345,
      msg: `token=${TOKEN} <script>`,
      data: {}
    })))
    expect(business.code).toBe('business')
    expect(business.message).toContain('12345')
    expectSafe(business)

    const rateLimited = await expectError(fetchFrom(() => json({
      code: 42900,
      msg: 'too many requests',
      data: {}
    })))
    expect(rateLimited.code).toBe('rate-limit')
    expect(rateLimited.message).toContain('频繁')
    expectSafe(rateLimited)
  })

  it.each([
    { status: 400, code: 'invalid-link', text: 'Bad Request' },
    { status: 401, code: 'auth', text: 'Unauthorized' },
    { status: 403, code: 'auth', text: 'Forbidden' },
    { status: 404, code: 'http', text: 'Not Found' },
    { status: 429, code: 'rate-limit', text: 'Too Many Requests' },
    { status: 502, code: 'network', text: 'Bad Gateway' }
  ] as const)('rejects HTTP $status safely', async ({ status, code, text }) => {
    const error = await expectError(fetchFrom(() => new Response(text, { status })))
    expect(error.code).toBe(code)
    expect(error.status).toBe(status)
    expectSafe(error)
  })

  it('rejects malformed JSON, oversized responses and invalid envelopes', async () => {
    const invalidJson = await expectError(fetchFrom(() => new Response('{', {
      headers: { 'content-type': 'application/json' }
    })))
    expect(invalidJson.code).toBe('invalid-response')
    expectSafe(invalidJson)

    const oversized = await expectError(fetchFrom(() => new Response('{}', {
      headers: {
        'content-type': 'application/json',
        'content-length': String(4 * 1024 * 1024 + 1)
      }
    })))
    expect(oversized.code).toBe('too-large')
    expectSafe(oversized)

    const streamedOversize = await expectError(fetchFrom(() => {
      const chunk = new Uint8Array(4 * 1024 * 1024 + 1)
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(chunk)
          controller.close()
        }
      })
      return new Response(body, { headers: { 'content-type': 'application/json' } })
    }))
    expect(streamedOversize.code).toBe('too-large')
    expectSafe(streamedOversize)

    const invalidEnvelope = await expectError(fetchFrom(() => json({ code: 0, data: null })))
    expect(invalidEnvelope.code).toBe('invalid-response')
    expectSafe(invalidEnvelope)

    const missingList = await expectError(fetchFrom(() => json({
      code: 0,
      data: { tabs: [{ poolType: SPECIAL }] }
    })))
    expect(missingList.code).toBe('invalid-response')
    expectSafe(missingList)
  })

  it('refuses redirects without retrying and maps them to a safe error', async () => {
    let calls = 0
    const error = await expectError(async () => {
      calls++
      throw new TypeError('unexpected redirect to https://example.invalid/')
    })
    expect(calls).toBe(1)
    expect(error.code).toBe('network')
    expect(error.message).toContain('重定向')
    expectSafe(error)
  })

  it('times out a hung page request', async () => {
    const fetchImpl: FetchImpl = async (_input, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(new DOMException('aborted', 'AbortError'))
      }, { once: true })
    })
    const error = await expectError(fetchImpl, { timeoutMs: 10, retries: 0 })
    expect(error.code).toBe('timeout')
    expect(error.message).toContain('超时')
    expectSafe(error)
  })

  it('times out after headers when the response body stalls', async () => {
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      start() {
        /* keep the stream open without producing a chunk */
      },
      cancel() {
        cancelled = true
      }
    })
    const fetchImpl: FetchImpl = async () => new Response(body, {
      headers: { 'content-type': 'application/json' }
    })
    const error = await expectError(fetchImpl, { timeoutMs: 10, retries: 0 })
    expect(error.code).toBe('timeout')
    expect(cancelled).toBe(true)
    expectSafe(error)
  })

  it('cancels an in-flight request and never advances checkpoints', async () => {
    const controller = new AbortController()
    let begin: (() => void) | undefined
    const began = new Promise<void>((resolve) => {
      begin = resolve
    })
    const fetchImpl: FetchImpl = async (_input, init) => new Promise<Response>((_resolve, reject) => {
      begin?.()
      init?.signal?.addEventListener('abort', () => {
        reject(new DOMException('aborted', 'AbortError'))
      }, { once: true })
    })
    const pending = fetchEndfieldHistory({
      appId: 'test',
      url: LINK,
      mode: 'full',
      uid: UID,
      serverId: SERVER,
      fetchImpl,
      signal: controller.signal,
      requestDelayMs: 0,
      retries: 0
    }).catch((error: unknown) => error)
    await began
    controller.abort()
    const error = await pending
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).name).toBe('AbortError')
  })

  it('honours an already-aborted signal before making a request', async () => {
    const noFetch = vi.fn<FetchImpl>(async () => {
      throw new Error('network must not run after cancellation')
    })
    const controller = new AbortController()
    controller.abort()
    const error = await fetchEndfieldHistory({
      appId: 'test',
      url: LINK,
      mode: 'full',
      uid: UID,
      serverId: SERVER,
      fetchImpl: noFetch,
      signal: controller.signal,
      requestDelayMs: 0,
      retries: 0
    }).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).name).toBe('AbortError')
    expect(noFetch).not.toHaveBeenCalled()
  })

  it('retries a transient 500 but never retries an authentication failure', async () => {
    let metaCalls = 0
    const calls: URL[] = []
    const fetchImpl = fetchFrom((url) => {
      if (url.pathname === '/api/record/char/meta') {
        metaCalls++
        if (metaCalls === 1) return new Response('oops', { status: 500 })
        return json({ code: 0, data: { tabs: [{ poolType: SPECIAL }] } })
      }
      if (url.pathname === '/api/record/char') {
        return json({ code: 0, data: { list: [], hasMore: false } })
      }
      if (url.pathname === '/api/record/weapon/pool') return json({ code: 0, data: [] })
      throw new Error(`unexpected path ${url.pathname}`)
    }, calls)
    const result = await fetchEndfieldHistory({
      appId: 'test',
      url: LINK,
      mode: 'full',
      uid: UID,
      serverId: SERVER,
      fetchImpl,
      requestDelayMs: 0,
      retries: 1,
      now: () => NOW
    })
    expect(result.records).toHaveLength(0)
    expect(metaCalls).toBe(2)

    let authCalls = 0
    const auth = await expectError(async () => {
      authCalls++
      return json({ code: 40100, data: {} })
    }, { retries: 2 })
    expect(auth.code).toBe('auth')
    expect(authCalls).toBe(1)
  })
})

describe('fetchEndfieldHistory pagination and pool isolation', () => {
  function charPageFetch(pages: Array<{ list: unknown[]; hasMore: boolean }>): FetchImpl {
    let index = 0
    return fetchFrom((url) => {
      if (url.pathname === '/api/record/char/meta') {
        return json({ code: 0, data: { tabs: [{ poolType: SPECIAL }] } })
      }
      if (url.pathname === '/api/record/char') {
        const page = pages[index++]
        if (!page) throw new Error('unexpected extra char page')
        return json({ code: 0, data: page })
      }
      if (url.pathname === '/api/record/weapon/pool') return json({ code: 0, data: [] })
      throw new Error(`unexpected path ${url.pathname}`)
    })
  }

  it('requires a character ID on official pulls even when the display name is present', async () => {
    const error = await expectError(charPageFetch([
      { list: [charRow('1003', { charId: '' })], hasMore: false }
    ]))
    expect(error.code).toBe('invalid-response')
    expect(error.message).toContain('干员 ID')
  })

  it('rejects duplicate pages and overlapping cursors', async () => {
    const error = await expectError(charPageFetch([
      { list: [charRow('1003'), charRow('1002')], hasMore: true },
      { list: [charRow('1002'), charRow('1001')], hasMore: false }
    ]))
    expect(error.code).toBe('invalid-response')
    expect(error.message).toContain('游标')
    expectSafe(error)
  })

  it('rejects reverse order within a page', async () => {
    const error = await expectError(charPageFetch([
      { list: [charRow('1002'), charRow('1003')], hasMore: false }
    ]))
    expect(error.code).toBe('invalid-response')
    expect(error.message).toContain('倒序')
    expectSafe(error)
  })

  it('rejects an empty page that still claims more data and a missing hasMore flag', async () => {
    const empty = await expectError(charPageFetch([{ list: [], hasMore: true }]))
    expect(empty.code).toBe('invalid-response')
    expectSafe(empty)

    const missingFlag = await expectError(fetchFrom((url) => {
      if (url.pathname === '/api/record/char/meta') {
        return json({ code: 0, data: { tabs: [{ poolType: SPECIAL }] } })
      }
      if (url.pathname === '/api/record/char') {
        return json({ code: 0, data: { list: [charRow('1002')] } })
      }
      if (url.pathname === '/api/record/weapon/pool') return json({ code: 0, data: [] })
      throw new Error(`unexpected path ${url.pathname}`)
    }))
    expect(missingFlag.code).toBe('invalid-response')
    expectSafe(missingFlag)
  })

  it('never merges records returned for a different explicit character pool', async () => {
    const error = await expectError(fetchFrom((url) => {
      if (url.pathname === '/api/record/char/meta') {
        return json({
          code: 0,
          data: { tabs: [{ poolType: JOINT, poolId: 'char_expected' }] }
        })
      }
      if (url.pathname === '/api/record/char') {
        return json({
          code: 0,
          data: {
            list: [charRow('1002', { poolId: 'char_other', poolName: '其他卡池' })],
            hasMore: false
          }
        })
      }
      if (url.pathname === '/api/record/weapon/pool') return json({ code: 0, data: [] })
      throw new Error(`unexpected path ${url.pathname}`)
    }))
    expect(error.code).toBe('invalid-response')
    expect(error.message).toContain('其他角色卡池')
    expectSafe(error)
  })
})
