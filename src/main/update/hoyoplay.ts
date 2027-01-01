import { promises as fs } from 'fs'
import { join } from 'path'
import type { UpdateFootprint, UpdateInfo } from '@shared/types'
import { estimateChunkTransfer, getSophonBuild } from './sophon'
import { getSophonPlan, selectCategories } from './sophonPlan'
import { gamePath, getScenario, selectionFiles } from './hoyoFiles'
import { estimatePatchTransfer } from './sophonPatch'
import { estimatePackageTransfer } from './hoyoPackagePlan'
import { gameWorkKey } from './hoyoTemp'
import { getHoYoMetadata, HOYO_CN_LAUNCHER_ID as LAUNCHER_ID, hoyoFetch } from './hoyoNetwork'
import { validateHoYoInstall } from './hoyoInstall'
import { realDirectoryPath } from '../services/directoryPath'
import { UpdateDetailCache } from './updateDetailCache'
export { GAME_BIZ } from './hoyoInstall'

const API_BASE = 'https://hyp-api.mihoyo.com/hyp/hyp-connect/api'

/**
 * PC games distributed through the CN HoYoPlay API.
 *
 * `petitplanet` (星布谷地 / Petit Planet) was verified on 2026-12-02 against
 * the public CN source
 * https://hyp-api.mihoyo.com/hyp/hyp-connect/api/getGames?launcher_id=jGHBHlcOq1 :
 * - getGames: id `ERYDdvf0w8`, biz `hyg_cn`
 * - getGameConfigs: `PetitPlanet.exe`, `DOWNLOAD_MODE_CHUNK`,
 *   `enable_audio_pkg_mgmt=true`, audio scan `PetitPlanet_Data/Persistent/audio_lang`,
 *   audio resources `PetitPlanet_Data/Persistent/AudioAssets/Windows`, audio record
 *   `PetitPlanet_Data/Persistent/AudioLangRecord.txt`
 * - getGameBranches: main tag `1.0.0`, `pre_download: null`
 *
 * Only the CN id is mapped. The global client is intentionally absent so a CN
 * install can never select or write the global build/patches.
 */
export type HoYoGame = 'genshin' | 'starrail' | 'zzz' | 'petitplanet'

export const GAME_IDS: Record<HoYoGame, string> = {
  genshin: '1Z8W5NHUQb',
  starrail: '64kMb5iAWu',
  zzz: 'x6znKlJ0xK',
  petitplanet: 'ERYDdvf0w8'
}

/** HoYoPlay CommonGetAsync checks HTTP, retcode, the list node, then the game. */
async function gameList<T>(
  endpoint: string, node: string, signal?: AbortSignal, channel = false
): Promise<T[]> {
  const url = new URL(API_BASE + '/' + endpoint)
  url.searchParams.set('launcher_id', LAUNCHER_ID)
  url.searchParams.set('language', Intl.DateTimeFormat().resolvedOptions().locale.toLowerCase())
  if (channel) {
    url.searchParams.set('channel', '1')
    url.searchParams.set('sub_channel', '1')
  }
  return getHoYoMetadata(`${endpoint}_${LAUNCHER_ID}`, async token => {
    const res = await hoyoFetch(url, { signal: token })
    const json = await res.json() as { retcode?: number; message?: string; data?: Record<string, unknown> } | null
    if (!json || json.retcode !== 0) throw new Error(json?.message || endpoint + ' 返回无效结果')
    const list = json.data?.[node]
    if (!Array.isArray(list)) throw new Error(endpoint + ' 缺少 ' + node)
    return list
  }, signal, { permanentFailSafe: endpoint === 'getGames' })
}

async function gameRecord<T>(endpoint: string, node: string, game: HoYoGame, signal?: AbortSignal, channel = false): Promise<T | null> {
  const list = await gameList<T & { game: { id: string; biz: string } }>(endpoint, node, signal, channel)
  return list.find(row => row?.game?.id === GAME_IDS[game]) ?? null
}

export async function requireGameInfo(game: HoYoGame, signal: AbortSignal): Promise<void> {
  const infos = await gameList<{ id: string; biz: string; game_server_configs?: { game_id: string }[] }>('getGames', 'games', signal)
  const known = infos.some(row => row.game_server_configs?.length ? row.game_server_configs.some(server => server.game_id === GAME_IDS[game]) : row.id === GAME_IDS[game])
  if (!known) throw new Error('官方启动器未提供该游戏的配置')

}

