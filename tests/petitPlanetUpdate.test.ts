import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import {
  GAME_BIZ,
  GAME_IDS,
  detectAudioLanguages,
  downloadMode,
  getGameBranches,
  getGameConfig,
  getHoYoUpdateInfo,
  invalidateHoYoUpdateInfo,
  requireGameInfo,
  type HoYoGameConfig
} from '../src/main/update/hoyoplay'
import { validateHoYoInstall } from '../src/main/update/hoyoInstall'
import { prepareHoYoJob } from '../src/main/update/hoyoJob'
import { prepareGameDirectory, writeIni } from '../src/main/update/hoyoPackages'

const GAME = 'petitplanet'
const GAME_ID = 'ERYDdvf0w8'
const BIZ = 'hyg_cn'
const AUDIO_SCAN = 'PetitPlanet_Data/Persistent/audio_lang'
const AUDIO_RES = 'PetitPlanet_Data/Persistent/AudioAssets/Windows'
const AUDIO_RECORD = 'PetitPlanet_Data/Persistent/AudioLangRecord.txt'
const signal = new AbortController().signal

const envelope = (data: unknown) => Response.json({ retcode: 0, message: 'OK', data })
const gameRow = () => ({ id: GAME_ID, biz: BIZ })

/** Official CN getGameConfigs row, observed 2026-12-02. */
const officialLaunchConfig = () => ({
  game: gameRow(),
  exe_file_name: 'PetitPlanet.exe',
  installation_dir: 'PetitPlanet Game',
  default_download_mode: 'DOWNLOAD_MODE_CHUNK',
  audio_pkg_scan_dir: AUDIO_SCAN,
  audio_pkg_res_dir: AUDIO_RES,
  audio_pkg_cache_dir: '',
  audio_pkg_config_dir: AUDIO_RECORD,
  res_category_dir: '',
  local_res_dir: '',
  local_res_cache_dir: '',
  game_res_cut_dir: '',
  blacklist_dir: '',
  enable_scenario_pkg: false,
  local_scenario_config_path: '',
  enable_resource_blacklist: false,
  enable_audio_pkg_mgmt: true
})

const branchCategories = () => [
  { category_id: '10269', matching_field: 'game', type: 'CATEGORY_TYPE_RESOURCE', scenarios: ['CATEGORY_SCENARIO_FULL'] },
  { category_id: '10507', matching_field: 'zh-cn', type: 'CATEGORY_TYPE_AUDIO', scenarios: ['CATEGORY_SCENARIO_FULL'] },
  { category_id: '10508', matching_field: 'en-us', type: 'CATEGORY_TYPE_AUDIO', scenarios: ['CATEGORY_SCENARIO_FULL'] },
  { category_id: '10509', matching_field: 'ja-jp', type: 'CATEGORY_TYPE_AUDIO', scenarios: ['CATEGORY_SCENARIO_FULL'] },
  { category_id: '10510', matching_field: 'ko-kr', type: 'CATEGORY_TYPE_AUDIO', scenarios: ['CATEGORY_SCENARIO_FULL'] }
]

const branch = (name: string, tag: string) => ({
  package_id: name === 'main' ? 'tandcWuNpH' : 'petit-predownload',
  branch: name,
  password: 'test-password',
  tag,
  diff_tags: [] as string[],
  categories: branchCategories()
})

const branchEntry = (mainTag: string, preTag: string | null) => ({
  game: gameRow(),
  main: branch('main', mainTag),
  pre_download: preTag === null ? null : branch('predownload', preTag)
})

function build(tag: string, gameBytes: number, audioBytes: number) {
  const manifest = (categoryId: string, matchingField: string, bytes: number) => ({
    category_id: categoryId,
    category_name: matchingField,
    matching_field: matchingField,
    manifest: { id: 'manifest-' + categoryId + '-' + tag, compressed_size: '1' },
    manifest_download: { url_prefix: 'https://fixture.invalid/manifest' },
    chunk_download: { url_prefix: 'https://fixture.invalid/chunk' },
    stats: { compressed_size: String(bytes) }
  })
  return {
    build_id: 'build-' + tag,
    tag,
    manifests: [
      manifest('10269', 'game', gameBytes),
      manifest('10507', 'zh-cn', audioBytes),
      manifest('10508', 'en-us', audioBytes + 1),
      manifest('10509', 'ja-jp', audioBytes + 2),
      manifest('10510', 'ko-kr', audioBytes + 3)
    ]
  }
}

