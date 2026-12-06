import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { getEndfieldUpdateInfo } from '../src/main/update/endfieldUpdate'
import { getNteUpdateInfo } from '../src/main/update/nteUpdate'
import { ensureEndfieldPackageDirectory } from '../src/main/update/endfieldPackages'
import { writeEndfieldPreDownloadState } from '../src/main/update/endfieldState'
import { ENDFIELD_API_URL } from '../src/main/update/endfieldApi'
import {
  encodeNteResList,
  NTE_APP_ID,
  parseNteResList,
  type NteRelease,
  type NteTarget
} from '../src/main/update/nteProtocol'
import { nteCachePath, saveNteState } from '../src/main/update/nteInstall'
import { md5File } from '../src/main/services/hash'

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getAppPath: () => process.cwd(),
    getPath: () => process.env.TEMP ?? process.cwd()
  }
}))

// Keep the real digest implementation but expose a call counter for the
// "hash each cache entry at most once" assertions.
vi.mock('../src/main/services/hash', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/services/hash')>()
  return {
    ...actual,
    md5File: vi.fn((path: string, signal?: AbortSignal) => actual.md5File(path, signal))
  }
})

const protocol = vi.hoisted(() => ({
  discoverRelease: vi.fn(),
  discoverPre: vi.fn(),
  fetchTarget: vi.fn()
}))

vi.mock('../src/main/update/nteProtocol', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/update/nteProtocol')>()
  return {
    ...actual,
    discoverNteRelease: protocol.discoverRelease,
    discoverNtePreRelease: protocol.discoverPre,
    fetchNteTarget: protocol.fetchTarget
  }
})

const hashed = vi.mocked(md5File)
const tempDirs: string[] = []
const targets = new Map<string, string>()

const md5 = (value: Buffer | string): string => createHash('md5').update(value).digest('hex')

afterEach(async () => {
  vi.unstubAllGlobals()
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
})

beforeEach(() => {
  vi.clearAllMocks()
  targets.clear()
  protocol.discoverRelease.mockReset()
  protocol.discoverPre.mockReset()
  protocol.fetchTarget.mockReset()
  protocol.fetchTarget.mockImplementation(async (
    release: NteRelease,
    branch: string,
    version: string,
    listHash: string,
    diffHash: string
  ): Promise<NteTarget> => {
    const xml = targets.get(version)
    if (!xml) throw new Error('missing target fixture ' + version)
    return {
      branch,
      version,
      listHash,
      diffHash,
      releaseXml: release.releaseXml,
      manifestXml: xml,
      resourceRoots: release.resourceRoots,
      manifest: parseNteResList(xml, version)
    }
  })
})

interface TestPart {
  url: string
  name: string
  size: number
  md5: string
}

function part(name: string, data: Buffer): TestPart {
  return {
    url: `https://cdn.example/${name}`,
    name,
    size: data.length,
    md5: md5(data)
  }
}

function apiPart(value: TestPart): Record<string, string> {
  return { url: value.url, md5: value.md5, package_size: String(value.size) }
}

function endfieldRelease(options: {
  version: string
  action?: number
  patch?: TestPart[]
  full?: TestPart[]
  pre?: TestPart[]
  preVersion?: string
}): Record<string, unknown> {
  const block = (parts: TestPart[] | undefined, pre = false): Record<string, unknown> | null => {
    if (!parts) return null
    return {
      package_size: String(parts.reduce((sum, item) => sum + item.size, 0)),
      total_size: String(parts.reduce((sum, item) => sum + item.size, 0) * 2),
      patches: parts.map(apiPart),
      ...(pre ? { version: options.preVersion } : {})
    }
  }
  return {
    proxy_rsps: [{
      kind: 'get_latest_game',
      get_latest_game_rsp: {
        action: options.action ?? 1,
        version: options.version,
        pkg: { packs: (options.full ?? []).map(apiPart) },
        patch: block(options.patch),
        pre_patch: block(options.pre, true)
      }
    }]
  }
}

function stubEndfieldApi(body: unknown): void {
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
    if (String(input) !== ENDFIELD_API_URL) throw new Error('unexpected fetch ' + String(input))
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
  }))
}

