import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppEntry, UpdateStatus } from '../src/shared/types'
import type { NativeGameUpdateContext } from '../src/main/update/nativeGameUpdate'
import {
  IDENTITY_V_RELEASES_URL,
  identityVAssetUrl,
  identityVCacheRecord,
  identityVInstallerFileName,
  identityVInstallerReference,
  selectIdentityVRelease
} from '../src/main/update/identityVRelease'
import {
  getIdentityVUpdateInfo,
  openIdentityVReadyInstaller,
  runIdentityVUpdate
} from '../src/main/update/identityVUpdate'

const openPath = vi.hoisted(() => vi.fn(async (_path: string): Promise<string> => ''))
vi.mock('electron', () => ({ shell: { openPath } }))

interface ReleaseFixture {
  response: {
    id: number
    tag_name: string
    draft: boolean
    prerelease: boolean
    published_at: string
    url: string
    html_url: string
    assets: Array<{
      name: string
      size: number
      digest: string
      browser_download_url: string
      state: string
    }>
  }
  release: NonNullable<ReturnType<typeof selectIdentityVRelease>>
  bytes: Buffer
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function releaseFixture(tag: string, bytes: Buffer, id: number): ReleaseFixture {
  const assetName = `idv-login-${tag}.exe`
  const response = {
    id,
    tag_name: tag,
    draft: false,
    prerelease: false,
    published_at: '2026-11-29T03:41:14Z',
    url: `https://api.github.com/repos/KKeygen/idv-login/releases/${id}`,
    html_url: `https://github.com/KKeygen/idv-login/releases/tag/${tag}`,
    assets: [{
      name: assetName,
      size: bytes.length,
      digest: `sha256:${sha256(bytes)}`,
      browser_download_url: identityVAssetUrl(tag, assetName),
      state: 'uploaded'
    }]
  }
  const release = selectIdentityVRelease([response])
  if (!release) throw new Error('fixture release did not validate')
  return { response, release, bytes }
}

function makeEntry(directory: string): AppEntry {
  return {
    id: 'identityv-app',
    name: '第五人格',
    gameDirectory: directory,
    addonId: 'identityv',
    launchMethods: [{
      id: 'default',
      name: '默认',
      targetPath: join(directory, '点我启动工具.bat'),
      arguments: '',
      workingDirectory: directory,
      runAsAdmin: false
    }],
    defaultLaunchMethodId: 'default'
  } as unknown as AppEntry
}

async function makeInstall(directory: string, version: string): Promise<void> {
  await fs.mkdir(join(directory, 'src'), { recursive: true })
  await fs.mkdir(join(directory, 'python-embed'), { recursive: true })
  await fs.mkdir(join(directory, 'assets'), { recursive: true })
  await fs.writeFile(join(directory, '点我启动工具.bat'), '@echo off\r\n')
  await fs.writeFile(join(directory, 'python-embed', 'python.exe'), '')
  await fs.writeFile(join(directory, 'src', 'main.pyc'), '')
  await fs.writeFile(join(directory, 'assets', 'mpay.dll'), '')
  await fs.writeFile(join(directory, 'src', 'buildinfo.pyc'), `VERSION="${version}"`)
}

async function writeCache(fixture: ReleaseFixture): Promise<{ file: string; metadata: string }> {
  const directory = join(userData, 'identityv-installer')
  await fs.mkdir(directory, { recursive: true })
  const file = join(directory, identityVInstallerFileName(fixture.release))
  const metadata = join(directory, 'release.json')
  await fs.writeFile(file, fixture.bytes)
  await fs.writeFile(metadata, JSON.stringify(identityVCacheRecord(fixture.release, new Date().toISOString())))
  return { file, metadata }
}

function noNetwork(): ReturnType<typeof vi.fn> {
  const mock = vi.fn(async (input: string | URL | Request): Promise<Response> => {
    throw new Error(`unexpected network request: ${String(input)}`)
  })
  vi.stubGlobal('fetch', mock)
  return mock
}

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  })
}

function bytesResponse(bytes: Buffer): Response {
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: { 'content-length': String(bytes.length) }
  })
}

