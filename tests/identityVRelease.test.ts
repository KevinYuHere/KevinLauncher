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
  isIdentityVNewerVersion,
  parseIdentityVCacheRecord,
  parseIdentityVVersion,
  parseInstalledIdentityVVersion,
  selectIdentityVRelease
} from '../src/main/update/identityVRelease'
import {
  findIdentityVInstallation,
  identityVInstallHint,
  readIdentityVInstalledVersion
} from '../src/main/update/identityVInstall'
import { getIdentityVUpdateInfo, runIdentityVUpdate } from '../src/main/update/identityVUpdate'

const openPath = vi.hoisted(() => vi.fn(async (_path: string): Promise<string> => ''))
vi.mock('electron', () => ({ shell: { openPath } }))

const REAL_SIZE = 62_878_457
const REAL_SHA256 = '86a17a801e0f564e088028db835316f0ec5b0e9090136291634a90d0c61ef183'
const REAL_BETA_SIZE = 62_819_224
const REAL_BETA_SHA256 = 'e37f3dc788170252671cd9855ffb0af22940a04d4bab7fe86a507c7cfcba65f8'

interface ReleaseFixture {
  release: {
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
  bytes: Buffer
  sha256: string
}

interface FixtureOptions {
  tag?: string
  bytes?: Buffer
  size?: number
  digest?: string
  includeMac?: boolean
  windows?: boolean
  assetName?: string
  url?: string
  releaseId?: number
  draft?: boolean
  prerelease?: boolean
  publishedAt?: string
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function releaseFixture(options: FixtureOptions = {}): ReleaseFixture {
  const tag = options.tag ?? 'v6.3.4-stable'
  const bytes = options.bytes ?? Buffer.from('idv-login-installer-payload-'.repeat(64))
  const digest = options.digest ?? sha256(bytes)
  const size = options.size ?? bytes.length
  const assetName = options.assetName ?? `idv-login-${tag}.exe`
  const url = options.url ?? identityVAssetUrl(tag, assetName)
  const id = options.releaseId ?? 462049308
  const assets: ReleaseFixture['release']['assets'] = []
  if (options.includeMac !== false) {
    const macName = `idv-login-${tag}-mac`
    assets.push({
      name: macName,
      size: 199_322_256,
      digest: `sha256:${'f'.repeat(64)}`,
      browser_download_url: identityVAssetUrl(tag, macName),
      state: 'uploaded'
    })
  }
  if (options.windows !== false) {
    assets.push({
      name: assetName,
      size,
      digest: `sha256:${digest}`,
      browser_download_url: url,
      state: 'uploaded'
    })
  }
  return {
    release: {
      id,
      tag_name: tag,
      draft: options.draft ?? false,
      prerelease: options.prerelease ?? false,
      published_at: options.publishedAt ?? '2026-11-29T03:41:14Z',
      url: `https://api.github.com/repos/KKeygen/idv-login/releases/${id}`,
      html_url: `https://github.com/KKeygen/idv-login/releases/tag/${tag}`,
      assets
    },
    bytes,
    sha256: digest
  }
}

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  })
}

function headerValue(headers: HeadersInit | undefined, name: string): string | null {
  if (!headers) return null
  if (headers instanceof Headers) return headers.get(name)
  if (Array.isArray(headers)) {
    const found = headers.find(([key]) => key.toLowerCase() === name.toLowerCase())
    return found?.[1] ?? null
  }
  const record = headers as Record<string, string>
  const key = Object.keys(record).find((candidate) => candidate.toLowerCase() === name.toLowerCase())
  return key ? record[key] : null
}

function responseBody(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.length)
  copy.set(bytes)
  return copy.buffer
}

function assetResponse(bytes: Buffer, init: RequestInit | undefined, status = 200): Response {
  const range = headerValue(init?.headers, 'range')
  const match = range ? /^bytes=(\d+)-$/.exec(range) : null
  if (match) {
    const start = Number(match[1])
    const body = bytes.subarray(start)
    return new Response(responseBody(body), {
      status: 206,
      headers: {
        'content-length': String(body.length),
        'content-range': `bytes ${start}-${bytes.length - 1}/${bytes.length}`
      }
    })
  }
  return new Response(responseBody(bytes), {
    status,
    headers: { 'content-length': String(bytes.length) }
  })
}

function stubFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: Array<{ url: string; range: string | null }> = []
  const mock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, range: headerValue(init?.headers, 'range') })
    return handler(url, init ?? {})
  })
  vi.stubGlobal('fetch', mock)
  return { mock, calls }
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
    }]
  } as unknown as AppEntry
}