async function makeEndfield(version = '1.6.4'): Promise<string> {
  const dir = await fs.mkdtemp(join(tmpdir(), 'kl-endfield-info-'))
  tempDirs.push(dir)
  await fs.writeFile(join(dir, 'Endfield.exe'), Buffer.from('MZ fixture'))
  await fs.writeFile(join(dir, 'hgsdk.dll'), Buffer.from('official'))
  await fs.writeFile(
    join(dir, 'config.ini'),
    `[Game]\nversion=${version}\nchannel=1\n`
  )
  return dir
}

describe('Endfield detailed local-reuse information', () => {
  it('keeps the automatic check cheap and reports exact cache reuse only in detail', async () => {
    const dir = await makeEndfield()
    const data = Buffer.from('delta-volume')
    const patch = part('patch.zip.001', data)
    stubEndfieldApi(endfieldRelease({ version: '2.0.0', patch: [patch] }))

    const cheap = await getEndfieldUpdateInfo(dir)
    expect(cheap).toMatchObject({
      currentVersion: '1.6.4',
      latestVersion: '2.0.0',
      hasUpdate: true,
      mainSizeBytes: data.length
    })
    expect(cheap.mainRemainingBytes).toBeUndefined()
    expect(cheap.localReuseChecked).toBeUndefined()

    const packageDir = await ensureEndfieldPackageDirectory(dir, '2.0.0', 'patch', [patch])
    await fs.writeFile(join(packageDir, patch.name), data)

    const detail = await getEndfieldUpdateInfo(dir, { detail: true })
    expect(detail.mainRemainingBytes).toBe(0)
    expect(detail.localReuseChecked).toBe(true)
  })

  it('subtracts a resumable prefix and never counts a corrupt same-size part', async () => {
    const dir = await makeEndfield()
    const data = Buffer.alloc(64, 7)
    const patch = part('patch.zip.001', data)
    stubEndfieldApi(endfieldRelease({ version: '2.0.0', patch: [patch] }))
    const packageDir = await ensureEndfieldPackageDirectory(dir, '2.0.0', 'patch', [patch])

    await fs.writeFile(join(packageDir, patch.name + '.part'), data.subarray(0, 20))
    const short = await getEndfieldUpdateInfo(dir, { detail: true })
    expect(short.mainRemainingBytes).toBe(44)

    await fs.rm(join(packageDir, patch.name + '.part'))
    await fs.writeFile(join(packageDir, patch.name), Buffer.alloc(data.length, 9))
    const corrupt = await getEndfieldUpdateInfo(dir, { detail: true, fresh: true })
    expect(corrupt.mainRemainingBytes).toBe(data.length)
    expect(hashed).toHaveBeenCalled()
  })

  it('reuses a complete .part after verifying it instead of downloading it again', async () => {
    const dir = await makeEndfield()
    const data = Buffer.from('completed-part')
    const patch = part('patch.zip.001', data)
    stubEndfieldApi(endfieldRelease({ version: '2.0.0', patch: [patch] }))
    const packageDir = await ensureEndfieldPackageDirectory(dir, '2.0.0', 'patch', [patch])
    await fs.writeFile(join(packageDir, patch.name + '.part'), data)

    const detail = await getEndfieldUpdateInfo(dir, { detail: true })
    expect(detail.mainRemainingBytes).toBe(0)
  })

  it('uses the full-package cache when no differential package is offered', async () => {
    const dir = await makeEndfield()
    const data = Buffer.from('full-volume')
    const full = part('full.zip.001', data)
    stubEndfieldApi(endfieldRelease({ version: '2.0.0', full: [full] }))

    const before = await getEndfieldUpdateInfo(dir, { detail: true })
    expect(before.mainSizeBytes).toBe(data.length)
    expect(before.mainRemainingBytes).toBe(data.length)

    const packageDir = await ensureEndfieldPackageDirectory(dir, '2.0.0', 'full', [full])
    await fs.writeFile(join(packageDir, full.name), data)
    const reused = await getEndfieldUpdateInfo(dir, { detail: true, fresh: true })
    expect(reused.mainRemainingBytes).toBe(0)
  })

  it('verifies a pre-download cache instead of trusting its completion record', async () => {
    const dir = await makeEndfield()
    const data = Buffer.from('pre-download-volume')
    const pre = part('pre.zip.001', data)
    stubEndfieldApi(endfieldRelease({
      version: '1.6.4',
      pre: [pre],
      preVersion: '1.7.0'
    }))
    const packageDir = await ensureEndfieldPackageDirectory(dir, '1.7.0', 'patch', [pre])
    await fs.writeFile(join(packageDir, pre.name), data)
    const relativeDir = relative(dir, packageDir).replace(/\\/g, '/')
    await writeEndfieldPreDownloadState(dir, '1.7.0', relativeDir, [pre])

    const complete = await getEndfieldUpdateInfo(dir, { detail: true })
    expect(complete.preDownloadRemainingBytes).toBe(0)
    expect(complete.preDownloadFinished).toBe(true)

    await fs.rm(join(packageDir, pre.name))
    const missing = await getEndfieldUpdateInfo(dir, { detail: true, fresh: true })
    expect(missing.preDownloadRemainingBytes).toBe(data.length)
    expect(missing.preDownloadFinished).toBe(false)
    expect(missing.message).toMatch(/修复缺失内容/)
  })
})