export interface PackageFile {
  url: string
  md5?: string
  size: number
  outputSize?: number
  name: string
  /** Voice-language field for audio packages (`zh-cn`, …); absent for game pkgs. */
  language?: string
}

export interface VersionPackage {
  resListUrl: string
  version: string
  files: PackageFile[]
  sizeBytes: number
}

interface RawPkg {
  url?: string
  md5?: string
  size?: string
  decompressed_size?: string
}
interface RawMajor {
  res_list_url?: string
  version?: string
  game_pkgs?: RawPkg[]
  audio_pkgs?: (RawPkg & { language?: string })[]
}
interface RawPackage {
  version?: string
  major?: RawMajor
  patches?: RawMajor[]
}
interface RawGamePackage {
  main?: RawPackage
  pre_download?: RawPackage
}

export function downloadMode(config: HoYoGameConfig | null): 'chunk' | 'package' {
  switch (config?.defaultDownloadMode) {
    case 'DOWNLOAD_MODE_CHUNK': return 'chunk'
    case 'DOWNLOAD_MODE_FILE': return 'package'
    default: throw new Error('游戏配置缺失或下载模式不受支持')
  }
}

export function selectPackageFiles(pkg: VersionPackage, audio: string[]): PackageFile[] {
  const files = pkg.files.filter(file => !file.language)
  for (const language of audio) {
    const voice = pkg.files.find(file => file.language === language)
    if (voice) files.push(voice)
  }
  return files
}

function basename(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.split('/').pop() || 'package.zip')
  } catch {
    return 'package.zip'
  }
}

function toFile(pkg: RawPkg & { language?: string }): PackageFile {
  const url = pkg.url ?? ''
  return {
    url,
    md5: pkg.md5,
    size: Number(pkg.size ?? 0),
    ...(Number.isSafeInteger(Number(pkg.decompressed_size)) && Number(pkg.decompressed_size) > 0
      ? { outputSize: Number(pkg.decompressed_size) } : {}),
    name: basename(url),
    language: pkg.language
  }
}

function toVersionPackage(pkg: RawPackage | undefined, localVersion?: string): VersionPackage | null {
  if (!pkg?.major?.version) return null
  const resource = pkg.patches?.find(patch => patch.version === localVersion) ?? pkg.major
  const files = [...(resource.game_pkgs ?? []), ...(resource.audio_pkgs ?? [])].map(toFile)
  return { version: pkg.major.version, resListUrl: pkg.major.res_list_url ?? '', files, sizeBytes: files.reduce((sum, file) => sum + file.size, 0) }
}

export async function getHoYoPackages(
  game: HoYoGame, localVersion?: string, signal?: AbortSignal
): Promise<{ main: VersionPackage | null; preDownload: VersionPackage | null }> {
  const row = await gameRecord<RawGamePackage>('getGamePackages', 'game_packages', game, signal)
  return { main: toVersionPackage(row?.main, localVersion), preDownload: toVersionPackage(row?.pre_download, localVersion) }
}

export interface HoYoUpdateCheckOptions {
  /**
   * Scan local files and verified caches to estimate the remaining transfer.
   * Only the update page and explicit checks request this; the background
   * version check must stay cheap.
   */
  detail?: boolean
  /**
   * Manual refresh: ignore a completed detailed result from the short-lived
   * cache. An already running scan is still joined so refreshes cannot start a
   * second full hash in parallel.
   */
  fresh?: boolean
  signal?: AbortSignal
}

interface TransferTarget {
  footprint?: UpdateFootprint
  /** Advertised package/patch bytes before local reuse. */
  advertised: number
  /** Exact local-reuse estimate; only present for a detailed check. */
  remaining?: number
  /** The final CHUNK verification may still need bytes not knowable here. */
  conservative?: boolean
}

interface DetailOutcome {
  mainFootprint?: UpdateFootprint
  preDownloadFootprint?: UpdateFootprint
  mainRemainingBytes?: number
  preDownloadRemainingBytes?: number
  mainRemainingUnknown?: boolean
  preDownloadFinished?: boolean
  message?: string
}

const details = new UpdateDetailCache<DetailOutcome>()

