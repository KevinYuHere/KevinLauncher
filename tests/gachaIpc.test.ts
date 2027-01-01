import { beforeEach, describe, expect, it, vi } from 'vitest'
import { registerGachaIpc } from '../src/main/ipc/gacha'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  load: vi.fn(),
  scan: vi.fn(),
  add: vi.fn(),
  addWithSync: vi.fn(),
  checkpoints: vi.fn(),
  clear: vi.fn(),
  count: vi.fn(),
  page: vi.fn(),
  exportArchive: vi.fn(),
  sync: vi.fn(),
  stats: vi.fn(),
  broadcast: vi.fn()
}))
vi.mock('electron', () => ({ app: {}, BrowserWindow: {}, dialog: {} }))
vi.mock('../src/main/ipc/access', () => ({
  handleIpc: (channel: string, handler: (...args: unknown[]) => unknown) => mocks.handlers.set(channel, handler)
}))
vi.mock('../src/main/ipc/context', () => ({
  broadcast: mocks.broadcast,
  gacha: {
    clear: mocks.clear, add: mocks.add, addWithSync: mocks.addWithSync, checkpoints: mocks.checkpoints,
    count: mocks.count, page: mocks.page, exportArchive: mocks.exportArchive, stats: mocks.stats
  }
}))
vi.mock('../src/main/services/appStore', () => ({
  AppStore: {
    findApp: async (id: string) => (await mocks.load()).apps.find((a: {id: string}) => a.id === id),
    gameBinding: async (id: string, includeArchive: boolean) => {
      const config = await mocks.load()
      const apps: {id: string}[] = includeArchive ? [...config.apps, ...config.archivedApps ?? []] : config.apps
      const entry = apps.find(a => a.id === id)
      if (!entry) throw new Error('应用不存在')
      return entry
    }
  }
}))
vi.mock('../src/main/gacha/gachaFiles', () => ({ readGachaArchive: vi.fn() }))
vi.mock('../src/main/gacha/urlSource', () => ({ scanWebCache: mocks.scan }))
vi.mock('../src/main/gacha/mihoyo', () => ({ syncMiHoYoGacha: mocks.sync }))

const fixture = {
  id: 'fixture', name: 'fixture', addonId: 'genshin', gameDirectory: null,
  launchMethods: [{ id: 'method', targetPath: 'relative.exe' }], defaultLaunchMethodId: 'method'
}
const petit = { ...fixture, id: 'petit', name: '星布谷地', addonId: 'petitplanet' }
const petitSubmission = {
  uid: '',
  rows: [{
    itemName: '星海物品',
    poolName: '星海唤舟',
    time: '2026-12-04 12:00:00',
    rarity: 5,
    count: 2
  }]
}
const call = async (route: string, ...args: unknown[]) => mocks.handlers.get(route)!(null, ...args)
const result = (overrides: Record<string, unknown> = {}) => ({
  records: [], checkpoints: [], mode: 'incremental', pages: 1, earlyStopped: false, ...overrides
})

beforeEach(() => {
  vi.resetAllMocks()
  mocks.handlers.clear()
  mocks.load.mockResolvedValue({ apps: [fixture] })
  mocks.checkpoints.mockResolvedValue([])
  mocks.addWithSync.mockResolvedValue(0)
  mocks.add.mockResolvedValue(0)
  mocks.count.mockResolvedValue(0)
  registerGachaIpc()
})

