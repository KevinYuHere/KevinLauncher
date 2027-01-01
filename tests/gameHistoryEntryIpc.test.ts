import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GachaRecord } from '../src/shared/types'
import type {
  GameHistoryScreenshotConfirmation,
  GameHistoryScreenshotPreview
} from '../src/shared/gameHistoryImport'
import type {
  EndfieldHistoryCheckpoint,
  EndfieldHistoryResult
} from '../src/main/gacha/endfieldHistoryApi'
import type {
  ScreenshotHistoryConfirmation,
  ScreenshotHistoryPreview
} from '../src/main/gacha/screenshotHistoryTypes'
import { EndfieldHistoryError } from '../src/main/gacha/endfieldHistoryApi'
import { parseStoredState, validateEndfieldSyncState } from '../src/main/gacha/endfieldSyncState'
import { historyBusy, registerGameHistoryImportIpc } from '../src/main/ipc/gameHistoryImport'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  root: '',
  loadApps: vi.fn(),
  gachaList: vi.fn(),
  gachaAdd: vi.fn(),
  gachaCount: vi.fn(),
  broadcast: vi.fn(),
  log: vi.fn(),
  openDialog: vi.fn(),
  fromWebContents: vi.fn(() => null),
  fetchEndfield: vi.fn(),
  analyzeScreenshots: vi.fn(),
  buildScreenshotRecords: vi.fn()
}))

vi.mock('electron', () => ({
  app: { getPath: () => mocks.root },
  BrowserWindow: { fromWebContents: mocks.fromWebContents },
  dialog: { showOpenDialog: mocks.openDialog }
}))
vi.mock('../src/main/ipc/access', () => ({
  handleIpc: (channel: string, handler: (...args: unknown[]) => unknown) => mocks.handlers.set(channel, handler)
}))
vi.mock('../src/main/ipc/context', () => ({
  broadcast: mocks.broadcast,
  gacha: { list: mocks.gachaList, add: mocks.gachaAdd, count: mocks.gachaCount }
}))
vi.mock('../src/main/services/appStore', () => ({
  AppStore: { load: mocks.loadApps },
  requireApp: (config: { apps: { id: string }[] }, id: string) => {
    const entry = config.apps.find((app) => app.id === id)
    if (!entry) throw new Error('应用不存在')
    return entry
  }
}))
vi.mock('../src/main/services/logger', () => ({ log: mocks.log }))
vi.mock('../src/main/gacha/endfieldHistoryApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/gacha/endfieldHistoryApi')>()
  return { ...actual, fetchEndfieldHistory: mocks.fetchEndfield }
})
vi.mock('../src/main/gacha/screenshotHistory', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/gacha/screenshotHistory')>()
  return {
    ...actual,
    analyzeScreenshotHistory: mocks.analyzeScreenshots,
    buildScreenshotHistoryRecords: mocks.buildScreenshotRecords
  }
})
vi.mock('../src/main/gacha/screenshotHistoryOcr', () => ({
  ScreenshotHistoryOcrError: class ScreenshotHistoryOcrError extends Error {}
}))

const ENDFIELD_ID = 'endfield-app'
const NTE_ID = 'nte-app'
const IDENTITYV_ID = 'identityv-app'
const GENSHIN_ID = 'genshin-app'
const TOKEN = 'fixture-token-never-log'
const URL = `https://ef-webview.hypergryph.com/page/gacha_char?u8_token=${TOKEN}&server=2&lang=zh-cn`
const UID = 'role-1'
const SERVER = '2'
const ACCOUNT_KEY = JSON.stringify(['endfield', UID, SERVER])

const apps = {
  endfield: { id: ENDFIELD_ID, name: '终末地', addonId: 'endfield' },
  nte: { id: NTE_ID, name: '异环', addonId: 'nte' },
  identityv: { id: IDENTITYV_ID, name: '第五人格', addonId: 'identityv' },
  genshin: { id: GENSHIN_ID, name: '原神', addonId: 'genshin' }
}
const config = { apps: Object.values(apps) }

function event(senderId = 1): unknown {
  return { sender: { id: senderId } }
}

async function call(route: string, args: unknown[], senderId = 1): Promise<unknown> {
  const handler = mocks.handlers.get(route)
  if (!handler) throw new Error(`missing handler ${route}`)
  return handler(event(senderId), ...args)
}

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

async function waitUntil(predicate: () => boolean): Promise<void> {
  for (let index = 0; index < 200; index++) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  throw new Error('condition was not reached')
}

