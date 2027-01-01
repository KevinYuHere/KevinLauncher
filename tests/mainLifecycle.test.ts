import { beforeAll, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import windowsLayout from '../src/shared/windowsLayout.json'

let entry: string
beforeAll(async () => {
  const source = await fs.readFile(join(process.cwd(), 'src/main/index.ts'), 'utf8')
  entry = ts.transpileModule(source, {
    fileName: 'index.ts',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true
    }
  }).outputText
})

async function start(mode: 'app' | 'install' | 'uninstall', ownsLock = true, packaged = false, elevated = true, trialBuild = false) {
  const listeners = new Map<string, (event?: { preventDefault: () => void }) => void>()
  const events: string[] = []
  const order: string[] = []
  const windowMessages = new Map<number, () => void>()
  const isElevated = vi.fn(async () => elevated)
  const ensureAdministrator = vi.fn(async () => elevated)
  const app = {
    isPackaged: packaged,
    on: (name: string, handler: () => void) => listeners.set(name, handler),
    getPath: () => 'fixture-data',
    setName() {},
    requestSingleInstanceLock: vi.fn(() => ownsLock),
    quit: vi.fn()
  }
  let ready: Promise<unknown> | undefined
  const whenReady = vi.fn(() => ({ then: (handler: () => void) => {
    ready = Promise.resolve().then(handler)
  } }))
  const isolateSetupSession = vi.fn()
  let release!: () => void
  const waitingToFlush = new Promise<void>(resolve => { release = resolve })
  const flush = vi.fn(() => waitingToFlush)
  const loadIcon = vi.fn(() => ({}))
  class StubWindow {
    webContents = { setWindowOpenHandler() {} }
    hookWindowMessage(message: number, callback: () => void) { windowMessages.set(message, callback) }
    on() {}
    loadURL() {}
  }
  const modules: Record<string, unknown> = {
    electron: {
      app: { ...app, whenReady },
      protocol: { registerSchemesAsPrivileged() {}, handle() {} },
      BrowserWindow: StubWindow
    },
    fs: {
      promises: {
        readFile: async () => { throw new Error('missing fixture') },
        access: async () => { throw new Error('missing fixture') }
      }
    },
    path: { join },
    '@electron-toolkit/utils': { electronApp: { setAppUserModelId() {} }, is: { dev: true } },
    './services/windowRole': { bindWindowRole: () => new URL('file:///fixture-renderer/index.html') },
    './services/windowActivity': { observeWindowActivity() {} },
    './ipc': {
      registerIpc: (role: string) => {
        events.push(role)
        return () => { order.push('reminders') }
      }, warmUpFonts() {},
      appUpdate: { start() {}, cleanupOldVersions() {} }
    },
    './services/appStore': { AppStore: { launcherSettings: async () => ({ autoStart: 'off' }) } },
    './services/appIcon': { applyLauncherIcon() {}, launcherIconPaths: loadIcon },
    './services/behavior': { markQuitting() {}, showMainWindow() {}, setCloseToTray() {}, setMainWindowProvider() {}, ensureTray() { order.push('tray') } },
    './services/autostart': { startedHidden: () => false, applyAutoStart: async () => {} },
    './services/dataDir': {
      applyDataDir() {},
      BACKUP_DIR_NAME: 'update-backup',
      PREVIOUS_BACKUP_DIR_NAME: 'update-backup.previous'
    },
    './services/themeRegistry': {
      beginThemeSession: async () => { order.push('theme-session') },
      snapshot: async () => { order.push('theme-snapshot') }
    },
    './services/dataMoveJournal': { recoverDataMove: async () => {} },
    './services/shutdown': { flushBeforeShutdown: flush },
    './services/setupTask': { isolateSetupSession, setupTaskActive: () => false },
    './services/appActivation': { recordApplicationStartup() {} },
    '@shared/windowsLayout.json': windowsLayout,
    './services/settingsBackup': {
      recoverSettingsImport: () => events.push('recover'),
      hasPersistedSettings: async () => { order.push('persisted'); return false }
    },
    './services/upgradeMigration': { prepareUpgradeMigration: async () => { order.push('migration'); return null } },
    './services/bootDiscovery': {
      markFirstUseEligibility: async () => { order.push('first-use-receipt') },
      prepareBootDiscovery: async () => { order.push('boot-discovery') }
    },
    './services/housekeeping': { cleanUpdateStaging() {}, cleanArknightsStaging: async () => {} },
    './services/elevation': { isElevated, ensureAdministrator },
    './services/buildIdentity': { trialBuild },
    './services/logger': { log() {} }
  }
  runInNewContext(entry, {
    require: (name: string) => modules[name] ?? {},
    process: { env: {}, argv: mode === 'app' ? [] : [`--${mode}`], platform: 'win32' },
    __dirname: 'fixture-main', module: { exports: {} }, exports: {}, setImmediate
  })
  await ready
  return { listeners, events, order, windowMessages, app, flush, release, loadIcon, isElevated,
    ensureAdministrator, isolateSetupSession, whenReady }
}