/** Invalidate both the configured alias and the resolved directory. */
export function invalidateHoYoUpdateInfo(gameDir?: string): void {
  const path = gameDir?.toLowerCase()
  details.invalidate((directory, key) => !path || directory === path || key.startsWith(path + '\0'))
}

function checkedBytes(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes < 0) throw new Error('无法统计本地可复用内容')
  return Math.ceil(bytes)
}

function advertisedPlanBytes(plan: Awaited<ReturnType<typeof getSophonPlan>>, localVersion: string): number {
  return plan.kind === 'patch'
    ? plan.patch.categories.reduce((sum, category) => sum + (category.versions[localVersion]?.compressedSize ?? 0), 0)
    : plan.build.categories.reduce((sum, category) => sum + category.compressedSize, 0)
}

/** A publisher can replace a package without changing the display version or byte count. */
function estimateSource(pkg: BranchPackage | VersionPackage | null) {
  if (!pkg) return null
  if ('packageId' in pkg) return [pkg.packageId, pkg.branch, pkg.diffTags, pkg.categories]
  return pkg.files.map(file => [file.name, file.size, file.md5, file.language])
}

function detailKey(
  game: HoYoGame, gameDir: string, scanDir: string, info: UpdateInfo, mode: string, marker: string | null,
  filters: { ignoreFields: string[]; blacklist: string[] }, scenario: string, audio: string[],
  main: BranchPackage | VersionPackage | null, pre: BranchPackage | VersionPackage | null
): string {
  return scanDir.toLowerCase() + '\0' + gameDir.toLowerCase() + '\0' + JSON.stringify([
    game, mode, info.currentVersion, info.latestVersion, info.preDownloadVersion,
    info.mainSizeBytes, info.preDownloadSizeBytes, marker,
    filters.ignoreFields, filters.blacklist, scenario, audio, estimateSource(main), estimateSource(pre)
  ])
}

/**
 * Cheap checks only read branch/build metadata. A detailed check uses the same
 * `getSophonPlan` decision as the real job (including its missing-patch error)
 * and asks the Sophon module how much of that plan is already local.
 */
async function chunkTarget(
  game: HoYoGame, gameDir: string, main: BranchPackage, target: BranchPackage, localVersion: string,
  audio: string[], filters: { ignoreFields: string[]; blacklist: string[] }, scenario: string,
  signal: AbortSignal, detail: boolean, predownload: boolean
): Promise<TransferTarget> {
  if (!detail && !target.diffTags.includes(localVersion)) {
    const build = selectCategories(await getSophonBuild(target, undefined, signal), target,
      audio, filters.ignoreFields, scenario)
    return { advertised: build.categories.reduce((sum, category) => sum + category.compressedSize, 0) }
  }
  const plan = await getSophonPlan(main, target, localVersion, signal, audio, filters.ignoreFields, undefined, scenario)
  const advertised = advertisedPlanBytes(plan, localVersion)
  if (!detail) return { advertised }
  const work = gameWorkKey(game, localVersion, target.tag, predownload ? 'preDownload' : 'update')
  let outputs = 0
  const onOutput = (bytes: number) => { outputs += bytes }
  if (plan.kind === 'patch') {
    const repairs: string[] = []
    const remaining = await estimatePatchTransfer(plan.patch, localVersion, gameDir, filters.blacklist,
      predownload, signal, {
        work,
        onOutput,
        onNeedsVerification: targets => repairs.push(...targets)
      })
    return { advertised, remaining: checkedBytes(remaining), conservative: repairs.length > 0,
      footprint: { format: 'LDIFF', outputs, transfer: remaining } }
  }
  const remaining = await estimateChunkTransfer(plan.build, plan.localBuild, gameDir, filters.blacklist,
    predownload, signal, onOutput)
  return { advertised, remaining: checkedBytes(remaining), footprint: { format: 'CHUNK', outputs, transfer: remaining } }
}

async function packageTarget(
  game: HoYoGame, gameDir: string, localVersion: string, pkg: VersionPackage, audio: string[],
  detail: boolean, predownload: boolean, signal: AbortSignal
): Promise<TransferTarget> {
  const files = selectPackageFiles(pkg, audio)
  const advertised = files.reduce((sum, file) => sum + file.size, 0)
  if (!detail) return { advertised }
  const work = gameWorkKey(game, localVersion, pkg.version, predownload ? 'preDownload' : 'update')
  const remaining = checkedBytes(await estimatePackageTransfer(gameDir, files, work, signal))
  const outputs = files.every(file => file.outputSize !== undefined)
    ? files.reduce((sum, file) => sum + file.outputSize!, 0) : undefined
  const footprint: UpdateFootprint = { format: 'FILE', transfer: remaining, outputs }
  // The final verification re-downloads missing game files from the resource
  // list. A zero archive estimate therefore cannot promise a zero-byte task.
  return !predownload && remaining === 0
    ? { advertised, conservative: true, footprint }
    : { advertised, remaining, footprint }
}