function endfieldRecord(seq = '10'): GachaRecord {
  return {
    id: `endfield:${UID}:character:pool-1:${seq}`,
    appId: ENDFIELD_ID,
    game: 'endfield',
    uid: UID,
    gachaType: 'character',
    poolId: 'pool-1',
    bannerName: '角色池',
    itemId: 'char_1',
    itemName: '六星干员',
    rankType: 6,
    time: '2026-12-02 00:00:00',
    seq
  }
}

function checkpoint(boundarySeqId = '10'): EndfieldHistoryCheckpoint {
  return {
    version: 1,
    game: 'endfield',
    accountKey: ACCOUNT_KEY,
    uid: UID,
    serverId: SERVER,
    category: 'character',
    poolType: 'E_CharacterGachaPoolType_Special',
    poolId: 'pool-1',
    key: JSON.stringify(['endfield', UID, SERVER, 'character', 'E_CharacterGachaPoolType_Special', 'pool-1', []]),
    boundarySeqId,
    completedAt: 1_760_000_000_000,
    pages: 1
  }
}

function endfieldResult(records: GachaRecord[] = [endfieldRecord()]): EndfieldHistoryResult {
  return {
    account: { game: 'endfield', uid: UID, serverId: SERVER, key: ACCOUNT_KEY },
    records,
    checkpoints: [checkpoint()]
  }
}

const FINGERPRINT = 'a'.repeat(64)

function screenshotPreview(batchId = 'batch-1', fingerprint = FINGERPRINT): ScreenshotHistoryPreview {
  const times = [
    '2026-04-23 14:38:01',
    '2026-04-23 14:38:01',
    '2026-04-23 14:38:02',
    '2026-04-23 14:38:03',
    '2026-04-23 14:38:04'
  ]
  return {
    format: 'kevinlauncher-screenshot-history-preview',
    version: 1,
    batchId,
    game: 'nte',
    profileId: 'nte-history-v1',
    sources: [{
      sourceIndex: 0,
      fingerprint,
      mediaType: 'png',
      width: 1920,
      height: 1080,
      bytes: 1024,
      pageNumber: 1,
      pageTotal: 1,
      rowCount: 5,
      ocrLanguage: 'zh-Hans-CN'
    }],
    rows: times.map((time, position) => ({
      key: `${fingerprint}:${position}`,
      fingerprint,
      sourceIndex: 0,
      pageNumber: 1,
      pageTotal: 1,
      position,
      kind: 'pull',
      itemName: position === 1 ? '音希' : `物品${position + 1}`,
      count: position === 4 ? 2 : 1,
      time,
      rankType: 0,
      uid: '',
      category: null,
      poolName: null,
      review: {
        itemName: false,
        count: false,
        rank: true,
        uid: true,
        category: true,
        pool: true
      }
    })),
    issues: [],
    completeness: {
      rowsPerPage: 5,
      pagesSeen: [1],
      pagesTotal: 1,
      missingPages: [],
      duplicatePages: [],
      pageSetComplete: true,
      pityComputable: false,
      pityNote: '截图不含官方保底契约。'
    },
    canFinalize: true,
    requiresAcknowledgement: false,
    notes: []
  }
}

function screenshotRecords(preview: ScreenshotHistoryPreview): GachaRecord[] {
  return preview.rows.map((row) => ({
    id: `nte::screenshot:${row.fingerprint}:${row.position}`,
    appId: NTE_ID,
    game: 'nte',
    uid: '100',
    gachaType: 'monopoly',
    poolId: 'nte:screenshot:fixture',
    bannerName: '限定棋盘',
    itemId: '',
    itemName: row.itemName,
    rankType: 0,
    time: row.time,
    count: row.count ?? 1
  }))
}

function screenshotConfirmation(preview: ScreenshotHistoryPreview): Record<string, unknown> {
  return {
    uid: '100',
    category: 'monopoly',
    poolName: '限定棋盘',
    rankType: 0,
    rows: Object.fromEntries(preview.rows.map((row) => [row.key, {
      itemName: row.itemName,
      time: row.time,
      count: row.count ?? 1,
      rankType: 0,
      uid: '100',
      category: 'monopoly',
      poolName: '限定棋盘'
    }]))
  }
}

const store = new Map<string, GachaRecord[]>()

function recordsInStore(appId: string): GachaRecord[] {
  return store.get(appId) ?? []
}

/** Make gacha.list observe records that gacha.add previously accepted. */
function seedStore(appId: string, records: readonly GachaRecord[]): void {
  store.set(appId, records.map((record) => ({ ...record })))
}

