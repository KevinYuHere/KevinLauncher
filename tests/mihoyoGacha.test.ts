import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchMiHoYoGacha, syncMiHoYoGacha, toApiPrefix } from '../src/main/gacha/mihoyo'
import { scanWebCache } from '../src/main/gacha/urlSource'
import type { GachaRecord } from '../src/shared/types'

const rawAuth = 'demonstration%2btoken%3D%25~'
const genshin = 'https://webstatic.mihoyo.com/hk4e/event/e20190909gacha-v3/index.html'
const tempDirs = new Set<string>()
const clock = vi.hoisted(() => ({ now: 0 }))
vi.mock('node:timers/promises', async importOriginal => ({
  ...await importOriginal<typeof import('node:timers/promises')>(),
  setTimeout: async (delay: number, _value: unknown, options: { signal?: AbortSignal }) => {
    options.signal?.throwIfAborted()
    clock.now += delay
  }
}))

beforeEach(() => {
  clock.now += 300_000
  vi.spyOn(performance, 'now').mockImplementation(() => clock.now)
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await Promise.all([...tempDirs].map(path => fs.rm(path, { recursive: true, force: true })))
  tempDirs.clear()
})

describe('MiHoYo history links', () => {
  it.each([
    ['genshin', genshin, 'https://public-operation-hk4e.mihoyo.com/gacha_info/api/getGachaLog'],
    ['starrail', 'https://gs.hoyoverse.com/hkrpg/event/e20211215gacha-v2/index.html',
      'https://public-operation-hkrpg-sg.hoyoverse.com/common/gacha_record/api/getGachaLog'],
    ['zzz', 'https://webstatic.mihoyo.com/nap/event/e20230424gacha/index.html',
      'https://public-operation-nap.mihoyo.com/common/gacha_record/api/getGachaLog'],
    ['zzz', 'https://gs.hoyoverse.com/nap/event/e20230424gacha/index.html',
      'https://public-operation-common-sg.hoyoverse.com/common/gacha_record/api/getGachaLog']
  ] as const)('maps the %s record page to the selected region and preserves auth encoding', (game, page, endpoint) => {
    const source = `${page}?page=77&authkey=${rawAuth}&real_gacha_type=3&lang=zh-cn#/log`
    expect(toApiPrefix(game, source)).toBe(`${endpoint}?authkey=${rawAuth}&lang=zh-cn`)
  })

  it('removes encoded paging fields and supports the direct, documented API alias', () => {
    const endpoint = 'https://hk4e-api.mihoyo.com/event/gacha_info/api/getGachaLog'
    const pasted = `${endpoint}?%70age=3&size=25&authkey=${rawAuth}&lang=zh-cn&end_id=123`
    expect(toApiPrefix('genshin', pasted)).toBe(`${endpoint}?authkey=${rawAuth}&lang=zh-cn`)
    expect(toApiPrefix('genshin', `${genshin}?lang=zh-cn#/log?authkey=${rawAuth}`))
      .toContain(`?lang=zh-cn&authkey=${rawAuth}`)
  })

  it.each([
    'https://different.example/gacha_info/api/getGachaLog?authkey=fixture',
    'http://webstatic.mihoyo.com/hk4e/event/e20190909gacha?authkey=fixture',
    'https://user:password@webstatic.mihoyo.com/hk4e/event/e20190909gacha?authkey=fixture',
    'https://public-operation-hk4e.mihoyo.com/not-a-history-endpoint?authkey=fixture',
    `${genshin}?authkey=fixture&authkey=duplicate`,
    `${genshin}?wrong_authkey=fixture`,
    `${genshin}?authkey=fixture&game_biz=hkrpg_cn`
  ])('rejects malformed or nonmatching URLs before sending any request', async url => {
    const request = vi.fn()
    vi.stubGlobal('fetch', request)
    await expect(fetchMiHoYoGacha('genshin', url, 'fixture')).rejects.toThrow()
    expect(request).not.toHaveBeenCalled()
  })
})