export async function getHoYoUpdateInfo(
  game: HoYoGame,
  gameDir: string,
  options: HoYoUpdateCheckOptions = {}
): Promise<UpdateInfo> {
  const detail = options.detail === true
  const fresh = options.fresh === true
  const signal = options.signal ?? new AbortController().signal
  const info: UpdateInfo = {
    game,
    currentVersion: null,
    latestVersion: null,
    preDownloadVersion: null,
    hasUpdate: false,
    supported: true,
    mainSizeBytes: 0,
    preDownloadSizeBytes: 0
  }
  try {
    try {
      info.currentVersion = (await validateHoYoInstall(gameDir, game)).get('game_version') ?? null
    } catch (error) {
      info.supported = false
      throw error
    }
    const localVersion = info.currentVersion
    if (!localVersion) throw new Error('无法读取已安装游戏版本')
    let latest: string | null = null
    let pd: string | null = null
    let mainBranch: BranchPackage | null = null
    let preBranch: BranchPackage | null = null
    let mainPackage: VersionPackage | null = null
    let prePackage: VersionPackage | null = null
    const config = await getGameConfig(game, signal)
    const mode = downloadMode(config)
    const audio = await detectAudioLanguages(game, gameDir, config)
    if (mode === 'chunk') {
      const branches = await getGameBranches(game, signal)
      mainBranch = branches.main
      preBranch = branches.preDownload
      latest = mainBranch?.tag ?? null
      pd = preBranch?.tag ?? null
    } else {
      const packages = await getHoYoPackages(game, localVersion, signal)
      mainPackage = packages.main
      prePackage = packages.preDownload
      latest = mainPackage?.version ?? null
      pd = prePackage?.version ?? null
    }
    if (!latest) throw new Error('未找到游戏资源')
    info.latestVersion = latest
    info.hasUpdate = compareVersion(localVersion, latest) < 0
    // Starward only offers a pre-download when it is *newer* than the installed
    // version (`predownload > local`); completion is recorded by a
    // `predownload=local,version` marker in the game's config.ini.
    const pdNewer = !!pd && compareVersion(localVersion, pd) < 0
    info.preDownloadVersion = pdNewer ? pd : null

    // Selection files and scenario are cheap local reads, never a full hash.
    let filters: { ignoreFields: string[]; blacklist: string[] } = { ignoreFields: [], blacklist: [] }
    let scenario = 'CATEGORY_SCENARIO_FULL'
    if (mode === 'chunk' && mainBranch && config && (info.hasUpdate || (pdNewer && preBranch))) {
      filters = await selectionFiles(game, gameDir, config)
      scenario = await getScenario(gameDir, config)
    }
    if (mode === 'chunk' && mainBranch && config) {
      if (info.hasUpdate) {
        info.mainSizeBytes = (await chunkTarget(game, gameDir, mainBranch, mainBranch, localVersion, audio,
          filters, scenario, signal, false, false)).advertised
      }
      if (pdNewer && preBranch) {
        info.preDownloadSizeBytes = (await chunkTarget(game, gameDir, mainBranch, preBranch, localVersion, audio,
          filters, scenario, signal, false, true)).advertised
      }
    } else if (mode === 'package') {
      // Raw archive sizes are cheap metadata and stay available to every check.
      if (mainPackage) {
        info.mainSizeBytes = (await packageTarget(game, gameDir, localVersion, mainPackage, audio,
          false, false, signal)).advertised
      }
      if (prePackage) {
        info.preDownloadSizeBytes = (await packageTarget(game, gameDir, localVersion, prePackage, audio,
          false, true, signal)).advertised
      }
    }

    let marker: string | null = null
    if (pdNewer && pd) {
      marker = await readPredownloadMarker(gameDir)
      info.preDownloadFinished = marker === `${localVersion},${pd},${audioEnumNames(audio)}`
    }

    if (detail) {
      // The marker/version key means a task that just wrote its completion state
      // cannot reuse a scan started before it. Manual refresh bypasses a
      // completed result but still joins the same in-flight scan. Resolve the
      // configured path like UpdateManager; keeping both spellings in the key
      // lets invalidation by the configured path cancel or clear this scan.
      const scanDir = await realDirectoryPath(gameDir)
      const key = detailKey(game, gameDir, scanDir, info, mode, marker, filters, scenario, audio,
        mainBranch ?? mainPackage, preBranch ?? prePackage)
      const outcome = await details.run(key, gameDir.toLowerCase(), fresh, signal, async scanSignal => {
        const out: DetailOutcome = {}
        if (mode === 'chunk' && mainBranch && config) {
          if (info.hasUpdate) {
            const target = await chunkTarget(game, scanDir, mainBranch, mainBranch, localVersion, audio,
              filters, scenario, scanSignal, true, false)
            out.mainFootprint = target.footprint
            if (target.remaining !== undefined && !(target.conservative && target.remaining === 0)) {
              out.mainRemainingBytes = target.remaining
            }
            if (target.conservative) {
              if (out.mainRemainingBytes === undefined) out.mainRemainingUnknown = true
              out.message = '部分文件缺少可 patch 的基础版本，剩余量按保守上限估算，更新后会再次校验并补下缺失文件'
            }
          }
          if (pdNewer && preBranch) {
            const target = await chunkTarget(game, scanDir, mainBranch, preBranch, localVersion, audio,
              filters, scenario, scanSignal, true, true)
            out.preDownloadFootprint = target.footprint
            if (target.remaining !== undefined) out.preDownloadRemainingBytes = target.remaining
          }
        } else if (mode === 'package') {
          if (mainPackage && info.hasUpdate) {
            const target = await packageTarget(game, scanDir, localVersion, mainPackage, audio,
              true, false, scanSignal)
            out.mainFootprint = target.footprint
            if (target.remaining !== undefined) {
              out.mainRemainingBytes = target.remaining
            } else {
              out.mainRemainingUnknown = true
              out.message = '本地压缩包可直接复用；正式更新还会按校验清单补下缺失文件，实际下载量无法精确预估'
            }
          }
          if (prePackage && pdNewer) {
            const target = await packageTarget(game, scanDir, localVersion, prePackage, audio,
              true, true, scanSignal)
            out.preDownloadFootprint = target.footprint
            if (target.remaining !== undefined) out.preDownloadRemainingBytes = target.remaining
          }
        }
        // The marker records a past completion; it is not proof that the reusable
        // caches still exist. Only a successful detailed scan may ask for repair.
        if (info.preDownloadFinished && (out.preDownloadRemainingBytes ?? 0) > 0) {
          out.preDownloadFinished = false
          out.message = '预下载完成标记与本地缓存不一致，请重新预下载以修复缺失内容'
        }
        return out
      })
      if (outcome) {
        info.localReuseChecked = true
        if (outcome.mainFootprint) info.mainFootprint = outcome.mainFootprint
        if (outcome.preDownloadFootprint) info.preDownloadFootprint = outcome.preDownloadFootprint
        if (outcome.mainRemainingBytes !== undefined) info.mainRemainingBytes = outcome.mainRemainingBytes
        if (outcome.preDownloadRemainingBytes !== undefined) {
          info.preDownloadRemainingBytes = outcome.preDownloadRemainingBytes
        }
        if (outcome.mainRemainingUnknown) info.mainRemainingUnknown = true
        if (outcome.preDownloadFinished !== undefined) info.preDownloadFinished = outcome.preDownloadFinished
        if (outcome.message) info.message = outcome.message
      }
    }

    if (!info.message && !info.hasUpdate) {
      info.message = info.preDownloadVersion
        ? `可预下载 ${info.preDownloadVersion}`
        : '已是最新版本'
    }
  } catch (error) {
    info.message = (error as Error).message
  }
  return info
}