function installStoreMocks(): void {
  mocks.gachaList.mockImplementation(async (appId: string) =>
    recordsInStore(appId).map((record) => ({ ...record })))
  mocks.gachaAdd.mockImplementation(async (appId: string, records: GachaRecord[]) => {
    const known = new Set(recordsInStore(appId).map((record) => record.id))
    const fresh = records.filter((record) => !known.has(record.id))
    if (fresh.length > 0) seedStore(appId, [...recordsInStore(appId), ...fresh])
    return fresh.length
  })
  mocks.gachaCount.mockImplementation(async (appId: string) => recordsInStore(appId).length)
}

beforeEach(async () => {
  vi.resetAllMocks()
  mocks.handlers.clear()
  store.clear()
  mocks.root = await fs.mkdtemp(join(tmpdir(), 'kl-game-history-'))
  mocks.loadApps.mockResolvedValue(config)
  installStoreMocks()
  mocks.openDialog.mockResolvedValue({ canceled: true, filePaths: [] })
  mocks.fetchEndfield.mockResolvedValue(endfieldResult())
  mocks.analyzeScreenshots.mockResolvedValue(screenshotPreview())
  mocks.buildScreenshotRecords.mockImplementation((preview: ScreenshotHistoryPreview) => screenshotRecords(preview))
  registerGameHistoryImportIpc()
})

afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(mocks.root, { recursive: true, force: true })
})