interface FixtureOptions {
  mainTag?: string
  preTag?: string | null
}

/** Stub the CN HoYoPlay API. No test opens a socket. */
function stubHoYo(options: FixtureOptions = {}) {
  const mainTag = options.mainTag ?? '1.0.0'
  const preTag = options.preTag === undefined ? null : options.preTag
  const calls: URL[] = []
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = new URL(String(input))
    calls.push(url)
    const endpoint = url.pathname.split('/').pop()!
    if (endpoint === 'getGames') return envelope({ games: [{ ...gameRow(), game_server_configs: [] }] })
    if (endpoint === 'getGameConfigs') return envelope({ launch_configs: [officialLaunchConfig()] })
    if (endpoint === 'getGameBranches') return envelope({ game_branches: [branchEntry(mainTag, preTag)] })
    if (endpoint === 'getBuild') {
      const requested = url.searchParams.get('tag')
      const isPre = url.searchParams.get('branch') === 'predownload'
      const resolved = requested ?? (isPre ? preTag ?? mainTag : mainTag)
      return envelope(build(resolved, resolved === preTag ? 9000 : 8000, resolved === preTag ? 100 : 500))
    }
    if (endpoint === 'getGamePackages') return envelope({ game_packages: [] })
    throw new Error('unexpected endpoint ' + endpoint)
  })
  return calls
}

function gameConfig(): HoYoGameConfig {
  return {
    defaultDownloadMode: 'DOWNLOAD_MODE_CHUNK',
    audioScanDir: AUDIO_SCAN,
    audioResDir: AUDIO_RES,
    audioCacheDir: '',
    audioConfigDir: AUDIO_RECORD,
    resCategoryDir: '',
    localResDir: '',
    localResCacheDir: '',
    gameResCutDir: '',
    blacklistDir: '',
    enableScenario: false,
    scenarioFile: '',
    enableBlacklist: false,
    enableAudioPkgMgmt: true
  }
}

let root: string
let gameDir: string

async function writeIniFile(extra = '') {
  await fs.writeFile(join(gameDir, 'config.ini'),
    '[General]\ngame_version=1.0.0\ngame_biz=' + BIZ + '\nchannel=1\nsub_channel=1\n' + extra)
}

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'kl-petitplanet-'))
  gameDir = join(root, 'game')
  await fs.mkdir(gameDir)
  gameDir = await fs.realpath(gameDir)
  await fs.writeFile(join(gameDir, 'PetitPlanet.exe'), '')
  await writeIniFile()
})

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  invalidateHoYoUpdateInfo()
  await fs.rm(root, { recursive: true, force: true })
})

describe('Petit Planet official identity', () => {
  it('maps only the CN game id and biz', () => {
    expect(GAME_IDS.petitplanet).toBe(GAME_ID)
    expect(GAME_BIZ.petitplanet).toBe(BIZ)
    expect(downloadMode(gameConfig())).toBe('chunk')
  })

  it('accepts a CN installation and rejects the global or a different game', async () => {
    const ini = await validateHoYoInstall(gameDir, GAME)
    expect(ini.get('game_version')).toBe('1.0.0')

    await writeIniFile('game_biz=hyg_global\n')
    await expect(validateHoYoInstall(gameDir, GAME)).rejects.toThrow(/服务区/)

    await writeIniFile('channel=14\n')
    await expect(validateHoYoInstall(gameDir, GAME)).rejects.toThrow(/渠道/)

    await fs.rm(join(gameDir, 'PetitPlanet.exe'))
    await fs.writeFile(join(gameDir, 'YuanShen.exe'), '')
    await writeIniFile()
    await expect(validateHoYoInstall(gameDir, GAME)).rejects.toThrow(/可执行文件/)
  })

  it('requires the official CN game row before an update', async () => {
    stubHoYo()
    await expect(requireGameInfo(GAME, signal)).resolves.toBeUndefined()

    vi.stubGlobal('fetch', async () => envelope({ games: [] }))
    await expect(requireGameInfo(GAME, signal)).rejects.toThrow(/未提供该游戏的配置/)
  })
})

