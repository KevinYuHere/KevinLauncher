import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GachaRecord } from '../src/shared/types'
import { registerGachaIpc } from '../src/main/ipc/gacha'
import { decodeGachaArchive, exportGachaArchive } from '../src/main/gacha/gachaFormats'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  load: vi.fn(),
  add: vi.fn(),
  addWithSync: vi.fn(),
  checkpoints: vi.fn(),
  clear: vi.fn(),
  count: vi.fn(),
  page: vi.fn(),
  stats: vi.fn(),
  exportArchive: vi.fn(),
  sync: vi.fn(),
  scan: vi.fn(),
  readArchive: vi.fn(),
  openDialog: vi.fn(),
  saveDialog: vi.fn(),
  broadcast: vi.fn()
}))

vi.mock('electron', () => ({
  app: {},
  BrowserWindow: {},
  dialog: { showOpenDialog: mocks.openDialog, showSaveDialog: mocks.saveDialog }
}))
vi.mock('../src/main/ipc/access', () => ({
  handleIpc: (channel: string, handler: (...args: unknown[]) => unknown) => mocks.handlers.set(channel, handler)
}))
vi.mock('../src/main/ipc/context', () => ({
  broadcast: mocks.broadcast,
  gacha: {
    clear: mocks.clear, add: mocks.add, addWithSync: mocks.addWithSync, checkpoints: mocks.checkpoints,
    count: mocks.count, page: mocks.page, stats: mocks.stats, exportArchive: mocks.exportArchive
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
vi.mock('../src/main/gacha/gachaFiles', () => ({ readGachaArchive: mocks.readArchive }))
vi.mock('../src/main/gacha/urlSource', () => ({ scanWebCache: mocks.scan }))
vi.mock('../src/main/gacha/mihoyo', () => ({ syncMiHoYoGacha: mocks.sync }))
vi.mock('../src/main/gacha/arknights', () => ({
  ArknightsAuthError: class extends Error {},
  fetchArknightsGacha: vi.fn()
}))
vi.mock('../src/main/gacha/hypergryphAuth', () => ({
  cancelHypergryphLogin: vi.fn(),
  loginHypergryphToken: vi.fn(),
  silentHypergryphToken: vi.fn()
}))
vi.mock('../src/main/services/tokenStore', () => ({
  TokenStore: class {
    async get(): Promise<string | null> { return null }
    async set(): Promise<void> {}
    async remove(): Promise<void> {}
  }
}))
vi.mock('../src/main/services/logger', () => ({ log: vi.fn() }))
vi.mock('../src/main/services/atomicFile', () => ({ writeFileAtomic: vi.fn() }))
vi.mock('../src/main/services/gameInstallDirectory', () => ({ gameInstallDirectory: vi.fn(() => null) }))

const base = {
  name: 'fixture', gameDirectory: null,
  launchMethods: [{ id: 'method', targetPath: 'relative.exe' }], defaultLaunchMethodId: 'method'
}
const endfield = { ...base, id: 'endfield-app', addonId: 'endfield' }
const identityv = { ...base, id: 'identityv-app', addonId: 'identityv' }
const call = async (route: string, ...args: unknown[]) => mocks.handlers.get(route)!(null, ...args)

beforeEach(() => {
  vi.resetAllMocks()
  mocks.handlers.clear()
  mocks.load.mockResolvedValue({ apps: [endfield, identityv] })
  mocks.add.mockResolvedValue(1)
  mocks.count.mockResolvedValue(1)
  mocks.readArchive.mockResolvedValue([])
  registerGachaIpc()
})

describe('new game and Identity V gacha admission', () => {
  it('never exposes Identity V gacha through any read or write route', async () => {
    const blocked: [string, ...unknown[]][] = [
      ['gacha:stats', identityv.id],
      ['gacha:page', identityv.id, '["identityv","0","fixture"]', false, 0],
      ['gacha:clear', identityv.id],
      ['gacha:updateMiHoYo', identityv.id, 'https://fixture.invalid/gacha'],
      ['gacha:loginArknights', identityv.id],
      ['gacha:savePetitManual', identityv.id, {}],
      ['gacha:export', identityv.id],
      ['gacha:import', identityv.id]
    ]
    for (const [route, ...args] of blocked) {
      await expect(call(route, ...args)).rejects.toThrow('第五人格不提供抽卡记录')
    }
    // The cache scanner has no Identity V branch at all; make sure it never
    // reaches the scanner or reports a captured URL.
    await expect(call('gacha:scanUrl', identityv.id)).resolves.toBeNull()
    expect(mocks.scan).not.toHaveBeenCalled()
    expect(mocks.stats).not.toHaveBeenCalled()
    expect(mocks.page).not.toHaveBeenCalled()
    expect(mocks.clear).not.toHaveBeenCalled()
    expect(mocks.add).not.toHaveBeenCalled()
    expect(mocks.exportArchive).not.toHaveBeenCalled()
    expect(mocks.openDialog).not.toHaveBeenCalled()
    expect(mocks.saveDialog).not.toHaveBeenCalled()
    expect(mocks.broadcast).not.toHaveBeenCalled()
  })

  it('does not let the miHoYo sync path run for Endfield', async () => {
    await expect(call('gacha:updateMiHoYo', endfield.id, 'fixture')).rejects.toThrow('不是米哈游游戏')
    expect(mocks.sync).not.toHaveBeenCalled()
  })

  it('imports a player-selected Endfield file with the bound game hint', async () => {
    mocks.openDialog.mockResolvedValue({ canceled: false, filePaths: ['C:/fixture.json'] })
    mocks.readArchive.mockResolvedValue([{ id: 'endfield:1:x' }])
    await expect(call('gacha:import', endfield.id)).resolves.toBe(1)
    expect(mocks.readArchive).toHaveBeenCalledWith('C:/fixture.json', endfield.id, 'endfield')
    expect(mocks.add).toHaveBeenCalledWith(endfield.id, [{ id: 'endfield:1:x' }])
    expect(mocks.broadcast).toHaveBeenCalledWith('gacha:changed', endfield.id)
  })

  it('rejects an import when the app game changes before persistence', async () => {
    mocks.openDialog.mockResolvedValue({ canceled: false, filePaths: ['C:/fixture.json'] })
    mocks.readArchive.mockResolvedValue([{ id: 'endfield:1:x' }])
    mocks.load.mockResolvedValueOnce({ apps: [endfield] })
      .mockResolvedValueOnce({ apps: [{ ...endfield, addonId: 'nte' }] })
    await expect(call('gacha:import', endfield.id)).rejects.toThrow('已变更')
    expect(mocks.add).not.toHaveBeenCalled()
  })
})

describe('record format boundaries', () => {
  const uigfDocument = {
    info: { version: 'v4.2' },
    hk4e: [{
      uid: '1000',
      timezone: 8,
      list: [{
        id: '1', item_id: 'item', time: '2026-01-01 00:00:00',
        gacha_type: '301', uigf_gacha_type: '301', rank_type: '5'
      }]
    }]
  }

  it('keeps UIGF exclusive to the three miHoYo games and native for every other game', () => {
    const records = decodeGachaArchive(JSON.stringify(uigfDocument), 'test', 'genshin')
    expect(exportGachaArchive(records, 'test').format).toBe('uigf')

    for (const game of ['arknights', 'petitplanet', 'endfield', 'nte'] as const) {
      const record: GachaRecord = {
        id: `${game}:100:1`, appId: 'test', game, uid: '100',
        gachaType: game === 'arknights' ? 'normal' : game === 'endfield' ? 'character'
          : game === 'nte' ? 'monopoly' : 'manual',
        bannerName: '', itemId: 'item', itemName: 'item', rankType: 0,
        time: '2026-01-01 00:00:00'
      }
      const archive = exportGachaArchive([record], 'test')
      expect(archive.format).toBe('native')
      const document = JSON.parse(archive.text)
      expect(document.info).toBeUndefined()
      expect(document.hk4e).toBeUndefined()
      expect(decodeGachaArchive(archive.text, 'test', game)).toHaveLength(1)
    }
  })

  it('keeps a UID-less and order-less old Arknights native record readable', () => {
    const legacy = {
      info: { export_app: 'KevinLauncher', uigf_version: 'v4.0' },
      hk4e: [{
        id: 'prior-char-id', game: 'arknights', gachaType: 'normal',
        rankType: 4, time: '2026-01-01 00:00:00'
      }]
    }
    const [record] = decodeGachaArchive(JSON.stringify(legacy), 'test', 'arknights')
    expect(record).toMatchObject({ uid: '', id: 'prior-char-id', seq: undefined })
    expect(exportGachaArchive([record], 'test').format).toBe('native')
  })

  it('rejects UIGF for new games and a new-game file imported as another game', () => {
    for (const game of ['petitplanet', 'endfield', 'nte'] as const) {
      expect(() => decodeGachaArchive(JSON.stringify(uigfDocument), 'test', game)).toThrow('UIGF')
    }

    const nteDocument = {
      info: { schema: 'nte-gacha-export', schema_version: '2.1' },
      nte: {
        list: [{
          record_id: 'a'.repeat(64), source_order: 0, record_type: 'monopoly',
          time: '2026-01-01 00:00:00', pool_id: 'pool', item_id: 'item'
        }]
      }
    }
    expect(() => decodeGachaArchive(JSON.stringify(nteDocument), 'test', 'endfield')).toThrow('异环')

    const endfieldDocument = { '1767225600': { p: 'pool', c: [['item', 5]] } }
    expect(() => decodeGachaArchive(JSON.stringify(endfieldDocument), 'test', 'nte')).toThrow('终末地')

    const endfieldNative = {
      format: 'kevinlauncher-gacha',
      version: 1,
      records: [{
        id: 'endfield:100:1', game: 'endfield', uid: '100', gachaType: 'character',
        time: '2026-01-01 00:00:00', rankType: 5
      }]
    }
    expect(() => decodeGachaArchive(JSON.stringify(endfieldNative), 'test', 'nte')).toThrow()
  })
})