function nteRelease(
  version: string,
  options: { branch?: string; pre?: { branch: string; version: string } } = {}
): NteRelease {
  return {
    appId: NTE_APP_ID,
    branch: options.branch ?? 'PC_150',
    version,
    resSize: 4096,
    listHash: md5('list-' + version),
    diffHash: md5('diff-' + version),
    releaseXml: '<config/>',
    resourceRoots: ['https://yhcdn1.wmupd.com/clientRes'],
    preDownload: options.pre ?? null
  }
}

function nteXml(version: string, files: { path: string; data: Buffer }[]): string {
  return `<ResList version="${version}">` + files.map((file) =>
    `<Res filename="${file.path}" filesize="${file.data.length}" md5="${md5(file.data)}"/>`
  ).join('') + '</ResList>'
}

async function makeNteGame(version = '1.5.13'): Promise<{ root: string; sdk: string }> {
  const root = await fs.mkdtemp(join(tmpdir(), 'kl-nte-info-'))
  tempDirs.push(root)
  const exeDir = join(root, 'Client', 'WindowsNoEditor', 'HT', 'Binaries', 'Win64')
  await fs.mkdir(exeDir, { recursive: true })
  await fs.writeFile(join(exeDir, 'HTGame.exe'), Buffer.alloc(16, 1))
  const sdk = join(root, 'NTELauncher', 'UserData', 'Patcher', 'PatcherSDK')
  await fs.mkdir(sdk, { recursive: true })
  await fs.writeFile(join(sdk, 'config.xml'),
    `<config><ResVersion>${version}</ResVersion>` +
    `<Extra><listHash>${md5('x')}</listHash><diffHash>${md5('y')}</diffHash></Extra></config>`)
  const configDir = join(root, 'NTELauncher', 'Config')
  await fs.mkdir(configDir, { recursive: true })
  await fs.writeFile(join(configDir, 'Config.ini'), '[Launcher]\nPublishName=publish_ob\n')
  return { root, sdk }
}

async function setLocalManifest(sdk: string, xml: string): Promise<void> {
  await fs.writeFile(join(sdk, 'ResList.xml'), encodeNteResList(xml, NTE_APP_ID))
}