describe('Petit Planet launcher metadata', () => {
  it('parses the official chunk config and audio paths', async () => {
    const calls = stubHoYo()
    const config = await getGameConfig(GAME)
    expect(config).toEqual({
      defaultDownloadMode: 'DOWNLOAD_MODE_CHUNK',
      audioScanDir: AUDIO_SCAN,
      audioResDir: AUDIO_RES,
      audioCacheDir: '',
      audioConfigDir: AUDIO_RECORD,
      resCategoryDir: '',
      localResDir: '',
      localResCacheDir: '',
      gameResCutDir: '',
      blacklistDir: '',
      enableScenario: false,
      scenarioFile: '',
      enableBlacklist: false,
      enableAudioPkgMgmt: true
    })
    expect(downloadMode(config)).toBe('chunk')
    expect(calls[0].searchParams.get('launcher_id')).toBe('jGHBHlcOq1')
    expect(calls[0].searchParams.get('channel')).toBeNull()
  })

  it('reads main 1.0.0 and never invents a pre_download branch', async () => {
    stubHoYo({ mainTag: '1.0.0', preTag: null })
    const branches = await getGameBranches(GAME)
    expect(branches.main?.tag).toBe('1.0.0')
    expect(branches.main?.diffTags).toEqual([])
    expect(branches.preDownload).toBeNull()
  })

  it('detects installed voice packs from the official scan record and folders', async () => {
    const assets = join(gameDir, ...AUDIO_RES.split('/'))
    await fs.mkdir(join(assets, 'Chinese'), { recursive: true })
    await fs.mkdir(join(gameDir, 'PetitPlanet_Data', 'Persistent'), { recursive: true })
    await fs.writeFile(join(gameDir, ...AUDIO_SCAN.split('/')), 'English(US)\r\nJapanese\r\n')
    await fs.writeFile(join(gameDir, ...AUDIO_RECORD.split('/')), 'Korean\r\n')

    expect(await detectAudioLanguages(GAME, gameDir, gameConfig()))
      .toEqual(['zh-cn', 'en-us', 'ja-jp', 'ko-kr'])
  })

  it('uses the default Petit Planet audio folder without a config', async () => {
    const assets = join(gameDir, 'PetitPlanet_Data', 'Persistent', 'AudioAssets', 'Windows')
    await fs.mkdir(join(assets, 'Chinese'), { recursive: true })
    expect(await detectAudioLanguages(GAME, gameDir)).toEqual(['zh-cn'])
  })

  it('reads a UTF-16 audio_lang record written by the official launcher', async () => {
    const persistent = join(gameDir, 'PetitPlanet_Data', 'Persistent')
    await fs.mkdir(persistent, { recursive: true })
    await fs.writeFile(join(gameDir, ...AUDIO_SCAN.split('/')), Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from('English(US)\r\n', 'utf16le')
    ]))
    expect(await detectAudioLanguages(GAME, gameDir)).toEqual(['en-us'])
  })

  it('writes audio_lang and the CN game_biz when finishing an update', async () => {
    await prepareGameDirectory(gameDir, gameConfig(), ['zh-cn', 'ja-jp'], 'CATEGORY_SCENARIO_FULL', signal)
    expect(await fs.readFile(join(gameDir, ...AUDIO_SCAN.split('/')), 'utf8'))
      .toBe('Chinese\r\nJapanese\r\n')

    const ini = await validateHoYoInstall(gameDir, GAME)
    ini.set('game_version', '1.2.0')
    ini.set('custom', 'keep')
    await writeIni(gameDir, GAME, ini)
    const text = await fs.readFile(join(gameDir, 'config.ini'), 'utf8')
    expect(text).toContain('game_biz=' + BIZ)
    expect(text).toContain('game_version=1.2.0')
    expect(text).toContain('custom=keep')
    expect((await validateHoYoInstall(gameDir, GAME)).get('game_version')).toBe('1.2.0')
  })
})

