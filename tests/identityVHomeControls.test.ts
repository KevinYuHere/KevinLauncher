import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { AddonDescriptor, AppEntry, UpdateInfo, UpdateStatus } from '../src/shared/types'
import HomeView from '../src/renderer/src/components/HomeView'
import { identityVUpdateLabel, isIdentityVApp } from '../src/renderer/src/gameControls'
import UpdateView, {
  IDENTITY_V_CHECK_ERROR,
  IDENTITY_V_START_ERROR
} from '../src/renderer/src/components/UpdateView'

vi.mock('../src/renderer/src/components/Icon', () => ({
  default: () => createElement('span', { 'data-icon': 'fixture' })
}))
vi.mock('../src/renderer/src/theme/textureSession', () => ({
  homeModuleTextureKey: (id: string) => `fixture-${id}`
}))

function app(addonId: AppEntry['addonId']): AppEntry {
  return {
    id: 'fixture',
    name: '第五人格',
    moduleLabel: null,
    launchMethods: [{
      id: 'default',
      name: '启动',
      targetPath: 'C:\\Tools\\idv-login\\点我启动工具.bat',
      arguments: '--open-ui',
      workingDirectory: 'C:\\Tools\\idv-login',
      runAsAdmin: true
    }],
    defaultLaunchMethodId: 'default',
    gameDirectory: null,
    environmentVariables: {},
    addonId,
    iconFile: null,
    wallpapers: [],
    wallpaperSettings: { strategy: 'loop', trigger: 'appSwitch', intervalMinutes: 30 },
    wallpaperIndex: 0,
    themeColor: null,
    glass: {
      material: 'blur', brightness: 50, blur: 18, opacity: 50
    } as AppEntry['glass'],
    autoTheme: false,
    backgroundBlur: 0,
    backgroundDim: 100,
    screenshotDirectory: null,
    monitorProcessNames: [],
    gachaShowSecond: false,
    linkedLaunchIds: [],
    defaultLinkedLaunchId: null,
    launchEffect: 'none',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  } as AppEntry
}

function info(overrides: Partial<UpdateInfo> = {}): UpdateInfo {
  return {
    game: 'identityv',
    currentVersion: '6.3.3',
    latestVersion: '6.3.4',
    preDownloadVersion: null,
    hasUpdate: true,
    supported: true,
    mainSizeBytes: 1024,
    preDownloadSizeBytes: 0,
    ...overrides
  }
}

function installDom(): void {
  vi.stubGlobal('window', {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    requestAnimationFrame: globalThis.setTimeout
  })
  vi.stubGlobal('DOMRect', class {
    x: number
    y: number
    width: number
    height: number
    constructor(x = 0, y = 0, width = 0, height = 0) {
      this.x = x
      this.y = y
      this.width = width
      this.height = height
    }
  })
}

function renderHome(addonId: AppEntry['addonId'], updateInfo: UpdateInfo | undefined,
  status: UpdateStatus | null = null): string {
  const entry = app(addonId)
  const addon: AddonDescriptor = {
    id: addonId ?? 'genshin',
    name: 'fixture',
    capabilities: { gacha: addonId !== 'identityv', update: addonId !== 'identityv', gallery: true },
    defaultMonitorProcessNames: []
  }
  const noop = vi.fn()
  return renderToStaticMarkup(createElement(HomeView, {
    entry,
    addon,
    windowVisible: true,
    running: false,
    starting: false,
    startedAt: undefined,
    elapsedSec: undefined,
    activeSince: undefined,
    totalSec: 0,
    updateInfo,
    updateStatus: status,
    linkedLaunches: [],
    runningKeys: [],
    onLaunch: noop,
    onStop: noop,
    onUpdateToggle: noop,
    onPreDownloadToggle: noop,
    onShowStats: noop,
    onWallpaperStep: noop,
    onLaunchLinked: noop,
    onStopLinked: noop,
    onMoveModule: noop,
    onModuleUnplaceable: noop
  }))
}

function startButtonText(html: string): string {
  const match = /<button[^>]*class="start-btn[^"]*"[^>]*>([\s\S]*?)<\/button>/.exec(html)
  return match ? match[1].replace(/<[^>]+>/g, '') : ''
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Identity V home update control', () => {
  it('keeps the independent update label distinct from the game launcher', () => {
    expect(isIdentityVApp({ addonId: 'identityv' })).toBe(true)
    expect(isIdentityVApp({ addonId: 'genshin' })).toBe(false)
    expect(identityVUpdateLabel(info())).toBe('更新第三方启动器')
    expect(identityVUpdateLabel(info({ installerReady: true }))).toBe('打开安装包')
    expect(identityVUpdateLabel(undefined)).toBe('更新第三方启动器')
  })

  it('never replaces the launch button with an update while an update is available', () => {
    installDom()
    const html = renderHome('identityv', info())
    expect(startButtonText(html)).toBe('启动')
    expect(html).toContain('aria-label="更新第三方启动器"')
    expect(html).not.toContain('>开始更新<')
  })

  it('shows the downloaded installer action without launching it during a check', () => {
    installDom()
    const html = renderHome('identityv', info({ installerReady: true, hasUpdate: false }))
    expect(startButtonText(html)).toBe('启动')
    expect(html).toContain('aria-label="打开安装包"')
  })

  it('keeps the main button on launch and isolates the update progress ring while downloading', () => {
    installDom()
    const status: UpdateStatus = {
      appId: 'fixture',
      taskId: 'task',
      phase: 'downloading',
      progress: 0.45,
      downloadedBytes: 45,
      totalBytes: 100,
      mode: 'update',
      message: '正在下载 IDV Login 安装包…'
    }
    const html = renderHome('identityv', info(), status)
    expect(startButtonText(html)).toBe('启动')
    expect(html).toContain('aria-label="更新中 · 45%"')
  })

  it('preserves the existing non-Identity-V update semantics', () => {
    installDom()
    const html = renderHome('genshin', info({ game: 'genshin' }))
    expect(startButtonText(html)).toBe('开始更新')
  })

  it('points failed Identity V actions at the real default BAT, not idv-login.exe', () => {
    for (const message of [IDENTITY_V_START_ERROR, IDENTITY_V_CHECK_ERROR]) {
      expect(message).toContain('点我启动工具.bat')
      expect(message).not.toContain('idv-login.exe')
    }

    installDom()
    const html = renderToStaticMarkup(createElement(UpdateView, {
      entry: app('identityv'),
      info: info({ supported: false, hasUpdate: true }),
      status: undefined,
      onCheck: vi.fn(),
      onBack: vi.fn(),
      onToast: vi.fn()
    }))
    expect(html).toContain(IDENTITY_V_CHECK_ERROR)
    expect(html).not.toContain('idv-login.exe')
  })

  it('renders Identity V update-page wording as idv-login only, not a game update', () => {
    installDom()
    const entry = app('identityv')
    const html = renderToStaticMarkup(createElement(UpdateView, {
      entry,
      info: info({ installerReady: true }),
      status: undefined,
      onCheck: vi.fn(),
      onBack: vi.fn(),
      onToast: vi.fn()
    }))
    expect(html).toContain('只更新第三方启动器')
    expect(html).toContain('打开安装包')
    expect(html).toContain('不会更新或改动第五人格游戏本体')
    expect(html).not.toContain('预下载')
  })
})