/** Read the installed game version from `<gameDir>/config.ini` (last match, like Starward). */
export async function readGameVersion(gameDir: string): Promise<string> {
  try {
    const ini = await fs.readFile(join(gameDir, 'config.ini'), 'utf-8')
    const matches = [...ini.matchAll(/(?:^|\n)\s*game_version\s*=\s*([0-9][0-9.]*)/gi)]
    const value = matches.length ? (matches[matches.length - 1][1] ?? '').trim() : ''
    // `.NET Version.TryParse` accepts 1–4 numeric parts; reject anything else.
    return /^\d+(\.\d+){0,3}$/.test(value) ? value : ''
  } catch {
    return ''
  }
}

/** The `predownload=` marker Starward writes into `config.ini` (or null). */
export async function readPredownloadMarker(gameDir: string): Promise<string | null> {
  try {
    const ini = await fs.readFile(join(gameDir, 'config.ini'), 'utf-8')
    const matches = [...ini.matchAll(/(?:^|\n)\s*predownload\s*=\s*([^\r\n]*)/gi)]
    const value = matches.length ? matches[matches.length - 1][1].trim() : ''
    return value || null
  } catch {
    return null
  }
}

const AUDIO_FIELDS = ['zh-cn', 'en-us', 'ja-jp', 'ko-kr'] as const

