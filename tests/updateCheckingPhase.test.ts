import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { AddonDescriptor, AppEntry, UpdateInfo, UpdateStatus } from '../src/shared/types'
import HomeView from '../src/renderer/src/components/HomeView'
import UpdateView from '../src/renderer/src/components/UpdateView'

vi.mock('../src/renderer/src/components/Icon', () => ({
  default: () => createElement('span', { 'data-icon': 'fixture' })
}))
vi.mock('../src/renderer/src/theme/textureSession', () => ({
  homeModuleTextureKey: (id: string) => `fixture-${id}`
}))

function app(): AppEntry {
  return {
    id: 'nte-fixture',
    name: '异环',
    moduleLabel: null,
    launchMethods: [{
      id: 'default',
      name: '启动',
      targetPath: 'D:\\Games\\NTE\\HTGame.exe',
      arguments: '',
      workingDirectory: 'D:\\Games\\NTE',
      runAsAdmin: false
    }],
    defaultLaunchMethodId: 'default',
    gameDirectory: 'D:\\Games\\NTE',
    environmentVariables: {},
    addonId: 'nte',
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

function info(): UpdateInfo {
  return {
    game: 'nte',
    currentVersion: '1.0.0',
    latestVersion: '1.1.0',
    preDownloadVersion: null,
    hasUpdate: true,
    supported: true,
    mainSizeBytes: 4096,
    preDownloadSizeBytes: 0
  }
}

function status(phase: UpdateStatus['phase'], overrides: Partial<UpdateStatus> = {}): UpdateStatus {
  return {
    appId: 'nte-fixture',
    taskId: 'task',
    phase,
    progress: 0.35,
    downloadedBytes: 0,
    totalBytes: 0,
    mode: 'update',
    message: '正在检查本地游戏文件…',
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

function renderHome(current: UpdateStatus | null): string {
  const entry = app()
  const addon: AddonDescriptor = {
    id: 'nte',
    name: '异环',
    capabilities: { gacha: true, update: true, gallery: true },
    defaultMonitorProcessNames: []
  }
  return renderToStaticMarkup(createElement(HomeView, {
    entry,
    addon,
    windowVisible: true,
    running: false,
    starting: false,
    totalSec: 0,
    updateInfo: info(),
    updateStatus: current,
    linkedLaunches: [],
    runningKeys: [],
    onLaunch: vi.fn(),
    onStop: vi.fn(),
    onUpdateToggle: vi.fn(),
    onPreDownloadToggle: vi.fn(),
    onShowStats: vi.fn(),
    onWallpaperStep: vi.fn(),
    onLaunchLinked: vi.fn(),
    onStopLinked: vi.fn(),
    onMoveModule: vi.fn(),
    onModuleUnplaceable: vi.fn()
  }))
}

function startButtonText(html: string): string {
  const match = /<button[^>]*class="start-btn[^"]*"[^>]*>([\s\S]*?)<\/button>/.exec(html)
  return match ? match[1].replace(/<[^>]+>/g, '') : ''
}

function renderUpdate(current: UpdateStatus): string {
  return renderToStaticMarkup(createElement(UpdateView, {
    entry: app(),
    info: info(),
    status: current,
    onCheck: vi.fn(),
    onBack: vi.fn(),
    onToast: vi.fn()
  }))
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('checking update phase', () => {
  it('separates preparation, verification and component transfers from the game bar', () => {
    installDom()
    const preparing = renderUpdate(status('checking', { mainProgress: 0, progress: 0, message: '正在准备更新清单…' }))
    expect(preparing.match(/role="progressbar"/g)).toHaveLength(2)
    expect(preparing).toContain('setup-bar-indeterminate')
    const verifying = status('checking', { mainProgress: 1, progress: 0.428, message: '正在校验更新文件…' })
    const current = renderUpdate(verifying)
    expect(current.match(/role="progressbar"/g)).toHaveLength(2)
    expect(current).toContain('aria-valuenow="100"')
    expect(current).toContain('aria-valuenow="42"')
    expect(startButtonText(renderHome(verifying))).toContain('校验 42%')
    expect(current).not.toContain('0 B / 0 B')
    const extra = renderUpdate(status('downloading', { mainProgress: 1, progress: 0.12, message: '正在下载游戏附加资源…' }))
    expect(extra).toContain('正在下载游戏附加资源…')
    expect(extra).toContain('aria-valuenow="100"')
    expect(extra).toContain('aria-valuenow="12"')
  })

  it('is an active home phase with the same pause control and no download speed/ETA', () => {
    installDom()
    const html = renderHome(status('checking', { progress: 0.35 }))

    expect(startButtonText(html)).toBe('检查中…')
    expect(html).toContain('aria-label="暂停更新"')
    expect(html).not.toContain('MB/s')
    expect(html).not.toContain('0 B / 0 B')
  })

  it('renders checking progress and wording on the update page without fake transfer figures', () => {
    installDom()
    const html = renderUpdate(status('checking', { progress: 0.35 }))

    expect(html).toContain('正在检查本地游戏文件…')
    expect(html).toContain('aria-valuenow="35"')
    expect(html).toContain('暂停检查')
    expect(html).not.toContain('MB/s')
    expect(html).not.toContain('0 B / 0 B')
  })

  it('keeps paused, failed and done task states visible on the update page', () => {
    installDom()
    expect(renderUpdate(status('paused', { message: '已暂停' }))).toContain('已暂停')
    expect(renderUpdate(status('error', { message: '检查失败' }))).toContain('检查失败')
    expect(renderUpdate(status('done', { progress: 1 }))).toContain('更新完成')
  })
})