describe('Endfield history entry IPC', () => {
  it('validates the entire checkpoint file for backups while live sync can skip damaged entries', () => {
    const good = checkpoint()
    const account = { accountKey: ACCOUNT_KEY, uid: UID, serverId: SERVER, savedAt: 123, checkpoints: [good] }
    const state = {
      version: 1, game: 'endfield', appId: ENDFIELD_ID, recordsDigest: 'a'.repeat(64),
      recordsCount: 1, accounts: [account]
    }
    expect(() => validateEndfieldSyncState(state, ENDFIELD_ID)).not.toThrow()
    expect(() => validateEndfieldSyncState(state, 'different-app')).toThrow()
    expect(() => validateEndfieldSyncState({ ...state, accounts: [account, account] }, ENDFIELD_ID)).toThrow()
    for (const malformed of [null, { ...good, serverId: '9' }, { ...good, key: 'wrong-scope' }]) {
      const altered = { ...state, accounts: [{ ...account, checkpoints: [good, malformed] }] }
      expect(parseStoredState(altered, ENDFIELD_ID)?.accounts[0].checkpoints[0]).toEqual(good)
      expect(() => validateEndfieldSyncState(altered, ENDFIELD_ID)).toThrow()
    }
  })
  it('rejects other games (including Identity V) before any official request', async () => {
    for (const appId of [IDENTITYV_ID, GENSHIN_ID, NTE_ID]) {
      await expect(call('gameHistory:endfield:sync', [appId, {
        url: URL, uid: UID, serverId: SERVER, mode: 'incremental'
      }])).rejects.toThrow()
    }
    expect(mocks.fetchEndfield).not.toHaveBeenCalled()
    expect(mocks.gachaAdd).not.toHaveBeenCalled()
  })

  it('requires explicit role and server ids and never substitutes the server for the role', async () => {
    await expect(call('gameHistory:endfield:sync', [ENDFIELD_ID, {
      url: URL, uid: '', serverId: SERVER, mode: 'incremental'
    }])).rejects.toThrow('角色 ID')
    await expect(call('gameHistory:endfield:sync', [ENDFIELD_ID, {
      url: URL, uid: UID, serverId: '', mode: 'incremental'
    }])).rejects.toThrow('区服 ID')
    await expect(call('gameHistory:endfield:sync', [ENDFIELD_ID, {
      url: URL, uid: UID, serverId: SERVER, mode: 'other'
    }])).rejects.toThrow('增量或完整同步')
    expect(mocks.fetchEndfield).not.toHaveBeenCalled()

    await call('gameHistory:endfield:sync', [ENDFIELD_ID, {
      url: URL, uid: UID, serverId: SERVER, mode: 'incremental'
    }])
    expect(mocks.fetchEndfield).toHaveBeenCalledWith(expect.objectContaining({
      appId: ENDFIELD_ID,
      uid: UID,
      serverId: SERVER,
      url: URL,
      mode: 'incremental'
    }))
  })

  it('stores fetched records atomically and saves a checkpoint sidecar without token or URL', async () => {
    const record = endfieldRecord()
    const result = endfieldResult([record])
    const before: GachaRecord[] = []
    mocks.gachaList.mockResolvedValueOnce(before).mockResolvedValueOnce([]).mockResolvedValue([record])
    mocks.gachaAdd.mockResolvedValue(1)
    mocks.fetchEndfield.mockResolvedValue(result)

    const response = await call('gameHistory:endfield:sync', [ENDFIELD_ID, {
      url: URL, uid: UID, serverId: SERVER, mode: 'incremental'
    }])
    expect(response).toMatchObject({
      ok: true,
      added: 1,
      fetched: { character: 1, weapon: 0 },
      total: 1,
      checkpointSaved: true
    })
    expect(mocks.gachaAdd).toHaveBeenCalledWith(ENDFIELD_ID, [record], {
      online: true, account: JSON.stringify(['endfield',UID,SERVER])
    })
    expect(mocks.broadcast).toHaveBeenCalledWith('gacha:changed', ENDFIELD_ID)
    expect(mocks.broadcast).toHaveBeenCalledWith('gameHistory:progress', expect.objectContaining({
      source: 'endfield', phase: 'saving'
    }))

    const statePath = join(mocks.root, 'gacha', 'endfield-sync', `${ENDFIELD_ID}.json`)
    const state = JSON.parse(await fs.readFile(statePath, 'utf8')) as Record<string, unknown>
    expect(state).toMatchObject({ version: 1, game: 'endfield', appId: ENDFIELD_ID })
    expect(JSON.stringify(state)).not.toContain(TOKEN)
    expect(JSON.stringify(state)).not.toContain('https://')
    expect(JSON.stringify(mocks.log.mock.calls)).not.toContain(TOKEN)
    expect(JSON.stringify(mocks.broadcast.mock.calls)).not.toContain(TOKEN)
    expect(JSON.stringify(response)).not.toContain(TOKEN)
    expect(JSON.stringify(response)).not.toContain('u8_token')
  })

  it('uses a saved checkpoint for the next incremental read and skips it when records changed', async () => {
    const record = endfieldRecord()
    const stored = endfieldResult([record])
    mocks.gachaList.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValue([record])
    mocks.gachaAdd.mockResolvedValue(1)
    mocks.fetchEndfield.mockResolvedValue(stored)
    await call('gameHistory:endfield:sync', [ENDFIELD_ID, {
      url: URL, uid: UID, serverId: SERVER, mode: 'incremental'
    }])

    mocks.fetchEndfield.mockClear()
    mocks.gachaAdd.mockResolvedValue(0)
    // The store file now contains the record written above; the sidecar digest
    // matches, so the API receives the trusted boundary.
    mocks.gachaList.mockResolvedValue([record])
    const incremental = await call('gameHistory:endfield:sync', [ENDFIELD_ID, {
      url: URL, uid: UID, serverId: SERVER, mode: 'incremental'
    }])
    expect(incremental).toMatchObject({ ok: true, usedCheckpoints: 1 })
    expect(mocks.fetchEndfield).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'incremental',
      checkpoints: [expect.objectContaining({ boundarySeqId: '10' })]
    }))

    mocks.fetchEndfield.mockClear()
    mocks.gachaList.mockResolvedValue([record, { ...endfieldRecord('11'), id: 'new-record' }])
    await call('gameHistory:endfield:sync', [ENDFIELD_ID, {
      url: URL, uid: UID, serverId: SERVER, mode: 'incremental'
    }])
    const lastCall = mocks.fetchEndfield.mock.calls.at(-1)?.[0] as Record<string, unknown>
    expect(lastCall).not.toHaveProperty('checkpoints')
  })

  it('falls back to a full read if a stored checkpoint is rejected, without a false early stop', async () => {
    const record = endfieldRecord()
    mocks.gachaList.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValue([record])
    mocks.gachaAdd.mockResolvedValue(1)
    mocks.fetchEndfield.mockResolvedValueOnce(endfieldResult([record]))
    await call('gameHistory:endfield:sync', [ENDFIELD_ID, {
      url: URL, uid: UID, serverId: SERVER, mode: 'incremental'
    }])

    mocks.fetchEndfield.mockReset()
    mocks.fetchEndfield
      .mockRejectedValueOnce(new EndfieldHistoryError('本地检查点损坏', 'checkpoint'))
      .mockResolvedValueOnce(endfieldResult([record]))
    mocks.gachaAdd.mockResolvedValue(0)
    mocks.gachaList.mockResolvedValue([record])
    const response = await call('gameHistory:endfield:sync', [ENDFIELD_ID, {
      url: URL, uid: UID, serverId: SERVER, mode: 'incremental'
    }])
    expect(response).toMatchObject({ ok: true, mode: 'full', usedCheckpoints: 0 })
    expect(mocks.fetchEndfield).toHaveBeenCalledTimes(2)
    const secondCall = mocks.fetchEndfield.mock.calls[1]?.[0] as Record<string, unknown>
    expect(secondCall).toMatchObject({ mode: 'full' })
    expect(secondCall).not.toHaveProperty('checkpoints')
  })

  it('does not trust an official history checkpoint after the same record IDs are replaced by another server', async () => {
    const official = { ...endfieldRecord(), sourceExtra: { server_id: SERVER } }
    const other = { ...official, sourceExtra: { server_id: '3' } }
    const request = { url: URL, uid: UID, serverId: SERVER, mode: 'incremental' }
    mocks.gachaList.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValue([official])
    mocks.gachaAdd.mockResolvedValue(1)
    mocks.fetchEndfield.mockResolvedValue(endfieldResult([official]))
    await call('gameHistory:endfield:sync', [ENDFIELD_ID, request])
    mocks.fetchEndfield.mockClear()
    mocks.gachaList.mockResolvedValue([other])
    await call('gameHistory:endfield:sync', [ENDFIELD_ID, request])
    expect(mocks.fetchEndfield.mock.calls[0][0]).not.toHaveProperty('checkpoints')
  })

  it('returns a typed rate-limit failure and does not write records', async () => {
    mocks.fetchEndfield.mockRejectedValue(new EndfieldHistoryError('请求过于频繁', 'rate-limit', { status: 429 }))
    const response = await call('gameHistory:endfield:sync', [ENDFIELD_ID, {
      url: URL, uid: UID, serverId: SERVER, mode: 'incremental'
    }])
    expect(response).toMatchObject({
      ok: false,
      code: 'rate-limit',
      status: 429,
      retryable: true
    })
    expect(mocks.gachaAdd).not.toHaveBeenCalled()
    expect(JSON.stringify(response)).not.toContain(TOKEN)
  })

  it('does not write when the store was cleared while the official read was running', async () => {
    const record = endfieldRecord()
    mocks.fetchEndfield.mockResolvedValue(endfieldResult([record]))
    // Snapshot before the fetch, then the store is empty again when checked
    // immediately before persistence.
    mocks.gachaList.mockResolvedValueOnce([record]).mockResolvedValueOnce([])
    const response = await call('gameHistory:endfield:sync', [ENDFIELD_ID, {
      url: URL, uid: UID, serverId: SERVER, mode: 'incremental'
    }])
    expect(response).toMatchObject({ ok: false, code: 'concurrency' })
    expect(mocks.gachaAdd).not.toHaveBeenCalled()
  })

  it('never saves a checkpoint when the store loses records during the atomic add', async () => {
    const record = endfieldRecord()
    mocks.fetchEndfield.mockResolvedValue(endfieldResult([record]))
    // before, before-add check, and after-add read: the last read is empty,
    // which is what a concurrent clear looks like.
    mocks.gachaList
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
    mocks.gachaAdd.mockResolvedValue(1)
    const response = await call('gameHistory:endfield:sync', [ENDFIELD_ID, {
      url: URL, uid: UID, serverId: SERVER, mode: 'incremental'
    }]) as { ok: boolean; checkpointSaved: boolean; message: string }
    expect(response.ok).toBe(true)
    expect(response.checkpointSaved).toBe(false)
    expect(response.message).toContain('检查点未保存')
    const statePath = join(mocks.root, 'gacha', 'endfield-sync', `${ENDFIELD_ID}.json`)
    await expect(fs.access(statePath)).rejects.toThrow()
  })

  it('rejects a concurrent sync, supports one cancellation, and never reports cancellation as success', async () => {
    const pending = deferred<EndfieldHistoryResult>()
    mocks.fetchEndfield.mockReturnValue(pending.promise)
    const first = call('gameHistory:endfield:sync', [ENDFIELD_ID, {
      url: URL, uid: UID, serverId: SERVER, mode: 'incremental'
    }])
    await waitUntil(() => mocks.fetchEndfield.mock.calls.length === 1)

    const second = await call('gameHistory:endfield:sync', [ENDFIELD_ID, {
      url: URL, uid: UID, serverId: SERVER, mode: 'incremental'
    }])
    expect(second).toMatchObject({ ok: false, code: 'busy' })
    await expect(call('gameHistory:endfield:cancel', [ENDFIELD_ID])).resolves.toBe(true)
    await expect(call('gameHistory:endfield:cancel', [ENDFIELD_ID])).resolves.toBe(false)
    pending.reject(new Error('aborted'))
    await expect(first).resolves.toMatchObject({ ok: false, code: 'cancelled' })
    expect(mocks.gachaAdd).not.toHaveBeenCalled()
  })

  it('rechecks the app binding after the network read before writing', async () => {
    const pending = deferred<EndfieldHistoryResult>()
    mocks.fetchEndfield.mockReturnValue(pending.promise)
    const syncing = call('gameHistory:endfield:sync', [ENDFIELD_ID, {
      url: URL, uid: UID, serverId: SERVER, mode: 'incremental'
    }])
    await waitUntil(() => mocks.fetchEndfield.mock.calls.length === 1)
    mocks.loadApps.mockResolvedValue({
      apps: [{ ...apps.endfield, addonId: 'nte' }, apps.nte]
    })
    pending.resolve(endfieldResult())
    await expect(syncing).rejects.toThrow('未绑定')
    expect(mocks.gachaAdd).not.toHaveBeenCalled()
  })
})