describe('NTE detailed local-reuse information', () => {
  it('stops a background check at versions and never fetches a target manifest', async () => {
    const { root } = await makeNteGame()
    protocol.discoverRelease.mockResolvedValue(nteRelease('1.5.14', {
      pre: { branch: 'PC_160', version: '1.6.0' }
    }))

    const info = await getNteUpdateInfo(root, { background: true })
    expect(info).toMatchObject({
      currentVersion: '1.5.13',
      latestVersion: '1.5.14',
      preDownloadVersion: '1.6.0',
      hasUpdate: true,
      mainSizeBytes: 0
    })
    expect(info.mainRemainingBytes).toBeUndefined()
    expect(info.localReuseChecked).toBeUndefined()
    expect(protocol.fetchTarget).not.toHaveBeenCalled()
    expect(protocol.discoverPre).not.toHaveBeenCalled()
  })

  it('counts identical content once and hashes one shared cache entry once', async () => {
    const { root, sdk } = await makeNteGame()
    const data = Buffer.from('same content for two files')
    targets.set('1.5.14', nteXml('1.5.14', [
      { path: 'Client/Game/a.bin', data },
      { path: 'Client/Game/b.bin', data }
    ]))
    await setLocalManifest(sdk, nteXml('1.5.13', [
      { path: 'Client/Game/a.bin', data: Buffer.from('old a') },
      { path: 'Client/Game/b.bin', data: Buffer.from('old b') }
    ]))
    protocol.discoverRelease.mockResolvedValue(nteRelease('1.5.14'))

    const empty = await getNteUpdateInfo(root, { detail: true })
    expect(empty.mainSizeBytes).toBe(data.length * 2)
    expect(empty.mainRemainingBytes).toBe(data.length)
    expect(empty.localReuseChecked).toBe(true)
    expect(hashed).not.toHaveBeenCalled()

    const cache = nteCachePath(root, md5(data), data.length)
    await fs.mkdir(dirname(cache), { recursive: true })
    await fs.writeFile(cache, data)
    const reused = await getNteUpdateInfo(root, { detail: true, fresh: true })
    expect(reused.mainRemainingBytes).toBe(0)
    expect(hashed).toHaveBeenCalledTimes(1)

    const cached = await getNteUpdateInfo(root, { detail: true })
    expect(cached.mainRemainingBytes).toBe(0)
    expect(hashed).toHaveBeenCalledTimes(1)
    expect(protocol.fetchTarget).toHaveBeenCalledTimes(2)
  })

  it('subtracts a short part and counts a corrupt same-size cache as a full re-download', async () => {
    const { root, sdk } = await makeNteGame()
    const data = Buffer.alloc(100, 5)
    targets.set('1.5.14', nteXml('1.5.14', [
      { path: 'Client/Game/changed.bin', data }
    ]))
    await setLocalManifest(sdk, nteXml('1.5.13', [
      { path: 'Client/Game/unchanged.bin', data: Buffer.from('keep') }
    ]))
    protocol.discoverRelease.mockResolvedValue(nteRelease('1.5.14'))
    const cache = nteCachePath(root, md5(data), data.length)
    await fs.mkdir(dirname(cache), { recursive: true })

    await fs.writeFile(cache + '.part', data.subarray(0, 30))
    const short = await getNteUpdateInfo(root, { detail: true })
    expect(short.mainRemainingBytes).toBe(70)

    await fs.rm(cache + '.part')
    await fs.writeFile(cache, Buffer.alloc(data.length, 0))
    const corrupt = await getNteUpdateInfo(root, { detail: true, fresh: true })
    expect(corrupt.mainRemainingBytes).toBe(data.length)
    // The detailed check is read-only; the task owns removal/re-download.
    expect((await fs.stat(cache)).size).toBe(data.length)

    await fs.writeFile(cache + '.part', data.subarray(0, 30))
    const resumable = await getNteUpdateInfo(root, { detail: true, fresh: true })
    expect(resumable.mainRemainingBytes).toBe(70)
  })

  it('marks a pre-download complete only after its shared cache verifies', async () => {
    const { root } = await makeNteGame()
    const data = Buffer.from('pre-download resource')
    protocol.discoverRelease.mockResolvedValue(nteRelease('1.5.13', {
      pre: { branch: 'PC_160', version: '1.6.0' }
    }))
    const preRelease = nteRelease('1.6.0', { branch: 'PC_160' })
    protocol.discoverPre.mockResolvedValue(preRelease)
    targets.set('1.6.0', nteXml('1.6.0', [
      { path: 'Client/Game/pre.bin', data }
    ]))
    await saveNteState({
      schema: 1,
      directory: root,
      predownload: {
        version: '1.6.0',
        branch: 'PC_160',
        listHash: preRelease.listHash,
        totalBytes: data.length,
        count: 1,
        completedAt: new Date().toISOString()
      }
    })

    const missing = await getNteUpdateInfo(root, { detail: true })
    expect(missing.preDownloadRemainingBytes).toBe(data.length)
    expect(missing.preDownloadFinished).toBe(false)
    expect(missing.message).toMatch(/修复缺失内容/)

    const cache = nteCachePath(root, md5(data), data.length)
    await fs.mkdir(dirname(cache), { recursive: true })
    await fs.writeFile(cache, data)
    const complete = await getNteUpdateInfo(root, { detail: true, fresh: true })
    expect(complete.preDownloadRemainingBytes).toBe(0)
    expect(complete.preDownloadFinished).toBe(true)
  })
})
