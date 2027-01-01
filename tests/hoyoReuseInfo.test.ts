import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { GAME_BIZ, type HoYoGame } from '../src/main/update/hoyoplay'
import { getHoYoUpdateInfo } from '../src/main/update/hoyoplay'
import { gameWorkKey } from '../src/main/update/hoyoTemp'

const estimates = vi.hoisted(() => ({
  chunk: vi.fn(async (..._args: unknown[]) => 0),
  patch: vi.fn(async (..._args: unknown[]) => 0),
  package: vi.fn(async (..._args: unknown[]) => 0)
}))

vi.mock('../src/main/update/sophon', async importOriginal => ({
  ...await importOriginal<typeof import('../src/main/update/sophon')>(),
  estimateChunkTransfer: estimates.chunk
}))
vi.mock('../src/main/update/sophonPatch', async importOriginal => ({
  ...await importOriginal<typeof import('../src/main/update/sophonPatch')>(),
  estimatePatchTransfer: estimates.patch
}))
vi.mock('../src/main/update/hoyoPackagePlan', () => ({ estimatePackageTransfer: estimates.package }))

const ids: Record<HoYoGame, string> = {
  genshin: '1Z8W5NHUQb',
  starrail: '64kMb5iAWu',
  zzz: 'x6znKlJ0xK',
  petitplanet: 'ERYDdvf0w8'
}
const record = (game: HoYoGame) => ({ id: ids[game], biz: GAME_BIZ[game] })
const envelope = (data: unknown) => Response.json({ retcode: 0, data })
const category = {
  category_id: 'res',
  matching_field: 'game',
  type: 'CATEGORY_TYPE_RESOURCE',
  scenarios: ['CATEGORY_SCENARIO_FULL']
}
const branch = (packageId: string, name: string, tag: string, diffTags: string[] = []) => ({
  package_id: packageId,
  branch: name,
  password: 'pw',
  tag,
  diff_tags: diffTags,
  categories: [category]
})
const build = (tag: string, compressedSize: number) => ({
  build_id: 'build-' + tag,
  tag,
  manifests: [{
    category_id: 'res',
    category_name: 'game',
    matching_field: 'game',
    manifest: { id: 'manifest-' + tag, compressed_size: String(compressedSize) },
    manifest_download: { url_prefix: 'https://fixture.invalid/manifest' },
    chunk_download: { url_prefix: 'https://fixture.invalid/chunk' },
    stats: { compressed_size: String(compressedSize) }
  }]
})
const patch = {
  patch_id: 'patch',
  tag: '3.0',
  manifests: [{
    category_id: 'res',
    matching_field: 'game',
    manifest: { id: 'patch-manifest' },
    manifest_download: { url_prefix: 'https://fixture.invalid/patch-manifest' },
    diff_download: { url_prefix: 'https://fixture.invalid/diff' },
    stats: { '1.0': { compressed_size: '555', file_count: '1' } }
  }]
}

interface Fixture {
  mainId?: string
  mainTag?: string
  preTag?: string
  diffTags?: string[]
  patch?: 'present' | 'missing'
}

let root: string
let gameDir: string
let calls: URL[]

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'kl-hoyo-reuse-'))
  gameDir = join(root, 'game')
  await fs.mkdir(gameDir)
  gameDir = await fs.realpath(gameDir)
  await fs.writeFile(join(gameDir, 'config.ini'), '[General]\ngame_version=1.0\n')
  calls = []
  vi.clearAllMocks()
  estimates.chunk.mockResolvedValue(0)
  estimates.patch.mockResolvedValue(0)
  estimates.package.mockResolvedValue(0)
})

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  await fs.rm(root, { recursive: true, force: true })
})

function stubChunk(game: HoYoGame, fixture: Fixture = {}): void {
  const mainTag = fixture.mainTag ?? '2.0'
  const preTag = fixture.preTag ?? '3.0'
  const diffTags = fixture.diffTags ?? []
  const patchState = fixture.patch ?? 'present'
  vi.stubGlobal('fetch', async (input: string | URL) => {
    const url = new URL(String(input))
    calls.push(url)
    const endpoint = url.pathname.split('/').pop()!
    const main = branch(fixture.mainId ?? 'main-id', 'main', mainTag, diffTags)
    const pre = branch('pre-id', 'pre', preTag, diffTags)
    if (endpoint === 'getGameConfigs') return envelope({
      launch_configs: [{ game: record(game), default_download_mode: 'DOWNLOAD_MODE_CHUNK' }]
    })
    if (endpoint === 'getGameBranches') return envelope({
      game_branches: [{ game: record(game), main, pre_download: pre }]
    })
    if (endpoint === 'getBuild') {
      const requested = url.searchParams.get('tag')
      const tag = requested ?? (url.searchParams.get('branch') === 'pre' ? preTag : mainTag)
      return envelope(build(tag, tag === '1.0' ? 4000 : tag === preTag ? 10000 : 9000))
    }
    if (endpoint === 'getPatchBuild') {
      if (patchState === 'missing') return Response.json({ retcode: -202, message: 'missing' })
      return envelope(patch)
    }
    throw new Error('unexpected endpoint ' + endpoint)
  })
}