describe('Petit Planet update information', () => {
  async function installChineseAudio() {
    await fs.mkdir(join(gameDir, ...AUDIO_RES.split('/'), 'Chinese'), { recursive: true })
  }

  it('reports 1.0.0 as current when the official branch has no update', async () => {
    const calls = stubHoYo({ mainTag: '1.0.0', preTag: null })
    const info = await getHoYoUpdateInfo(GAME, gameDir, { detail: true })

    expect(info).toMatchObject({
      game: GAME,
      currentVersion: '1.0.0',
      latestVersion: '1.0.0',
      preDownloadVersion: null,
      preDownloadSizeBytes: 0,
      hasUpdate: false,
      supported: true,
      localReuseChecked: true,
      message: '已是最新版本'
    })
    expect(info.preDownloadFinished).toBeUndefined()
    expect(calls.map(url => url.pathname.split('/').pop()))
      .toEqual(['getGameConfigs', 'getGameBranches'])
    expect(calls.some(url => url.pathname.endsWith('getGamePackages'))).toBe(false)
  })

  it('advertises only the installed audio categories for a newer main branch', async () => {
    await installChineseAudio()
    stubHoYo({ mainTag: '1.2.0', preTag: null })
    const info = await getHoYoUpdateInfo(GAME, gameDir)

    expect(info).toMatchObject({
      currentVersion: '1.0.0',
      latestVersion: '1.2.0',
      hasUpdate: true,
      preDownloadVersion: null,
      preDownloadSizeBytes: 0,
      mainSizeBytes: 8500
    })
    expect(info.message).toBeUndefined()
  })

  it('offers a pre-download only when the official branch publishes one', async () => {
    await installChineseAudio()
    stubHoYo({ mainTag: '1.2.0', preTag: '1.3.0' })
    const info = await getHoYoUpdateInfo(GAME, gameDir)

    expect(info).toMatchObject({
      latestVersion: '1.2.0',
      preDownloadVersion: '1.3.0',
      hasUpdate: true,
      mainSizeBytes: 8500,
      preDownloadSizeBytes: 9100
    })
  })

  it('does not promote a pre_download branch that is not newer than the install', async () => {
    await installChineseAudio()
    const calls = stubHoYo({ mainTag: '1.2.0', preTag: '1.0.0' })
    const info = await getHoYoUpdateInfo(GAME, gameDir)

    expect(info.preDownloadVersion).toBeNull()
    expect(info.preDownloadSizeBytes).toBe(0)
    expect(info.mainSizeBytes).toBe(8500)
    expect(calls.some(url => url.searchParams.get('branch') === 'predownload')).toBe(false)
  })

  it('stops before the network when the directory identifies another business', async () => {
    await fs.writeFile(join(gameDir, 'config.ini'),
      '[General]\ngame_version=1.0.0\ngame_biz=hyg_global\nchannel=1\nsub_channel=1\n')
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const info = await getHoYoUpdateInfo(GAME, gameDir)

    expect(info.supported).toBe(false)
    expect(info.message).toMatch(/服务区/)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('refuses to start a pre-download that the official API did not publish', async () => {
    stubHoYo({ mainTag: '1.2.0', preTag: null })
    await expect(prepareHoYoJob(GAME, gameDir, 'preDownload', {
      worker: join(root, 'sophon-worker.js'),
      hpatchz: join(root, 'hpatchz.exe'),
      patchReader: join(root, 'KevinPatch.exe'),
      userData: join(root, 'user-data'),
      launcherVersion: '3.0.0'
    }, signal)).rejects.toThrow(/官方尚未发布预下载版本/)
  })
})