describe('gacha IPC admission', () => {
  it('refuses to clear a UID during an in-flight history sync for that game', async () => {
    registerGachaIpc(id => id === fixture.id)
    await expect(call('gacha:clear', fixture.id, '["genshin","42",null]')).rejects.toThrow('正在获取')
    expect(mocks.clear).not.toHaveBeenCalled()
  })

  it('does not scan the launcher directory when the app has no absolute game path', async () => {
    await expect(call('gacha:scanUrl', fixture.id)).resolves.toBeNull()
    expect(mocks.scan).not.toHaveBeenCalled()
  })

  it('keeps a removed app’s retained history out of public clear, export and page operations', async () => {
    for (const route of ['gacha:clear', 'gacha:export', 'gacha:page']) {
      await expect(call(route, 'removed')).rejects.toThrow('应用不存在')
    }
    expect(mocks.clear).not.toHaveBeenCalled()
    expect(mocks.exportArchive).not.toHaveBeenCalled()
    expect(mocks.page).not.toHaveBeenCalled()
  })

  it('admits read-only history from the archive and blocks foreign groups or deletion', async () => {
    mocks.load.mockResolvedValue({ apps: [], archivedApps: [fixture] })
    await call('gacha:page',fixture.id,'["genshin","42","301"]',false,0,5)
    expect(mocks.page).toHaveBeenCalledWith(fixture.id,'["genshin","42","301"]',false,0,40,5)
    await expect(call('gacha:page',fixture.id,'["zzz","42","2"]',false,0)).rejects.toThrow('已过期')
    await expect(call('gacha:clear',fixture.id,'["genshin","42",null]')).rejects.toThrow('应用不存在')
    expect(mocks.clear).not.toHaveBeenCalled()
  })

  it('rejects history from a fetch whose associated game changed before persistence', async () => {
    mocks.load.mockResolvedValueOnce({ apps: [fixture] })
      .mockResolvedValueOnce({ apps: [{ ...fixture, addonId: 'starrail' }] })
    mocks.sync.mockResolvedValue(result())
    await expect(call('gacha:updateMiHoYo', fixture.id, 'fixture')).rejects.toThrow('已变更')
    expect(mocks.addWithSync).not.toHaveBeenCalled()
  })

  it('persists records and confirmed boundaries together in incremental mode by default', async () => {
    const checkpoint = {
      game: 'genshin', uid: '100000001', pool: '301', boundaryId: '900',
      completedAt: 1, pages: 2
    }
    mocks.checkpoints.mockResolvedValue([checkpoint])
    mocks.sync.mockResolvedValue(result({
      records: [{ id: 'genshin:100000001:901' }], checkpoints: [{ ...checkpoint, boundaryId: '901' }],
      pages: 2, earlyStopped: true
    }))
    mocks.addWithSync.mockResolvedValue(1)
    mocks.count.mockResolvedValue(7)

    const answer = await call('gacha:updateMiHoYo', fixture.id, 'fixture', undefined) as {
      added: number; total: number; message: string
    }
    expect(mocks.sync).toHaveBeenCalledWith('genshin', 'fixture', fixture.id,
      expect.objectContaining({ mode: 'incremental', checkpoints: [checkpoint] }))
    expect(mocks.addWithSync).toHaveBeenCalledWith(fixture.id,
      [{ id: 'genshin:100000001:901' }], [expect.objectContaining({ boundaryId: '901' })])
    expect(answer).toMatchObject({ added: 1, total: 7 })
    expect(answer.message).toContain('已到可信边界')
  })

  it('uses a full traversal on request without reading incremental checkpoints', async () => {
    mocks.sync.mockResolvedValue(result({ mode: 'full', pages: 4 }))
    await call('gacha:updateMiHoYo', fixture.id, 'fixture', 'full')
    expect(mocks.checkpoints).not.toHaveBeenCalled()
    expect(mocks.sync).toHaveBeenCalledWith('genshin', 'fixture', fixture.id,
      expect.objectContaining({ mode: 'full', checkpoints: [] }))
  })

  it('does not persist records or move a checkpoint when the fetch fails', async () => {
    mocks.sync.mockRejectedValue(new Error('抽卡接口请求过快，请稍后重试'))
    await expect(call('gacha:updateMiHoYo', fixture.id, 'fixture')).rejects.toThrow('请求过快')
    expect(mocks.addWithSync).not.toHaveBeenCalled()
    expect(mocks.add).not.toHaveBeenCalled()
  })

  it('rejects an unknown sync mode before making a request', async () => {
    await expect(call('gacha:updateMiHoYo', fixture.id, 'fixture', 'everything')).rejects.toThrow('同步方式')
    expect(mocks.sync).not.toHaveBeenCalled()
  })

  it('saves only Petit Planet manual rows and returns fresh stats', async () => {
    mocks.load.mockResolvedValue({ apps: [petit] })
    mocks.add.mockResolvedValue(1)
    const stats = {
      total: 3,
      rankCounts: { '5': 1 },
      topRank: 0,
      secondRank: null,
      pools: [],
      lastUpdated: '2026-12-04 12:00:00'
    }
    mocks.stats.mockResolvedValue(stats)

    const answer = await call('gacha:savePetitManual', petit.id, petitSubmission) as {
      added: number
      total: number
      stats: typeof stats
      message: string
    }
    expect(mocks.add).toHaveBeenCalledTimes(1)
    const [appId, records] = mocks.add.mock.calls[0] as [string, Record<string, unknown>[]]
    expect(appId).toBe(petit.id)
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      game: 'petitplanet',
      itemName: '星海物品',
      bannerName: '星海唤舟',
      time: '2026-12-04 12:00:00',
      rankType: 5,
      count: 2
    })
    expect(mocks.stats).toHaveBeenCalledWith(petit.id, 'petitplanet')
    expect(mocks.broadcast).toHaveBeenCalledWith('gacha:changed', petit.id)
    expect(answer).toMatchObject({ added: 1, total: 3, stats })
    expect(answer.message).toContain('当前共 3 条')
  })

  it('refuses another game, Identity V or malformed rows at the manual entry boundary', async () => {
    for (const addonId of ['endfield', 'identityv', 'genshin']) {
      const app = { ...fixture, id: `app-${addonId}`, addonId }
      mocks.load.mockResolvedValueOnce({ apps: [app] })
      await expect(call('gacha:savePetitManual', app.id, petitSubmission)).rejects.toThrow()
    }
    expect(mocks.add).not.toHaveBeenCalled()
    expect(mocks.broadcast).not.toHaveBeenCalled()

    mocks.load.mockResolvedValue({ apps: [petit] })
    await expect(call('gacha:savePetitManual', petit.id, { rows: [] })).rejects.toThrow('至少')
    expect(mocks.add).not.toHaveBeenCalled()
    expect(mocks.broadcast).not.toHaveBeenCalled()
  })
})