const audioMarkers: Record<string, string> = {
  'zh-cn': 'Audio_Chinese_pkg_version',
  'en-us': 'Audio_English(US)_pkg_version',
  'ja-jp': 'Audio_Japanese_pkg_version',
  'ko-kr': 'Audio_Korean_pkg_version'
}
const audioFolders: Record<string, string[]> = {
  'zh-cn': ['Chinese'],
  'en-us': ['English(US)', 'English'],
  'ja-jp': ['Japanese'],
  'ko-kr': ['Korean']
}

/** Official audio layout defaults, used when no launcher config is available. */
const audioLayouts: Record<HoYoGame, { dirs: string[]; scanFiles: string[] }> = {
  genshin: {
    dirs: ['YuanShen_Data/StreamingAssets/AudioAssets'],
    scanFiles: []
  },
  starrail: {
    dirs: ['StarRail_Data/Persistent/AudioAssets', 'StarRail_Data/StreamingAssets/AudioAssets'],
    scanFiles: []
  },
  zzz: {
    dirs: ['ZenlessZoneZero_Data/StreamingAssets/AudioAssets'],
    scanFiles: []
  },
  petitplanet: {
    // getGameConfigs: audio_pkg_res_dir / audio_pkg_scan_dir / audio_pkg_config_dir.
    dirs: ['PetitPlanet_Data/Persistent/AudioAssets/Windows'],
    scanFiles: [
      'PetitPlanet_Data/Persistent/audio_lang',
      'PetitPlanet_Data/Persistent/AudioLangRecord.txt'
    ]
  }
}

function mentionsLanguage(text: string, field: (typeof AUDIO_FIELDS)[number]): boolean {
  const lower = text.toLowerCase()
  switch (field) {
    case 'zh-cn': return lower.includes('chinese') || lower.includes('zh-cn')
    case 'en-us': return lower.includes('english') || lower.includes('en-us')
    case 'ja-jp': return lower.includes('japanese') || lower.includes('ja-jp')
    case 'ko-kr': return lower.includes('korean') || lower.includes('ko-kr')
  }
}

/** The official launcher may write these small records as UTF-8 or UTF-16. */
function decodeRecord(data: Buffer): string {
  if (data.length >= 2 && data[0] === 0xff && data[1] === 0xfe) return data.toString('utf16le', 2)
  if (data.length >= 2 && data[0] === 0xfe && data[1] === 0xff) {
    const swapped = Buffer.from(data.subarray(2))
    swapped.swap16()
    return swapped.toString('utf16le')
  }
  if (data.length >= 3 && data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf) {
    return data.toString('utf8', 3)
  }
  return data.toString('utf8')
}

/**
 * Voice languages already installed — KevinLauncher has no voice-language setting.
 * Sources are combined:
 * - the legacy `Audio_<lang>_pkg_version` marker files in the game root,
 * - the selected-language record (`audio_pkg_scan_dir`; Petit Planet also has
 *   `audio_pkg_config_dir` / AudioLangRecord.txt), and
 * - the voice-asset folders (`.../AudioAssets/Windows/Chinese`, `English(US)`, …),
 *   which newer installs use instead of (or in addition to) the markers.
 * Checking only the markers under-reports the languages (Genshin 7.x ships three
 * voice packs with a single Chinese marker), which made the advertised
 * pre-download size too small. Petit Planet stores each installed voice pack as
 * `<audio_pkg_res_dir>/<language>`; its audio package is not part of the game
 * package, so the installed folders must participate in the check.
 */
