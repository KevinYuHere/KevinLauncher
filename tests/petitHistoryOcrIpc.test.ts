import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PetitHistoryOcrResult } from '../src/shared/gameHistoryImport'
import { registerGameHistoryImportIpc } from '../src/main/ipc/gameHistoryImport'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  loadApps: vi.fn(),
  openDialog: vi.fn(),
  fromWebContents: vi.fn(() => null),
  analyze: vi.fn(),
  gachaAdd: vi.fn(),
  log: vi.fn(),
  broadcast: vi.fn()
}))

vi.mock('electron', () => ({
  app: { getPath: () => '' },
  BrowserWindow: { fromWebContents: mocks.fromWebContents },
  dialog: { showOpenDialog: mocks.openDialog }
}))
vi.mock('../src/main/ipc/access', () => ({
  handleIpc: (channel: string, handler: (...args: unknown[]) => unknown) => mocks.handlers.set(channel, handler)
}))
vi.mock('../src/main/ipc/context', () => ({
  broadcast: mocks.broadcast,
  gacha: { add: mocks.gachaAdd }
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
vi.mock('../src/main/gacha/petitHistoryImage', () => ({
  analyzePetitHistoryImage: mocks.analyze
}))
vi.mock('../src/main/gacha/screenshotHistoryOcr', () => ({
  ScreenshotHistoryOcrError: class ScreenshotHistoryOcrError extends Error {}
}))

const PETIT_ID = 'petit-app'
const NTE_ID = 'nte-app'
const GENSHIN_ID = 'genshin-app'
const SOURCE_PATH = 'C:\\玩家图片\\我的 历史页.png'
const OCR: PetitHistoryOcrResult = {
  language: 'zh-Hans-CN',
  lines: [
    { line: 1, text: '星海唤舟' },
    { line: 2, text: '星海小灯 2026-12-04 12:00:00' }
  ]
}
const apps = {
  petit: { id: PETIT_ID, name: '星布谷地', addonId: 'petitplanet' },
  nte: { id: NTE_ID, name: '异环', addonId: 'nte' },
  genshin: { id: GENSHIN_ID, name: '原神', addonId: 'genshin' }
}
const config = { apps: Object.values(apps) }

function event(sender: unknown = { id: 1 }): unknown {
  return { sender }
}

async function call(route: string, args: unknown[], sender?: unknown): Promise<unknown> {
  const handler = mocks.handlers.get(route)
  if (!handler) throw new Error(`missing handler ${route}`)
  return handler(event(sender), ...args)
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

beforeEach(() => {
  vi.resetAllMocks()
  mocks.handlers.clear()
  mocks.loadApps.mockResolvedValue(config)
  mocks.openDialog.mockResolvedValue({ canceled: true, filePaths: [] })
  mocks.analyze.mockResolvedValue(OCR)
  registerGameHistoryImportIpc()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Petit Planet image-text IPC', () => {
  it('rejects every non-Petit app before opening a dialog or running OCR', async () => {
    for (const appId of [NTE_ID, GENSHIN_ID]) {
      await expect(call('gameHistory:petit:ocr', [appId])).rejects.toThrow('星布谷地')
    }
    expect(mocks.openDialog).not.toHaveBeenCalled()
    expect(mocks.analyze).not.toHaveBeenCalled()
  })

  it('returns null when the player cancels the native picker and changes nothing', async () => {
    await expect(call('gameHistory:petit:ocr', [PETIT_ID])).resolves.toBeNull()
    expect(mocks.openDialog).toHaveBeenCalledWith(expect.objectContaining({
      properties: ['openFile'],
      filters: [expect.objectContaining({ extensions: ['png', 'jpg', 'jpeg'] })]
    }))
    expect(mocks.analyze).not.toHaveBeenCalled()
  })

  it('passes only the picked path to the local service and returns text lines without a path', async () => {
    mocks.openDialog.mockResolvedValue({ canceled: false, filePaths: [SOURCE_PATH] })
    // Extra renderer arguments must not become file inputs.
    const response = await call('gameHistory:petit:ocr', [PETIT_ID, 'C:\\evil\\injected.png'])
    expect(response).toEqual(OCR)
    expect(mocks.analyze).toHaveBeenCalledWith({
      file: SOURCE_PATH,
      signal: expect.any(AbortSignal)
    })
    expect(JSON.stringify(response)).not.toContain(SOURCE_PATH)
    expect(JSON.stringify(response)).not.toContain('玩家图片')
    expect(JSON.stringify(mocks.log.mock.calls)).not.toContain(SOURCE_PATH)
    expect(mocks.broadcast).not.toHaveBeenCalled()
    expect(mocks.gachaAdd).not.toHaveBeenCalled()
  })

  it('does not invoke the legacy NTE screenshot analysis or write a record', async () => {
    mocks.openDialog.mockResolvedValue({ canceled: false, filePaths: [SOURCE_PATH] })
    await call('gameHistory:petit:ocr', [PETIT_ID])
    expect(mocks.handlers.has('gameHistory:petit:ocr')).toBe(true)
    expect(mocks.analyze).toHaveBeenCalledOnce()
    expect(mocks.broadcast).not.toHaveBeenCalled()
    expect(mocks.gachaAdd).not.toHaveBeenCalled()
  })

  it('surfaces a sanitized OCR failure without exposing the selected path', async () => {
    mocks.openDialog.mockResolvedValue({ canceled: false, filePaths: [SOURCE_PATH] })
    mocks.analyze.mockRejectedValue(new Error('没有识别到可读文字；请确认图片清晰、是玩家自己的个人历史页图片后重试'))
    let failure: unknown
    try {
      await call('gameHistory:petit:ocr', [PETIT_ID])
    } catch (error) {
      failure = error
    }
    expect(String(failure)).toContain('没有识别到可读文字')
    expect(String(failure)).not.toContain(SOURCE_PATH)
    expect(String(failure)).not.toContain('玩家图片')
    expect(mocks.gachaAdd).not.toHaveBeenCalled()
  })

  it('allows only one OCR run per app and frees the lock afterward', async () => {
    mocks.openDialog.mockResolvedValue({ canceled: false, filePaths: [SOURCE_PATH] })
    const pending = deferred<PetitHistoryOcrResult>()
    mocks.analyze.mockReturnValue(pending.promise)
    const first = call('gameHistory:petit:ocr', [PETIT_ID])
    await waitUntil(() => mocks.analyze.mock.calls.length === 1)
    await expect(call('gameHistory:petit:ocr', [PETIT_ID])).rejects.toThrow('正在识别')
    pending.resolve(OCR)
    await expect(first).resolves.toEqual(OCR)

    mocks.analyze.mockResolvedValue(OCR)
    await expect(call('gameHistory:petit:ocr', [PETIT_ID])).resolves.toEqual(OCR)
  })

  it('rechecks the app binding after OCR so stale text is never returned', async () => {
    mocks.openDialog.mockResolvedValue({ canceled: false, filePaths: [SOURCE_PATH] })
    const pending = deferred<PetitHistoryOcrResult>()
    mocks.analyze.mockReturnValue(pending.promise)
    const running = call('gameHistory:petit:ocr', [PETIT_ID])
    await waitUntil(() => mocks.analyze.mock.calls.length === 1)
    mocks.loadApps.mockResolvedValue({
      apps: [{ ...apps.petit, addonId: 'nte' }, apps.nte]
    })
    pending.resolve(OCR)
    await expect(running).rejects.toThrow('未绑定')
  })

  it('aborts and sanitizes when the owning window closes during OCR', async () => {
    mocks.openDialog.mockResolvedValue({ canceled: false, filePaths: [SOURCE_PATH] })
    let destroyed: (() => void) | undefined
    const once = vi.fn((name: string, listener: () => void) => {
      if (name === 'destroyed') destroyed = listener
    })
    const removeListener = vi.fn()
    const sender = { id: 7, once, removeListener }
    mocks.analyze.mockImplementation((_input: unknown, _deps?: unknown) =>
      new Promise((_resolve, reject) => {
        const signal = (_input as { signal?: AbortSignal }).signal
        signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      }))
    const running = call('gameHistory:petit:ocr', [PETIT_ID], sender)
    await waitUntil(() => mocks.analyze.mock.calls.length === 1)
    expect(once).toHaveBeenCalledWith('destroyed', expect.any(Function))
    destroyed?.()
    await expect(running).rejects.toThrow('已取消')
    expect(removeListener).toHaveBeenCalledWith('destroyed', expect.any(Function))

    // A later run is not blocked by the aborted one.
    mocks.analyze.mockResolvedValue(OCR)
    await expect(call('gameHistory:petit:ocr', [PETIT_ID])).resolves.toEqual(OCR)
  })
})