function stubPackages(game: HoYoGame): void {
  const pkg = (version: string, size: number, audio: number) => ({
    major: {
      version,
      res_list_url: 'https://fixture.invalid/list',
      game_pkgs: [{ url: `https://fixture.invalid/Game-${version}.zip`, size: String(size), md5: 'a'.repeat(32) }],
      audio_pkgs: [{
        url: `https://fixture.invalid/Audio-${version}.zip`,
        size: String(audio),
        md5: 'b'.repeat(32),
        language: 'en-us'
      }]
    }
  })
  vi.stubGlobal('fetch', async (input: string | URL) => {
    const url = new URL(String(input))
    calls.push(url)
    if (url.pathname.endsWith('getGameConfigs')) return envelope({
      launch_configs: [{ game: record(game), default_download_mode: 'DOWNLOAD_MODE_FILE' }]
    })
    if (url.pathname.endsWith('getGamePackages')) return envelope({
      game_packages: [{
        game: record(game),
        main: pkg('2.0', 1000, 300),
        pre_download: pkg('3.0', 2000, 400)
      }]
    })
    throw new Error('unexpected endpoint ' + url.pathname)
  })
}

async function markFinished(version = '3.0'): Promise<void> {
  await fs.appendFile(join(gameDir, 'config.ini'), `predownload=1.0,${version},None\n`)
}