export async function detectAudioLanguages(
  game: HoYoGame,
  gameDir: string,
  config?: HoYoGameConfig | null
): Promise<string[]> {
  const layout = audioLayouts[game]
  const dirs = new Set(layout.dirs)
  const scanFiles = new Set(layout.scanFiles)
  if (config?.audioResDir) dirs.add(config.audioResDir)
  if (game === 'petitplanet') {
    if (config?.audioScanDir) scanFiles.add(config.audioScanDir)
    if (config?.audioConfigDir) scanFiles.add(config.audioConfigDir)
  }

  // Invalid remote paths are rejected by gamePath and ignored as a best-effort
  // probe; the update itself will still validate every real target later.
  const records: string[] = []
  for (const relative of scanFiles) {
    try {
      records.push(decodeRecord(await fs.readFile(gamePath(gameDir, relative))))
    } catch {
      /* missing or unreadable language record */
    }
  }

  const installed: string[] = []
  for (const field of AUDIO_FIELDS) {
    let found = false
    try {
      await fs.access(join(gameDir, audioMarkers[field]))
      found = true
    } catch {
      /* no marker file */
    }
    if (!found) {
      found = records.some(record =>
        record.split(/\r?\n/).some(line => mentionsLanguage(line, field)))
    }
    if (!found) {
      for (const relative of dirs) {
        let root: string
        try {
          root = gamePath(gameDir, relative)
        } catch {
          continue
        }
        for (const folder of audioFolders[field]) {
          try {
            if ((await fs.stat(join(root, folder))).isDirectory()) {
              found = true
              break
            }
          } catch {
            /* no such voice folder */
          }
        }
        if (found) break
      }
    }
    if (found) installed.push(field)
  }
  return installed
}

/** Format voice languages like Starward's `AudioLanguage.ToString()` ("Chinese, Japanese"). */
export function audioEnumNames(fields: string[]): string {
  const names: Record<string, string> = {
    'zh-cn': 'Chinese',
    'en-us': 'English',
    'ja-jp': 'Japanese',
    'ko-kr': 'Korean'
  }
  return fields.length === 0 ? 'None' : fields
    .map((field) => names[field])
    .filter((name): name is string => !!name)
    .join(', ')
}

interface GameBranchPackage {
  package_id?: string
  branch?: string
  password?: string
  tag?: string
  diff_tags?: string[]
  categories?: BranchCategory[]
}
interface GameBranchEntry {
  main?: GameBranchPackage
  pre_download?: GameBranchPackage
}

interface BranchCategory { category_id: string; matching_field: string; type: string; scenarios: string[] }

export interface BranchPackage {
  categories: BranchCategory[]
  packageId: string
  branch: string
  password: string
  tag: string
  /** Install versions a patch (diff) build can update from. */
  diffTags: string[]
}

function toBranchPackage(pkg: GameBranchPackage | undefined): BranchPackage | null {
  if (!pkg?.package_id || !pkg.branch || !pkg.password) return null
  return {
    packageId: pkg.package_id,
    categories: pkg.categories ?? [],
    branch: pkg.branch,
    password: pkg.password,
    tag: pkg.tag ?? '',
    diffTags: Array.isArray(pkg.diff_tags) ? pkg.diff_tags : []
  }
}

/**
 * The correct latest version comes from the chunk ("branch") API, not from
 * `getGamePackages` (whose `main.major` is the older full-package version).
 */
export async function getGameBranches(
  game: HoYoGame, signal?: AbortSignal
): Promise<{ main: BranchPackage | null; preDownload: BranchPackage | null }> {
  const entry = await gameRecord<GameBranchEntry>('getGameBranches', 'game_branches', game, signal)
  return { main: toBranchPackage(entry?.main), preDownload: toBranchPackage(entry?.pre_download) }
}

export interface HoYoGameConfig {
  defaultDownloadMode: string
  /** Official `audio_pkg_scan_dir`: selected voice languages for the updater. */
  audioScanDir: string
  /** Official `audio_pkg_res_dir`: installed voice packages live below this. */
  audioResDir: string
  audioCacheDir: string
  /** Official `audio_pkg_config_dir` (Petit Planet: AudioLangRecord.txt). */
  audioConfigDir: string
  resCategoryDir: string
  localResDir: string
  localResCacheDir: string
  gameResCutDir: string
  blacklistDir: string
  enableScenario: boolean
  scenarioFile: string
  enableBlacklist: boolean
  enableAudioPkgMgmt: boolean
}