describe('launcher data lifecycle', () => {
  it.each(['app', 'install', 'uninstall'] as const)('stops packaged %s before IPC and the instance lock when elevation is required', async mode => {
    const result = await start(mode, true, true, false)
    expect(result.ensureAdministrator).toHaveBeenCalledWith(mode)
    expect(result.app.quit).toHaveBeenCalledOnce()
    expect(result.app.requestSingleInstanceLock).not.toHaveBeenCalled()
    expect(result.events).toEqual([])
    expect(result.listeners.has('before-quit')).toBe(false)
  })

  it.each(['app', 'install', 'uninstall'] as const)('does not admit or relaunch a limited trial runtime in %s mode', async mode => {
    const result = await start(mode, true, true, false, true)
    expect(result.isElevated).toHaveBeenCalledOnce()
    expect(result.ensureAdministrator).not.toHaveBeenCalled()
    expect(result.app.quit).toHaveBeenCalledOnce()
    expect(result.app.requestSingleInstanceLock).not.toHaveBeenCalled()
    expect(result.events).toEqual([])
  })

  it('the primary instance recovers data before registering IPC and waits for disk on repeated quits', async () => {
    const main = await start('app')
    expect(main.isolateSetupSession).not.toHaveBeenCalled()
    expect(main.events).toEqual(['recover', 'app'])
    expect(main.order.slice(-2)).toEqual(['tray', 'reminders'])
    const beforeQuit = main.listeners.get('before-quit')!
    const preventDefault = vi.fn()
    beforeQuit({ preventDefault })
    beforeQuit({ preventDefault })
    expect(preventDefault).toHaveBeenCalledTimes(2)
    expect(main.flush).toHaveBeenCalledOnce()
    expect(main.app.quit).not.toHaveBeenCalled()
    main.release()
    await Promise.resolve()
    expect(main.app.quit).toHaveBeenCalledOnce()
    beforeQuit({ preventDefault })
    expect(preventDefault).toHaveBeenCalledTimes(2)
  })

  it('decides and records first use before the theme session can materialize config.json', async () => {
    const main = await start('app')
    expect(main.order.indexOf('persisted')).toBeLessThan(main.order.indexOf('first-use-receipt'))
    expect(main.order.indexOf('first-use-receipt')).toBeLessThan(main.order.indexOf('theme-session'))
    expect(main.order.indexOf('first-use-receipt')).toBeLessThan(main.order.indexOf('theme-snapshot'))
    expect(main.order.indexOf('theme-session')).toBeLessThan(main.order.indexOf('migration'))
    expect(main.order.indexOf('migration')).toBeLessThan(main.order.indexOf('boot-discovery'))
  })

  it('does not initialize data or attach exit writes for a second launcher instance', async () => {
    const second = await start('app', false)
    expect(second.app.quit).toHaveBeenCalledOnce()
    expect(second.events).toEqual([])
    expect(second.listeners.has('before-quit')).toBe(false)
  })

  it.each([{ trialBuild: false }, { trialBuild: true }])('routes the installed browser setup close through the regular quit lifecycle ($trialBuild)', async ({ trialBuild }) => {
    const main = await start('app', true, true, true, trialBuild)
    const request = main.windowMessages.get(windowsLayout.setupCloseMessage)
    expect(request).toBeTypeOf('function')
    request!()
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(main.app.quit).toHaveBeenCalledOnce()
    const preventDefault = vi.fn()
    main.listeners.get('before-quit')!({ preventDefault })
    expect(preventDefault).toHaveBeenCalledOnce()
    expect(main.flush).toHaveBeenCalledOnce()
    main.release()
  })

  it.each(['install', 'uninstall'] as const)('opening %s mode skips settings and upgrade features', async (mode) => {
    const setup = await start(mode)
    expect(setup.isolateSetupSession).toHaveBeenCalledOnce()
    expect(setup.isolateSetupSession.mock.invocationCallOrder[0]).toBeLessThan(setup.whenReady.mock.invocationCallOrder[0])
    expect(setup.events).toEqual([mode])
    expect(setup.order).not.toContain('reminders')
    expect(setup.loadIcon).not.toHaveBeenCalled()
    expect(setup.windowMessages.size).toBe(0)
  })
})
