import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { expect, it, vi } from 'vitest'
import { registerBackupIpc } from '../src/main/ipc/backup'
import { registerThemeModulesIpc } from '../src/main/ipc/themeModules'
import { EMPTY_THEME_CHOICE } from '../src/shared/themePack'
import { onThemeRegistryLoaded } from '../src/main/services/themeRegistry'

const host = vi.hoisted(() => ({
  data: '', archive: '', broadcast: vi.fn(), closed: vi.fn(),
  handlers: new Map<string, (...args: unknown[]) => unknown>()
}))
vi.mock('electron', () => ({
  app: { getPath: () => host.data, getVersion: () => '3.1.0' },
  dialog: { showOpenDialog: () => ({ filePaths: [host.archive] }) },
  BrowserWindow: class extends EventEmitter {
    webContents = { on: vi.fn(), setWindowOpenHandler: vi.fn() }
    isDestroyed = () => false
    loadURL = vi.fn()
    destroy() { host.closed(); this.emit('closed') }
  }
}))
vi.mock('../src/main/ipc/access', () => ({
  handleIpc: (channel: string, handler: (...args: unknown[]) => unknown) => host.handlers.set(channel, handler)
}))
vi.mock('../src/main/ipc/context', () => ({
  broadcast: host.broadcast,
  runtime: { checkpointSessions: () => [], retainConfigured: vi.fn() },
  playTime: { flush: vi.fn(), reload: vi.fn() }, gacha: { flush: vi.fn(), reload: vi.fn() }
}))
vi.mock('../src/main/services/autostart', () => ({ applyAutoStart: vi.fn() }))
vi.mock('../src/main/services/appStore', () => ({
  AppStore: { load: () => ({ apps: [] }), reload: vi.fn(), launcherSettings: () => ({}), synchronizeLauncherIcon: vi.fn() }
}))
vi.mock('../src/main/services/floatingModuleSession', () => ({ floatingModuleSession: vi.fn() }))
vi.mock('../theme-sdk/creators.signal-deck.kltheme?asset', () => ({default: resolve('theme-sdk/creators.signal-deck.kltheme')}))
vi.mock('../theme-sdk/official.classics.kltheme?asset', () => ({default: resolve('theme-sdk/official.classics.kltheme')}))
vi.mock('../theme-sdk/official.kevinhud.kltheme?asset', () => ({default: resolve('theme-sdk/official.kevinhud.kltheme')}))
vi.mock('../theme-sdk/official.qinglan.kltheme?asset', () => ({default: resolve('theme-sdk/official.qinglan.kltheme')}))

it('applies imported theme and module state to an open floating window and notifies both stores after commit', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kl-import-events-'))
  host.data = join(root, 'data')
  host.archive = join(root, 'backup.zip')
  const actor = { sender: {} }
  vi.stubEnv('ELECTRON_RENDERER_URL', 'http://localhost:4173/')
  const refreshed = vi.fn()
  const unsubscribe = onThemeRegistryLoaded(refreshed)
  try {
    await mkdir(join(host.data, 'theme-packs'), { recursive: true })
    const pack = 'creators.timer', id = 'focus'
    const filename = pack + '.kltheme'
    await writeFile(join(host.data, 'theme-packs', filename), await readFile(join('theme-sdk', 'examples', filename)))
    registerBackupIpc()
    registerThemeModulesIpc()
    await host.handlers.get('modules:float')!(actor, pack, id)
    refreshed.mockClear()
    const state = { version: 1, disabledPacks: [], instances: { [pack + '/' + id]: { enabled: false } } }
    const archive = (config: string) => zipSync({
      'config.json': strToU8(config),
      'theme-choice.json': strToU8(JSON.stringify({ ...EMPTY_THEME_CHOICE, click: 'off' })),
      'theme-modules.json': strToU8(JSON.stringify(state))
    })
    await writeFile(host.archive, archive('bad config'))
    await expect(host.handlers.get('data:import')!(actor)).rejects.toThrow()
    expect(refreshed).not.toHaveBeenCalled()
    expect(host.closed).not.toHaveBeenCalled()
    expect(host.broadcast).not.toHaveBeenCalled()
    await writeFile(host.archive, archive('{"apps":[]}'))
    await expect(host.handlers.get('data:import')!(actor)).resolves.toMatchObject({ warnings: [] })
    expect(refreshed).toHaveBeenCalledTimes(1)
    expect(refreshed).toHaveBeenCalledWith(expect.objectContaining({ choice: expect.objectContaining({ click: 'off' }) }), state)
    expect(host.closed).toHaveBeenCalledOnce()
    expect(host.broadcast.mock.calls.filter(([name]) => name === 'themes:changed' || name === 'modules:changed'))
      .toEqual([['themes:changed'], ['modules:changed']])
  } finally {
    unsubscribe()
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})