const draw = (id: string, uid = '100000001') => ({
  id, uid, item_id: '10032', name: '合成条目', rank_type: '5', time: '2026-11-24 20:01:02'
})
const largeId = 18446744073709551599n
const pageOf20 = (): ReturnType<typeof draw>[] =>
  Array.from({ length: 20 }, (_, index) => draw(String(largeId - BigInt(index))))
const reply = (records: ReturnType<typeof draw>[]): Response =>
  Response.json({ retcode: 0, data: { list: records } })

describe('MiHoYo history sync', () => {
  it('paginates using exact large IDs and preserves the existing record contract', async () => {
    const page = pageOf20()
    const calls: URL[] = []
    vi.stubGlobal('fetch', async (raw: string, init: RequestInit) => {
      expect(init.redirect).toBe('error')
      expect(init.signal).toBeDefined()
      const url = new URL(raw)
      calls.push(url)
      const params = url.searchParams
      if (params.get('gacha_type') !== '100') return reply([])
      if (params.get('page') === '1') return reply(page)
      expect(params.get('end_id')).toBe(page[19].id)
      return reply([page[19], draw(String(largeId - 20n))])
    })
    const steps: number[] = []
    const records = await fetchMiHoYoGacha(
      'genshin', `${genshin}?authkey=${rawAuth}`, 'fixture-app', event => steps.push(event.page)
    )
    expect(calls.map(call => call.searchParams.get('gacha_type'))).toEqual(['100', '100', '200', '301', '302', '500'])
    expect(steps).toEqual([1, 2, 1, 1, 1, 1])
    expect(records).toHaveLength(21)
    expect(records[0]).toEqual({
      id: `genshin:100000001:${largeId}`, appId: 'fixture-app', game: 'genshin', uid: '100000001',
      gachaType: '100', bannerName: '新手祈愿', itemId: '10032', itemName: '合成条目',
      rankType: 5, time: '2026-11-24 20:01:02'
    })
  })

  it('uses the independent ZZZ banner namespace and does not duplicate query parameters', async () => {
    const types: (string | null)[] = []
    vi.stubGlobal('fetch', async (raw: string) => {
      const params = new URL(raw).searchParams
      types.push(params.get('real_gacha_type'))
      expect(params.has('gacha_type')).toBe(false)
      expect(params.getAll('real_gacha_type')).toHaveLength(1)
      return reply([])
    })
    await fetchMiHoYoGacha('zzz',
      `https://public-operation-nap.mihoyo.com/common/gacha_record/api/getGachaLog?gacha_type=5&authkey=${rawAuth}`,
      'fixture-app')
    expect(types).toEqual(['1', '2', '3', '5', '102', '103'])
  })

  it('stops a repeated cursor without fetching later banners', async () => {
    const request = vi.fn(async () => reply(pageOf20()))
    vi.stubGlobal('fetch', request)
    await expect(fetchMiHoYoGacha('genshin', `${genshin}?authkey=${rawAuth}`, 'fixture')).rejects.toThrow('分页')
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('shows HTTP errors and hides authorization or response payloads from messages', async () => {
    const source = `${genshin}?authkey=${rawAuth}`
    vi.stubGlobal('fetch', async () => new Response(rawAuth, { status: 503 }))
    await expect(fetchMiHoYoGacha('genshin', source, 'fixture')).rejects.toThrow('HTTP 503')
    vi.stubGlobal('fetch', async () => Response.json({ retcode: -100, message: rawAuth }))
    const failure = await fetchMiHoYoGacha('genshin', source, 'fixture').catch(error => (error as Error).message)
    expect(failure).toContain('-100')
    expect(failure).not.toContain(rawAuth)
  })

  it('rejects records without losslessly represented IDs', async () => {
    vi.stubGlobal('fetch', async () => Response.json({
      retcode: 0, data: { list: [{ ...draw('1'), id: Number(largeId) }] }
    }))
    await expect(fetchMiHoYoGacha('genshin', `${genshin}?authkey=${rawAuth}`, 'fixture')).rejects.toThrow('无效记录')
  })

  it.each([
    ['starrail', 'https://gs.hoyoverse.com/hkrpg/event/e20211215gacha-v2/index.html'],
    ['zzz', 'https://gs.hoyoverse.com/nap/event/e20230424gacha/index.html']
  ] as const)('keeps named %s pulls with and without an item ID on the same page', async (game, page) => {
    const rows = [draw('2'), { ...draw('1'), item_id: '' }].map(row => ({ ...row, rank_type: '3' }))
    vi.stubGlobal('fetch', vi.fn(async () => reply([])).mockResolvedValueOnce(reply(rows)))
    const result = await syncMiHoYoGacha(game, `${page}?authkey=${rawAuth}`, 'fixture')
    expect(result.records.map(record => [record.id, record.itemId])).toEqual([
      [`${game}:100000001:2`, '10032'], [`${game}:100000001:1`, '']
    ])
    expect(result.checkpoints).toMatchObject([{ game, boundaryId: '2' }])
  })

  it.each([
    { item_id: 'invalid' },
    { item_id: '', name: '   ' },
    { item_id: '', id: '' },
    { item_id: '', uid: '' },
    { item_id: '', rank_type: 'invalid' },
    { item_id: '', time: '' }
  ])('rejects malformed draws with %j', async fields => {
    vi.stubGlobal('fetch', async () => reply([{ ...draw('1'), ...fields }]))
    await expect(syncMiHoYoGacha('genshin', source, 'fixture')).rejects.toThrow('无效记录')
  })
})

type DrawRow = ReturnType<typeof draw>
interface ApiLogEntry {
  type: string
  page: number
  endId: string
}

const history = (count: number, top: number): DrawRow[] =>
  Array.from({ length: count }, (_, index) => draw(String(top - index)))

function stubGenshinApi(
  rows: DrawRow[],
  options: {
    overlap?: boolean
    transform?: (type: string, page: number, rows: DrawRow[]) => DrawRow[]
    fail?: (type: string, page: number) => Response | undefined
  } = {}
): ApiLogEntry[] {
  const log: ApiLogEntry[] = []
  let previous: DrawRow[] = []
  vi.stubGlobal('fetch', async (raw: string) => {
    const url = new URL(raw)
    const type = url.searchParams.get('gacha_type') ?? url.searchParams.get('real_gacha_type') ?? ''
    const page = Number(url.searchParams.get('page'))
    const endId = url.searchParams.get('end_id') ?? '0'
    const all = type === '301' ? rows : []
    const start = endId === '0' ? 0 : all.findIndex((row) => row.id === endId) + 1
    let pageRows = all.slice(start, start + 20)
    if (options.overlap && type === '301' && page > 1 && previous.length) {
      // Real world overlap: repeat the previous page's oldest pull, then
      // continue after its cursor so nothing is omitted.
      pageRows = [previous[previous.length - 1], ...pageRows.slice(0, 19)]
    }
    pageRows = options.transform?.(type, page, pageRows) ?? pageRows
    previous = pageRows
    log.push({ type, page, endId })
    const failure = options.fail?.(type, page)
    return failure ?? reply(pageRows)
  })
  return log
}

const pagesFor = (log: ApiLogEntry[], type = '301'): number =>
  log.filter((entry) => entry.type === type).length

const checkpointFor = (result: Awaited<ReturnType<typeof syncMiHoYoGacha>>, pool = '301') =>
  result.checkpoints.find((checkpoint) => checkpoint.pool === pool)

function merged(previous: GachaRecord[], incoming: GachaRecord[]): GachaRecord[] {
  const map = new Map(previous.map((record) => [record.id, record]))
  for (const record of incoming) map.set(record.id, record)
  return [...map.values()]
}

const source = `${genshin}?authkey=${rawAuth}`

describe('MiHoYo incremental history sync', () => {
  it.each([
    ['genshin', genshin], ['starrail', 'https://gs.hoyoverse.com/hkrpg/event/e20211215gacha-v2/index.html'],
    ['zzz', 'https://gs.hoyoverse.com/nap/event/e20230424gacha/index.html']
  ] as const)('paces %s requests across pools and retries the same limited request', async (game, base) => {
    const calls: { url: string; at: number }[] = []
    const waits: number[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push({ url, at: clock.now })
      if (calls.length === 1) return reply(history(20, 100))
      if (calls.length === 3) return Response.json({ retcode: -110 })
      if (calls.length === 4) return new Response(null, { status: 429, headers: { 'Retry-After': '7' } })
      return reply(calls.length === 5 ? [draw('42')] : [])
    })
    const result = await syncMiHoYoGacha(game, `${base}?authkey=${rawAuth}`, 'fixture', {
      onProgress: info => { if (info.retryAfterSeconds) waits.push(info.retryAfterSeconds) }
    })
    expect(calls[1].at - calls[0].at).toBeGreaterThanOrEqual(600)
    expect(calls[2].at - calls[1].at).toBeGreaterThanOrEqual(600)
    expect(calls[3].at - calls[2].at).toBe(2000)
    expect(calls[4].at - calls[3].at).toBe(7000)
    expect(calls[5].at - calls[4].at).toBeGreaterThan(600)
    expect(calls[2].url).toBe(calls[3].url)
    expect(calls[3].url).toBe(calls[4].url)
    expect(waits).toEqual([2, 7])
    expect(result.pages).toBe(calls.length - 2)
    expect(result.records).toHaveLength(21)
    expect(result.checkpoints).toHaveLength(2)
  })

  it('retries an interrupted later page without advancing the cursor or duplicating records', async () => {
    let limited = true
    const log = stubGenshinApi(history(24, 124), {
      fail(type, page) {
        if (type === '301' && page === 2 && limited) {
          limited = false
          return Response.json({ retcode: -110 })
        }
        return undefined
      }
    })
    const result = await syncMiHoYoGacha('genshin', source, 'fixture', { mode: 'full' })
    expect(log.filter(item => item.type === '301').map(row => row.endId)).toEqual(['0', '105', '105'])
    expect(checkpointFor(result)).toMatchObject({ boundaryId: '124', pages: 2 })
    expect(result.records).toHaveLength(24)
  })

  it('honors a long server cooldown across manual retries without holding the sync open', async () => {
    const request = vi.fn(async () => new Response(null, { status: 429, headers: { 'Retry-After': '120' } }))
    vi.stubGlobal('fetch', request)
    const started = clock.now
    await expect(syncMiHoYoGacha('genshin', source, 'fixture')).rejects.toThrow('请求过快')
    clock.now += 30_000
    await expect(syncMiHoYoGacha('genshin', source, 'fixture')).rejects.toThrow('请求过快')
    expect(request).toHaveBeenCalledOnce()
    expect(clock.now - started).toBe(30_000)
  })

  it('stops on cancellation during cooldown without another request', async () => {
    const controller = new AbortController()
    const request = vi.fn(async () => Response.json({ retcode: -110 }))
    vi.stubGlobal('fetch', request)
    await expect(syncMiHoYoGacha('genshin', source, 'fixture', {
      cancellation: controller.signal,
      onProgress(info) { if (info.retryAfterSeconds) controller.abort() }
    })).rejects.toThrow('已取消')
    expect(request).toHaveBeenCalledOnce()
  })

  it('accepts named Genshin wishes with an empty item_id and uses the pull ID for paging and sync', async () => {
    const wishes = history(21, 1021).map(row => ({ ...row, item_id: '' }))
    const log = stubGenshinApi(wishes)
    const initial = await syncMiHoYoGacha('genshin', source, 'fixture', { mode: 'full' })
    expect(log.filter(entry => entry.type === '301').map(entry => entry.endId)).toEqual(['0', '1002'])
    expect(initial.records).toHaveLength(21)
    expect(initial.records[0]).toMatchObject({
      id: 'genshin:100000001:1021', itemId: '', itemName: '合成条目', rankType: 5
    })
    expect(checkpointFor(initial)?.boundaryId).toBe('1021')

    stubGenshinApi([draw('1022'), ...wishes])
    const update = await syncMiHoYoGacha('genshin', source, 'fixture', { checkpoints: initial.checkpoints })
    expect(update.earlyStopped).toBe(true)
    expect(checkpointFor(update)?.boundaryId).toBe('1022')
    expect(update.records[0].itemId).toBe('10032')
    expect(merged(initial.records, update.records)).toHaveLength(22)
  })

  it('stops at the trusted boundary and merges to the same records as a full traversal', async () => {
    stubGenshinApi(history(50, 1050))
    const initial = await syncMiHoYoGacha('genshin', source, 'fixture')
    const checkpoint = checkpointFor(initial)!
    expect(checkpoint).toMatchObject({ game: 'genshin', uid: '100000001', pool: '301', boundaryId: '1050' })

    const incrementalLog = stubGenshinApi(history(53, 1053))
    const incremental = await syncMiHoYoGacha('genshin', source, 'fixture', {
      checkpoints: initial.checkpoints
    })
    expect(incremental.earlyStopped).toBe(true)
    expect(pagesFor(incrementalLog)).toBe(1)
    expect(incremental.records).toHaveLength(20)
    expect(checkpointFor(incremental)).toMatchObject({ boundaryId: '1053' })

    const fullLog = stubGenshinApi(history(53, 1053))
    const full = await syncMiHoYoGacha('genshin', source, 'fixture', { mode: 'full' })
    expect(full.earlyStopped).toBe(false)
    expect(pagesFor(fullLog)).toBe(3)
    expect(merged(initial.records, incremental.records).map((record) => record.id).sort())
      .toEqual(full.records.map((record) => record.id).sort())
  })

  it('does not treat locally known or imported IDs as a checkpoint', async () => {
    const log = stubGenshinApi(history(80, 1080))
    const result = await syncMiHoYoGacha('genshin', source, 'fixture', { checkpoints: [] })
    expect(result.earlyStopped).toBe(false)
    expect(pagesFor(log)).toBe(5)
    expect(result.records).toHaveLength(80)
  })

  it('keeps paging when a page repeats the previous page and never moves the boundary', async () => {
    stubGenshinApi(history(50, 1050))
    const initial = await syncMiHoYoGacha('genshin', source, 'fixture')
    const incrementalLog = stubGenshinApi(history(80, 1080), { overlap: true })
    const result = await syncMiHoYoGacha('genshin', source, 'fixture', {
      checkpoints: initial.checkpoints
    })
    expect(result.earlyStopped).toBe(false)
    expect(pagesFor(incrementalLog)).toBeGreaterThan(4)
    expect(result.records).toHaveLength(80)
    expect(result.checkpoints).toEqual([])
  })

  it('continues to the oldest page when a page is out of order', async () => {
    stubGenshinApi(history(50, 1050))
    const initial = await syncMiHoYoGacha('genshin', source, 'fixture')
    const log = stubGenshinApi(history(80, 1080), {
      transform: (type, page, rows) => {
        if (type !== '301' || page !== 2) return rows
        const swapped = rows.slice()
        ;[swapped[0], swapped[1]] = [swapped[1], swapped[0]]
        return swapped
      }
    })
    const result = await syncMiHoYoGacha('genshin', source, 'fixture', {
      checkpoints: initial.checkpoints
    })
    expect(result.earlyStopped).toBe(false)
    expect(pagesFor(log)).toBe(5)
    expect(result.records).toHaveLength(80)
    expect(result.checkpoints).toEqual([])
  })

  it('keeps paging past a missing boundary and establishes a new one after a clean full traversal', async () => {
    stubGenshinApi(history(50, 1050))
    const initial = await syncMiHoYoGacha('genshin', source, 'fixture')
    const gapped = [...history(20, 1080), ...history(40, 1040)]
    const log = stubGenshinApi(gapped)
    const result = await syncMiHoYoGacha('genshin', source, 'fixture', {
      checkpoints: initial.checkpoints
    })
    expect(result.earlyStopped).toBe(false)
    expect(pagesFor(log)).toBe(4)
    expect(result.records).toHaveLength(60)
    expect(checkpointFor(result)).toMatchObject({ boundaryId: '1080' })
  })

  it('does not return checkpoints or partial records when a page is rate limited', async () => {
    stubGenshinApi(history(50, 1050))
    const initial = await syncMiHoYoGacha('genshin', source, 'fixture')
    const log = stubGenshinApi(history(80, 1080), {
      fail: (type, page) => type === '301' && page === 2
        ? Response.json({ retcode: -110, message: 'busy' })
        : undefined
    })
    await expect(syncMiHoYoGacha('genshin', source, 'fixture', {
      checkpoints: initial.checkpoints
    })).rejects.toThrow(/请求过快.*已获取 20 条但尚未保存，原有记录已保留/)
    expect(pagesFor(log)).toBe(5)
    expect(log.at(-1)?.page).toBe(2)
  })

  it('ignores incremental boundaries in full mode and traverses to the oldest page', async () => {
    stubGenshinApi(history(50, 1050))
    const initial = await syncMiHoYoGacha('genshin', source, 'fixture')
    const log = stubGenshinApi(history(80, 1080))
    const result = await syncMiHoYoGacha('genshin', source, 'fixture', {
      mode: 'full', checkpoints: initial.checkpoints
    })
    expect(result.earlyStopped).toBe(false)
    expect(pagesFor(log)).toBe(5)
    expect(result.records).toHaveLength(80)
    expect(checkpointFor(result)).toMatchObject({ boundaryId: '1080' })
  })
})

async function cacheFixture(file = 'data_2'): Promise<{ root: string; path: string }> {
  const root = await fs.mkdtemp(join(tmpdir(), 'mihoyo-gacha-test-'))
  tempDirs.add(root)
  const folder = join(root, 'YuanShen_Data', 'webCaches', '1.2.3', 'Cache', 'Cache_Data')
  await fs.mkdir(folder, { recursive: true })
  return { root, path: join(folder, file) }
}

describe('MiHoYo WebView cache', () => {
  it('finds links split across bounded read blocks', async () => {
    const { root, path } = await cacheFixture()
    const link = `${genshin}?authkey=${rawAuth}&game_biz=hk4e_cn#/log`
    const block = 128 * 1024
    const file = Buffer.alloc(block * 2, 0)
    file.write(link, block - 3, 'utf8')
    await fs.writeFile(path, file)
    expect(await scanWebCache(root, 'genshin')).toBe(link)
  })

  it('chooses the newest valid entry across cache layouts without scanning unrelated files', async () => {
    const { root, path } = await cacheFixture('f_1a2b3c')
    const earlier = `${genshin}?authkey=earlier&game_biz=hk4e_cn`
    const newer = `${genshin}?authkey=${rawAuth}&game_biz=hk4e_cn`
    const otherGame = 'https://webstatic.mihoyo.com/nap/event/e20230424gacha/index.html?authkey=unrelated'
    await fs.writeFile(path, `${earlier}\x00${newer}"${otherGame}\x00`)
    await fs.utimes(path, 1000, 1000)
    const corrupt = join(path, '..', 'data_2')
    await fs.writeFile(corrupt, `\u0000${genshin}?authkey=\u0000`)
    await fs.utimes(corrupt, 1200, 1200)
    await fs.writeFile(join(path, '..', 'ignore.txt'), `${genshin}?authkey=outside-format`)
    expect(await scanWebCache(root, 'genshin')).toBe(newer)
    expect(await scanWebCache(root, 'zzz')).toBeNull()
  })
})
