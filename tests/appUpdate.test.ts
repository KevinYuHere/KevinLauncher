import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppUpdateInfo } from '../src/shared/types'
import { AppUpdateChecker } from '../src/main/services/appUpdate'
import * as modelHost from '../src/main/services/wallpaperModels'
import * as hostPresence from '../src/main/services/wallpaperHost'
import {
  deltaAssetName, isExactUpdateCompatibility, isHotUpdateCompatible,
  parseBetaVerification, parseUpdateCompatibility, parseUpdateManifest
} from '../src/main/services/appUpdateManifest'
import {
  launcherUpdateAccess, runWithDataAccess, withExclusiveDataAccess, withShutdownDataAccess
} from '../src/main/ipc/dataAccess'

const mocks = vi.hoisted(() => ({
  data: '',
  currentVersion: '2.0.4',
  channel: 'stable' as 'stable' | 'beta',
  openPath: vi.fn(async () => ''),
  quit: vi.fn(),
  relaunch: vi.fn(),
  exit: vi.fn(),
  extract: vi.fn(),
  applyDelta: vi.fn(),
  backup: vi.fn(),
  flush: vi.fn()
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getPath: () => mocks.data,
    quit: mocks.quit,
    relaunch: mocks.relaunch,
    exit: mocks.exit
  },
  shell: { openPath: mocks.openPath }
}))
vi.mock('../src/main/services/appVersion', () => ({
  currentAppVersion: () => mocks.currentVersion,
  loadedApplication: () => ({
    version: mocks.currentVersion, directory: join(process.resourcesPath, `app-${mocks.currentVersion}`), pending: false
  })
}))
vi.mock('../src/main/services/appStore', () => ({
  AppStore: { launcherSettings: async () => ({ updateChannel: mocks.channel }) }
}))
vi.mock('../src/main/services/updateDownload', async importOriginal => ({
  ...await importOriginal<typeof import('../src/main/services/updateDownload')>(),
  extractPayload: mocks.extract
}))
vi.mock('../src/main/services/appUpdateDelta', () => ({ applyAppDelta: mocks.applyDelta }))
vi.mock('../src/main/services/dataBackup', async importOriginal => ({
  ...await importOriginal<typeof import('../src/main/services/dataBackup')>(),
  backupUserData: mocks.backup
}))
vi.mock('../src/main/services/shutdown', () => ({ flushBeforeShutdown: mocks.flush }))
vi.mock('../src/main/services/behavior', () => ({ markQuitting: vi.fn() }))
vi.mock('../src/main/services/logger', () => ({ log: vi.fn(), flushLauncherLogs: async () => {} }))

const version = '2.0.5'
const asset = 'some exact bytes for the application update'
const sha256 = createHash('sha256').update(asset).digest('hex')
const installerName = `KevinLauncher-Installer-${version}.exe`
const originalRuntime = Object.getOwnPropertyDescriptor(process.versions, 'electron')
const originalResources = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
let dir: string
let extractedVersion: string
const compatibility = { shellProtocol: 2, installProtocol: 1, dataSchema: 1, hostSha256: 'a'.repeat(64) }
let installedCompatibility: typeof compatibility & { hostSha256Alternates?: string[] } = compatibility
let extractedCompatibility: typeof compatibility & { hostSha256Alternates?: string[] } = compatibility

const manifest = (
  electron: string,
  installer = false,
  targetCompatibility: typeof compatibility & { hostSha256Alternates?: string[] } = compatibility
) => ({
  version, electron, appSize: 16384, payloadSize: Buffer.byteLength(asset), payloadSha256: sha256,
  compatibility: targetCompatibility,
  ...(installer ? { installerName, installerSize: Buffer.byteLength(asset), installerSha256: sha256 } : {})
})

const betaVersion = '3.0.0-beta.8'
const betaInstallerName = `KevinLauncher-Installer-${betaVersion}.exe`
const betaInstaller = 'verified beta installer bytes'
const betaInstallerSha = createHash('sha256').update(betaInstaller).digest('hex')
const betaVerification = {
  version: betaVersion,
  installer: betaInstallerName,
  size: Buffer.byteLength(betaInstaller),
  sha256: betaInstallerSha,
  installerMode: 'requireAdministrator',
  entryMode: 'requireAdministrator',
  runtimeMode: 'asInvoker'
}

function legacyBetaInfo(critical = false): AppUpdateInfo {
  return {
    version: betaVersion,
    critical,
    name: `KevinLauncher ${betaVersion}`,
    notes: `Beta ${betaVersion} notes`,
    htmlUrl: `https://github.com/KevinYuHere/KevinLauncher/releases/tag/v${betaVersion}`,
    payloadUrls: [],
    payloadSize: 0,
    payloadSha256: null,
    installSize: 0,
    electronVersion: null,
    installerUrls: ['https://github.com/KevinYuHere/KevinLauncher/releases/download/' +
      `v${betaVersion}/${betaInstallerName}`],
    installerName: betaInstallerName,
    installerSize: Buffer.byteLength(betaInstaller),
    installerSha256: betaInstallerSha,
    publishedAt: ''
  }
}

const beta11 = '3.0.0-beta.11'
const beta12 = '3.0.0-beta.12'
const beta12Delta = 'delta'
const beta12DeltaSha = createHash('sha256').update(beta12Delta).digest('hex')
const beta12DeltaName = deltaAssetName(beta11, beta12)

function conventionalBetaManifest(
  target: string,
  electron: string,
  options: { installer?: boolean; deltaFrom?: string } = {}
): Record<string, unknown> {
  const fromVersion = options.deltaFrom
  return {
    version: target,
    electron,
    appSize: 16384,
    payloadSize: Buffer.byteLength(asset),
    payloadSha256: sha256,
    compatibility,
    ...(options.installer
      ? {
          installerName: `KevinLauncher-Installer-${target}.exe`,
          installerSize: Buffer.byteLength(betaInstaller),
          installerSha256: betaInstallerSha
        }
      : {}),
    ...(fromVersion
      ? {
          delta: {
            fromVersion,
            name: deltaAssetName(fromVersion, target),
            size: Buffer.byteLength(beta12Delta),
            sha256: beta12DeltaSha
          }
        }
      : {})
  }
}

function conventionalBetaRelease(
  manifestBody: Record<string, unknown>,
  options: { installer?: boolean; deltaFrom?: string } = {}
): Record<string, unknown> {
  const target = String(manifestBody.version)
  const assets: Record<string, unknown>[] = [
    { name: 'update-manifest.json' },
    { name: `KevinLauncher-${target}-app.zip`, size: Buffer.byteLength(asset) }
  ]
  if (options.installer) {
    assets.push({ name: `KevinLauncher-Installer-${target}.exe`, size: Buffer.byteLength(betaInstaller) })
  }
  if (options.deltaFrom) {
    assets.push({ name: deltaAssetName(options.deltaFrom, target), size: Buffer.byteLength(beta12Delta) })
  }
  return {
    tag_name: `v${target}`,
    name: `KevinLauncher ${target}`,
    body: `Beta ${target} notes`,
    prerelease: true,
    assets
  }
}