function makeContext(
  entry: AppEntry,
  userData: string,
  statuses: Partial<UpdateStatus>[],
  signal = new AbortController().signal,
  mode: 'update' | 'preDownload' = 'update'
): NativeGameUpdateContext {
  return {
    directory: entry.gameDirectory ?? '',
    userData,
    mode,
    signal,
    onProgress: (patch) => statuses.push(patch),
    entry
  }
}

async function makeInstall(directory: string, version: string | null): Promise<void> {
  await fs.mkdir(join(directory, 'src'), { recursive: true })
  await fs.mkdir(join(directory, 'python-embed'), { recursive: true })
  await fs.mkdir(join(directory, 'assets'), { recursive: true })
  await fs.writeFile(join(directory, '点我启动工具.bat'), '@echo off\r\n')
  await fs.writeFile(join(directory, 'python-embed', 'python.exe'), '')
  await fs.writeFile(join(directory, 'assets', 'mpay.dll'), '')
  if (version !== null) {
    await fs.writeFile(
      join(directory, 'src', 'buildinfo.pyc'),
      Buffer.concat([Buffer.from([0x6f, 0x0d, 0x0d, 0x0a, 0xe3, 0x00]), Buffer.from(`VERSION="${version}"`), Buffer.from([0])])
    )
  }
}

let workspace: string
let userData: string
let originalProgramData: string | undefined

/**
 * Every direct install lookup must use this isolated ProgramData and disable
 * the built-in default locations. Otherwise the test would read the user's real
 * `%ProgramData%\idv-login\install_root.flag` (and the updater's hard-coded
 * IDV-Login directories) on this machine.
 */
function isolatedInstallOptions(programData = join(workspace, 'ProgramData')): {
  env: NodeJS.ProcessEnv
  includeDefaultDirectories: false
} {
  return {
    env: { ProgramData: programData },
    includeDefaultDirectories: false
  }
}