describe('miHoYo local-reuse update information', () => {
  it.each(['genshin', 'starrail', 'zzz'] as const)(
    'keeps the automatic version check metadata-only (%s)',
    async game => {
      stubChunk(game)
      const info = await getHoYoUpdateInfo(game, gameDir)
      expect(info).toMatchObject({
        currentVersion: '1.0',
        latestVersion: '2.0',
        preDownloadVersion: '3.0',
        hasUpdate: true,
        mainSizeBytes: 9000,
        preDownloadSizeBytes: 10000
      })
      expect(info.mainRemainingBytes).toBeUndefined()
      expect(info.preDownloadRemainingBytes).toBeUndefined()
      expect(info.localReuseChecked).toBeUndefined()
      expect(estimates.chunk).not.toHaveBeenCalled()
      expect(estimates.patch).not.toHaveBeenCalled()
      expect(estimates.package).not.toHaveBeenCalled()
    }
  )

  it('does not reuse estimates after a same-size package is republished under a new id', async () => {
    stubChunk('starrail')
    estimates.chunk.mockResolvedValue(40)
    expect((await getHoYoUpdateInfo('starrail', gameDir, { detail: true })).mainRemainingBytes).toBe(40)
    stubChunk('starrail', { mainId: 'replacement' })
    estimates.chunk.mockResolvedValue(80)
    expect((await getHoYoUpdateInfo('starrail', gameDir, { detail: true })).mainRemainingBytes).toBe(80)
  })

  it('computes formal and pre-download remaining bytes only on a detailed check', async () => {
    stubChunk('starrail')
    estimates.chunk.mockImplementation(async (...args: unknown[]) => {
      const report = args[6] as (bytes: number) => void
      report(3000)
      report(args[4] ? 7000 : 2000)
      return args[4] === true ? 5678 : 1234
    })
    const info = await getHoYoUpdateInfo('starrail', gameDir, { detail: true })
    expect(info).toMatchObject({
      mainSizeBytes: 9000,
      preDownloadSizeBytes: 10000,
      mainRemainingBytes: 1234,
      preDownloadRemainingBytes: 5678,
      mainFootprint: { format: 'CHUNK', transfer: 1234, outputs: 5000 },
      preDownloadFootprint: { format: 'CHUNK', transfer: 5678, outputs: 10000 },
      localReuseChecked: true
    })
    expect(estimates.chunk).toHaveBeenCalledTimes(2)
    expect(estimates.chunk.mock.calls[0]).toMatchObject([
      expect.objectContaining({ tag: '2.0' }),
      expect.objectContaining({ tag: '1.0' }),
      gameDir,
      [],
      false,
      expect.any(AbortSignal),
      expect.any(Function)
    ])
    expect(estimates.chunk.mock.calls[1]).toMatchObject([
      expect.objectContaining({ tag: '3.0' }),
      expect.objectContaining({ tag: '1.0' }),
      gameDir,
      [],
      true,
      expect.any(AbortSignal),
      expect.any(Function)
    ])
  })

  it('keeps a verified zero-byte completion and exposes a repair when the cache is missing', async () => {
    stubChunk('starrail')
    await markFinished()
    estimates.chunk.mockResolvedValue(0)
    const complete = await getHoYoUpdateInfo('starrail', gameDir, { detail: true })
    expect(complete).toMatchObject({
      preDownloadVersion: '3.0',
      preDownloadRemainingBytes: 0,
      preDownloadFinished: true,
      localReuseChecked: true
    })

    estimates.chunk.mockImplementation(async (...args: unknown[]) => args[4] === true ? 42 : 0)
    const repair = await getHoYoUpdateInfo('starrail', gameDir, { detail: true, fresh: true })
    expect(repair.preDownloadFinished).toBe(false)
    expect(repair.preDownloadRemainingBytes).toBe(42)
    expect(repair.message).toMatch(/修复缺失内容/)
    expect(estimates.chunk).toHaveBeenCalledTimes(4)
    // A short-lived repeat reuses the completed detailed scan instead of hashing again.
    const cached = await getHoYoUpdateInfo('starrail', gameDir, { detail: true })
    expect(cached).toMatchObject({ preDownloadRemainingBytes: 42, preDownloadFinished: false })
    expect(estimates.chunk).toHaveBeenCalledTimes(4)
  })

  it('uses the enabled patch plan and its predownload context for the remaining estimate', async () => {
    stubChunk('starrail', { diffTags: ['1.0'], patch: 'present' })
    await markFinished()
    const info = await getHoYoUpdateInfo('starrail', gameDir, { detail: true })
    expect(info).toMatchObject({
      mainSizeBytes: 555,
      preDownloadSizeBytes: 555,
      mainRemainingBytes: 0,
      preDownloadRemainingBytes: 0,
      preDownloadFinished: true
    })
    expect(estimates.patch).toHaveBeenCalledTimes(2)
    expect(estimates.patch.mock.calls[0]?.[1]).toBe('1.0')
    expect(estimates.patch.mock.calls[0]?.[4]).toBe(false)
    expect(estimates.patch.mock.calls[1]?.[4]).toBe(true)
    expect(estimates.chunk).not.toHaveBeenCalled()
  })

  it('keeps the missing-patch error instead of falling back to a full download', async () => {
    stubChunk('starrail', { diffTags: ['1.0'], patch: 'missing' })
    for (const detail of [false, true]) {
      const info = await getHoYoUpdateInfo('starrail', gameDir, { detail })
      expect(info.message).toMatch(/官方补丁暂不可用，请稍后重试/)
      expect(info.mainSizeBytes).toBe(0)
      expect(info.mainRemainingBytes).toBeUndefined()
    }
    expect(estimates.patch).not.toHaveBeenCalled()
    expect(estimates.chunk).not.toHaveBeenCalled()
  })

  it('marks FILE formal remaining unknown while all archives are reusable', async () => {
    stubPackages('genshin')
    await markFinished()
    const info = await getHoYoUpdateInfo('genshin', gameDir, { detail: true })
    // Archives are reusable, but the final loose-file verification can still
    // download files, so the formal update must not claim a zero-byte task.
    expect(info).toMatchObject({
      mainSizeBytes: 1000,
      preDownloadSizeBytes: 2000,
      mainRemainingUnknown: true,
      preDownloadRemainingBytes: 0,
      preDownloadFinished: true,
      localReuseChecked: true
    })
    expect(info.mainRemainingBytes).toBeUndefined()
    expect(info.message).toMatch(/实际下载量无法精确预估/)
    expect(estimates.package).toHaveBeenCalledTimes(2)
    const [mainDir, mainFiles, mainWork, mainSignal] = estimates.package.mock.calls[0]!
    expect(mainDir).toBe(gameDir)
    expect((mainFiles as { name: string }[]).map(file => file.name)).toEqual(['Game-2.0.zip'])
    expect(mainWork).toBe(gameWorkKey('genshin', '1.0', '2.0', 'update'))
    expect(mainSignal).toEqual(expect.any(AbortSignal))
    const [preDir, preFiles, preWork, preSignal] = estimates.package.mock.calls[1]!
    expect(preDir).toBe(gameDir)
    expect((preFiles as { name: string }[]).map(file => file.name)).toEqual(['Game-3.0.zip'])
    expect(preWork).toBe(gameWorkKey('genshin', '1.0', '3.0', 'preDownload'))
    expect(preSignal).toEqual(expect.any(AbortSignal))
  })
})