function stubConventionalBeta(
  manifestBody: Record<string, unknown>,
  release: Record<string, unknown>
): ReturnType<typeof vi.fn> {
  const target = String(manifestBody.version)
  const appZipName = `KevinLauncher-${target}-app.zip`
  const installerName = `KevinLauncher-Installer-${target}.exe`
  const deltaName = String(
    (manifestBody.delta as { name?: string } | undefined)?.name ?? beta12DeltaName
  )
  const fetchMock = vi.fn(async (input: string) => {
    if (input.endsWith('/releases')) return Response.json([release])
    if (input.endsWith('/update-manifest.json')) return Response.json(manifestBody)
    if (input.endsWith(`/${appZipName}`)) return new Response(asset, { status: 200 })
    if (input.endsWith(`/${installerName}`)) return new Response(betaInstaller, { status: 200 })
    if (input.endsWith(`/${deltaName}`) && manifestBody.delta) {
      return new Response(beta12Delta, { status: 200 })
    }
    throw new Error(`Unexpected URL in test: ${input}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

/** A checker whose auto-start waits forever, so a check can be inspected in isolation. */
function blockedChecker(): AppUpdateChecker {
  return new AppUpdateChecker({ ...launcherUpdateAccess, run: () => new Promise<void>(() => {}) })
}

function stableManifest(releaseVersion: string, critical = false): Record<string, unknown> {
  return {
    version: releaseVersion,
    electron: '44.7.0',
    appSize: 16384,
    payloadSize: Buffer.byteLength(asset),
    payloadSha256: sha256,
    compatibility,
    critical
  }
}

/** A verified stable offer, as stored in the cache or a direct critical marker. */
function stableInfo(target: string, critical = false): AppUpdateInfo {
  const body = stableManifest(target, critical)
  return {
    version: target,
    critical,
    name: `KevinLauncher ${target}`,
    notes: `Release ${target}`,
    htmlUrl: `https://github.com/KevinYuHere/KevinLauncher/releases/tag/v${target}`,
    payloadUrls: [`https://github.com/KevinYuHere/KevinLauncher/releases/download/` +
      `v${target}/KevinLauncher-${target}-app.zip`],
    payloadSize: Number(body.payloadSize),
    payloadSha256: String(body.payloadSha256),
    installSize: Number(body.appSize),
    electronVersion: '44.7.0',
    compatibility,
    installerUrls: [],
    installerName: null,
    installerSize: 0,
    installerSha256: null,
    publishedAt: ''
  }
}

function betaRelease(assetSize = Buffer.byteLength(betaInstaller)) {
  return {
    tag_name: `v${betaVersion}`,
    name: `KevinLauncher ${betaVersion}`,
    body: `Beta ${betaVersion} notes`,
    prerelease: true,
    assets: [
      { name: 'beta-verification.json', id: 21 },
      { name: betaInstallerName, id: 20, size: assetSize }
    ]
  }
}

function stableRelease(releaseVersion: string) {
  return { tag_name: `v${releaseVersion}`, prerelease: false, assets: [] }
}

interface StubGitHubOptions {
  stableVersions?: string[]
  criticalStableVersions?: string[]
  stableManifestFailures?: string[]
  betaVerificationBody?: unknown
  deferredStableManifest?: { version: string; response: Promise<Response> }
}

function stubGitHub(releases: unknown[], options: StubGitHubOptions = {}): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (input: string) => {
    if (input.endsWith('/releases')) return Response.json(releases)
    const stableVersion = options.stableVersions?.find(item => input.endsWith(`/v${item}/update-manifest.json`))
    if (stableVersion) {
      if (options.stableManifestFailures?.includes(stableVersion)) {
        return new Response('unavailable', { status: 503 })
      }
      if (options.deferredStableManifest?.version === stableVersion) {
        return options.deferredStableManifest.response
      }
      return Response.json(stableManifest(
        stableVersion, options.criticalStableVersions?.includes(stableVersion)
      ))
    }
    const stablePayload = options.stableVersions?.find(item =>
      input.endsWith(`/KevinLauncher-${item}-app.zip`)
    )
    if (stablePayload) return new Response(asset, { status: 200 })
    if (input.endsWith('/releases/assets/21')) {
      return Response.json(options.betaVerificationBody ?? betaVerification)
    }
    if (input.endsWith('/releases/assets/20') || input.endsWith(`/${betaInstallerName}`)) {
      return new Response(betaInstaller, { status: 200 })
    }
    throw new Error(`Unexpected URL in test: ${input}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

beforeEach(async () => {
  vi.clearAllMocks()
  mocks.currentVersion = '2.0.4'
  mocks.channel = 'stable'
  mocks.flush.mockImplementation(async (beforeDispose?: () => Promise<void>) => { await beforeDispose?.() })
  dir = await fs.mkdtemp(join(tmpdir(), 'app-update-test-'))
  extractedVersion = version
  installedCompatibility = compatibility
  extractedCompatibility = compatibility
  mocks.data = join(dir, 'data')
  mocks.backup.mockResolvedValue({ status: 'complete', copied: 1, failed: 0 })
  Object.defineProperty(process.versions, 'electron', { configurable: true, value: '44.7.0' })
  Object.defineProperty(process, 'resourcesPath', { configurable: true, value: join(dir, 'resources') })
  await fs.mkdir(process.resourcesPath)
  await fs.writeFile(join(process.resourcesPath, 'release-compatibility.json'), JSON.stringify(installedCompatibility))
  const writePrepared = async (target: string): Promise<void> => {
    await fs.mkdir(target, { recursive: true })
    for (const file of ['out/main/index.js', 'out/preload/index.js', 'out/renderer/index.html']) {
      const path = join(target, file)
      await fs.mkdir(join(path, '..'), { recursive: true })
      await fs.writeFile(path, '')
    }
    await fs.writeFile(join(target, 'package.json'), JSON.stringify({ version: extractedVersion }))
    await fs.writeFile(join(target, 'release-compatibility.json'), JSON.stringify(extractedCompatibility))
  }
  mocks.extract.mockImplementation(async (_archive: string, target: string) => writePrepared(target))
  mocks.applyDelta.mockImplementation(
    async (_archive: string, _base: string, target: string) => writePrepared(target)
  )
})

afterEach(async () => {
  vi.unstubAllGlobals()
  if (originalRuntime) Object.defineProperty(process.versions, 'electron', originalRuntime)
  else Reflect.deleteProperty(process.versions, 'electron')
  if (originalResources) Object.defineProperty(process, 'resourcesPath', originalResources)
  else Reflect.deleteProperty(process, 'resourcesPath')
  // A critical offer may still be persisting its marker when a test ends;
  // Windows can report ENOTEMPTY while that file appears. Retry the cleanup
  // instead of failing the suite on a teardown race.
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

function stubRelease(
  runtime: string,
  serve: () => string,
  targetCompatibility: typeof compatibility & { hostSha256Alternates?: string[] } = compatibility,
  installer = runtime !== '44.7.0'
): ReturnType<typeof vi.fn> {
  const download = vi.fn(serve)
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    if (input.endsWith('/releases')) {
      return Response.json([{ tag_name: `v${version}`, assets: [{ name: 'update-manifest.json', id: 1 }] }])
    }
    if (input.endsWith('/releases/assets/1')) {
      // Unauthenticated asset API can return metadata despite HTTP 200.
      return Response.json({ name: 'update-manifest.json', size: 150 })
    }
    if (input.endsWith(`/releases/download/v${version}/update-manifest.json`)) {
      return Response.json(manifest(runtime, installer, targetCompatibility))
    }
    if (input.endsWith(`/KevinLauncher-${version}-app.zip`) || input.endsWith(`/${installerName}`)) {
      return new Response(download(), { status: 200 })
    }
    throw new Error(`Unexpected URL in test: ${input}`)
  }))
  return download
}

describe('update manifest integrity', () => {
  it('revalidates queued starts after a data move and only downloads the offer once', async () => {
    const download = stubRelease('44.7.0', () => asset)
    const checker = new AppUpdateChecker(launcherUpdateAccess)
    await checker.check()
    const hold = Promise.withResolvers<void>()
    const moving = withExclusiveDataAccess('move', () => hold.promise)
    try {
      checker.begin()
      checker.begin()
      expect(checker.isRunning()).toBe(false)
      expect(download).not.toHaveBeenCalled()
    } finally {
      hold.resolve()
      await moving
    }
    await vi.waitFor(() => expect(checker.stateSnapshot().phase).toBe('done'))
    expect(download).toHaveBeenCalledOnce()
    expect(mocks.relaunch).toHaveBeenCalledOnce()
  })

  it('auto-starts a critical update but leaves an early pre-download controllable until it drains', async () => {
    const fetchMock = stubGitHub([stableRelease(version)], {
      stableVersions: [version], criticalStableVersions: [version]
    })
    const { promise, resolve } = Promise.withResolvers<void>()
    const game = runWithDataAccess('update:start', () => promise)
    const checkpoint = vi.fn()
    const checker = new AppUpdateChecker(launcherUpdateAccess, checkpoint)
    const phases: string[] = []
    checker.onState(state => phases.push(state.phase))
    try {
      await checker.check('auto')
      await vi.waitFor(() => expect(checker.stateSnapshot()).toMatchObject({
        phase: 'waitingForGame', critical: true, percent: 100, retry: 0, version
      }))
      expect(checker.isRunning()).toBe(true)
      checker.begin()
      checker.toggle()
      await expect(runWithDataAccess('apps:list', () => 'readable')).resolves.toBe('readable')
      await expect(runWithDataAccess('update:status', () => 'downloading')).resolves.toBe('downloading')
      expect(checkpoint).not.toHaveBeenCalled()
      expect(mocks.relaunch).not.toHaveBeenCalled()
      await runWithDataAccess('update:cancel', () => resolve())
    } finally {
      resolve()
      await game
      await vi.waitFor(() => expect(checker.isRunning()).toBe(false))
    }
    expect(phases).not.toContain('error')
    expect(phases.indexOf('waitingForGame')).toBeLessThan(phases.indexOf('installing'))
    expect(checker.stateSnapshot()).toMatchObject({ phase: 'done', critical: true, retry: 0 })
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('-app.zip'))).toHaveLength(1)
    expect(checkpoint).toHaveBeenCalledOnce()
    expect(mocks.backup).toHaveBeenCalledWith(`update ${version}`)
    expect(checkpoint.mock.invocationCallOrder[0]).toBeLessThan(mocks.backup.mock.invocationCallOrder[0])
    expect(mocks.extract).toHaveBeenCalledOnce()
    expect(mocks.relaunch).toHaveBeenCalledOnce()
  })

  it('waits for a game started during the download before handing off to the installer', async () => {
    const { promise, resolve } = Promise.withResolvers<void>()
    let game: Promise<void> | undefined
    const download = stubRelease('45.0.0', () => {
      game = runWithDataAccess('update:start', () => promise)
      return asset
    })
    const checker = new AppUpdateChecker(launcherUpdateAccess)
    await checker.check()
    checker.begin()
    try {
      await vi.waitFor(() => expect(checker.stateSnapshot().phase).toBe('waitingForGame'))
      expect(mocks.openPath).not.toHaveBeenCalled()
      expect(mocks.quit).not.toHaveBeenCalled()
    } finally {
      resolve()
      await game
      await vi.waitFor(() => expect(checker.isRunning()).toBe(false))
    }
    expect(download).toHaveBeenCalledOnce()
    expect(mocks.openPath).toHaveBeenCalledOnce()
    expect(mocks.quit).toHaveBeenCalledOnce()
  })

  it('rejects an installer changed during a long game download', async () => {
    stubRelease('45.0.0', () => asset)
    const { promise, resolve } = Promise.withResolvers<void>()
    const game = runWithDataAccess('update:start', () => promise)
    const checker = new AppUpdateChecker(launcherUpdateAccess)
    await checker.check()
    checker.begin()
    try {
      await vi.waitFor(() => expect(checker.stateSnapshot().phase).toBe('waitingForGame'))
      await fs.writeFile(join(mocks.data, 'update-staging', version, installerName), 'x'.repeat(asset.length))
    } finally {
      resolve()
      await game
      await vi.waitFor(() => expect(checker.isRunning()).toBe(false))
    }
    expect(checker.stateSnapshot()).toMatchObject({ phase: 'error', error: expect.stringContaining('校验失败') })
    expect(mocks.openPath).not.toHaveBeenCalled()
    expect(mocks.quit).not.toHaveBeenCalled()
  })

  it('offers only a newer stable release when the installed application is a Beta', async () => {
    mocks.currentVersion = '2.0.6-beta.1'
    await fs.mkdir(mocks.data)
    await fs.writeFile(join(mocks.data, 'simulate-app-update.json'), JSON.stringify({ version: '9.9.9' }))
    stubRelease('44.7.0', () => asset)
    const checker = new AppUpdateChecker()
    expect(await checker.check()).toMatchObject({ current: mocks.currentVersion, hasUpdate: false, error: undefined })

    const available = '2.0.6'
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      if (input.endsWith('/releases')) {
        return Response.json([
          { tag_name: 'v2.0.7-beta.1', prerelease: true },
          { tag_name: `v${available}` }
        ])
      }
      if (input.endsWith(`/v${available}/update-manifest.json`)) {
        return Response.json({ ...manifest('44.7.0'), version: available })
      }
      throw new Error(`Unexpected URL in test: ${input}`)
    }))
    expect(await checker.check('manual')).toMatchObject({
      current: mocks.currentVersion, hasUpdate: true, info: { version: available }
    })
  })

  it('requires matching version, runtime and valid hashes for offered artifacts', () => {
    expect(() => parseUpdateManifest(JSON.stringify(manifest('44.7.0')), '3.0.0')).toThrow()
    expect(() => parseUpdateManifest(JSON.stringify(manifest('')))).toThrow()
    expect(() => parseUpdateManifest(JSON.stringify({
      ...manifest('44.7.0', true), installerSha256: null
    }))).toThrow()
    expect(parseUpdateManifest(JSON.stringify(manifest('44.7.0')), version).payloadSha256).toBe(sha256)
  })

  it('accepts only a canonical delta for one exact source version', () => {
    const delta = {
      fromVersion: beta11,
      name: beta12DeltaName,
      size: Buffer.byteLength(beta12Delta),
      sha256: beta12DeltaSha.toUpperCase()
    }
    expect(parseUpdateManifest(
      JSON.stringify({ ...conventionalBetaManifest(beta12, '44.7.0'), delta }),
      beta12
    ).delta).toEqual({ ...delta, sha256: beta12DeltaSha })
    expect(deltaAssetName(beta11, beta12)).toBe(
      `KevinLauncher-${beta11}-to-${beta12}-delta.json.gz`
    )

    for (const broken of [
      { ...delta, fromVersion: '3.0.0-beta.10' },
      { ...delta, name: `KevinLauncher-${beta11}-to-${beta12}-delta.zip` },
      { ...delta, size: 0 },
      { ...delta, sha256: 'not-a-hash' },
      { ...delta, fromVersion: beta12 }
    ]) {
      expect(() => parseUpdateManifest(
        JSON.stringify({ ...conventionalBetaManifest(beta12, '44.7.0'), delta: broken }),
        beta12
      )).toThrow()
    }
    expect(() => parseUpdateManifest(
      JSON.stringify({ ...conventionalBetaManifest(beta12, '44.7.0'), delta: 'range' }),
      beta12
    )).toThrow()
  })

  it('rejects a same-size corrupt hot-update payload before extraction and re-downloads on retry', async () => {
    let data = 'x'.repeat(Buffer.byteLength(asset))
    const download = stubRelease('44.7.0', () => data)
    const checker = new AppUpdateChecker()
    expect((await checker.check()).hasUpdate).toBe(true)
    checker.begin()
    await vi.waitFor(() => expect(checker.isRunning()).toBe(false))
    expect(checker.stateSnapshot()).toMatchObject({ phase: 'error', error: expect.stringContaining('SHA-256') })
    expect(mocks.extract).not.toHaveBeenCalled()
    expect(mocks.backup).not.toHaveBeenCalled()
    expect(await fs.readdir(join(mocks.data, 'update-staging', version))).toEqual([])

    data = asset
    checker.begin()
    await vi.waitFor(() => expect(checker.isRunning()).toBe(false))
    expect(download).toHaveBeenCalledTimes(2)
    expect(mocks.extract).toHaveBeenCalledTimes(1)
    expect(mocks.backup).toHaveBeenCalledTimes(1)
    expect(mocks.relaunch).toHaveBeenCalledTimes(1)
    expect(checker.stateSnapshot().installTotal).toBe(16384)
    expect(await fs.readFile(join(process.resourcesPath, 'app-version.txt'), 'utf8')).toBe(version)
  })

  it('tries another manifest URL and switches to a verified full installer after a runtime change', async () => {
    stubRelease('45.0.0', () => asset)
    const checker = new AppUpdateChecker()
    expect((await checker.check()).info?.electronVersion).toBe('45.0.0')
    checker.begin()
    await vi.waitFor(() => expect(checker.isRunning()).toBe(false))
    const installer = join(mocks.data, 'update-staging', version, installerName)
    expect(await fs.readFile(installer, 'utf8')).toBe(asset)
    expect(mocks.openPath).toHaveBeenCalledTimes(1)
    expect(mocks.openPath).toHaveBeenCalledWith(installer)
    expect(mocks.extract).not.toHaveBeenCalled()
    expect(mocks.quit).toHaveBeenCalledTimes(1)
  })

  it('keeps the current pointer if the unpacked application has a different version', async () => {
    extractedVersion = '2.0.4'
    stubRelease('44.7.0', () => asset)
    const pointer = join(process.resourcesPath, 'app-version.txt')
    await fs.writeFile(pointer, extractedVersion)
    const checker = new AppUpdateChecker()
    await checker.check()
    checker.begin()
    await vi.waitFor(() => expect(checker.isRunning()).toBe(false))
    expect(checker.stateSnapshot()).toMatchObject({ phase: 'error', error: expect.stringContaining('版本') })
    expect(await fs.readFile(pointer, 'utf8')).toBe(extractedVersion)
    expect(mocks.relaunch).not.toHaveBeenCalled()
  })

  it('retains the verified download and stops before extraction or pointer changes when backup fails', async () => {
    stubRelease('44.7.0', () => asset)
    mocks.backup.mockResolvedValue({ status: 'failed', copied: 0, failed: 1, message: '缺少壁纸' })
    const pointer = join(process.resourcesPath, 'app-version.txt')
    await fs.writeFile(pointer, '2.0.4')
    const checker = new AppUpdateChecker()
    await checker.check()
    checker.begin()
    await vi.waitFor(() => expect(checker.isRunning()).toBe(false))
    expect(checker.stateSnapshot()).toMatchObject({ phase: 'error', error: expect.stringContaining('缺少壁纸') })
    expect(mocks.extract).not.toHaveBeenCalled()
    expect(mocks.relaunch).not.toHaveBeenCalled()
    expect(await fs.readFile(pointer, 'utf8')).toBe('2.0.4')
    expect(await fs.readFile(join(mocks.data, 'update-staging', version, 'app.zip'), 'utf8')).toBe(asset)
  })

  it('leaves the existing app selected when final user-data saving fails, then reuses the download', async () => {
    const download = stubRelease('44.7.0', () => asset)
    const pointer = join(process.resourcesPath, 'app-version.txt')
    await fs.writeFile(pointer, '2.0.4')
    mocks.flush.mockRejectedValueOnce(new Error('写入用户数据失败'))
    const checker = new AppUpdateChecker()
    await checker.check()
    checker.begin()
    await vi.waitFor(() => expect(checker.isRunning()).toBe(false))
    expect(checker.stateSnapshot()).toMatchObject({ phase: 'error', message: expect.stringContaining('更新文件已准备好') })
    expect(await fs.readFile(pointer, 'utf8')).toBe('2.0.4')
    expect(mocks.relaunch).not.toHaveBeenCalled()
    checker.begin()
    await vi.waitFor(() => expect(checker.isRunning()).toBe(false))
    expect(download).toHaveBeenCalledTimes(1)
    expect(await fs.readFile(pointer, 'utf8')).toBe(version)
  })

  it('reopens data access and retries the verified download when the version pointer cannot be written', async () => {
    const shutdown = await vi.importActual<typeof import('../src/main/services/shutdown')>('../src/main/services/shutdown')
    const disposed = vi.fn()
    shutdown.onBeforeShutdown(beforeDispose => withShutdownDataAccess(async () => {}, async () => {
      await beforeDispose?.()
      disposed()
    }))
    mocks.flush.mockImplementation(shutdown.flushBeforeShutdown)
    const download = stubRelease('44.7.0', () => asset)
    const pointer = join(process.resourcesPath, 'app-version.txt')
    const marker = join(process.resourcesPath, 'app-activation.json')
    const oldActivation = { schema: 1, healthy: '2.0.4', previousHealthy: '2.0.3' }
    await fs.writeFile(pointer, '2.0.4')
    await fs.writeFile(marker, JSON.stringify(oldActivation))
    const rename = fs.rename.bind(fs)
    let failPointer = true
    const replace = vi.spyOn(fs, 'rename').mockImplementation((source, target) => {
      if (target === pointer && failPointer) return Promise.reject(new Error('版本指针被占用'))
      return rename(source, target)
    })
    try {
      const checker = new AppUpdateChecker(launcherUpdateAccess)
      await checker.check()
      checker.begin()
      await vi.waitFor(() => expect(checker.isRunning()).toBe(false))
      expect(checker.stateSnapshot()).toMatchObject({ phase: 'error', error: '版本指针被占用' })
      expect(await fs.readFile(pointer, 'utf8')).toBe('2.0.4')
      expect(JSON.parse(await fs.readFile(marker, 'utf8'))).toEqual(oldActivation)
      expect(mocks.relaunch).not.toHaveBeenCalled()
      expect(disposed).not.toHaveBeenCalled()
      await expect(runWithDataAccess('apps:update', () => 'saved')).resolves.toBe('saved')

      failPointer = false
      checker.begin()
      await vi.waitFor(() => expect(checker.isRunning()).toBe(false))
      expect(checker.stateSnapshot()).toMatchObject({ phase: 'done' })
      expect(download).toHaveBeenCalledOnce()
      expect(disposed).toHaveBeenCalledOnce()
      expect(mocks.relaunch).toHaveBeenCalledOnce()
      expect(await fs.readFile(pointer, 'utf8')).toBe(version)
    } finally {
      replace.mockRestore()
    }
  })
})

describe('light-update compatibility variants', () => {
  const primary = 'a'.repeat(64)
  const alternate = 'b'.repeat(64)
  const other = 'c'.repeat(64)
  const base = { shellProtocol: 2, installProtocol: 1, dataSchema: 1, hostSha256: primary }

  it('keeps legacy raw descriptors and normalizes optional variants', () => {
    expect(parseUpdateCompatibility(base)).toEqual(base)
    expect(parseUpdateCompatibility({ ...base, hostSha256Alternates: [] })).toEqual(base)
    expect(parseUpdateCompatibility({
      ...base,
      hostSha256: primary.toUpperCase(),
      hostSha256Alternates: [alternate.toUpperCase(), other]
    })).toEqual({ ...base, hostSha256Alternates: [alternate, other] })
  })

  it('rejects malformed optional variants', () => {
    for (const hostSha256Alternates of [
      null,
      alternate,
      [primary],
      [primary.toUpperCase()],
      [alternate, alternate],
      [alternate.toUpperCase(), alternate],
      [alternate, other, 'd'.repeat(64)],
      [alternate, 'not-a-hash'],
      [alternate, 42]
    ]) {
      expect(() => parseUpdateCompatibility({ ...base, hostSha256Alternates })).toThrow('更新兼容信息无效')
    }
    expect(() => parseUpdateManifest(JSON.stringify({
      ...manifest('44.7.0'),
      compatibility: { ...base, hostSha256Alternates: [alternate, alternate] }
    }))).toThrow()
  })

  it('accepts the installed raw host only through a verified target variant', () => {
    expect(isHotUpdateCompatible(base, base)).toBe(true)
    expect(isHotUpdateCompatible(base, {
      ...base, hostSha256: other, hostSha256Alternates: [alternate]
    })).toBe(false)
    expect(isHotUpdateCompatible(base, {
      ...base, hostSha256: other, hostSha256Alternates: [alternate, primary]
    })).toBe(true)
    expect(isHotUpdateCompatible(base, {
      ...base, installProtocol: 2, hostSha256: other, hostSha256Alternates: [primary]
    })).toBe(false)
    expect(isHotUpdateCompatible({ ...base, shellProtocol: 1 }, { ...base, shellProtocol: 1 })).toBe(false)
  })

  it('requires exact descriptor equality for the verified payload', () => {
    const descriptor = { ...base, hostSha256Alternates: [alternate, other] }
    expect(isExactUpdateCompatibility(descriptor, {
      ...base, hostSha256Alternates: [other.toUpperCase(), alternate.toUpperCase()]
    })).toBe(true)
    expect(isExactUpdateCompatibility(descriptor, base)).toBe(false)
    expect(isExactUpdateCompatibility(descriptor, {
      ...base, hostSha256: alternate, hostSha256Alternates: [primary, other]
    })).toBe(false)
    expect(isExactUpdateCompatibility(descriptor, {
      ...base, hostSha256Alternates: [alternate]
    })).toBe(false)
  })

  it('keeps the legacy raw-exact compatibility path on the app ZIP', async () => {
    stubRelease('44.7.0', () => asset)
    const checker = new AppUpdateChecker()
    expect((await checker.check()).hasUpdate).toBe(true)
    checker.begin()
    await vi.waitFor(() => expect(checker.isRunning()).toBe(false))
    expect(checker.stateSnapshot().phase).toBe('done')
    expect(mocks.extract).toHaveBeenCalledOnce()
    expect(mocks.openPath).not.toHaveBeenCalled()
  })

  it('applies the app ZIP when the target verifies the installed raw fingerprint', async () => {
    const target = {
      ...compatibility,
      hostSha256: 'c'.repeat(64),
      hostSha256Alternates: [compatibility.hostSha256.toUpperCase()]
    }
    extractedCompatibility = target
    stubRelease('44.7.0', () => asset, target)
    const checker = new AppUpdateChecker()
    expect((await checker.check()).hasUpdate).toBe(true)
    checker.begin()
    await vi.waitFor(() => expect(checker.isRunning()).toBe(false))
    expect(checker.stateSnapshot().phase).toBe('done')
    expect(mocks.extract).toHaveBeenCalledOnce()
    expect(mocks.applyDelta).not.toHaveBeenCalled()
    expect(mocks.openPath).not.toHaveBeenCalled()
    expect(await fs.readFile(join(process.resourcesPath, 'app-version.txt'), 'utf8')).toBe(version)
  })

  it('uses the installer when no target fingerprint variant matches the real host', async () => {
    const target = {
      ...compatibility,
      hostSha256: 'c'.repeat(64),
      hostSha256Alternates: ['b'.repeat(64)]
    }
    extractedCompatibility = target
    stubRelease('44.7.0', () => asset, target, true)
    const checker = new AppUpdateChecker()
    expect((await checker.check()).hasUpdate).toBe(true)
    checker.begin()
    await vi.waitFor(() => expect(checker.isRunning()).toBe(false))
    const installer = join(mocks.data, 'update-staging', version, installerName)
    expect(mocks.openPath).toHaveBeenCalledWith(installer)
    expect(mocks.quit).toHaveBeenCalledOnce()
    expect(mocks.extract).not.toHaveBeenCalled()
    expect(mocks.applyDelta).not.toHaveBeenCalled()
  })

  it.each([{ installProtocol: 2 }, { dataSchema: 2 }])(
    'uses the installer for a real protocol mismatch even when an alias matches (%o)',
    async changed => {
      const target = {
        ...compatibility,
        ...changed,
        hostSha256: 'c'.repeat(64),
        hostSha256Alternates: [compatibility.hostSha256]
      }
      extractedCompatibility = target
      stubRelease('44.7.0', () => asset, target, true)
      const checker = new AppUpdateChecker()
      expect((await checker.check()).hasUpdate).toBe(true)
      checker.begin()
      await vi.waitFor(() => expect(checker.isRunning()).toBe(false))
      expect(mocks.openPath).toHaveBeenCalledOnce()
      expect(mocks.extract).not.toHaveBeenCalled()
    }
  )

  it('rejects a payload descriptor whose primary conflicts even when aliases overlap', async () => {
    const target = {
      ...compatibility,
      hostSha256: 'c'.repeat(64),
      hostSha256Alternates: [compatibility.hostSha256]
    }
    extractedCompatibility = {
      ...compatibility,
      hostSha256: compatibility.hostSha256,
      hostSha256Alternates: ['c'.repeat(64)]
    }
    const pointer = join(process.resourcesPath, 'app-version.txt')
    await fs.writeFile(pointer, '2.0.4')
    stubRelease('44.7.0', () => asset, target)
    const checker = new AppUpdateChecker()
    expect((await checker.check()).hasUpdate).toBe(true)
    checker.begin()
    await vi.waitFor(() => expect(checker.isRunning()).toBe(false))
    expect(checker.stateSnapshot()).toMatchObject({
      phase: 'error', error: expect.stringContaining('兼容信息')
    })
    expect(mocks.extract).toHaveBeenCalledOnce()
    expect(mocks.openPath).not.toHaveBeenCalled()
    expect(mocks.relaunch).not.toHaveBeenCalled()
    expect(await fs.readFile(pointer, 'utf8')).toBe('2.0.4')
  })
})

describe('update channels', () => {
  it.each(['stable', 'beta'] as const)('selects the highest eligible version across release pages on %s', async channel => {
    mocks.channel = channel
    const releaseApi = 'https://api.github.com/repos/KevinYuHere/KevinLauncher/releases'
    const fetch = vi.fn(async (url: string) => {
      if (url === releaseApi) return Response.json([stableRelease('2.0.5')], {
        headers: { link: '<https://api.github.com/repositories/123/releases?page=2>; rel="next"' }
      })
      if (url === releaseApi + '?page=2') return Response.json([stableRelease('2.1.0')])
      if (url.endsWith('/v2.1.0/update-manifest.json')) return Response.json(stableManifest('2.1.0'))
      // In-range stable history is checked for inherited mandatory flags.
      if (url.endsWith('/v2.0.5/update-manifest.json')) return Response.json(stableManifest('2.0.5'))
      throw Error('Unexpected URL in test: ' + url)
    })
    vi.stubGlobal('fetch', fetch)
    expect((await new AppUpdateChecker().check('manual')).info?.version).toBe('2.1.0')
    expect(fetch).toHaveBeenCalledTimes(4)
  })

  it('offers the verified installer-only beta.8 on the Beta channel', async () => {
    mocks.currentVersion = '3.0.0-beta.7'
    mocks.channel = 'beta'
    stubGitHub([betaRelease()])
    const checker = new AppUpdateChecker()
    const status = await checker.check('manual')
    expect(status).toMatchObject({
      hasUpdate: true,
      info: {
        version: betaVersion,
        payloadUrls: [],
        installerName: betaInstallerName,
        installerSize: Buffer.byteLength(betaInstaller),
        installerSha256: betaInstallerSha,
        critical: false
      }
    })

    checker.begin()
    await vi.waitFor(() => expect(checker.isRunning()).toBe(false))
    const installer = join(mocks.data, 'update-staging', betaVersion, betaInstallerName)
    expect(await fs.readFile(installer, 'utf8')).toBe(betaInstaller)
    expect(mocks.openPath).toHaveBeenCalledWith(installer)
    expect(mocks.extract).not.toHaveBeenCalled()
    expect(mocks.backup).not.toHaveBeenCalled()
    expect(mocks.quit).toHaveBeenCalledOnce()
    expect(checker.stateSnapshot().critical).toBe(false)
  })

  it('discovers a conventional Beta manifest and hot-updates 2.0.5 from the app ZIP', async () => {
    mocks.currentVersion = '2.0.5'
    mocks.channel = 'beta'
    extractedVersion = beta12
    const body = conventionalBetaManifest(beta12, '44.7.0', { installer: true })
    const release = conventionalBetaRelease(body, { installer: true })
    const fetchMock = stubConventionalBeta(body, release)
    const checker = new AppUpdateChecker()
    const status = await checker.check('manual')
    expect(status).toMatchObject({
      hasUpdate: true,
      info: {
        version: beta12,
        critical: false,
        electronVersion: '44.7.0',
        payloadSize: Buffer.byteLength(asset),
        installerName: `KevinLauncher-Installer-${beta12}.exe`
      }
    })
    const urls = fetchMock.mock.calls.map(([url]) => String(url))
    expect(urls.some(url => url.endsWith('/update-manifest.json'))).toBe(true)
    expect(urls.some(url => url.includes('beta-verification.json'))).toBe(false)

    const target = join(process.resourcesPath, `app-${beta12}`)
    const rename = fs.rename.bind(fs)
    let interrupted = false
    const publish = vi.spyOn(fs, 'rename').mockImplementation((from, to) => {
      if (to === target && !interrupted) {
        interrupted = true
        return Promise.reject(Object.assign(new Error('directory busy'), { code: 'EBUSY' }))
      }
      return rename(from, to)
    })
    try {
      checker.begin()
      await vi.waitFor(() => expect(checker.isRunning()).toBe(false), { timeout: 10000 })
      expect(checker.stateSnapshot()).toMatchObject({ phase: 'done' })
      expect(interrupted).toBe(true)
    } finally {
      publish.mockRestore()
    }
    expect(mocks.extract).toHaveBeenCalledOnce()
    expect(mocks.openPath).not.toHaveBeenCalled()
    expect(mocks.applyDelta).not.toHaveBeenCalled()
    expect(await fs.readFile(join(process.resourcesPath, 'app-version.txt'), 'utf8')).toBe(beta12)
  })
  it.each(['old','damaged','ready'])('selects the installer once across the offline host boundary (%s)', async state=>{
    mocks.currentVersion=beta11;mocks.channel='beta';extractedVersion=beta12
    const target={...compatibility,installProtocol:3}
    extractedCompatibility=target
    await fs.writeFile(join(process.resourcesPath,'release-compatibility.json'),JSON.stringify(state==='old'?compatibility:target))
    const integrity=vi.spyOn(modelHost,'validateWallpaperHost')
    if(state==='damaged') integrity.mockRejectedValue(new Error('损坏'));else integrity.mockResolvedValue()
    try {
      const body={...conventionalBetaManifest(beta12,'44.7.0',{installer:true}),compatibility:target}
      const fetch=stubConventionalBeta(body,conventionalBetaRelease(body,{installer:true}))
      const checker=new AppUpdateChecker()
      await checker.check('manual');checker.begin()
      await vi.waitFor(()=>expect(checker.isRunning()).toBe(false))
      expect(mocks.openPath).toHaveBeenCalledTimes(state==='ready'?0:1)
      expect(mocks.extract).toHaveBeenCalledTimes(state==='ready'?1:0)
      expect(integrity).toHaveBeenCalledTimes(state==='old'?0:1)
      expect(fetch.mock.calls.filter(([url])=>String(url).endsWith('-app.zip'))).toHaveLength(state==='ready'?1:0)
    } finally {integrity.mockRestore()}
  })
  it('prompts without fetching and opens the same-version verified installer only on request',async()=>{
    mocks.currentVersion=beta12
    const body=conventionalBetaManifest(beta12,'44.7.0',{installer:true})
    const fetch=stubConventionalBeta(body,conventionalBetaRelease(body,{installer:true}))
    const checker=new AppUpdateChecker()
    expect(await checker.needsHostCompletion()).toBe(true)
    expect(fetch).not.toHaveBeenCalled()
    await checker.completeHost()
    expect(mocks.openPath).toHaveBeenCalledOnce()
    expect(mocks.extract).not.toHaveBeenCalled()
    expect(await fs.readFile(join(mocks.data,'update-staging',beta12,'KevinLauncher-Installer-'+beta12+'.exe'),'utf8')).toBe(betaInstaller)
    const restored=vi.spyOn(hostPresence,'wallpaperHostPresent').mockResolvedValue(true)
    try {
      const restarted=new AppUpdateChecker()
      expect(await restarted.needsHostCompletion()).toBe(false)
      fetch.mockClear()
      await restarted.completeHost();expect(fetch).not.toHaveBeenCalled()
    } finally {restored.mockRestore()}
  })

  it('downloads the smaller delta for the exact installed Beta and applies it off the active tree', async () => {
    mocks.currentVersion = beta11
    mocks.channel = 'beta'
    extractedVersion = beta12
    await fs.mkdir(join(process.resourcesPath, `app-${beta11}`))
    const body = conventionalBetaManifest(beta12, '44.7.0', { installer: true, deltaFrom: beta11 })
    const release = conventionalBetaRelease(body, { installer: true, deltaFrom: beta11 })
    const fetchMock = stubConventionalBeta(body, release)
    const checker = new AppUpdateChecker()
    const info = (await checker.check('manual')).info
    expect(info?.delta).toMatchObject({
      fromVersion: beta11,
      name: beta12DeltaName,
      size: Buffer.byteLength(beta12Delta),
      sha256: beta12DeltaSha
    })
    expect(info?.deltaUrls?.length).toBeGreaterThan(0)

    checker.begin()
    await vi.waitFor(() => expect(checker.isRunning()).toBe(false))
    const urls = fetchMock.mock.calls.map(([url]) => String(url))
    expect(urls.some(url => url.endsWith(`/${beta12DeltaName}`))).toBe(true)
    expect(urls.some(url => url.endsWith(`/KevinLauncher-${beta12}-app.zip`))).toBe(false)
    expect(mocks.extract).not.toHaveBeenCalled()
    expect(mocks.applyDelta).toHaveBeenCalledOnce()
    const [archive, base, prepared, from, to, size] = mocks.applyDelta.mock.calls[0] as string[]
    expect(archive).toContain(beta12DeltaName)
    expect(base).toBe(join(process.resourcesPath, `app-${beta11}`))
    expect(prepared).toContain('.kevin-payload-')
    expect(from).toBe(beta11)
    expect(to).toBe(beta12)
    expect(size).toBe(16384)
    expect(mocks.openPath).not.toHaveBeenCalled()
    expect(await fs.readFile(join(process.resourcesPath, 'app-version.txt'), 'utf8')).toBe(beta12)
  })

  it('falls back to the verified application ZIP when a delta cannot be applied', async () => {
    mocks.currentVersion = beta11
    mocks.channel = 'beta'
    extractedVersion = beta12
    const body = conventionalBetaManifest(beta12, '44.7.0', { installer: true, deltaFrom: beta11 })
    const release = conventionalBetaRelease(body, { installer: true, deltaFrom: beta11 })
    const fetchMock = stubConventionalBeta(body, release)
    mocks.applyDelta.mockRejectedValueOnce(new Error('本地旧版本文件已损坏'))
    const checker = new AppUpdateChecker()
    expect((await checker.check('manual')).hasUpdate).toBe(true)

    checker.begin()
    await vi.waitFor(() => expect(checker.isRunning()).toBe(false))
    const urls = fetchMock.mock.calls.map(([url]) => String(url))
    expect(mocks.applyDelta).toHaveBeenCalledOnce()
    expect(mocks.extract).toHaveBeenCalledOnce()
    expect(urls.some(url => url.endsWith(`/KevinLauncher-${beta12}-app.zip`))).toBe(true)
    expect(mocks.openPath).not.toHaveBeenCalled()
    expect(mocks.backup).toHaveBeenCalledOnce()
    expect(checker.stateSnapshot().phase).toBe('done')
    expect(checker.status().info?.version).toBe(beta12)
    expect(await fs.readFile(join(process.resourcesPath, 'app-version.txt'), 'utf8')).toBe(beta12)
  })

  it('ignores a delta that targets a different installed version and uses the app ZIP', async () => {
    mocks.currentVersion = beta11
    mocks.channel = 'beta'
    extractedVersion = beta12
    const body = conventionalBetaManifest(beta12, '44.7.0', {
      installer: true, deltaFrom: '3.0.0-beta.10'
    })
    const release = conventionalBetaRelease(body, { installer: true, deltaFrom: '3.0.0-beta.10' })
    const fetchMock = stubConventionalBeta(body, release)
    const checker = new AppUpdateChecker()
    expect((await checker.check('manual')).info?.delta?.fromVersion).toBe('3.0.0-beta.10')

    checker.begin()
    await vi.waitFor(() => expect(checker.isRunning()).toBe(false))
    const urls = fetchMock.mock.calls.map(([url]) => String(url))
    expect(urls.some(url => url.endsWith('/KevinLauncher-3.0.0-beta.10-to-3.0.0-beta.12-delta.json.gz'))).toBe(false)
    expect(urls.some(url => url.endsWith(`/KevinLauncher-${beta12}-app.zip`))).toBe(true)
    expect(mocks.applyDelta).not.toHaveBeenCalled()
    expect(mocks.extract).toHaveBeenCalledOnce()
    expect(await fs.readFile(join(process.resourcesPath, 'app-version.txt'), 'utf8')).toBe(beta12)
  })

  it('does not download a delta that is not smaller than the full app ZIP', async () => {
    mocks.currentVersion = beta11
    mocks.channel = 'beta'
    extractedVersion = beta12
    const body = conventionalBetaManifest(beta12, '44.7.0', { installer: true, deltaFrom: beta11 })
    body.delta = {
      ...(body.delta as Record<string, unknown>),
      size: Buffer.byteLength(asset) + 1
    }
    const release = conventionalBetaRelease(body, { installer: true, deltaFrom: beta11 })
    const fetchMock = stubConventionalBeta(body, release)
    const checker = new AppUpdateChecker()
    expect((await checker.check('manual')).info?.delta?.fromVersion).toBe(beta11)

    checker.begin()
    await vi.waitFor(() => expect(checker.isRunning()).toBe(false))
    const urls = fetchMock.mock.calls.map(([url]) => String(url))
    expect(urls.some(url => url.endsWith(`/${beta12DeltaName}`))).toBe(false)
    expect(urls.some(url => url.endsWith(`/KevinLauncher-${beta12}-app.zip`))).toBe(true)
    expect(mocks.applyDelta).not.toHaveBeenCalled()
    expect(mocks.extract).toHaveBeenCalledOnce()
  })

  it('uses the full installer for a conventional Beta when the runtime is incompatible', async () => {
    mocks.currentVersion = beta11
    mocks.channel = 'beta'
    const body = conventionalBetaManifest(beta12, '45.0.0', { installer: true, deltaFrom: beta11 })
    const release = conventionalBetaRelease(body, { installer: true, deltaFrom: beta11 })
    const fetchMock = stubConventionalBeta(body, release)
    const checker = new AppUpdateChecker()
    expect((await checker.check('manual')).info?.electronVersion).toBe('45.0.0')

    checker.begin()
    await vi.waitFor(() => expect(checker.isRunning()).toBe(false))
    const installer = join(
      mocks.data, 'update-staging', beta12, `KevinLauncher-Installer-${beta12}.exe`
    )
    expect(await fs.readFile(installer, 'utf8')).toBe(betaInstaller)
    expect(mocks.openPath).toHaveBeenCalledWith(installer)
    expect(mocks.quit).toHaveBeenCalledOnce()
    expect(mocks.applyDelta).not.toHaveBeenCalled()
    expect(mocks.extract).not.toHaveBeenCalled()
    const urls = fetchMock.mock.calls.map(([url]) => String(url))
    expect(urls.some(url => url.endsWith(`/KevinLauncher-${beta12}-app.zip`))).toBe(false)
  })

  it('keeps Beta releases out of the stable channel', async () => {
    mocks.currentVersion = '2.0.5'
    const fetchMock = stubGitHub(
      [betaRelease(), stableRelease('2.0.6')],
      { stableVersions: ['2.0.6'] }
    )
    const status = await new AppUpdateChecker().check('manual')
    expect(status.info?.version).toBe('2.0.6')
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes(betaVersion))).toBe(false)
  })

  it('makes a noncritical stable target critical when a skipped stable release is critical', async () => {
    mocks.currentVersion = '2.0.4'
    const fetchMock = stubGitHub(
      [stableRelease('2.0.5'), stableRelease('2.0.6')],
      {
        stableVersions: ['2.0.5', '2.0.6'],
        criticalStableVersions: ['2.0.5']
      }
    )
    const status = await blockedChecker().check('manual')
    expect(status.info).toMatchObject({ version: '2.0.6', critical: true })
    const urls = fetchMock.mock.calls.map(([url]) => String(url))
    expect(urls.some(url => url.endsWith('/v2.0.5/update-manifest.json'))).toBe(true)
    expect(urls.some(url => url.endsWith('/v2.0.6/update-manifest.json'))).toBe(true)
  })

  it('includes a directly critical stable target in the mandatory range', async () => {
    mocks.currentVersion = '2.0.4'
    stubGitHub(
      [stableRelease('2.0.5')],
      { stableVersions: ['2.0.5'], criticalStableVersions: ['2.0.5'] }
    )
    const status = await blockedChecker().check('manual')
    expect(status.info).toMatchObject({ version: '2.0.5', critical: true })
  })

  it('excludes the installed stable version from the mandatory range', async () => {
    mocks.currentVersion = '2.0.5'
    const fetchMock = stubGitHub(
      [stableRelease('2.0.5'), stableRelease('2.0.6')],
      {
        stableVersions: ['2.0.5', '2.0.6'],
        criticalStableVersions: ['2.0.5']
      }
    )
    const status = await blockedChecker().check('manual')
    expect(status.info).toMatchObject({ version: '2.0.6', critical: false })
    expect(fetchMock.mock.calls.some(([url]) =>
      String(url).endsWith('/v2.0.5/update-manifest.json'))).toBe(false)
  })

  it('never offers a release at or below the installed version', async () => {
    mocks.currentVersion = '2.0.6'
    const stableFetch = stubGitHub(
      [stableRelease('2.0.5'), stableRelease('2.0.6')],
      { stableVersions: ['2.0.5', '2.0.6'] }
    )
    const stable = await blockedChecker().check('manual')
    expect(stable).toMatchObject({ current: '2.0.6', hasUpdate: false, info: null })
    expect(stableFetch.mock.calls.some(([url]) =>
      String(url).endsWith('/v2.0.5/update-manifest.json'))).toBe(false)

    // The Beta channel also only accepts a SemVer increase: a stable release
    // older than the installed Beta must never be shown as a downgrade.
    mocks.currentVersion = '3.0.0-beta.12'
    mocks.channel = 'beta'
    const betaFetch = stubGitHub(
      [betaRelease(), stableRelease('2.0.5')],
      { stableVersions: ['2.0.5'] }
    )
    const beta = await blockedChecker().check('manual')
    expect(beta).toMatchObject({ current: '3.0.0-beta.12', hasUpdate: false, info: null })
    expect(betaFetch.mock.calls.some(([url]) =>
      String(url).endsWith('/v2.0.5/update-manifest.json'))).toBe(false)
  })

  it('ignores a Beta manifest critical flag that was not inherited from stable history', async () => {
    mocks.currentVersion = '2.0.5'
    mocks.channel = 'beta'
    extractedVersion = beta12
    const body = { ...conventionalBetaManifest(beta12, '44.7.0'), critical: true }
    stubConventionalBeta(body, conventionalBetaRelease(body))
    const status = await blockedChecker().check('manual')
    expect(status.info).toMatchObject({ version: beta12, critical: false })
  })

  it('offers a newer verified Beta as critical when a skipped stable release is critical', async () => {
    mocks.currentVersion = '2.0.4'
    mocks.channel = 'beta'
    const fetchMock = stubGitHub(
      [betaRelease(), stableRelease('2.0.5')],
      { stableVersions: ['2.0.5'], criticalStableVersions: ['2.0.5'] }
    )
    const checker = new AppUpdateChecker()
    const status = await checker.check('manual')
    expect(status.info).toMatchObject({ version: betaVersion, critical: true })
    expect(fetchMock.mock.calls.some(([url]) =>
      String(url).endsWith('/v2.0.5/update-manifest.json'))).toBe(true)

    // The verified Beta keeps its normal installer-only path, but the inherited
    // flag still auto-starts it and persists the critical marker.
    await vi.waitFor(() => expect(mocks.openPath).toHaveBeenCalledOnce())
    expect(mocks.extract).not.toHaveBeenCalled()
    expect(checker.stateSnapshot().critical).toBe(true)
    await vi.waitFor(async () => {
      const marker = JSON.parse(
        await fs.readFile(join(mocks.data, 'critical-update.json'), 'utf8')
      ) as { forVersion: string; inherited: boolean; info: AppUpdateInfo }
      expect(marker).toMatchObject({
        forVersion: mocks.currentVersion,
        inherited: true,
        info: { version: betaVersion, critical: true }
      })
    })
    await vi.waitFor(() => expect(checker.isRunning()).toBe(false))
  })

  it('resumes an inherited Beta critical marker only while the Beta channel is selected', async () => {
    mocks.currentVersion = '2.0.4'
    mocks.channel = 'beta'
    stubGitHub(
      [betaRelease(), stableRelease('2.0.5')],
      { stableVersions: ['2.0.5'], criticalStableVersions: ['2.0.5'] }
    )
    const first = new AppUpdateChecker()
    expect((await first.check('manual')).info).toMatchObject({
      version: betaVersion, critical: true
    })
    await vi.waitFor(() => expect(mocks.openPath).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(first.isRunning()).toBe(false))

    // The cache and marker are enough to resume the verified Beta without
    // asking GitHub again.
    const resumedFetch = vi.fn(async (input: string) => {
      if (input.endsWith('/releases/assets/20') || input.endsWith(`/${betaInstallerName}`)) {
        return new Response(betaInstaller, { status: 200 })
      }
      throw new Error(`Unexpected URL in test: ${input}`)
    })
    vi.stubGlobal('fetch', resumedFetch)
    const resumed = new AppUpdateChecker()
    expect((await resumed.check('manual')).info).toMatchObject({
      version: betaVersion, critical: true
    })
    expect(resumedFetch.mock.calls.some(([url]) =>
      String(url).endsWith('/releases') || String(url).endsWith('/update-manifest.json')))
      .toBe(false)
    await vi.waitFor(() => expect(mocks.openPath).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(resumed.isRunning()).toBe(false))

    // Switching back to stable clears the stale prerelease marker; it must not
    // auto-start or be startable through the old info.
    mocks.channel = 'stable'
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      if (input.endsWith('/releases')) return Response.json([stableRelease('2.0.4')])
      throw new Error(`Unexpected URL in test: ${input}`)
    }))
    const stable = new AppUpdateChecker()
    expect(await stable.check('manual')).toMatchObject({ hasUpdate: false })
    expect(await fs.stat(join(mocks.data, 'critical-update.json')).catch(() => null)).toBeNull()
    expect(mocks.openPath).toHaveBeenCalledTimes(2)
    stable.begin(false, legacyBetaInfo())
    expect(stable.isRunning()).toBe(false)
    expect(mocks.openPath).toHaveBeenCalledTimes(2)
  })

  it('does not enforce an inherited marker once an intermediate version is installed', async () => {
    mocks.channel = 'stable'
    const target = stableInfo('3.3.0', true)
    await fs.mkdir(mocks.data, { recursive: true })
    await fs.writeFile(join(mocks.data, 'critical-update.json'), JSON.stringify({
      forVersion: '3.1.2', inherited: true, info: target
    }))
    // The user installed v3.2 manually: the proof's lower bound moved past the
    // critical release, so v3.3 is optional again.
    mocks.currentVersion = '3.2.0'
    const now = Date.now()
    await fs.writeFile(join(mocks.data, 'update-check.json'), JSON.stringify({
      forVersion: mocks.currentVersion,
      channels: {
        stable: {
          auto: now, manual: now, failedAt: 0, rateLimitedUntil: 0,
          info: null, rangeComplete: true, criticalInherited: false
        }
      }
    }))
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const status = await new AppUpdateChecker().check('manual')
    expect(status).toMatchObject({ current: '3.2.0', hasUpdate: false })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(await fs.stat(join(mocks.data, 'critical-update.json')).catch(() => null)).toBeNull()
  })

  it('resumes the same inherited marker for the same installed version', async () => {
    mocks.currentVersion = '3.2.0'
    mocks.channel = 'stable'
    const target = stableInfo('3.3.0', true)
    await fs.mkdir(mocks.data, { recursive: true })
    await fs.writeFile(join(mocks.data, 'critical-update.json'), JSON.stringify({
      forVersion: '3.2.0', inherited: true, info: target
    }))
    const now = Date.now()
    await fs.writeFile(join(mocks.data, 'update-check.json'), JSON.stringify({
      forVersion: mocks.currentVersion,
      channels: {
        stable: {
          auto: now, manual: now, failedAt: 0, rateLimitedUntil: 0,
          info: null, rangeComplete: true, criticalInherited: false
        }
      }
    }))
    const status = await blockedChecker().check('manual')
    expect(status.info).toMatchObject({ version: '3.3.0', critical: true })
  })

  it('keeps a bare legacy direct stable critical marker usable', async () => {
    mocks.currentVersion = '3.2.0'
    mocks.channel = 'stable'
    await fs.mkdir(mocks.data, { recursive: true })
    await fs.writeFile(
      join(mocks.data, 'critical-update.json'),
      JSON.stringify(stableInfo('3.3.0', true))
    )
    const now = Date.now()
    await fs.writeFile(join(mocks.data, 'update-check.json'), JSON.stringify({
      forVersion: mocks.currentVersion,
      channels: {
        stable: {
          auto: now, manual: now, failedAt: 0, rateLimitedUntil: 0,
          info: null, rangeComplete: true, criticalInherited: false
        }
      }
    }))
    const status = await blockedChecker().check('manual')
    expect(status.info).toMatchObject({ version: '3.3.0', critical: true })
  })

  it('keeps a verified mandatory proof when refreshed history is temporarily unavailable', async () => {
    mocks.currentVersion = '2.0.4'
    mocks.channel = 'stable'
    await fs.mkdir(mocks.data, { recursive: true })
    await fs.writeFile(join(mocks.data, 'update-check.json'), JSON.stringify({
      forVersion: mocks.currentVersion,
      channels: {
        stable: {
          auto: 0, manual: 0, failedAt: 0, rateLimitedUntil: 0,
          info: stableInfo('2.0.5', true), rangeComplete: true, criticalInherited: true
        }
      }
    }))
    const fetchMock = stubGitHub(
      [stableRelease('2.0.5'), stableRelease('2.0.6')],
      { stableVersions: ['2.0.5', '2.0.6'], stableManifestFailures: ['2.0.5'] }
    )
    const status = await blockedChecker().check('manual')
    expect(status.info).toMatchObject({ version: '2.0.6', critical: true })
    expect(fetchMock.mock.calls.some(([url]) =>
      String(url).endsWith('/v2.0.5/update-manifest.json'))).toBe(true)
  })

  it('does not fall through to latest-tag paths when a successful Beta list has no offer', async () => {
    mocks.currentVersion = '2.0.5'
    mocks.channel = 'beta'
    const fetchMock = vi.fn(async (input: string) => {
      if (input.endsWith('/releases')) return Response.json([stableRelease('2.0.5')])
      throw new Error(`Unexpected URL in test: ${input}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const status = await new AppUpdateChecker().check('manual')
    expect(status).toMatchObject({ hasUpdate: false })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('keeps a valid stable target when an in-range manifest cannot be verified', async () => {
    mocks.currentVersion = '2.0.4'
    const fetchMock = stubGitHub(
      [stableRelease('2.0.5'), stableRelease('2.0.6')],
      {
        stableVersions: ['2.0.5', '2.0.6'],
        stableManifestFailures: ['2.0.5']
      }
    )
    const checker = blockedChecker()
    const status = await checker.check('manual')
    expect(status).toMatchObject({
      hasUpdate: true,
      info: { version: '2.0.6', critical: false }
    })
    expect(fetchMock.mock.calls.some(([url]) =>
      String(url).endsWith('/v2.0.5/update-manifest.json'))).toBe(true)
    const cache = JSON.parse(
      await fs.readFile(join(mocks.data, 'update-check.json'), 'utf8')
    ) as {
      channels: { stable: { rangeComplete: boolean; failedAt: number; info: { version: string } } }
    }
    expect(cache.channels.stable).toMatchObject({
      rangeComplete: false,
      info: { version: '2.0.6' }
    })
    expect(cache.channels.stable.failedAt).toBeGreaterThan(0)

    // The incomplete range is not a day-long negative: once the manifest is
    // readable again, an immediate retry can promote the target to critical.
    stubGitHub(
      [stableRelease('2.0.5'), stableRelease('2.0.6')],
      {
        stableVersions: ['2.0.5', '2.0.6'],
        criticalStableVersions: ['2.0.5']
      }
    )
    expect((await checker.check('manual')).info).toMatchObject({
      version: '2.0.6', critical: true
    })
  })

  it('rechecks a beta.1 cache that has no complete mandatory range', async () => {
    mocks.currentVersion = '2.0.4'
    mocks.channel = 'beta'
    const now = Date.now()
    await fs.mkdir(mocks.data, { recursive: true })
    await fs.writeFile(join(mocks.data, 'update-check.json'), JSON.stringify({
      forVersion: mocks.currentVersion,
      channels: {
        beta: {
          auto: now, manual: now, failedAt: 0, rateLimitedUntil: 0,
          info: legacyBetaInfo()
        }
      }
    }))
    const fetchMock = stubGitHub(
      [betaRelease(), stableRelease('2.0.5')],
      { stableVersions: ['2.0.5'], criticalStableVersions: ['2.0.5'] }
    )
    const status = await blockedChecker().check('manual')
    expect(status.info).toMatchObject({ version: betaVersion, critical: true })
    expect(fetchMock.mock.calls.some(([url]) =>
      String(url).endsWith('/v2.0.5/update-manifest.json'))).toBe(true)
  })

  it('discards a cached offer when the installed version changes', async () => {
    mocks.currentVersion = '2.0.5'
    stubGitHub([stableRelease('2.0.6')], { stableVersions: ['2.0.6'] })
    const previous = blockedChecker()
    expect((await previous.check('manual')).info).toMatchObject({
      version: '2.0.6', critical: false
    })

    mocks.currentVersion = '2.0.4'
    const fetchMock = stubGitHub(
      [stableRelease('2.0.5'), stableRelease('2.0.6')],
      {
        stableVersions: ['2.0.5', '2.0.6'],
        criticalStableVersions: ['2.0.5']
      }
    )
    const status = await blockedChecker().check('manual')
    expect(status.info).toMatchObject({ version: '2.0.6', critical: true })
    expect(fetchMock.mock.calls.some(([url]) =>
      String(url).endsWith('/v2.0.5/update-manifest.json'))).toBe(true)
  })

  it('answers an up-to-date launch from the cached per-channel state', async () => {
    mocks.currentVersion = '2.0.5'
    const now = Date.now()
    await fs.mkdir(mocks.data, { recursive: true })
    await fs.writeFile(join(mocks.data, 'update-check.json'), JSON.stringify({
      forVersion: mocks.currentVersion,
      channels: {
        stable: {
          auto: now, manual: now, failedAt: 0, rateLimitedUntil: 0,
          info: null, rangeComplete: true
        }
      }
    }))
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const status = await blockedChecker().check('manual')
    expect(status).toMatchObject({ current: '2.0.5', hasUpdate: false })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('lets a stable release win over a Beta by SemVer', async () => {
    mocks.currentVersion = '3.0.0-beta.7'
    mocks.channel = 'beta'
    stubGitHub(
      [betaRelease(), stableRelease('3.0.0')],
      { stableVersions: ['3.0.0'] }
    )
    const status = await new AppUpdateChecker().check('manual')
    expect(status.info?.version).toBe('3.0.0')
    expect(status.info?.payloadUrls.length).toBeGreaterThan(0)
  })

  it('skips legacy pre-releases without a verified installer pair', async () => {
    mocks.currentVersion = '1.3.0'
    mocks.channel = 'beta'
    const legacy = {
      tag_name: 'v2.0.0-beta.3',
      prerelease: true,
      assets: [{ name: 'KevinLauncher-Installer-2.0.0-beta.3.exe', id: 31 }]
    }
    stubGitHub(
      [legacy, stableRelease('2.0.0')],
      { stableVersions: ['2.0.0'] }
    )
    const status = await new AppUpdateChecker().check('manual')
    expect(status.info?.version).toBe('2.0.0')
  })

  it('rejects a Beta whose verification does not match the listed installer size', async () => {
    mocks.currentVersion = '3.0.0-beta.7'
    mocks.channel = 'beta'
    stubGitHub([betaRelease(Buffer.byteLength(betaInstaller) + 1)])
    const status = await new AppUpdateChecker().check('manual')
    expect(status.hasUpdate).toBe(false)
    expect(status.error).toContain('Beta')
  })

  it('validates the published Beta verification schema', () => {
    expect(parseBetaVerification(JSON.stringify(betaVerification), betaVersion)).toEqual({
      version: betaVersion,
      installer: betaInstallerName,
      size: Buffer.byteLength(betaInstaller),
      sha256: betaInstallerSha
    })
    expect(() => parseBetaVerification(JSON.stringify({
      ...betaVerification, version: '3.0.0-beta.08'
    }), '3.0.0-beta.08')).toThrow()
    expect(() => parseBetaVerification(JSON.stringify({
      ...betaVerification, installerMode: 'asInvoker'
    }), betaVersion)).toThrow()
  })

  it('keeps per-channel cooldowns and cached offers when switching channels', async () => {
    mocks.currentVersion = '2.0.5'
    mocks.channel = 'beta'
    const fetchMock = stubGitHub(
      [betaRelease(), stableRelease('2.0.6')],
      { stableVersions: ['2.0.6'] }
    )
    const checker = new AppUpdateChecker()
    expect((await checker.check('auto')).info?.version).toBe(betaVersion)

    // Explicit check immediately after the switch must not return the Beta offer.
    mocks.channel = 'stable'
    expect((await checker.check('auto')).info?.version).toBe('2.0.6')
    expect((await checker.check('manual')).info?.version).toBe('2.0.6')

    mocks.channel = 'beta'
    expect((await checker.check('manual')).info?.version).toBe(betaVersion)

    const cache = JSON.parse(await fs.readFile(join(mocks.data, 'update-check.json'), 'utf8')) as {
      channels: Record<string, { info?: { version?: string } }>
    }
    expect(cache.channels.stable.info?.version).toBe('2.0.6')
    expect(cache.channels.beta.info?.version).toBe(betaVersion)

    // A fresh checker reads both the automatic and manual state from disk.
    const calls = fetchMock.mock.calls.length
    const reloaded = new AppUpdateChecker()
    expect((await reloaded.check('auto')).info?.version).toBe(betaVersion)
    expect((await reloaded.check('manual')).info?.version).toBe(betaVersion)
    expect(fetchMock).toHaveBeenCalledTimes(calls)
  })

  it('does not return an in-flight check from the previous channel', async () => {
    mocks.currentVersion = '2.0.5'
    let resolveStable!: (response: Response) => void
    const stableResponse = new Promise<Response>(resolve => { resolveStable = resolve })
    const fetchMock = stubGitHub(
      [betaRelease(), stableRelease('2.0.6')],
      {
        stableVersions: ['2.0.6'],
        deferredStableManifest: { version: '2.0.6', response: stableResponse }
      }
    )
    const checker = new AppUpdateChecker()
    const first = checker.check('manual')
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([url]) =>
      String(url).endsWith('/v2.0.6/update-manifest.json'))).toBe(true))

    mocks.channel = 'beta'
    const second = checker.check('manual')
    resolveStable(Response.json(stableManifest('2.0.6')))
    const [firstStatus, secondStatus] = await Promise.all([first, second])
    expect(firstStatus.info?.version).toBe(betaVersion)
    expect(secondStatus.info?.version).toBe(betaVersion)
  })
})