beforeEach(async () => {
  workspace = await fs.mkdtemp(join(tmpdir(), 'idv-release-test-'))
  userData = join(workspace, 'userData')
  await fs.mkdir(userData, { recursive: true })
  // The update driver has no options parameter, so isolate the process env for
  // its internal install lookup as well. The original value is restored below.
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

describe('Identity V release metadata', () => {
  it('selects the newest non-draft published release and its exact Windows asset', () => {
    const older = releaseFixture({ tag: 'v6.3.2-stable', releaseId: 1 })
    const stable = releaseFixture({ tag: 'v6.3.4-stable', releaseId: 2 })
    const beta = releaseFixture({ tag: 'v6.3.5-beta', releaseId: 3 })
    const draft = releaseFixture({ tag: 'v6.3.6-stable', releaseId: 4, draft: true })
    const selected = selectIdentityVRelease([
      older.release,
      stable.release,
      draft.release,
      beta.release
    ])
    // The upstream beta is a published release (its GitHub `prerelease` flag is
    // false); a higher numeric beta is newer than the stable line.
    expect(selected?.tag).toBe('v6.3.5-beta')
    expect(selected?.version.text).toBe('6.3.5-beta')
    expect(selected?.asset.name).toBe('idv-login-v6.3.5-beta.exe')
    expect(selected?.asset.size).toBe(beta.bytes.length)
    expect(selected?.asset.sha256).toBe(beta.sha256)
    expect(identityVInstallerFileName(selected!)).toContain(beta.sha256)
  })

  it('ranks stable above a same-core beta even when the beta was published later', () => {
    const beta = releaseFixture({
      tag: 'v6.3.4-beta',
      releaseId: 5,
      publishedAt: '2026-11-30T00:00:00Z'
    })
    const stable = releaseFixture({
      tag: 'v6.3.4-stable',
      releaseId: 6,
      publishedAt: '2026-11-29T00:00:00Z'
    })
    expect(selectIdentityVRelease([beta.release, stable.release])?.tag).toBe('v6.3.4-stable')
    expect(selectIdentityVRelease([stable.release, beta.release])?.tag).toBe('v6.3.4-stable')
  })

  it('accepts a GitHub pre-release entry with a matching Windows asset and sha256', () => {
    const fixture = releaseFixture({
      tag: 'v6.3.5-beta',
      releaseId: 7,
      prerelease: true
    })
    const selected = selectIdentityVRelease([fixture.release])
    expect(selected?.tag).toBe('v6.3.5-beta')
    expect(selected?.asset.sha256).toBe(fixture.sha256)
  })

  it('accepts the published v6.3.4-stable asset identity', () => {
    const fixture = releaseFixture({
      tag: 'v6.3.4-stable',
      size: REAL_SIZE,
      digest: REAL_SHA256,
      bytes: Buffer.from('metadata only')
    })
    const selected = selectIdentityVRelease([fixture.release])
    expect(selected?.tag).toBe('v6.3.4-stable')
    expect(selected?.asset.size).toBe(REAL_SIZE)
    expect(selected?.asset.sha256).toBe(REAL_SHA256)
    expect(selected?.asset.url).toBe(
      'https://github.com/KKeygen/idv-login/releases/download/v6.3.4-stable/idv-login-v6.3.4-stable.exe'
    )
  })

  it('accepts the published v6.3.3-beta asset identity', () => {
    const fixture = releaseFixture({
      tag: 'v6.3.3-beta',
      size: REAL_BETA_SIZE,
      digest: REAL_BETA_SHA256,
      bytes: Buffer.from('metadata only')
    })
    expect(fixture.release.prerelease).toBe(false)
    const selected = selectIdentityVRelease([fixture.release])
    expect(selected?.tag).toBe('v6.3.3-beta')
    expect(selected?.version.stage).toBe('beta')
    expect(selected?.asset.name).toBe('idv-login-v6.3.3-beta.exe')
    expect(selected?.asset.size).toBe(REAL_BETA_SIZE)
    expect(selected?.asset.sha256).toBe(REAL_BETA_SHA256)
    expect(selected?.asset.url).toBe(
      'https://github.com/KKeygen/idv-login/releases/download/v6.3.3-beta/idv-login-v6.3.3-beta.exe'
    )
  })

  it('rejects drafts, non-Windows/mismatched assets, foreign URLs and invalid digests', () => {
    expect(selectIdentityVRelease([])).toBeNull()
    expect(() => selectIdentityVRelease({})).toThrow('GitHub 发行列表格式无效')

    const macOnly = releaseFixture({ windows: false })
    expect(selectIdentityVRelease([macOnly.release])).toBeNull()

    const betaOnly = releaseFixture({ tag: 'v6.3.5-beta' })
    expect(selectIdentityVRelease([betaOnly.release])?.tag).toBe('v6.3.5-beta')

    const draftOnly = releaseFixture({ tag: 'v6.3.6-stable', draft: true })
    expect(selectIdentityVRelease([draftOnly.release])).toBeNull()

    const mismatched = releaseFixture()
    const windows = mismatched.release.assets.find((asset) => asset.name.endsWith('.exe'))!
    windows.name = 'idv-login-v6.3.4-stable-mac.exe'
    expect(selectIdentityVRelease([mismatched.release])).toBeNull()

    const foreign = releaseFixture({ url: 'https://example.invalid/idv-login.exe' })
    expect(selectIdentityVRelease([foreign.release])).toBeNull()

    const badDigest = releaseFixture({ digest: 'abcd' })
    expect(selectIdentityVRelease([badDigest.release])).toBeNull()

    const wrongReleaseUrl = releaseFixture()
    wrongReleaseUrl.release.url = 'https://api.github.com/repos/other/repo/releases/462049308'
    expect(selectIdentityVRelease([wrongReleaseUrl.release])).toBeNull()
  })

  it('compares stable and beta installs without allowing a downgrade', () => {
    expect(parseIdentityVVersion('v6.3.4-stable')).toMatchObject({
      text: '6.3.4-stable',
      core: '6.3.4',
      key: '6.3.4',
      stage: 'stable'
    })
    expect(parseIdentityVVersion('v6.3.4-beta')).toMatchObject({
      text: '6.3.4-beta',
      core: '6.3.4',
      key: '6.3.4-beta',
      stage: 'beta'
    })
    expect(parseIdentityVVersion('6.3.5-beta')).toMatchObject({ text: '6.3.5-beta', key: '6.3.5-beta' })
    expect(parseIdentityVVersion('v6.3.4')).toMatchObject({ text: '6.3.4', key: '6.3.4', stage: null })
    expect(parseIdentityVVersion('V6.3.4.5-BETA')).toMatchObject({
      text: '6.3.4.5-beta',
      core: '6.3.4.5',
      key: '6.3.4.5-beta',
      stage: 'beta'
    })
    expect(parseIdentityVVersion('  v6.3.4-stable  ')).toMatchObject({ text: '6.3.4-stable' })
    expect(parseIdentityVVersion('v6.3.4.5.6-beta')).toBeNull()
    expect(parseIdentityVVersion('v06.3.4-stable')).toBeNull()
    expect(parseIdentityVVersion('v6.3.4-rc')).toBeNull()
    expect(parseIdentityVVersion(6.3)).toBeNull()

    // Higher core beats a lower stable; the same core is won by stable.
    expect(isIdentityVNewerVersion('6.3.4-stable', '6.3.3-stable')).toBe(true)
    expect(isIdentityVNewerVersion('6.3.4-stable', '6.3.4-stable')).toBe(false)
    expect(isIdentityVNewerVersion('6.3.2-stable', '6.3.4-stable')).toBe(false)
    expect(isIdentityVNewerVersion('6.3.4-stable', '6.3.4-beta')).toBe(true)
    expect(isIdentityVNewerVersion('6.3.4-beta', '6.3.4-stable')).toBe(false)
    expect(isIdentityVNewerVersion('6.3.4-beta', '6.3.4-beta')).toBe(false)
    expect(isIdentityVNewerVersion('6.3.4-stable', '6.3.5-beta')).toBe(false)
    expect(isIdentityVNewerVersion('6.3.5-beta', '6.3.4-stable')).toBe(true)
    expect(isIdentityVNewerVersion('6.3.5-stable', '6.3.4-beta')).toBe(true)
  })

  it('keeps a beta release usable through the offline cache metadata', () => {
    const fixture = releaseFixture({ tag: 'v6.3.5-beta' })
    const selected = selectIdentityVRelease([fixture.release])!
    const record = identityVCacheRecord(selected, new Date().toISOString())
    expect(parseIdentityVCacheRecord(record)).toMatchObject({
      tag: 'v6.3.5-beta',
      asset: { name: 'idv-login-v6.3.5-beta.exe', size: fixture.bytes.length }
    })
  })

  it('reads a version out of compiled build info and source assignments', () => {
    expect(parseInstalledIdentityVVersion('VERSION="v6.3.4-stable"')).toBe('6.3.4-stable')
    expect(parseInstalledIdentityVVersion('VERSION = "v5.8.3.1-stable"')).toBe('5.8.3.1-stable')
    expect(parseInstalledIdentityVVersion('\u0000VERSION\u0000v6.3.3-beta\u0000')).toBe('6.3.3-beta')
    // Real Python 3.12 marshalling puts the next type byte directly after the
    // string (0x7a 0x0d is a 13-byte string); `N` follows immediately.
    expect(parseInstalledIdentityVVersion('\u007a\rv6.3.4-stableN')).toBe('6.3.4-stable')
    // If more than one record is present, prefer the newest; stable outranks a
    // same-core beta and a higher core outranks an older stable.
    expect(parseInstalledIdentityVVersion('\u0000v6.3.4-beta\u0000N\u0000v6.3.4-stable\u0000'))
      .toBe('6.3.4-stable')
    expect(parseInstalledIdentityVVersion('\u0000v6.3.4-stable\u0000N\u0000v6.3.5-beta\u0000'))
      .toBe('6.3.5-beta')
    expect(parseInstalledIdentityVVersion('nothing here')).toBeNull()
  })
})

describe('Identity V installed-version detection', () => {
  it('requires the real install layout and reads buildinfo.pyc', async () => {
    const directory = join(workspace, 'idv')
    await makeInstall(directory, 'v6.3.4-stable')
    expect(await readIdentityVInstalledVersion(directory)).toBe('6.3.4-stable')
    expect(await findIdentityVInstallation({ gameDirectory: directory }, isolatedInstallOptions()))
      .toEqual({ directory, version: '6.3.4-stable', source: 'entry' })

    const fake = join(workspace, 'fake')
    await fs.mkdir(join(fake, 'src'), { recursive: true })
    await fs.writeFile(join(fake, 'src', 'buildinfo.pyc'), 'VERSION="v6.3.4-stable"')
    expect(await findIdentityVInstallation({ gameDirectory: fake }, isolatedInstallOptions())).toBeNull()
  })

  it('uses the selected entry or launcher over another copy saved in ProgramData', async () => {
    const selected = join(workspace, 'selected')
    const other = join(workspace, 'other')
    await makeInstall(selected, 'v6.3.4-stable')
    await makeInstall(other, 'v6.3.5-beta')
    const programData = join(workspace, 'ProgramData')
    await fs.mkdir(join(programData, 'idv-login'), { recursive: true })
    await fs.writeFile(join(programData, 'idv-login', 'install_root.flag'), other)

    // Without an entry/launcher hint, the installer's saved root is used.
    expect(await findIdentityVInstallation(null, isolatedInstallOptions(programData)))
      .toEqual({ directory: other, version: '6.3.5-beta', source: 'inno' })

    // The configured entry has the strongest identity and must not be replaced
    // by an unrelated copy recorded by the upstream installer.
    expect(await findIdentityVInstallation({ gameDirectory: selected }, isolatedInstallOptions(programData)))
      .toEqual({ directory: selected, version: '6.3.4-stable', source: 'entry' })

    // The launcher selected by the user wins over the saved root as well.
    expect(await findIdentityVInstallation({
      launchMethods: [{ targetPath: join(selected, '点我启动工具.bat') }]
    }, isolatedInstallOptions(programData))).toEqual({
      directory: selected,
      version: '6.3.4-stable',
      source: 'launch'
    })
  })

  it('rejects lookalike folders with missing real install markers', async () => {
    const partial = join(workspace, 'partial')
    await fs.mkdir(join(partial, 'src'), { recursive: true })
    await fs.mkdir(join(partial, 'assets'), { recursive: true })
    await fs.writeFile(join(partial, 'src', 'buildinfo.pyc'), 'VERSION="v6.3.4-stable"')
    await fs.writeFile(join(partial, 'assets', 'mpay.dll'), '')
    // One deployment marker is not enough (src is not a deployment marker).
    expect(await findIdentityVInstallation({ gameDirectory: partial }, isolatedInstallOptions())).toBeNull()

    const directory = join(workspace, 'markerless')
    await makeInstall(directory, null)
    // The full layout is real, but a missing buildinfo must be reported as an
    // unknown version instead of silently switching to another copy.
    expect(await findIdentityVInstallation({ gameDirectory: directory }, isolatedInstallOptions()))
      .toEqual({ directory, version: null, source: 'entry' })
  })

  it('reads the version from the bound default BAT parent instead of another tool copy', async () => {
    const bound = join(workspace, 'bound-tool')
    const other = join(workspace, 'other-tool')
    const game = join(workspace, 'game')
    await makeInstall(bound, 'v6.3.4-stable')
    await makeInstall(other, 'v6.3.5-beta')
    await fs.mkdir(game, { recursive: true })

    const programData = join(workspace, 'ProgramData')
    await fs.mkdir(join(programData, 'idv-login'), { recursive: true })
    await fs.writeFile(join(programData, 'idv-login', 'install_root.flag'), other)

    const entry = {
      ...makeEntry(game),
      launchMethods: [
        {
          id: 'other',
          name: '另一个工具副本',
          targetPath: join(other, '点我启动工具.bat'),
          arguments: '',
          workingDirectory: other,
          runAsAdmin: true
        },
        {
          id: 'default',
          name: '默认',
          targetPath: join(bound, '点我启动工具.bat'),
          arguments: '--open-ui',
          workingDirectory: game,
          runAsAdmin: true
        }
      ],
      defaultLaunchMethodId: 'default'
    } as AppEntry

    const hint = identityVInstallHint(entry)
    expect(hint.boundLaunchTarget).toBe(join(bound, '点我启动工具.bat'))
    // The game directory and another valid copy are deliberately different.
    // Only the selected default BAT parent supplies the tool version.
    expect(await findIdentityVInstallation(hint, isolatedInstallOptions(programData))).toEqual({
      directory: bound,
      version: '6.3.4-stable',
      source: 'launch'
    })
    expect(await findIdentityVInstallation({
      gameDirectory: other,
      boundLaunchTarget: join(bound, '点我启动工具.bat')
    }, isolatedInstallOptions(programData))).toEqual({
      directory: bound,
      version: '6.3.4-stable',
      source: 'launch'
    })
  })

  it('does not fall through to another copy when the bound BAT is stale or missing', async () => {
    const other = join(workspace, 'fallback-tool')
    const stale = join(workspace, 'stale-tool')
    await makeInstall(other, 'v6.3.4-stable')
    await fs.mkdir(stale, { recursive: true })
    await fs.writeFile(join(stale, '点我启动工具.bat'), '@echo off\r\n')

    const programData = join(workspace, 'ProgramData')
    await fs.mkdir(join(programData, 'idv-login'), { recursive: true })
    await fs.writeFile(join(programData, 'idv-login', 'install_root.flag'), other)

    // `stale` has the bound BAT but not the install layout; `missing` does not
    // exist. Neither may be replaced by the unrelated valid copy, the game
    // directory, or the installer's saved root.
    for (const boundLaunchTarget of [
      join(stale, '点我启动工具.bat'),
      join(workspace, 'missing-tool', '点我启动工具.bat')
    ]) {
      expect(await findIdentityVInstallation({
        gameDirectory: other,
        boundLaunchTarget
      }, isolatedInstallOptions(programData))).toBeNull()
    }
  })

  it('only binds the exact default 点我启动工具.bat entry', () => {
    const directory = join(workspace, 'exe-entry')
    const entry = {
      ...makeEntry(directory),
      launchMethods: [{
        id: 'default',
        name: 'idv-login.exe',
        targetPath: join(directory, 'idv-login.exe'),
        arguments: '',
        workingDirectory: directory,
        runAsAdmin: true
      }],
      defaultLaunchMethodId: 'default'
    } as AppEntry

    const hint = identityVInstallHint(entry)
    expect(hint).toMatchObject({ gameDirectory: directory })
    expect(hint).not.toHaveProperty('boundLaunchTarget')
  })
})

describe('Identity V update flow', () => {
  it('checks without downloading, then opens a verified installer once and reuses it', async () => {
    const directory = join(workspace, 'idv')
    await makeInstall(directory, 'v6.3.3-stable')
    const entry = makeEntry(directory)
    const fixture = releaseFixture()
    const selected = selectIdentityVRelease([fixture.release])!
    const final = join(userData, 'identityv-installer', identityVInstallerFileName(selected))
    const { calls } = stubFetch((url, init) => {
      if (url === IDENTITY_V_RELEASES_URL) return jsonResponse([fixture.release])
      if (url === selected.asset.url) return assetResponse(fixture.bytes, init)
      throw new Error(`unexpected fetch ${url}`)
    })

    const info = await getIdentityVUpdateInfo(entry, userData)
    expect(info).toMatchObject({
      game: 'identityv',
      currentVersion: '6.3.3-stable',
      latestVersion: '6.3.4-stable',
      hasUpdate: true,
      supported: true,
      mainSizeBytes: fixture.bytes.length,
      installerReady: false
    })
    expect(calls.filter((call) => call.url === selected.asset.url)).toHaveLength(0)
    expect(openPath).not.toHaveBeenCalled()

    const statuses: Partial<UpdateStatus>[] = []
    await runIdentityVUpdate(makeContext(entry, userData, statuses))
    expect(openPath).toHaveBeenCalledTimes(1)
    expect(openPath.mock.calls[0][0]).toBe(final)
    expect(sha256(await fs.readFile(final))).toBe(fixture.sha256)
    expect(statuses.some((status) => status.phase === 'checking')).toBe(true)
    expect(statuses.at(-1)?.message).toContain('下载完成不等于安装完成')

    const ready = await getIdentityVUpdateInfo(entry, userData)
    expect(ready.installerReady).toBe(true)
    expect(ready.mainRemainingBytes).toBe(0)
    expect(calls.filter((call) => call.url === selected.asset.url)).toHaveLength(1)

    // Closing the official installer and asking again only reopens the cached,
    // re-verified package; it must not download it again.
    await runIdentityVUpdate(makeContext(entry, userData, []))
    expect(openPath).toHaveBeenCalledTimes(2)
    expect(calls.filter((call) => call.url === selected.asset.url)).toHaveLength(1)
  })

  it('reuses the verified package across a module restart', async () => {
    const directory = join(workspace, 'idv')
    await makeInstall(directory, 'v6.3.3-stable')
    const entry = makeEntry(directory)
    const fixture = releaseFixture()
    const selected = selectIdentityVRelease([fixture.release])!
    const { calls } = stubFetch((url, init) => {
      if (url === IDENTITY_V_RELEASES_URL) return jsonResponse([fixture.release])
      if (url === selected.asset.url) return assetResponse(fixture.bytes, init)
      throw new Error(`unexpected fetch ${url}`)
    })
    await runIdentityVUpdate(makeContext(entry, userData, []))

    vi.resetModules()
    const fresh = await import('../src/main/update/identityVUpdate')
    await fresh.runIdentityVUpdate(makeContext(entry, userData, []))
    expect(openPath).toHaveBeenCalledTimes(2)
    expect(calls.filter((call) => call.url === selected.asset.url)).toHaveLength(1)
  })

  it('reports a friendly message when an install exists but its version cannot be read', async () => {
    const directory = join(workspace, 'idv')
    await makeInstall(directory, null)
    const entry = makeEntry(directory)
    const fixture = releaseFixture()
    const { calls } = stubFetch((url, init) => {
      if (url === IDENTITY_V_RELEASES_URL) return jsonResponse([fixture.release])
      if (url === selectIdentityVRelease([fixture.release])!.asset.url) return assetResponse(fixture.bytes, init)
      throw new Error(`unexpected fetch ${url}`)
    })

    const info = await getIdentityVUpdateInfo(entry, userData)
    expect(info.hasUpdate).toBe(false)
    expect(info.currentVersion).toBeNull()
    expect(info.message).toContain('无法从程序文件确认')
    await expect(runIdentityVUpdate(makeContext(entry, userData, []))).rejects.toThrow('无法确认当前版本')
    expect(calls.filter((call) => call.url.includes('/releases/download/'))).toHaveLength(0)
    expect(openPath).not.toHaveBeenCalled()
  })

  it('does not offer a downgrade over an installed stable or beta version', async () => {
    const fixture = releaseFixture()

    const current = join(workspace, 'current')
    await makeInstall(current, 'v6.3.4-stable')
    stubFetch((url) => {
      if (url === IDENTITY_V_RELEASES_URL) return jsonResponse([fixture.release])
      throw new Error(`unexpected fetch ${url}`)
    })
    const upToDate = await getIdentityVUpdateInfo(makeEntry(current), userData)
    expect(upToDate.hasUpdate).toBe(false)
    expect(upToDate.message).toContain('已是最新版本')

    const beta = join(workspace, 'beta')
    await makeInstall(beta, 'v6.3.5-beta')
    const newerBeta = await getIdentityVUpdateInfo(makeEntry(beta), userData)
    expect(newerBeta.hasUpdate).toBe(false)
    expect(newerBeta.message).toContain('不会降级')
  })

  it('offers a newer published beta, downloads it and opens the verified installer', async () => {
    const directory = join(workspace, 'idv')
    await makeInstall(directory, 'v6.3.3-stable')
    const entry = makeEntry(directory)
    const fixture = releaseFixture({ tag: 'v6.3.4-beta', releaseId: 800 })
    const selected = selectIdentityVRelease([fixture.release])!
    const final = join(userData, 'identityv-installer', identityVInstallerFileName(selected))
    const { calls } = stubFetch((url, init) => {
      if (url === IDENTITY_V_RELEASES_URL) return jsonResponse([fixture.release])
      if (url === selected.asset.url) return assetResponse(fixture.bytes, init)
      throw new Error(`unexpected fetch ${url}`)
    })

    const info = await getIdentityVUpdateInfo(entry, userData)
    expect(info).toMatchObject({
      currentVersion: '6.3.3-stable',
      latestVersion: '6.3.4-beta',
      hasUpdate: true,
      installerReady: false
    })
    expect(calls.filter((call) => call.url === selected.asset.url)).toHaveLength(0)
    expect(openPath).not.toHaveBeenCalled()

    await runIdentityVUpdate(makeContext(entry, userData, []))
    expect(openPath).toHaveBeenCalledTimes(1)
    expect(openPath.mock.calls[0][0]).toBe(final)
    expect(sha256(await fs.readFile(final))).toBe(fixture.sha256)
    expect(calls.filter((call) => call.url === selected.asset.url)).toHaveLength(1)
  })

  it('falls back to the verified cache when the release API is offline', async () => {
    const directory = join(workspace, 'idv')
    await makeInstall(directory, 'v6.3.3-stable')
    const entry = makeEntry(directory)
    const fixture = releaseFixture()
    const selected = selectIdentityVRelease([fixture.release])!
    let online = true
    const { calls } = stubFetch((url, init) => {
      if (!online) throw new Error('offline')
      if (url === IDENTITY_V_RELEASES_URL) return jsonResponse([fixture.release])
      if (url === selected.asset.url) return assetResponse(fixture.bytes, init)
      throw new Error(`unexpected fetch ${url}`)
    })
    await runIdentityVUpdate(makeContext(entry, userData, []))
    online = false

    const info = await getIdentityVUpdateInfo(entry, userData)
    expect(info.installerReady).toBe(true)
    expect(info.message).toContain('使用上次已校验的安装包信息')
    await runIdentityVUpdate(makeContext(entry, userData, []))
    expect(openPath).toHaveBeenCalledTimes(2)
    expect(calls.filter((call) => call.url === selected.asset.url)).toHaveLength(1)
  })

  it('returns a readable failure when no release can be checked', async () => {
    const directory = join(workspace, 'idv')
    await makeInstall(directory, 'v6.3.3-stable')
    stubFetch(() => { throw new Error('no network') })
    await expect(getIdentityVUpdateInfo(makeEntry(directory), userData)).rejects.toThrow('无法检查 IDV Login 更新')
  })

  it('detects a damaged cached installer and downloads it again', async () => {
    const directory = join(workspace, 'idv')
    await makeInstall(directory, 'v6.3.3-stable')
    const entry = makeEntry(directory)
    const fixture = releaseFixture()
    const selected = selectIdentityVRelease([fixture.release])!
    const final = join(userData, 'identityv-installer', identityVInstallerFileName(selected))
    const { calls } = stubFetch((url, init) => {
      if (url === IDENTITY_V_RELEASES_URL) return jsonResponse([fixture.release])
      if (url === selected.asset.url) return assetResponse(fixture.bytes, init)
      throw new Error(`unexpected fetch ${url}`)
    })
    await runIdentityVUpdate(makeContext(entry, userData, []))

    await fs.writeFile(final, Buffer.alloc(fixture.bytes.length, 0x41))
    const damaged = await getIdentityVUpdateInfo(entry, userData)
    expect(damaged.installerReady).toBe(false)

    await runIdentityVUpdate(makeContext(entry, userData, []))
    expect(sha256(await fs.readFile(final))).toBe(fixture.sha256)
    expect(calls.filter((call) => call.url === selected.asset.url).length).toBeGreaterThanOrEqual(2)
    expect(openPath).toHaveBeenCalledTimes(2)
  })

  it('keeps an interrupted prefix and resumes it on the next explicit update', async () => {
    const directory = join(workspace, 'idv')
    await makeInstall(directory, 'v6.3.3-stable')
    const entry = makeEntry(directory)
    const fixture = releaseFixture()
    const selected = selectIdentityVRelease([fixture.release])!
    const final = join(userData, 'identityv-installer', identityVInstallerFileName(selected))
    const split = Math.floor(fixture.bytes.length / 2)
    let assetCalls = 0
    const { calls } = stubFetch((url, init) => {
      if (url === IDENTITY_V_RELEASES_URL) return jsonResponse([fixture.release])
      if (url !== selected.asset.url) throw new Error(`unexpected fetch ${url}`)
      assetCalls++
      if (assetCalls === 1) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(fixture.bytes.subarray(0, split))
          }
        })
        return new Response(stream, {
          status: 200,
          headers: { 'content-length': String(fixture.bytes.length) }
        })
      }
      return assetResponse(fixture.bytes, init)
    })
    const controller = new AbortController()
    let sawBytes!: () => void
    const firstBytes = new Promise<void>((resolve) => { sawBytes = resolve })
    const running = runIdentityVUpdate({
      ...makeContext(entry, userData, [], controller.signal),
      onProgress: (patch) => {
        if ((patch.downloadedBytes ?? 0) > 0) sawBytes()
      }
    })
    await firstBytes
    controller.abort()
    await expect(running).rejects.toMatchObject({ name: 'AbortError' })
    expect(await fs.stat(`${final}.part`).then((stat) => stat.size)).toBe(split)
    expect(await fs.stat(final).catch(() => null)).toBeNull()

    await runIdentityVUpdate(makeContext(entry, userData, []))
    expect(sha256(await fs.readFile(final))).toBe(fixture.sha256)
    expect(await fs.stat(`${final}.part`).catch(() => null)).toBeNull()
    const resumed = calls.filter((call) => call.url === selected.asset.url)
    expect(resumed).toHaveLength(2)
    expect(resumed[1].range).toBe(`bytes=${split}-`)
  })

  it('retries a temporary download failure and coalesces concurrent update calls', async () => {
    const directory = join(workspace, 'idv')
    await makeInstall(directory, 'v6.3.3-stable')
    const entry = makeEntry(directory)
    const fixture = releaseFixture()
    const selected = selectIdentityVRelease([fixture.release])!
    let assetCalls = 0
    let failures = 1
    const { calls } = stubFetch((url, init) => {
      if (url === IDENTITY_V_RELEASES_URL) return jsonResponse([fixture.release])
      if (url !== selected.asset.url) throw new Error(`unexpected fetch ${url}`)
      assetCalls++
      if (failures > 0) {
        failures--
        return new Response('busy', { status: 503 })
      }
      return assetResponse(fixture.bytes, init)
    })

    const first = runIdentityVUpdate(makeContext(entry, userData, []))
    const second = runIdentityVUpdate(makeContext(entry, userData, []))
    await Promise.all([first, second])
    expect(assetCalls).toBe(2)
    expect(openPath).toHaveBeenCalledTimes(1)
    expect(calls.filter((call) => call.url === selected.asset.url)).toHaveLength(2)
  })
})