function makeContext(entry: AppEntry, statuses: Partial<UpdateStatus>[]): NativeGameUpdateContext {
  return {
    directory: entry.gameDirectory ?? '',
    userData,
    mode: 'update',
    signal: new AbortController().signal,
    onProgress: (patch) => statuses.push(patch),
    entry
  }
}

let workspace: string
let userData: string
let originalProgramData: string | undefined

beforeEach(async () => {
  workspace = await fs.mkdtemp(join(tmpdir(), 'idv-ready-action-'))
  userData = join(workspace, 'userData')
  await fs.mkdir(userData, { recursive: true })
  // The update driver's install lookup has no options parameter. Isolate its
  // ProgramData read the same way the release-flow fixture does.
  originalProgramData = process.env.ProgramData
  process.env.ProgramData = join(workspace, 'ProgramData')
  openPath.mockReset()
  openPath.mockResolvedValue('')
})

afterEach(async () => {
  vi.unstubAllGlobals()
  if (originalProgramData === undefined) delete process.env.ProgramData
  else process.env.ProgramData = originalProgramData
  await fs.rm(workspace, { recursive: true, force: true })
})

describe('Identity V ready-installer action', () => {
  it('reopens the trusted cached package without any metadata or binary network request', async () => {
    const cached = releaseFixture('v6.3.4-stable', Buffer.from('cached-installer-a'.repeat(128)), 11)
    const { file } = await writeCache(cached)
    const fetchMock = noNetwork()

    // Extra path/URL fields simulate a forged renderer payload; they must be
    // ignored while the reference still resolves to the trusted cache file.
    await openIdentityVReadyInstaller(userData, {
      ...identityVInstallerReference(cached.release),
      path: 'C:\\outside\\evil.exe',
      url: 'https://example.invalid/idv-login.exe'
    })

    expect(fetchMock).not.toHaveBeenCalled()
    expect(openPath).toHaveBeenCalledTimes(1)
    expect(openPath).toHaveBeenCalledWith(file)
  })

  it('rejects stale, malformed or path-like references without opening or fetching', async () => {
    const cached = releaseFixture('v6.3.4-stable', Buffer.from('cached-installer-a'.repeat(128)), 21)
    await writeCache(cached)
    const other = releaseFixture('v6.3.5-stable', Buffer.from('cached-installer-b'.repeat(128)), 22)
    const fetchMock = noNetwork()
    const reference = identityVInstallerReference(cached.release)

    await expect(openIdentityVReadyInstaller(userData, identityVInstallerReference(other.release)))
      .rejects.toThrow('重新检查更新')
    await expect(openIdentityVReadyInstaller(userData, {
      ...reference,
      sha256: 'f'.repeat(64)
    })).rejects.toThrow('重新检查更新')
    await expect(openIdentityVReadyInstaller(userData, {
      ...reference,
      assetName: '..\\evil.exe'
    })).rejects.toThrow('安装包引用无效')
    await expect(openIdentityVReadyInstaller(userData, { path: 'C:\\outside\\evil.exe' }))
      .rejects.toThrow('安装包引用无效')

    expect(fetchMock).not.toHaveBeenCalled()
    expect(openPath).not.toHaveBeenCalled()
  })

  it('does not open a cache file that was never verified or recorded', async () => {
    const forged = releaseFixture('v6.3.4-stable', Buffer.from('forged-installer'.repeat(128)), 26)
    const directory = join(userData, 'identityv-installer')
    await fs.mkdir(directory, { recursive: true })
    // Canonical filename and content, but no release.json and no prior check:
    // a renderer-supplied digest alone must not make this file trusted.
    await fs.writeFile(join(directory, identityVInstallerFileName(forged.release)), forged.bytes)
    const fetchMock = noNetwork()

    await expect(openIdentityVReadyInstaller(userData, identityVInstallerReference(forged.release)))
      .rejects.toThrow('缓存信息与检查结果不一致')

    expect(fetchMock).not.toHaveBeenCalled()
    expect(openPath).not.toHaveBeenCalled()
  })

  it('re-hashes the local file and only asks for a new check when it is damaged', async () => {
    const cached = releaseFixture('v6.3.4-stable', Buffer.from('cached-installer-a'.repeat(128)), 31)
    const { file } = await writeCache(cached)
    const reference = identityVInstallerReference(cached.release)
    const fetchMock = noNetwork()

    // Same length, different bytes: the size check passes and SHA-256 fails.
    await fs.writeFile(file, Buffer.alloc(cached.bytes.length, 0x41))
    await expect(openIdentityVReadyInstaller(userData, reference))
      .rejects.toThrow('安装包已损坏或与下载记录不一致，请重新检查更新后再下载')
    // Different length: the size check fails before hashing.
    await fs.writeFile(file, Buffer.concat([cached.bytes, Buffer.from('tail')]))
    await expect(openIdentityVReadyInstaller(userData, reference))
      .rejects.toThrow('安装包已损坏或与下载记录不一致，请重新检查更新后再下载')

    expect(fetchMock).not.toHaveBeenCalled()
    expect(openPath).not.toHaveBeenCalled()
  })

  it('keeps the first-download auto-open and reopens A after upstream publishes B', async () => {
    const directory = join(workspace, 'idv')
    await makeInstall(directory, 'v6.3.3-stable')
    const entry = makeEntry(directory)
    const a = releaseFixture('v6.3.4-stable', Buffer.from('installer-a'.repeat(256)), 41)
    const b = releaseFixture('v6.3.5-stable', Buffer.from('installer-b'.repeat(256)), 42)
    let published: ReleaseFixture = a
    const calls: string[] = []
    const fetchMock = vi.fn(async (input: string | URL | Request): Promise<Response> => {
      const url = String(input)
      calls.push(url)
      if (url === IDENTITY_V_RELEASES_URL) return jsonResponse([published.response])
      if (url === a.release.asset.url) return bytesResponse(a.bytes)
      if (url === b.release.asset.url) return bytesResponse(b.bytes)
      throw new Error(`unexpected fetch ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    // A fresh explicit update downloads A and opens it immediately, as before.
    await runIdentityVUpdate(makeContext(entry, []))
    expect(openPath).toHaveBeenCalledTimes(1)
    expect(openPath.mock.calls[0][0]).toBe(join(userData, 'identityv-installer', identityVInstallerFileName(a.release)))

    const info = await getIdentityVUpdateInfo(entry, userData)
    expect(info.installerReady).toBe(true)
    expect(info.installerRef).toEqual(identityVInstallerReference(a.release))

    // The check above showed A. Upstream now publishes B; the open action must
    // still verify and open A without asking which release is newest.
    published = b
    openPath.mockClear()
    const requestsBefore = calls.length
    await openIdentityVReadyInstaller(userData, info.installerRef)

    expect(openPath).toHaveBeenCalledTimes(1)
    expect(openPath.mock.calls[0][0]).toBe(join(userData, 'identityv-installer', identityVInstallerFileName(a.release)))
    expect(calls.length).toBe(requestsBefore)
  })

  it('leaves the ordinary B check/download entry available after A is damaged', async () => {
    const directory = join(workspace, 'idv')
    await makeInstall(directory, 'v6.3.3-stable')
    const entry = makeEntry(directory)
    const a = releaseFixture('v6.3.4-stable', Buffer.from('installer-a'.repeat(256)), 51)
    const b = releaseFixture('v6.3.5-stable', Buffer.from('installer-b'.repeat(256)), 52)
    const { file } = await writeCache(a)
    await fs.writeFile(file, Buffer.alloc(a.bytes.length, 0x41))
    const fetchMock = vi.fn(async (input: string | URL | Request): Promise<Response> => {
      const url = String(input)
      if (url === IDENTITY_V_RELEASES_URL) return jsonResponse([b.response])
      throw new Error(`unexpected fetch ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(openIdentityVReadyInstaller(userData, identityVInstallerReference(a.release)))
      .rejects.toThrow('请重新检查更新后再下载')
    // The normal check still sees B and offers it as a download even though A
    // is damaged; the open action itself never downloaded anything.
    const info = await getIdentityVUpdateInfo(entry, userData)
    expect(info.currentVersion).toBe('6.3.3-stable')
    expect(info.latestVersion).toBe('6.3.5-stable')
    expect(info.hasUpdate).toBe(true)
    expect(info.installerReady).toBe(false)
    expect(fetchMock).toHaveBeenCalledWith(IDENTITY_V_RELEASES_URL, expect.anything())
  })
})