describe('NTE screenshot history entry IPC', () => {
  it('keeps the shared preview and confirmation contract compatible with the main backend', () => {
    const preview = screenshotPreview()
    const sharedPreview: GameHistoryScreenshotPreview = preview
    const mainConfirmation: ScreenshotHistoryConfirmation = {
      uid: '',
      category: 'monopoly',
      poolName: '限定棋盘',
      rankType: 0,
      rows: {}
    }
    const sharedConfirmation: GameHistoryScreenshotConfirmation = mainConfirmation
    expect(sharedPreview).toMatchObject({ game: 'nte', batchId: 'batch-1' })
    expect(sharedConfirmation).toMatchObject({ category: 'monopoly', poolName: '限定棋盘' })
  })

  it('rejects non-NTE apps before opening the dialog or committing', async () => {
    await expect(call('gameHistory:screenshot:analyze', [ENDFIELD_ID])).rejects.toThrow('异环')
    await expect(call('gameHistory:screenshot:analyze', [IDENTITYV_ID])).rejects.toThrow('第五人格')
    await expect(call('gameHistory:screenshot:commit', [
      IDENTITYV_ID, 'batch-1', screenshotConfirmation(screenshotPreview())
    ])).rejects.toThrow('第五人格')
    expect(mocks.openDialog).not.toHaveBeenCalled()
    expect(mocks.gachaAdd).not.toHaveBeenCalled()
  })

  it('picks the files in the main process, recognises them offline, and only shows a preview', async () => {
    mocks.openDialog.mockResolvedValue({ canceled: false, filePaths: ['C:\\shots\\from-dialog.png'] })
    mocks.analyzeScreenshots.mockImplementation(async (input: {
      onProgress?: (progress: unknown) => void
    }) => {
      input.onProgress?.({ phase: 'ocr', completed: 0, total: 1, sourceIndex: 0 })
      return screenshotPreview()
    })
    // Extra renderer arguments must not become file inputs.
    const response = await call('gameHistory:screenshot:analyze', [
      NTE_ID,
      ['C:\\evil\\injected.png']
    ])
    expect(response).toMatchObject({
      preview: { batchId: 'batch-1', game: 'nte' },
      categories: [
        { id: 'monopoly', label: '棋盘研募' },
        { id: 'fork', label: '弧盘研募' }
      ]
    })
    expect(mocks.openDialog).toHaveBeenCalledWith(expect.objectContaining({
      properties: ['openFile', 'multiSelections'],
      filters: [expect.objectContaining({ extensions: ['png', 'jpg', 'jpeg'] })]
    }))
    expect(mocks.analyzeScreenshots).toHaveBeenCalledWith(expect.objectContaining({
      game: 'nte',
      files: ['C:\\shots\\from-dialog.png'],
      signal: expect.any(AbortSignal)
    }))
    expect(mocks.gachaAdd).not.toHaveBeenCalled()
    expect(JSON.stringify(response)).not.toContain('from-dialog.png')
    expect(mocks.broadcast).toHaveBeenCalledWith('gameHistory:progress', expect.objectContaining({
      source: 'screenshot', phase: 'ocr', completed: 0, total: 1
    }))
  })

  it('returns null when the player cancels the native picker', async () => {
    mocks.openDialog.mockResolvedValue({ canceled: true, filePaths: [] })
    await expect(call('gameHistory:screenshot:analyze', [NTE_ID])).resolves.toBeNull()
    expect(mocks.analyzeScreenshots).not.toHaveBeenCalled()
    expect(mocks.gachaAdd).not.toHaveBeenCalled()
  })

  it('persists only the rows confirmed by the same window and then invalidates the batch', async () => {
    mocks.openDialog.mockResolvedValue({ canceled: false, filePaths: ['C:\\shots\\one.png'] })
    const preview = screenshotPreview()
    mocks.analyzeScreenshots.mockResolvedValue(preview)
    const analysis = await call('gameHistory:screenshot:analyze', [NTE_ID]) as {
      preview: ScreenshotHistoryPreview
    }
    await expect(call('gameHistory:screenshot:commit', [
      NTE_ID, analysis.preview.batchId, screenshotConfirmation(preview)
    ], 2)).rejects.toThrow('当前窗口')
    expect(mocks.gachaAdd).not.toHaveBeenCalled()

    const response = await call('gameHistory:screenshot:commit', [
      NTE_ID, analysis.preview.batchId, screenshotConfirmation(preview)
    ])
    expect(response).toMatchObject({ added: 5, total: 5, rows: 5 })
    expect(mocks.buildScreenshotRecords).toHaveBeenCalledWith(
      preview,
      NTE_ID,
      expect.objectContaining({
        uid: '100',
        category: 'monopoly',
        poolName: '限定棋盘',
        rows: expect.objectContaining(
          Object.fromEntries(preview.rows.map((row) => [row.key, expect.objectContaining({
            itemName: row.itemName,
            count: row.count,
            uid: '100',
            category: 'monopoly',
            poolName: '限定棋盘'
          })]))
        )
      })
    )
    expect(mocks.gachaAdd).toHaveBeenCalledWith(NTE_ID, screenshotRecords(preview))
    expect(mocks.broadcast).toHaveBeenCalledWith('gacha:changed', NTE_ID)
    await expect(call('gameHistory:screenshot:commit', [
      NTE_ID, analysis.preview.batchId, screenshotConfirmation(preview)
    ])).rejects.toThrow('已失效')
  })

  it('rejects invalid or oversized edits before the backend can write', async () => {
    mocks.openDialog.mockResolvedValue({ canceled: false, filePaths: ['C:\\shots\\one.png'] })
    const preview = screenshotPreview()
    mocks.analyzeScreenshots.mockResolvedValue(preview)
    const analysis = await call('gameHistory:screenshot:analyze', [NTE_ID]) as {
      preview: ScreenshotHistoryPreview
    }
    const bad = screenshotConfirmation(preview) as {
      rows: Record<string, Record<string, unknown>>
    }
    bad.rows[preview.rows[0].key].itemName = 'x'.repeat(300)
    await expect(call('gameHistory:screenshot:commit', [
      NTE_ID, analysis.preview.batchId, bad
    ])).rejects.toThrow('道具名无效')
    expect(mocks.gachaAdd).not.toHaveBeenCalled()

    // The same unexpired batch remains usable after correcting the field.
    await call('gameHistory:screenshot:commit', [
      NTE_ID, analysis.preview.batchId, screenshotConfirmation(preview)
    ])
    expect(mocks.gachaAdd).toHaveBeenCalledOnce()
  })

  it('prevents a concurrent commit from writing the same batch twice', async () => {
    mocks.openDialog.mockResolvedValue({ canceled: false, filePaths: ['C:\\shots\\one.png'] })
    const preview = screenshotPreview()
    mocks.analyzeScreenshots.mockResolvedValue(preview)
    const analysis = await call('gameHistory:screenshot:analyze', [NTE_ID]) as {
      preview: ScreenshotHistoryPreview
    }
    const pending = deferred<number>()
    mocks.gachaAdd.mockReturnValue(pending.promise)
    mocks.gachaCount.mockResolvedValue(5)
    const first = call('gameHistory:screenshot:commit', [
      NTE_ID, analysis.preview.batchId, screenshotConfirmation(preview)
    ])
    await waitUntil(() => mocks.gachaAdd.mock.calls.length === 1)
    expect(historyBusy(NTE_ID)).toBe(true)
    expect(historyBusy(ENDFIELD_ID)).toBe(false)
    await expect(call('gameHistory:screenshot:commit', [
      NTE_ID, analysis.preview.batchId, screenshotConfirmation(preview)
    ])).rejects.toThrow('正在保存')
    pending.resolve(5)
    await expect(first).resolves.toMatchObject({ added: 5 })
    expect(historyBusy(NTE_ID)).toBe(false)
    expect(mocks.gachaAdd).toHaveBeenCalledOnce()
  })

  it('cancels OCR once, rejects duplicates, and never stores a cancelled preview', async () => {
    mocks.openDialog.mockResolvedValue({ canceled: false, filePaths: ['C:\\shots\\one.png'] })
    const pending = deferred<ScreenshotHistoryPreview>()
    mocks.analyzeScreenshots.mockReturnValue(pending.promise)
    const first = call('gameHistory:screenshot:analyze', [NTE_ID])
    await waitUntil(() => mocks.analyzeScreenshots.mock.calls.length === 1)
    await expect(call('gameHistory:screenshot:analyze', [NTE_ID])).rejects.toThrow('正在识别')
    await expect(call('gameHistory:screenshot:cancel', [NTE_ID])).resolves.toBe(true)
    await expect(call('gameHistory:screenshot:cancel', [NTE_ID])).resolves.toBe(false)
    pending.reject(new Error('aborted'))
    await expect(first).rejects.toThrow('已取消截图识别')
    expect(mocks.gachaAdd).not.toHaveBeenCalled()
    await expect(call('gameHistory:screenshot:commit', [
      NTE_ID, 'batch-1', screenshotConfirmation(screenshotPreview())
    ])).rejects.toThrow('已失效')
  })

  it('keeps repeated screenshot batches idempotent at the store boundary', async () => {
    mocks.openDialog.mockResolvedValue({ canceled: false, filePaths: ['C:\\shots\\same.png'] })
    const firstPreview = screenshotPreview('batch-1')
    const secondPreview = screenshotPreview('batch-2')
    mocks.analyzeScreenshots
      .mockResolvedValueOnce(firstPreview)
      .mockResolvedValueOnce(secondPreview)

    const firstAnalysis = await call('gameHistory:screenshot:analyze', [NTE_ID]) as {
      preview: ScreenshotHistoryPreview
    }
    const first = await call('gameHistory:screenshot:commit', [
      NTE_ID, firstAnalysis.preview.batchId, screenshotConfirmation(firstPreview)
    ]) as { added: number }
    expect(first.added).toBe(5)
    const secondAnalysis = await call('gameHistory:screenshot:analyze', [NTE_ID]) as {
      preview: ScreenshotHistoryPreview
    }
    const second = await call('gameHistory:screenshot:commit', [
      NTE_ID, secondAnalysis.preview.batchId, screenshotConfirmation(secondPreview)
    ]) as { added: number; rows: number; total: number; message: string }
    expect(second).toMatchObject({ added: 0, rows: 5, total: 5 })
    expect(second.message).toContain('整页内容完全相同')
    expect(mocks.buildScreenshotRecords).toHaveBeenCalledTimes(2)
    expect(mocks.gachaAdd).toHaveBeenCalledOnce()
    const written = mocks.gachaAdd.mock.calls[0][1] as GachaRecord[]
    const imported = recordsInStore(NTE_ID)
    expect(imported.map((record) => record.id)).toEqual(written.map((record) => record.id))
    expect(new Set(imported.map((record) => record.id)).size).toBe(5)
  })

  it('skips a re-screenshot page whose confirmed content is identical', async () => {
    mocks.openDialog.mockResolvedValue({ canceled: false, filePaths: ['C:\\shots\\rescreen.png'] })
    const existingPreview = screenshotPreview('batch-old', 'a'.repeat(64))
    const incomingPreview = screenshotPreview('batch-new', 'b'.repeat(64))
    mocks.analyzeScreenshots.mockResolvedValue(incomingPreview)
    seedStore(NTE_ID, screenshotRecords(existingPreview))

    const analysis = await call('gameHistory:screenshot:analyze', [NTE_ID]) as {
      preview: ScreenshotHistoryPreview
    }
    const response = await call('gameHistory:screenshot:commit', [
      NTE_ID, analysis.preview.batchId, screenshotConfirmation(incomingPreview)
    ]) as { added: number; rows: number; total: number; message: string }
    expect(response).toMatchObject({ added: 0, rows: 5, total: 5 })
    expect(response.message).toContain('整页内容完全相同')
    expect(mocks.gachaAdd).not.toHaveBeenCalled()
    expect(recordsInStore(NTE_ID).map((record) => record.id))
      .toEqual(screenshotRecords(existingPreview).map((record) => record.id))
  })

  it('rejects a partial page overlap instead of writing or silently merging it', async () => {
    mocks.openDialog.mockResolvedValue({ canceled: false, filePaths: ['C:\\shots\\partial.png'] })
    const existingPreview = screenshotPreview('batch-old', 'a'.repeat(64))
    const incomingPreview = screenshotPreview('batch-new', 'b'.repeat(64))
    incomingPreview.rows[2].count = 7
    mocks.analyzeScreenshots.mockResolvedValue(incomingPreview)
    seedStore(NTE_ID, screenshotRecords(existingPreview))
    const existingIds = recordsInStore(NTE_ID).map((record) => record.id)

    const analysis = await call('gameHistory:screenshot:analyze', [NTE_ID]) as {
      preview: ScreenshotHistoryPreview
    }
    await expect(call('gameHistory:screenshot:commit', [
      NTE_ID, analysis.preview.batchId, screenshotConfirmation(incomingPreview)
    ])).rejects.toThrow('部分重叠')
    expect(mocks.gachaAdd).not.toHaveBeenCalled()
    expect(recordsInStore(NTE_ID).map((record) => record.id)).toEqual(existingIds)
  })
})