function configText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** Launcher config: download mode, audio dirs, resource-category / blacklist. */
export async function getGameConfig(game: HoYoGame, signal?: AbortSignal): Promise<HoYoGameConfig | null> {
  const c = await gameRecord<{
    default_download_mode?: string
    audio_pkg_scan_dir?: string
    audio_pkg_res_dir?: string
    audio_pkg_cache_dir?: string
    audio_pkg_config_dir?: string
    res_category_dir?: string
    local_res_dir?: string
    local_res_cache_dir?: string
    game_res_cut_dir?: string
    blacklist_dir?: string
    enable_scenario_pkg?: boolean
    local_scenario_config_path?: string
    enable_resource_blacklist?: boolean
    enable_audio_pkg_mgmt?: boolean
  }>('getGameConfigs', 'launch_configs', game, signal)
  if (!c) return null
  return {
    defaultDownloadMode: configText(c.default_download_mode),
    audioScanDir: configText(c.audio_pkg_scan_dir),
    audioResDir: configText(c.audio_pkg_res_dir),
    audioCacheDir: configText(c.audio_pkg_cache_dir),
    audioConfigDir: configText(c.audio_pkg_config_dir),
    resCategoryDir: configText(c.res_category_dir),
    localResDir: configText(c.local_res_dir),
    localResCacheDir: configText(c.local_res_cache_dir),
    gameResCutDir: configText(c.game_res_cut_dir),
    blacklistDir: configText(c.blacklist_dir),
    enableScenario: c.enable_scenario_pkg === true,
    scenarioFile: configText(c.local_scenario_config_path),
    enableBlacklist: c.enable_resource_blacklist === true,
    enableAudioPkgMgmt: c.enable_audio_pkg_mgmt === true
  }
}

export interface ComponentPackage extends PackageFile { version: string }
export interface GamePlugin extends ComponentPackage { pluginId: string; command: string; validation: string }

export async function getGamePlugins(game: HoYoGame, signal?: AbortSignal): Promise<GamePlugin[]> {
  const entry = await gameRecord<{ plugins: {
    plugin_id: string; version: string; plugin_pkg: RawPkg & { command?: string; validation?: string }
  }[] }>('getGamePlugins', 'plugin_releases', game, signal)
  return (entry?.plugins ?? []).filter(item => !item.plugin_pkg.url?.toUpperCase().includes('DXSETUP')).map(item => ({
    ...toFile(item.plugin_pkg), version: item.version, pluginId: item.plugin_id,
    command: item.plugin_pkg.command ?? '', validation: item.plugin_pkg.validation ?? ''
  }))
}

export interface ChannelSDK extends ComponentPackage { pkgVersionFile: string }

export async function getGameChannelSDK(game: HoYoGame, signal?: AbortSignal): Promise<ChannelSDK | null> {
  const entry = await gameRecord<{ version: string; channel_sdk_pkg: RawPkg; pkg_version_file_name?: string }>(
    'getGameChannelSDKs', 'game_channel_sdks', game, signal, true
  )
  return entry ? { ...toFile(entry.channel_sdk_pkg), version: entry.version, pkgVersionFile: entry.pkg_version_file_name ?? '' } : null
}

export async function getWPFPackage(game: HoYoGame, signal?: AbortSignal): Promise<ComponentPackage | null> {
  const entry = await gameRecord<{ wpf_package: RawPkg & { version: string } }>(
    'getWPFPackages', 'wpf_packages', game, signal
  )
  return entry?.wpf_package ? { ...toFile(entry.wpf_package), version: entry.wpf_package.version } : null
}

export async function getGameDeprecatedFiles(game: HoYoGame, signal?: AbortSignal): Promise<string[]> {
  const entry = await gameRecord<{ deprecated_files?: { name: string }[] }>(
    'getGameDeprecatedFileConfigs', 'deprecated_file_configs', game, signal, true
  )
  return (entry?.deprecated_files ?? []).map(file => file.name)
}

/** Numeric dotted-version comparison. */
export function compareVersion(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0)
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0)
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d < 0 ? -1 : 1
  }
  return 0
}
