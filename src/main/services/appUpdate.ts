import { app, shell } from 'electron'
import { dirname, join } from 'path'
import { promises as fs } from 'fs'
import type { AppUpdateDelta, AppUpdateInfo, AppUpdateState, AppUpdateStatus } from '@shared/types'
import { compareVersions, isNewerVersion, pickNewestVersion } from '@shared/version'
import { downloadPayload, extractPayload, verifyPayloadDownload } from './updateDownload'
import { applyAppDelta } from './appUpdateDelta'
import { backupUserData, requireBackup } from './dataBackup'
import { estimateDataCopyBytes } from './dataDir'
import {
  deltaAssetName,
  installerAssetName,
  isBetaVersion,
  isExactUpdateCompatibility,
  isHotUpdateCompatible,
  isPositiveFileSize,
  isRuntimeVersion,
  isSha256,
  parseBetaVerification,
  parseUpdateManifest,
  parseUpdateCompatibility,
  payloadAssetName,
  SAFE_VERSION,
  STABLE_VERSION,
  type BetaVerification,
  type UpdateManifest
} from './appUpdateManifest'
import { currentAppVersion } from './appVersion'
import { AppStore } from './appStore'
import {
  prepareApplicationActivation, protectedApplicationVersions, rejectedApplicationVersion
} from './appActivation'
import { requireDiskSpace } from './diskSpace'
import { recordVersionedInstallation } from './install'
import { renameWithRetry, writeFileAtomic } from './atomicFile'
import { flushBeforeShutdown } from './shutdown'
import { markQuitting } from './behavior'
import { log } from './logger'
import { launcherEntryPath, trialBuild } from './buildIdentity'
import { wallpaperHostPresent, WALLPAPER_HOST_PROTOCOL } from './wallpaperHost'
import { validateWallpaperHost } from './wallpaperModels'

/** Owner/repository used for release checks (public GitHub API). */
export const GITHUB_REPO = 'KevinYuHere/KevinLauncher'

const RELEASES_API = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`
const RELEASES_LIST_API = `https://api.github.com/repos/${GITHUB_REPO}/releases`
/**
 * Stable URL that always redirects to the newest release's manifest.
 *
 * This is a plain asset download, so it does **not** count against the API rate
 * limit (60/hour per IP) — the same trick electron-updater uses with
 * `latest.yml`. The GitHub API is only a fallback for networks where
 * `github.com` is unreachable (the API is reachable there).
 */
const LATEST_MANIFEST_URL = `https://github.com/${GITHUB_REPO}/releases/latest/download/update-manifest.json`
const USER_AGENT = 'KevinLauncher'

/** Time between automatic checks (startup check is separate). */
const CHECK_INTERVAL = 24 * 60 * 60 * 1000
/** A successful check is reused for this long (disk cache). */
const CHECK_CACHE_TTL = 24 * 60 * 60 * 1000
/** A failed check is retried after this long (clicks must not hammer the API). */
const FAILURE_RETRY = 5 * 60 * 1000
/** After a 403 (rate limit) automatic checks stay quiet for this long. */
const RATE_LIMIT_BACKOFF = 30 * 60 * 1000
/** Small delay so the window is painted before the first request. */
const STARTUP_DELAY = 4_000
/** A critical update starts by itself as soon as it is detected. */
const CRITICAL_AUTOSTART_DELAY = 0
/** Critical updates retry automatically; after this many failures the UI waits. */
const CRITICAL_MAX_RETRIES = 3
const CRITICAL_RETRY_DELAY = 8_000
/**
 * Stable manifests consulted for an offered upgrade. Bounded so a long release
 * history cannot turn one check into an unbounded burst of requests.
 */
const HISTORY_SCAN_CONCURRENCY = 4
const HISTORY_SCAN_TIMEOUT = 30_000

/** Human readable reason for a failed check (403 = GitHub rate limit). */
function describeCheckError(error: unknown): string {
  const message = (error as Error).message ?? String(error)
  if (/403/.test(message)) return 'GitHub 接口请求过于频繁（限流），请稍后再试'
  return message
}

/** Which releases the launcher follows. The persisted setting is the source. */
type Channel = 'stable' | 'beta'

function isVersionForChannel(version: string, channel: Channel): boolean {
  return channel === 'stable' ? STABLE_VERSION.test(version) : STABLE_VERSION.test(version) || isBetaVersion(version)
}

function hasVerifiedInstaller(info: AppUpdateInfo): boolean {
  return isPositiveFileSize(info.installerSize) && isSha256(info.installerSha256) &&
    info.installerName === installerAssetName(info.version) && info.installerUrls.length > 0
}

function hasVerifiedPayload(info: AppUpdateInfo): boolean {
  return isRuntimeVersion(info.electronVersion) && isPositiveFileSize(info.payloadSize) &&
    isSha256(info.payloadSha256) && isPositiveFileSize(info.installSize) &&
    info.payloadUrls.length > 0 && info.compatibility !== undefined
}

/**
 * A cached delta is usable only when it names this target and one exact
 * baseline. An invalid cached descriptor is dropped (the full payload remains
 * the fallback) instead of rejecting an otherwise valid offer.
 */
function safeDelta(value: unknown, version: string): AppUpdateDelta | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const { fromVersion, name, size, sha256 } = value as Partial<AppUpdateDelta>
  if (typeof fromVersion !== 'string' || !SAFE_VERSION.test(fromVersion) || fromVersion === version ||
      name !== deltaAssetName(fromVersion, version) || !isPositiveFileSize(size) || !isSha256(sha256)) {
    return undefined
  }
  return value as AppUpdateDelta
}

function safeUrls(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0 ||
      value.some(url => typeof url !== 'string' || url.length === 0)) return undefined
  return value as string[]
}

/**
 * Cached / marker data is user-writable: never trust its version string.
 * Beta entries may be legacy installer-only metadata or the conventional
 * manifest + application ZIP; either verified form is accepted.
 *
 * A critical Beta is only ever the inherited stable-history result written by
 * this module. The Beta manifest's own `critical` flag is discarded when the
 * release is read (`infoFromManifest`), so it cannot become mandatory here.
 */
function safeInfo(info: AppUpdateInfo | null | undefined, channel: Channel): AppUpdateInfo | null {
  if (!info || typeof info.version !== 'string' ||
      !Array.isArray(info.payloadUrls) || !Array.isArray(info.installerUrls) ||
      !isVersionForChannel(info.version, channel)) return null
  const delta = safeDelta(info.delta, info.version)
  const deltaUrls = delta ? safeUrls(info.deltaUrls) : undefined
  let clean = info
  if (delta && deltaUrls) {
    clean = delta === info.delta && deltaUrls === info.deltaUrls
      ? info : { ...info, delta, deltaUrls }
  } else if (info.delta !== undefined || info.deltaUrls !== undefined) {
    clean = { ...info, delta: undefined, deltaUrls: undefined }
  }
  if (isBetaVersion(clean.version) && !hasVerifiedInstaller(clean) && !hasVerifiedPayload(clean)) {
    return null
  }
  return clean
}

interface GitHubRelease {
  tag_name?: string
  name?: string
  body?: string
  html_url?: string
  published_at?: string
  draft?: boolean
  prerelease?: boolean
  assets?: { id?: number; name?: string; browser_download_url?: string; size?: number }[]
}

/** Everything the UI needs while idle (no download running). */
const IDLE_STATE: AppUpdateState = {
  phase: 'idle',
  version: null,
  percent: 0,
  transferred: 0,
  total: 0,
  bytesPerSecond: 0,
  installPercent: 0,
  message: ''
}

/**
 * Candidate URLs for a release asset, best first.
 *
 * The API asset endpoint is used first on purpose: some networks (China in
 * particular) can reach `api.github.com` but time out on `github.com`, where
 * the classic `/releases/download/...` URLs live.
 */
function assetUrls(asset: { id?: number; browser_download_url?: string }): string[] {
  const urls: string[] = []
  if (asset.id) urls.push(`https://api.github.com/repos/${GITHUB_REPO}/releases/assets/${asset.id}`)
  if (asset.browser_download_url) urls.push(asset.browser_download_url)
  return urls
}

/**
 * Fetch and validate each candidate; an API asset endpoint might return
 * metadata instead of the file, so the direct release URL is tried next.
 */
async function fetchVerified<T>(
  urls: string[],
  parse: (raw: string) => T,
  failure: string,
  signal?: AbortSignal
): Promise<T> {
  let lastError: unknown
  for (const url of new Set(urls)) {
    try {
      const timeout = AbortSignal.timeout(20_000)
      const response = await fetch(url, {
        headers: { accept: 'application/octet-stream', 'user-agent': USER_AGENT },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return parse(await response.text())
    } catch (error) {
      lastError = error
      if (signal?.aborted) break
    }
  }
  throw lastError ?? new Error(failure)
}

function fetchManifest(
  urls: string[],
  version?: string,
  signal?: AbortSignal
): Promise<UpdateManifest> {
  return fetchVerified(urls, raw => parseUpdateManifest(raw, version), '无法获取更新清单', signal)
}

function fetchBetaVerification(urls: string[], version: string): Promise<BetaVerification> {
  return fetchVerified(urls, raw => parseBetaVerification(raw, version), '无法获取 Beta 验证清单')
}

function releaseAssetUrl(version: string, asset: string): string {
  return `https://github.com/${GITHUB_REPO}/releases/download/v${version}/${asset}`
}

/** Fixed asset names reconstructed from the release tag, API URL first. */
function releaseAssetUrls(release: GitHubRelease | undefined, version: string, name: string): string[] {
  const asset = release?.assets?.find(item => item.name === name)
  return [...new Set([...(asset ? assetUrls(asset) : []), releaseAssetUrl(version, name)])]
}

function releaseVersion(release: GitHubRelease): string {
  return String(release.tag_name ?? '').trim().replace(/^v/i, '')
}

function hasManifestAsset(release: GitHubRelease): boolean {
  return release.assets?.some(asset => asset.name === 'update-manifest.json') === true
}

/**
 * Manifest URLs for one already-listed release.
 *
 * The release list already names the asset, so the check uses the plain asset
 * download URL and the canonical tag URL only. Calling the per-asset API here
 * would add one rate-limited request for every skipped release.
 */
function historyManifestUrls(release: GitHubRelease, version: string): string[] {
  const listed = release.assets?.find(asset => asset.name === 'update-manifest.json')
    ?.browser_download_url?.trim()
  return [...new Set([
    ...(listed ? [listed] : []),
    releaseAssetUrl(version, 'update-manifest.json')
  ])]
}

interface CriticalRange {
  critical: boolean
  /** Every in-range stable manifest was read; false is therefore authoritative. */
  complete: boolean
}

/**
 * Is any released stable version in `(installed, target]` marked critical?
 *
 * Only stable manifests may declare the flag themselves (Beta builds force it
 * off). The target's own validated flag is passed through `known` so a direct
 * critical target is not fetched twice. Individual manifest failures make the
 * result incomplete but never hide a valid target or a critical found elsewhere.
 */
async function stableCriticalInRange(
  releases: GitHubRelease[],
  installed: string,
  target: string,
  known: ReadonlyMap<string, boolean> = new Map()
): Promise<CriticalRange> {
  for (const [version, critical] of known) {
    if (critical && isNewerVersion(version, installed) && !isNewerVersion(version, target)) {
      return { critical: true, complete: true }
    }
  }

  const candidates = new Map<string, GitHubRelease>()
  for (const release of releases) {
    if (release.draft === true || release.prerelease === true) continue
    const version = releaseVersion(release)
    if (!STABLE_VERSION.test(version) || !isNewerVersion(version, installed) ||
        isNewerVersion(version, target) || known.has(version)) continue
    const previous = candidates.get(version)
    if (!previous || (!hasManifestAsset(previous) && hasManifestAsset(release))) {
      candidates.set(version, release)
    }
  }
  if (candidates.size === 0) return { critical: false, complete: true }

  const queue = [...candidates.entries()]
  const controller = new AbortController()
  let foundCritical = false
  let complete = true
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, HISTORY_SCAN_TIMEOUT)
  timer.unref?.()
  let index = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const next = index++
      if (next >= queue.length || foundCritical || controller.signal.aborted) return
      const [version, release] = queue[next]
      try {
        const manifest = await fetchManifest(
          historyManifestUrls(release, version), version, controller.signal
        )
        if (manifest.critical) {
          foundCritical = true
          controller.abort()
          return
        }
      } catch (error) {
        if (foundCritical) return
        complete = false
        if (!timedOut) {
          log(`appUpdate: critical history for v${version} unavailable (${(error as Error).message})`)
        }
      }
    }
  }
  try {
    await Promise.all(
      Array.from({ length: Math.min(HISTORY_SCAN_CONCURRENCY, queue.length) }, worker)
    )
  } finally {
    clearTimeout(timer)
  }
  if (foundCritical) return { critical: true, complete: true }
  return { critical: false, complete: complete && !timedOut }
}

function infoFromManifest(
  manifest: UpdateManifest,
  release?: GitHubRelease,
  beta = false
): AppUpdateInfo {
  const { version, installerName, delta } = manifest
  const payloadName = payloadAssetName(version)
  return {
    version,
    name: release?.name?.trim() || `v${version}`,
    notes: release?.body?.trim() || manifest.notes || '',
    htmlUrl: release?.html_url ?? `https://github.com/${GITHUB_REPO}/releases/tag/v${version}`,
    payloadUrls: releaseAssetUrls(release, version, payloadName),
    payloadSize: manifest.payloadSize,
    payloadSha256: manifest.payloadSha256,
    ...(delta
      ? { delta, deltaUrls: releaseAssetUrls(release, version, delta.name) }
      : {}),
    installSize: manifest.appSize,
    electronVersion: manifest.electron,
    compatibility: manifest.compatibility,
    installerUrls: installerName ? releaseAssetUrls(release, version, installerName) : [],
    installerName,
    installerSize: manifest.installerSize,
    installerUnpackedSize: manifest.installerUnpackedSize,
    installerSha256: manifest.installerSha256,
    publishedAt: release?.published_at ?? '',
    // A Beta manifest's own flag is never a declaration channel; the caller
    // may still apply a critical flag inherited from validated stable history.
    critical: beta ? false : manifest.critical
  }
}

function infoFromBetaVerification(beta: BetaVerification, release?: GitHubRelease): AppUpdateInfo {
  const { version } = beta
  return {
    version,
    critical: false,
    name: release?.name?.trim() || `v${version}`,
    notes: release?.body?.trim() || '',
    htmlUrl: release?.html_url ?? `https://github.com/${GITHUB_REPO}/releases/tag/v${version}`,
    payloadUrls: [],
    payloadSize: 0,
    payloadSha256: null,
    installSize: 0,
    electronVersion: null,
    installerUrls: releaseAssetUrls(release, version, beta.installer),
    installerName: beta.installer,
    installerSize: beta.size,
    installerSha256: beta.sha256,
    publishedAt: release?.published_at ?? ''
  }
}

async function fetchReleaseViaLatestUrl(): Promise<LatestRelease | null> {
  const manifest = await fetchManifest([LATEST_MANIFEST_URL])
  if (!STABLE_VERSION.test(manifest.version)) return null
  const info = infoFromManifest(manifest)
  // The release list is unavailable on this path, so only a direct positive
  // flag is authoritative; the caller will retry an optional answer later.
  return { info, rangeComplete: info.critical === true, criticalInherited: false }
}

/** API asset URLs for the selected version; the latest tag can change mid-update. */
async function releaseFromTag(version: string): Promise<GitHubRelease> {
  const response = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/tags/v${version}`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': USER_AGENT },
    signal: AbortSignal.timeout(20_000)
  })
  if (!response.ok) throw new Error(`GitHub 返回 HTTP ${response.status}`)
  const release = (await response.json()) as GitHubRelease
  if (release.tag_name !== `v${version}`) throw new Error('更新发布标签不匹配')
  return release
}

async function apiAssetUrls(version: string, name: string): Promise<string[]> {
  const release = await releaseFromTag(version)
  const asset = release.assets?.find(item => item.name === name)
  return asset ? assetUrls(asset) : []
}

async function downloadWithFallback(options: {
  version: string
  name: string
  primary: string[]
  size: number
  dest: string
  onProgress?: (progress: { transferred: number; total: number; bytesPerSecond: number }) => void
  signal: AbortSignal
}): Promise<void> {
  const { version, name, primary, size, dest, onProgress, signal } = options
  const onlyDirect = primary.length === 1 && primary[0] === releaseAssetUrl(version, name)
  try {
    await downloadPayload(primary, dest, size, onProgress, signal, onlyDirect ? 2 : undefined)
  } catch (error) {
    if (signal.aborted || !onlyDirect) throw error
    log(`appUpdate: ${primary[0]} failed (${(error as Error).message}) — retrying via the API`)
    const fallback = await apiAssetUrls(version, name)
    if (!fallback.length) throw error
    await downloadPayload(fallback, dest, size, onProgress, signal)
  }
}

async function infoFromRelease(release: GitHubRelease): Promise<AppUpdateInfo | null> {
  const version = releaseVersion(release)
  if (!STABLE_VERSION.test(version) || release.draft || release.prerelease) return null
  const manifest = await fetchManifest(
    releaseAssetUrls(release, version, 'update-manifest.json'),
    version
  )
  return infoFromManifest(manifest, release)
}

/**
 * Verified public Beta.
 *
 * New Betas publish the same conventional `update-manifest.json` and
 * `KevinLauncher-<version>-app.zip` as stable releases (plus the installer and
 * `beta-verification.json` for runtimes that cannot hot-update, and so that
 * older clients can still consume the release). The conventional pair is
 * preferred; only releases that have no app ZIP fall back to the legacy
 * installer-only format. A Beta cannot declare itself critical; the in-range
 * stable history decides whether the offered Beta inherits that status.
 */
async function betaInfoFromRelease(release: GitHubRelease): Promise<AppUpdateInfo | null> {
  const version = releaseVersion(release)
  if (!isBetaVersion(version) || release.draft === true || release.prerelease !== true) return null
  const assets = release.assets ?? []
  const manifestAsset = assets.find(item => item.name === 'update-manifest.json')
  const payloadAsset = assets.find(item => item.name === payloadAssetName(version))
  if (manifestAsset && payloadAsset) {
    const manifest = await fetchManifest(
      releaseAssetUrls(release, version, 'update-manifest.json'),
      version
    )
    if (payloadAsset.size !== undefined &&
        (!isPositiveFileSize(payloadAsset.size) || payloadAsset.size !== manifest.payloadSize)) {
      throw new Error('Beta 应用包大小与 GitHub 资产不一致')
    }
    return infoFromManifest(manifest, release, true)
  }
  const verificationAsset = assets.find(item => item.name === 'beta-verification.json')
  const installerAsset = assets.find(item => item.name === installerAssetName(version))
  if (!verificationAsset || !installerAsset) return null
  const beta = await fetchBetaVerification(
    releaseAssetUrls(release, version, 'beta-verification.json'),
    version
  )
  if (installerAsset.size !== undefined &&
      (!isPositiveFileSize(installerAsset.size) || installerAsset.size !== beta.size)) {
    throw new Error('Beta 安装包大小与 GitHub 资产不一致')
  }
  return infoFromBetaVerification(beta, release)
}

class ReleaseManifestError extends Error {}

async function refreshManifest(version: string): Promise<AppUpdateInfo> {
  if (isBetaVersion(version)) {
    let release: GitHubRelease | undefined
    try {
      release = await releaseFromTag(version)
    } catch (error) {
      log(`appUpdate: Beta release lookup failed (${(error as Error).message}) — trying the verification asset`)
    }
    if (release) {
      const info = await betaInfoFromRelease(release)
      if (!info) throw new Error('Beta 更新发布缺少已校验的应用包或安装包')
      return info
    }
    // The tag lookup can fail while asset downloads still work. Prefer the
    // conventional manifest, then fall back to the legacy verification file.
    try {
      return infoFromManifest(
        await fetchManifest([releaseAssetUrl(version, 'update-manifest.json')], version),
        undefined,
        true
      )
    } catch (error) {
      log(`appUpdate: Beta manifest unavailable (${(error as Error).message}) — trying the legacy verification asset`)
    }
    const beta = await fetchBetaVerification(
      [releaseAssetUrl(version, 'beta-verification.json')],
      version
    )
    return infoFromBetaVerification(beta)
  }
  try {
    return infoFromManifest(await fetchManifest([releaseAssetUrl(version, 'update-manifest.json')], version))
  } catch {
    const info = await infoFromRelease(await releaseFromTag(version))
    if (!info) throw new Error('更新清单版本无效')
    return info
  }
}

function hasVerifiedMetadata(info: AppUpdateInfo, useInstaller: boolean): boolean {
  // Stable offers must always name their runtime, including when falling back
  // to the full installer. Legacy Beta installer-only metadata may omit it.
  if (!isBetaVersion(info.version) && !isRuntimeVersion(info.electronVersion)) return false
  return useInstaller ? hasVerifiedInstaller(info) : hasVerifiedPayload(info)
}

async function needsFullInstaller(info: AppUpdateInfo): Promise<boolean> {
  if (info.electronVersion !== process.versions.electron) return true
  try {
    const contents = await fs.readFile(join(process.resourcesPath, 'release-compatibility.json'), 'utf8')
    if (!isHotUpdateCompatible(parseUpdateCompatibility(JSON.parse(contents)), info.compatibility)) return true
    if (info.compatibility && info.compatibility.installProtocol >= WALLPAPER_HOST_PROTOCOL) {
      await validateWallpaperHost(process.resourcesPath)
    }
    return false
  } catch {
    return true
  }
}


/** List response shared by both channels; the list order is publication time. */
async function fetchReleaseList(): Promise<GitHubRelease[] | null> {
  const releases: GitHubRelease[] = []
  const signal = AbortSignal.timeout(20_000)
  let url = RELEASES_LIST_API
  const visited = new Set<string>()
  for (;;) {
    visited.add(url)
    const response = await fetch(url, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': USER_AGENT }, signal
    })
    if (response.status === 404 && !releases.length) return null
    if (!response.ok) throw new Error(`GitHub 返回 HTTP ${response.status}`)
    const list: unknown = await response.json()
    if (!Array.isArray(list)) throw new Error('GitHub 发布列表格式无效')
    releases.push(...list)
    const next = /<([^>]+)>;\s*rel="next"/i.exec(response.headers.get('link') ?? '')?.[1]
    if (!next) return releases
    // GitHub may use the numeric repository ID in pagination links. Keep the
    // configured repository endpoint and copy only the page query.
    const page = new URL(next).searchParams.get('page')
    if (!page || !/^[1-9]\d*$/.test(page)) throw new Error('GitHub 发布列表分页无效')
    url = RELEASES_LIST_API + '?page=' + page
    if (visited.has(url)) throw new Error('GitHub 发布列表分页重复')
  }
}

interface LatestRelease {
  info: AppUpdateInfo
  /** The mandatory flag was decided from a complete in-range stable history. */
  rangeComplete: boolean
  /**
   * `critical` came from a stable version in `(installed, target]`, not from the
   * target's own manifest. Such a proof is only valid for its lower bound.
   */
  criticalInherited: boolean
}

/**
 * Newest stable release **by version** (GitHub itself lists by publication
 * date, so a patch published last must not hide a newer minor).
 */
async function latestStableFromList(): Promise<LatestRelease | null> {
  const list = await fetchReleaseList()
  if (!list) return null
  const pool = list
    .map(release => ({
      release,
      version: releaseVersion(release),
      draft: release.draft === true,
      prerelease: release.prerelease === true
    }))
    .filter(candidate => STABLE_VERSION.test(candidate.version))
  const best = pickNewestVersion(pool, true)
  if (!best) return null
  let info: AppUpdateInfo | null
  try {
    info = await infoFromRelease(best.release)
  } catch (cause) {
    throw new ReleaseManifestError(
      `无法验证 ${best.version} 的更新清单: ${(cause as Error).message}`,
      { cause }
    )
  }
  if (!info) return null
  const range = await stableCriticalInRange(
    list,
    currentAppVersion(),
    info.version,
    new Map([[info.version, info.critical === true]])
  )
  return {
    info: range.critical ? { ...info, critical: true } : info,
    rangeComplete: info.critical === true || range.complete,
    criticalInherited: range.critical && info.critical !== true
  }
}

interface ChannelCandidate {
  release: GitHubRelease
  version: string
  beta: boolean
}

/**
 * Beta channel: canonical Betas compete with stable releases by SemVer.
 * Drafts, flag/version mismatches and noncanonical tags never enter the pool.
 */
function betaCandidates(list: GitHubRelease[]): ChannelCandidate[] {
  return list
    .flatMap((release): ChannelCandidate[] => {
      if (release.draft === true) return []
      const version = releaseVersion(release)
      if (isBetaVersion(version)) {
        return release.prerelease === true ? [{ release, version, beta: true }] : []
      }
      return STABLE_VERSION.test(version) && release.prerelease !== true
        ? [{ release, version, beta: false }]
        : []
    })
    .sort((left, right) => compareVersions(right.version, left.version))
}

/** Newest supported release for the Beta channel (stable or verified Beta). */
async function latestBetaFromList(): Promise<LatestRelease | null> {
  const list = await fetchReleaseList()
  if (!list) return null
  const current = currentAppVersion()
  for (const candidate of betaCandidates(list)) {
    // An offer is only ever an upgrade; do not fetch metadata for the running
    // or an older release.
    if (!isNewerVersion(candidate.version, current)) continue
    try {
      const info = candidate.beta
        ? await betaInfoFromRelease(candidate.release)
        : await infoFromRelease(candidate.release)
      if (info) {
        // A stable candidate already carries its own validated flag. A Beta's
        // own flag is always false; the in-range stable manifests decide
        // whether the offered Beta inherits a mandatory upgrade.
        const known = candidate.beta
          ? new Map<string, boolean>()
          : new Map([[info.version, info.critical === true]])
        const range = await stableCriticalInRange(list, current, info.version, known)
        return {
          info: range.critical ? { ...info, critical: true } : info,
          rangeComplete: info.critical === true || range.complete,
          criticalInherited: range.critical && info.critical !== true
        }
      }
      if (candidate.beta) {
        log(`appUpdate: skipping Beta ${candidate.version} without verified assets`)
      }
    } catch (cause) {
      throw new ReleaseManifestError(
        `无法验证 ${candidate.version} 的更新信息: ${(cause as Error).message}`,
        { cause }
      )
    }
  }
  return null
}

async function fetchLatestRelease(channel: Channel): Promise<LatestRelease | null> {
  if (channel === 'beta') {
    try {
      // A successful Beta list is authoritative even when it has no eligible
      // release: it already contains stable releases, so falling through would
      // ask the same list again and then consult the latest-tag paths.
      return await latestBetaFromList()
    } catch (error) {
      if (error instanceof ReleaseManifestError) throw error
      log(`appUpdate: Beta release list unavailable (${(error as Error).message})`)
    }
  }

  // The list API gives the real "newest stable by version"; `releases/latest`
  // only means "newest published", which an out-of-order patch can distort.
  try {
    const latest = await latestStableFromList()
    if (latest) return latest
  } catch (error) {
    if (error instanceof ReleaseManifestError) throw error
    log(`appUpdate: release list unavailable (${(error as Error).message})`)
  }

  // 1) Free path (no rate limit, no auth) — also works where api.github.com is
  //    unreachable but github.com is not.
  try {
    const latest = await fetchReleaseViaLatestUrl()
    if (latest) return latest
  } catch (error) {
    log(`appUpdate: latest/download path unavailable (${(error as Error).message})`)
  }

  // 2) GitHub API (rate limited to 60/hour per IP, but reachable where
  //    github.com is blocked).
  const response = await fetch(RELEASES_API, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': USER_AGENT },
    signal: AbortSignal.timeout(20_000)
  })
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`GitHub 返回 HTTP ${response.status}`)
  const info = await infoFromRelease((await response.json()) as GitHubRelease)
  return info
    ? { info, rangeComplete: info.critical === true, criticalInherited: false }
    : null
}
async function isRegularFile(path: string): Promise<boolean> {
  try {
    return (await fs.lstat(path)).isFile()
  } catch {
    return false
  }
}

/**
 * Checks GitHub Releases for a newer version (once shortly after launch, then
 * every 24 hours, plus manual checks) and runs the in-app upgrade:
 *
 * Apply a verified payload to a new version directory and switch the pointer,
 * or open the verified installer when the release needs a different runtime.
 */
interface ChannelState {
  auto: number
  manual: number
  failedAt: number
  rateLimitedUntil: number
  info: AppUpdateInfo | null
  /** The offered version's in-range mandatory flag is fully known. */
  rangeComplete: boolean
  /** The offer's `critical` flag was inherited from in-range stable history. */
  criticalInherited: boolean
}

function emptyChannelState(): ChannelState {
  return {
    auto: 0, manual: 0, failedAt: 0, rateLimitedUntil: 0, info: null,
    rangeComplete: true, criticalInherited: false
  }
}

function normalizeChannelState(state: Partial<ChannelState> | undefined, channel: Channel): ChannelState {
  const info = safeInfo(state?.info, channel)
  return {
    auto: typeof state?.auto === 'number' && Number.isFinite(state.auto) ? state.auto : 0,
    manual: typeof state?.manual === 'number' && Number.isFinite(state.manual) ? state.manual : 0,
    failedAt: typeof state?.failedAt === 'number' && Number.isFinite(state.failedAt) ? state.failedAt : 0,
    rateLimitedUntil: typeof state?.rateLimitedUntil === 'number' && Number.isFinite(state.rateLimitedUntil)
      ? state.rateLimitedUntil : 0,
    info,
    // A cache written before range propagation (or before a complete scan)
    // must not turn an unverified optional answer into a day-long negative.
    rangeComplete: info ? info.critical === true || state?.rangeComplete === true : true,
    // Caches written before the marker envelope cannot say whether the flag was
    // direct or inherited. Treat a critical offer conservatively as inherited;
    // the lower bound (this cache's own forVersion) is still checked on load.
    criticalInherited: info?.critical === true
      ? (typeof state?.criticalInherited === 'boolean' ? state.criticalInherited : true)
      : false
  }
}

interface VerifiedDownload {
  path: string
  size: number
  sha256: string
}

export class AppUpdateChecker {
  /** Old clients can apply an app ZIP without knowing about the shared host resources. */
  async needsHostCompletion(): Promise<boolean> {
    return app.isPackaged && !(await wallpaperHostPresent(process.resourcesPath))
  }

  async completeHost(): Promise<void> {
    if (!(await this.needsHostCompletion()) || this.running) return
    const transfer=this.pendingDataTransfer()
    if(transfer) {
      void transfer.catch(()=>{})
      throw Error('数据正在迁移或启动器正在关闭，请稍后重试')
    }
    this.running=true
    const version=this.current(), controller=new AbortController()
    this.controller=controller
    this.pendingVersion=version
    this.patch({phase:'downloading',version,critical:false,percent:0,message:'正在查询本版本完整安装包…',error:undefined})
    try {
      const info=await refreshManifest(version)
      controller.signal.throwIfAborted()
      if(info.version!==version || !hasVerifiedInstaller(info)) throw Error('此版本缺少可验证的完整安装包，请运行本地完整安装包')
      this.taskInfo={...info,critical:false}
      await this.run(this.taskInfo,controller,true)
    } catch(error) {
      this.patch(controller.signal.aborted?{phase:'paused',message:'已暂停'}:
        {phase:'error',message:'无法取得本版本安装包',error:(error as Error).message})
      if(!controller.signal.aborted) throw error
    } finally {this.running=false;this.pendingVersion=undefined}
  }
  constructor(
    private readonly pendingDataTransfer: () => Promise<void> | undefined = () => undefined,
    private readonly withUpdateBackup: (
      reason: string, apply: () => Promise<void>, checkSpace: () => Promise<void>
    ) => Promise<void> =
      async (reason, apply, checkSpace) => {
        await checkSpace()
        requireBackup(await backupUserData(reason))
        await apply()
      },
    private readonly withGameUpdatesIdle: (
      onWaiting: () => void, install: (waited: boolean) => Promise<void>
    ) => Promise<void> = (_onWaiting, install) => install(false)
  ) {}

  private info: AppUpdateInfo | null = null
  private error: string | undefined
  private announced: string | null = null
  private listeners = new Set<(info: AppUpdateInfo) => void>()
  private stateListeners = new Set<(state: AppUpdateState) => void>()
  private state: AppUpdateState = { ...IDLE_STATE }
  private controller: AbortController | null = null
  private running = false
  private pendingVersion: string | undefined
  private activeCheck: Promise<AppUpdateStatus> | undefined
  private activeCheckChannel: Channel | undefined
  private initialCheck: Promise<void> | undefined
  private rejectedVersion: string | undefined
  private cleanupTask: Promise<void> | undefined
  private taskInfo: AppUpdateInfo | undefined
  /** Critical-update version that already auto-started (start it only once). */
  private autoStarted: string | null = null
  /** Automatic retry timer / counter for a failing critical update. */
  private criticalRetryTimer: NodeJS.Timeout | null = null
  private criticalRetries = 0
  /** Timestamp of the last successful automatic check. */
  private lastAutoCheck = 0
  /** Timestamp of the last successful manual check. */
  private lastManualCheck = 0
  /** Timestamp of the last failed attempt (retry backoff). */
  private failedAt = 0
  /** Automatic checks are skipped until this timestamp after a 403. */
  private rateLimitedUntil = 0
  /** Channel the active fields and offer belong to. */
  private channel: Channel = 'stable'
  /** Whether the active offer's in-range mandatory flag is fully known. */
  private rangeComplete = true
  /** The active offer's critical flag came from in-range stable history. */
  private criticalInherited = false
  /** Per-channel cache/cooldowns; switching channels never discards them. */
  private saved: Record<Channel, ChannelState> = {
    stable: emptyChannelState(),
    beta: emptyChannelState()
  }

  private snapshot(): ChannelState {
    return {
      auto: this.lastAutoCheck,
      manual: this.lastManualCheck,
      failedAt: this.failedAt,
      rateLimitedUntil: this.rateLimitedUntil,
      info: this.info,
      rangeComplete: this.rangeComplete,
      criticalInherited: this.criticalInherited
    }
  }

  /** Which channel the persisted launcher setting selects. */
  private async readChannel(): Promise<Channel> {
    try {
      const persisted = String((await AppStore.launcherSettings()).updateChannel)
      return persisted === 'beta' ? 'beta' : 'stable'
    } catch (error) {
      // A temporarily unreadable config must not break self-update. Keep the
      // last known channel; the next check will reread the setting.
      log(`appUpdate: cannot read update channel (${(error as Error).message})`)
      return this.channel
    }
  }

  private applyChannel(channel: Channel): void {
    const state = this.saved[channel]
    this.channel = channel
    this.lastAutoCheck = state.auto
    this.lastManualCheck = state.manual
    this.failedAt = state.failedAt
    this.rateLimitedUntil = state.rateLimitedUntil
    const info = safeInfo(state.info, channel)
    this.info = info && isNewerVersion(info.version, this.current()) ? info : null
    // With no live offer there is no range left to verify, even if a stale
    // entry for the running version carried an incomplete policy.
    this.rangeComplete = this.info ? state.rangeComplete : true
    this.criticalInherited = this.info ? state.criticalInherited : false
    this.announced = this.info?.version ?? null
    // A running update follows the active channel: moving back to stable clears
    // a Beta inherited flag (and its non-pausing lock), moving back to Beta
    // restores it while the verified offer still allows it.
    const running = this.taskInfo?.version === this.state.version ? this.taskInfo
      : this.info?.version === this.state.version ? this.info : undefined
    const runningCritical = running ? this.criticalAllowed(running) : false
    if (this.state.critical !== runningCritical) this.patch({ critical: runningCritical })
  }

  private switchChannel(channel: Channel): void {
    if (this.channel === channel) return
    this.saved[this.channel] = this.snapshot()
    this.applyChannel(channel)
  }

  /** Currently installed version (from `resources/app-version.txt`). */
  current(): string {
    return currentAppVersion()
  }

  /** Optional release description used by a local preview build. */
  private async fakeSpec(): Promise<AppUpdateInfo | null> {
    if (!trialBuild) return null
    try {
      const raw = await fs.readFile(
        join(app.getPath('userData'), 'simulate-app-update.json'),
        'utf-8'
      )
      const spec = JSON.parse(raw) as {
        version?: string
        name?: string
        notes?: string
        critical?: boolean
      }
      const version = spec.version ?? '9.9.9'
      return {
        version,
        name: spec.name ?? `KevinLauncher ${version}（模拟更新）`,
        notes: spec.notes ?? '这是用于本地检查更新页面的模拟更新，不会真正下载。',
        htmlUrl: `https://github.com/${GITHUB_REPO}/releases/tag/v${version}`,
        payloadUrls: [],
        payloadSize: 0,
        payloadSha256: null,
        installSize: 0,
        electronVersion: null,
        installerUrls: [],
        installerName: null,
        installerSize: 0,
        installerSha256: null,
        publishedAt: new Date().toISOString(),
        critical: spec.critical === true
      }
    } catch {
      return null
    }
  }

  /** Fake download progress (used with `fakeSpec`). */
  private simulateFake(info: AppUpdateInfo): void {
    if (!trialBuild) return
    const total = 1048576
    let transferred = 0
    this.running = true
    this.patch({
      phase: 'downloading',
      version: info.version,
      percent: 0,
      transferred: 0,
      total,
      bytesPerSecond: total / 3,
      installPercent: 0,
      message: ''
    })
    const timer = setInterval(() => {
      transferred += total / 40
      if (transferred >= total) {
        clearInterval(timer)
        this.running = false
        this.patch({ phase: 'done', percent: 100, transferred: total, installPercent: 100 })
        return
      }
      this.patch({
        percent: (transferred / total) * 100,
        transferred,
        bytesPerSecond: total / 3,
        installPercent: 0
      })
    }, 150)
  }

  status(): AppUpdateStatus {
    // A stale or cached entry must still match the active channel (a Beta must
    // never surface on stable), and an installed version is never advertised.
    const info = safeInfo(this.info, this.channel)
    if (info !== this.info) {
      this.info = info
      if (!info) this.announced = null
    }
    // Never advertise a version that is already installed: a cached result can
    // otherwise keep offering the update right after it was applied.
    if (this.info && !isNewerVersion(this.info.version, this.current())) {
      this.info = null
      this.announced = null
      this.rangeComplete = true
      this.criticalInherited = false
    }
    return {
      current: this.current(),
      hasUpdate: !!this.info,
      info: this.info,
      channel: this.channel,
      error: this.error
    }
  }

  /** Current download / install state (for the rail ring and popover). */
  stateSnapshot(): AppUpdateState {
    return { ...this.state }
  }

  isRunning(): boolean {
    return this.running
  }

  /** Subscribe to "a newer version is available" notifications. */
  onUpdate(callback: (info: AppUpdateInfo) => void): () => void {
    this.listeners.add(callback)
    return () => this.listeners.delete(callback)
  }

  /** Subscribe to download / install state changes. */
  onState(callback: (state: AppUpdateState) => void): () => void {
    this.stateListeners.add(callback)
    return () => this.stateListeners.delete(callback)
  }

  /**
   * A verified Beta may inherit a stable release's critical flag, but only
   * while the Beta channel is selected. A direct stable critical is always
   * mandatory.
   */
  private criticalAllowed(info: AppUpdateInfo): boolean {
    return info.critical === true && (!isBetaVersion(info.version) || this.channel === 'beta')
  }

  /**
   * Publish a newly found release. A **critical** update also starts itself: the
   * user must not have to notice and click it. `autoStarted` keeps a repeated
   * check (e.g. after a failed manual refresh) from restarting it.
   */
  private announce(info: AppUpdateInfo): void {
    if (this.criticalAllowed(info) && this.autoStarted !== info.version) {
      this.autoStarted = info.version
      this.criticalRetries = 0
      // Persist before starting: if the app is closed mid-download (or crashes),
      // the next launch must resume instead of forgetting the critical update.
      void this.saveCriticalMarker(info)
      log(`appUpdate: v${info.version} is a critical update — starting automatically`)
      setTimeout(() => {
        // A later check may already have replaced it; never start a stale one.
        if (!this.running && this.info?.version === info.version) this.begin(false, info)
      }, CRITICAL_AUTOSTART_DELAY)
    }
    for (const listener of this.listeners) listener(info)
  }

  private criticalMarkerFile(): string {
    return join(app.getPath('userData'), 'critical-update.json')
  }

  /**
   * A critical update must start by itself even when the status came from the
   * cache (a channel switch, a rate-limited refresh): the user may never have
   * seen a dialog to click.
   */
  private resumeCriticalAutoStart(): void {
    if (this.info && this.criticalAllowed(this.info) && this.autoStarted !== this.info.version) {
      this.announce(this.info)
    }
  }

  /** Persist a real critical update (fake local specs are not resumed forever). */
  private async saveCriticalMarker(info: AppUpdateInfo): Promise<void> {
    if (!this.criticalAllowed(info) ||
        (info.payloadUrls.length === 0 && info.installerUrls.length === 0)) return
    try {
      // The installed version is the lower bound of an inherited proof. Keep it
      // with the marker so a later manual install of an intermediate version
      // (which moves that bound past the critical release) invalidates the flag.
      await writeFileAtomic(this.criticalMarkerFile(), JSON.stringify({
        forVersion: this.current(),
        inherited: this.criticalInherited,
        info
      }, null, 2))
      log(`appUpdate: critical marker saved for ${info.version}`)
    } catch (error) {
      log(`appUpdate: cannot save critical marker: ${(error as Error).message}`)
    }
  }

  private async clearCriticalMarker(): Promise<void> {
    await fs.rm(this.criticalMarkerFile(), { force: true }).catch(() => undefined)
  }

  /** Resume a critical update saved by the previous session (before any check). */
  private async loadCriticalMarker(): Promise<void> {
    try {
      const raw = JSON.parse(await fs.readFile(this.criticalMarkerFile(), 'utf8')) as unknown
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
      const record = raw as Record<string, unknown>
      const envelope = record.info !== undefined && typeof record.forVersion === 'string'
      const info = safeInfo(
        (envelope ? record.info : raw) as AppUpdateInfo,
        this.channel
      )
      if (!info || !this.criticalAllowed(info) ||
          !isNewerVersion(info.version, this.current())) {
        await this.clearCriticalMarker()
        return
      }
      // A Beta can never declare its own critical flag, so every critical Beta
      // marker is inherited. A bare legacy stable marker is a direct one.
      const inherited = isBetaVersion(info.version)
        ? true
        : envelope ? record.inherited === true : false
      const proofVersion = envelope ? String(record.forVersion) : undefined
      if (inherited && proofVersion !== this.current()) {
        log(`appUpdate: critical marker for v${info.version} was computed for ` +
          `${proofVersion ?? 'an unknown installed version'}, current is ${this.current()} - not inheriting`)
        await this.clearCriticalMarker()
        return
      }
      if (!this.info || isNewerVersion(info.version, this.info.version) ||
          (info.version === this.info.version && this.info.critical !== true)) {
        this.info = info
        this.rangeComplete = true
        this.criticalInherited = inherited
        log(`appUpdate: resuming critical update ${info.version} from marker`)
      }
    } catch {
      /* no marker / unreadable: a normal check follows */
    }
  }

  /** Starts the startup check and the 24-hour interval. */
  start(): void {
    if (trialBuild) return
    void (async (): Promise<void> => {
      await this.initializeCheck()
      // Re-read before auto-starting from cache/marker so a just-selected
      // stable channel cannot launch a stale prerelease.
      const channel = await this.readChannel()
      if (channel !== this.channel) this.switchChannel(channel)
      // A critical update cached by the previous session must still start by
      // itself (the 24h check below may legitimately be answered from cache).
      if (this.info?.critical) this.announce(this.info)
      setTimeout(() => void this.check('auto'), STARTUP_DELAY)
      setInterval(() => void this.check('auto'), CHECK_INTERVAL)
    })()
  }

  private initializeCheck(): Promise<void> {
    this.initialCheck ??= (async () => {
      this.rejectedVersion = await rejectedApplicationVersion().catch(() => undefined)
      await this.loadCache()
      await this.loadCriticalMarker()
      if (this.info?.version === this.rejectedVersion) {
        this.info = null
        this.rangeComplete = true
      }
      if (this.rejectedVersion) this.error = `已回到可启动版本。版本 ${this.rejectedVersion} 的完整安装包可在发布页获取。`
    })()
    return this.initialCheck
  }

  /** Result of the last checks, cached on disk for a day (per channel/kind). */
  private async loadCache(): Promise<void> {
    // Read the channel even when the cache is missing or unreadable: a critical
    // marker for an installed Beta must not be mistaken for a stable one (or
    // discarded) just because the cache file was absent.
    const channel = await this.readChannel()
    try {
      const raw = JSON.parse(await fs.readFile(this.cacheFile(), 'utf8')) as {
        forVersion?: string
        channel?: Channel
        autoCheckedAt?: number
        manualCheckedAt?: number
        info?: AppUpdateInfo | null
        /** Current stable-only cache format. */
        state?: ChannelState
        channels?: Partial<Record<Channel, ChannelState>>
      }
      const current = this.current()
      // The lower bound of the mandatory range is the installed version, so a
      // cache from another installation can never decide this one's flags.
      if (raw.forVersion !== current) {
        if (raw.forVersion) {
          log(`appUpdate: cache is for ${raw.forVersion}, current is ${current} - discarding`)
        }
        this.applyChannel(channel)
        return
      }
      if (raw.channels && typeof raw.channels === 'object' && !Array.isArray(raw.channels)) {
        for (const key of ['stable', 'beta'] as const) {
          const state = raw.channels[key]
          if (state) this.saved[key] = normalizeChannelState(state, key)
        }
      } else {
        // Backward compatibility: the previous stable-only format stored one
        // `state` (or the older flat fields). Attribute it to its channel.
        const legacyChannel: Channel = raw.channel === 'beta' ? 'beta' : 'stable'
        const state = raw.state ?? {
          auto: raw.autoCheckedAt ?? 0,
          manual: raw.manualCheckedAt ?? 0,
          failedAt: 0,
          rateLimitedUntil: 0,
          info: raw.info
        }
        this.saved[legacyChannel] = normalizeChannelState(state, legacyChannel)
      }
      this.applyChannel(channel)
    } catch {
      /* no cache yet: keep the persisted channel and an empty per-channel state */
      this.applyChannel(channel)
    }
  }

  private async saveCache(): Promise<void> {
    try {
      this.saved[this.channel] = this.snapshot()
      await writeFileAtomic(
        this.cacheFile(),
        JSON.stringify({
          forVersion: this.current(),
          channels: this.saved
        }, null, 2)
      )
    } catch {
      /* caching is best effort */
    }
  }
  private cacheFile(): string {
    return join(app.getPath('userData'), 'update-check.json')
  }

  /**
   * Performs a check when *this kind* of check has not run for a day.
   *
   * Automatic and manual checks have independent 24-hour cooldowns, so the first
   * manual check of the day always asks GitHub (and can therefore see a release
   * published since the startup check), while the automatic check still runs at
   * most once a day. Neither kind refreshes the other's timestamp.
   *
   * The persisted channel is reread before every check. An in-flight check for
   * the old channel is never returned to callers on the new channel: they wait
   * for it to settle and then check again with the current setting.
   */
  async check(kind: 'auto' | 'manual' = 'auto'): Promise<AppUpdateStatus> {
    if (trialBuild) return this.checkNow(kind, this.channel)
    await this.initializeCheck()
    for (let round = 0; round < 3; round++) {
      const channel = await this.readChannel()
      if (channel !== this.channel) this.switchChannel(channel)
      if (this.activeCheck && this.activeCheckChannel === channel) return this.activeCheck
      if (this.activeCheck) {
        await this.activeCheck.catch(() => undefined)
        continue
      }
      const task = this.checkNow(kind, channel).finally(() => {
        if (this.activeCheck === task) {
          this.activeCheck = undefined
          this.activeCheckChannel = undefined
        }
      })
      this.activeCheck = task
      this.activeCheckChannel = channel
      const status = await task
      if (this.channel === channel) return status
    }
    return this.status()
  }

  /** Store a result for the channel it was fetched for, active or not. */
  private commitCheck(
    channel: Channel,
    kind: 'auto' | 'manual',
    now: number,
    info: AppUpdateInfo | null,
    error: string | undefined,
    rangeComplete: boolean,
    criticalInherited: boolean
  ): void {
    // A direct critical flag is already a definitive positive even if some
    // intermediate manifest could not be read.
    const complete = info ? info.critical === true || rangeComplete : true
    if (channel === this.channel) {
      this.error = error
      this.info = info
      this.rangeComplete = complete
      this.criticalInherited = info ? criticalInherited : false
      if (!complete) this.failedAt = now
      if (kind === 'auto') this.lastAutoCheck = now
      else this.lastManualCheck = now
      return
    }
    const state = this.saved[channel]
    this.saved[channel] = {
      ...state,
      ...(kind === 'auto' ? { auto: now } : { manual: now }),
      info,
      rangeComplete: complete,
      criticalInherited: info ? criticalInherited : false,
      ...(!complete ? { failedAt: now } : {})
    }
  }

  /**
   * An already verified mandatory offer at or below `target` is proof for the
   * target as well while the installed version (the range's lower bound) is
   * unchanged. This keeps a temporarily unreadable intermediate manifest from
   * silently turning a known mandatory upgrade into an optional one.
   */
  private hasMandatoryProof(channel: Channel, target: string): boolean {
    const states = [
      ...(channel === this.channel && this.info ? [this.info] : []),
      ...(this.saved[channel]?.info ? [this.saved[channel].info!] : [])
    ]
    const installed = this.current()
    return states.some(info => info.critical === true &&
      (!isBetaVersion(info.version) || channel === 'beta') &&
      isNewerVersion(info.version, installed) &&
      !isNewerVersion(info.version, target))
  }

  private async checkNow(kind: 'auto' | 'manual', channel: Channel): Promise<AppUpdateStatus> {
    const now = Date.now()
    // Local test affordance: `%userData%/simulate-app-update.json` fakes a newer
    // release so the update dialog / ring can be inspected offline.
    if (trialBuild) {
      const fake = await this.fakeSpec()
      this.error = fake ? undefined : '本地试用版使用本地模拟更新'
      this.info = fake
      this.lastAutoCheck = now
      this.lastManualCheck = now
      if (fake && this.announced !== fake.version) {
        this.announced = fake.version
        this.announce(fake)
      }
      return this.status()
    }
    const stamp = kind === 'auto' ? this.lastAutoCheck : this.lastManualCheck
    // Fresh for this kind (≤ 24 h) → answer from the cached result. An offer
    // whose in-range history was incomplete is retried instead of being treated
    // as a definitive optional answer for a whole day.
    if (stamp && now - stamp < CHECK_CACHE_TTL && this.rangeComplete) {
      this.resumeCriticalAutoStart()
      return this.status()
    }
    if (this.rateLimitedUntil > now) {
      this.resumeCriticalAutoStart()
      return this.status()
    }
    // A failed attempt is retried after a while, not on every click. An offer
    // whose mandatory range is still incomplete has not produced a valid
    // optional answer yet, so it keeps retrying instead of being cached.
    if (this.failedAt && now - this.failedAt < FAILURE_RETRY && this.rangeComplete) {
      this.resumeCriticalAutoStart()
      return this.status()
    }

    try {
      const latest = await fetchLatestRelease(channel)
      const candidate = latest?.info ?? null
      const rejected = !!candidate?.version && candidate.version === this.rejectedVersion
      let info = candidate && !rejected && isVersionForChannel(candidate.version, channel) &&
        isNewerVersion(candidate.version, this.current()) ? candidate : null
      const error = rejected
        ? `已回到可启动版本。版本 ${candidate!.version} 的完整安装包可在发布页获取。` : undefined
      const rangeComplete = info ? latest!.rangeComplete : true
      // Incomplete history is not evidence against a proof already verified for
      // this target (or a lower offered version still in range).
      let criticalInherited = info ? latest!.criticalInherited : false
      if (info && !latest!.rangeComplete && info.critical !== true &&
          this.hasMandatoryProof(channel, info.version)) {
        info = { ...info, critical: true }
        criticalInherited = true
      }
      this.commitCheck(channel, kind, now, info, error, rangeComplete, criticalInherited)
      log(
        `appUpdate: ${kind} ${channel} check → ${
          info ? `v${info.version} available${info.critical ? ' (critical)' : ''}` : 'up to date'
        } (current ${this.current()})`
      )
      if (channel === this.channel && info &&
          (this.announced !== info.version ||
           (info.critical === true && this.autoStarted !== info.version))) {
        this.announced = info.version
        this.announce(info)
      }
      await this.saveCache()
    } catch (error) {
      // Keep the previous result: a failed check (network, rate limit, …) must
      // not make an already known update disappear, otherwise a paused download
      // could no longer be resumed.
      const limited = /403/.test((error as Error).message)
      if (channel === this.channel) {
        this.failedAt = now
        this.error = describeCheckError(error)
        if (limited) {
          this.rateLimitedUntil = now + RATE_LIMIT_BACKOFF
          log('appUpdate: GitHub rate limit hit — next automatic check in 30 minutes')
        }
      } else {
        const state = this.saved[channel]
        this.saved[channel] = {
          ...state,
          failedAt: now,
          ...(limited ? { rateLimitedUntil: now + RATE_LIMIT_BACKOFF } : {})
        }
      }
      log(`appUpdate: ${kind} ${channel} check failed: ${(error as Error).message}`)
    }
    return this.status()
  }

  /** Begins the upgrade, or resumes a paused download. */
  begin(retry = false, info = this.state.phase === 'error' ? this.taskInfo ?? this.info : this.info): void {
    if(this.state.phase==='error' && this.state.version===this.current() && (!info || info.version===this.current())) {
      void this.completeHost().catch(error=>log('appUpdate: '+String(error)))
      return
    }
    if (!info || this.running || info.version === this.rejectedVersion || !SAFE_VERSION.test(info.version) ||
        !isNewerVersion(info.version, this.current()) ||
        !isVersionForChannel(info.version, this.channel)) return
    if (trialBuild) {
      this.simulateFake(info)
      return
    }
    const transfer = this.pendingDataTransfer()
    if (transfer) {
      void transfer.then(() => {
        if (this.info?.version === info.version || this.taskInfo?.version === info.version) this.begin(retry, info)
      }).catch((error) => log(`appUpdate: waiting for data recovery (${String(error)})`))
      return
    }
    if (this.criticalRetryTimer) {
      clearTimeout(this.criticalRetryTimer)
      this.criticalRetryTimer = null
    }
    // A manual retry after the automatic attempts are exhausted starts a fresh
    // retry budget; an automatic retry must not reset its own counter.
    if (!retry && this.state.phase === 'error') this.criticalRetries = 0
    this.patch({
      version: info.version,
      critical: this.criticalAllowed(info),
      retry: this.criticalRetries
    })
    if (info.payloadUrls.length === 0 && info.installerUrls.length === 0) return
    if (!app.isPackaged) {
      void shell.openExternal(info.htmlUrl)
      return
    }
    this.running = true
    this.taskInfo = info
    // Hold on to the info for the whole run: a later (failed) check must not
    // change what is being downloaded.
    this.controller = new AbortController()
    this.pendingVersion = info.version
    void this.run(info, this.controller).finally(() => {
      this.running = false
      this.pendingVersion = undefined
    })
  }

  /**
   * Pauses / resumes the **download**. The install step is intentionally not
   * pausable, so while `installing` this does nothing.
   */
  toggle(): void {
    // 重要更新不可暂停：the only way forward is to let it finish (or retry).
    // An inherited Beta flag stops being mandatory once the channel is stable.
    if (this.state.critical && (this.state.version === null ||
        !isBetaVersion(this.state.version) || this.channel === 'beta')) return
    const phase = this.state.phase
    if (phase === 'downloading') {
      this.controller?.abort()
    } else if (phase === 'paused' || phase === 'error') {
      if(this.state.version===this.current()) {void this.completeHost().catch(error=>log('appUpdate: '+String(error)));return}
      this.begin(false, this.taskInfo)
    }
  }

  private patch(patch: Partial<AppUpdateState>): void {
    this.state = { ...this.state, ...patch }
    for (const listener of this.stateListeners) listener({ ...this.state })
  }

  private async downloadVerified(options: {
    info: AppUpdateInfo
    name: string
    path: string
    size: number
    sha256: string | null
    urls: string[]
    controller: AbortController
    installer: boolean
    message?: string
  }): Promise<VerifiedDownload> {
    const { info, name, path, size, sha256, urls, controller, installer, message } = options
    if (!isSha256(sha256)) throw new Error('更新清单缺少文件的 SHA-256')
    this.patch({
      phase: 'downloading',
      version: info.version,
      total: size,
      transferred: 0,
      percent: 0,
      message: message ?? (installer ? '正在下载安装程序…' : '正在下载更新…'),
      error: undefined
    })
    if (!(await verifyPayloadDownload(path, size, sha256))) {
      await downloadWithFallback({
        version: info.version,
        name,
        primary: urls,
        size,
        dest: path,
        signal: controller.signal,
        onProgress: progress => {
          this.patch({
            percent: (progress.transferred / size) * 100,
            transferred: progress.transferred,
            total: size,
            bytesPerSecond: progress.bytesPerSecond
          })
        }
      })
      if (!(await verifyPayloadDownload(path, size, sha256))) {
        throw new Error(installer ? '安装程序校验失败（大小或 SHA-256 不匹配）' : '更新包校验失败（大小或 SHA-256 不匹配）')
      }
    }
    controller.signal.throwIfAborted()
    this.patch({ percent: 100, transferred: size, bytesPerSecond: 0 })
    return { path, size, sha256 }
  }

  private installWhenReady(file: VerifiedDownload, install: () => Promise<void>): Promise<void> {
    return this.withGameUpdatesIdle(() => {
      this.patch({
        phase: 'waitingForGame',
        message: '游戏更新和预下载全部完成或暂停后，启动器会自动安装更新。'
      })
    }, async (waited) => {
      // A game download can take hours. Recheck the staged bytes before using them.
      if (waited && !(await verifyPayloadDownload(file.path, file.size, file.sha256))) {
        throw new Error('等待期间更新文件丢失或校验失败，请重新下载')
      }
      await install()
    })
  }

  /**
   * A delta is only an optimization for the exact installed version. A missing,
   * larger or mismatched descriptor selects the full application ZIP — never
   * the installer while the host is hot-update compatible.
   */
  private usableDelta(info: AppUpdateInfo): AppUpdateDelta | undefined {
    const delta = info.delta
    const urls = info.deltaUrls
    if (!delta || !urls?.length || delta.fromVersion !== this.current() ||
        delta.size >= info.payloadSize) return undefined
    if (!isSha256(delta.sha256) || delta.name !== deltaAssetName(delta.fromVersion, info.version) ||
        urls.some(url => typeof url !== 'string' || url.length === 0) ||
        !hasVerifiedPayload(info)) return undefined
    return delta
  }

  private async run(info: AppUpdateInfo, controller: AbortController, completeHost=false): Promise<void> {
    const staging = join(app.getPath('userData'), 'update-staging', info.version)
    const archive = join(staging, 'app.zip')
    let awaitingSave = false
    try {
      await this.cleanupTask
      // A cached check from an older build may contain incomplete metadata.
      // Get the same version's metadata again before selecting an install mode.
      const beta = isBetaVersion(info.version)
      let useInstaller = completeHost || await needsFullInstaller(info)
      if (!hasVerifiedMetadata(info, useInstaller)) {
        const fresh = await refreshManifest(info.version)
        // `fresh` never trusts a Beta's own flag; keep an inherited stable
        // history flag for the verified Beta. A direct stable critical from the
        // refreshed manifest still wins.
        info = {
          ...fresh,
          critical: (info.critical === true || fresh.critical === true) &&
            (!beta || this.channel === 'beta')
        }
        useInstaller = completeHost || await needsFullInstaller(info)
        if (!hasVerifiedMetadata(info, useInstaller)) {
          throw new Error(beta
            ? '当前运行库无法使用该 Beta 更新，且发布缺少已校验的安装包'
            : '缺少适合当前运行库的已校验更新文件，请手动下载安装包')
        }
        if (this.info?.version === info.version) this.info = info
        this.taskInfo = info
      }
      controller.signal.throwIfAborted()
      if (useInstaller) {
        await this.updateViaInstaller(info, staging, controller)
        return
      }

      let delta = this.usableDelta(info)
      let file: VerifiedDownload | undefined
      if (delta) {
        try {
          file = await this.downloadVerified({
            info, name: delta.name, path: join(staging, delta.name), size: delta.size,
            sha256: delta.sha256, urls: info.deltaUrls ?? [], controller, installer: false,
            message: '正在下载差量更新…'
          })
        } catch (error) {
          if (controller.signal.aborted) throw error
          log(`appUpdate: delta ${delta.name} unavailable (${(error as Error).message}) — falling back to the application ZIP`)
          this.dropDelta(info.version)
          await fs.rm(join(staging, delta.name), { recursive: true, force: true }).catch(() => {})
          delta = undefined
        }
      }
      const payload = file ?? await this.downloadVerified({
        info, name: payloadAssetName(info.version), path: archive, size: info.payloadSize,
        sha256: info.payloadSha256, urls: info.payloadUrls, controller, installer: false
      })
      await this.installWhenReady(payload, async () => {
        this.patch({
          phase: 'installing', percent: 100, installPercent: 0, installTotal: info.installSize,
          message: '正在安装更新…'
        })
        const data = app.getPath('userData')
        await this.withUpdateBackup(`update ${info.version}`, async () => {
          await this.applyHotUpdate(payload.path, info, delta, staging, controller)
        }, async () => {
          await requireDiskSpace([
            { path: data, bytes: await estimateDataCopyBytes(data) },
            { path: process.resourcesPath, bytes: info.installSize }
          ])
        })
        awaitingSave = true
        await flushBeforeShutdown(async () => {
          awaitingSave = false
          await prepareApplicationActivation(info.version)
        })
        await this.clearCriticalMarker()
        await fs.rm(staging, { recursive: true, force: true }).catch(() => {})
        this.patch({
          phase: 'done',
          installPercent: 100,
          message: '更新完成，正在重启…',
          critical: this.criticalAllowed(info)
        })
        app.relaunch({ execPath: launcherEntryPath() })
        app.exit(0)
      })
    } catch (error) {
      if (controller.signal.aborted) {
        log('appUpdate: paused')
        this.patch({ phase: 'paused', message: '已暂停' })
        return
      }
      const message = (error as Error).message
      log(`appUpdate: failed: ${message}`)
      if (awaitingSave) {
        this.patch({
          phase: 'error',
          message: '更新文件已准备好，保存失败。请保存后重试。',
          error: message,
          critical: this.criticalAllowed(info)
        })
        return
      }
      if (this.criticalAllowed(info) && this.criticalRetries < CRITICAL_MAX_RETRIES) {
        this.criticalRetries += 1
        const attempt = this.criticalRetries
        this.patch({
          phase: 'error',
          message: `重要更新失败，正在自动重试（${attempt}/${CRITICAL_MAX_RETRIES}）…`,
          error: message,
          critical: true,
          retry: attempt
        })
        if (this.criticalRetryTimer) clearTimeout(this.criticalRetryTimer)
        this.criticalRetryTimer = setTimeout(() => {
          this.criticalRetryTimer = null
          if (!this.running && this.taskInfo?.version === info.version) this.begin(true, info)
        }, CRITICAL_RETRY_DELAY)
        return
      }
      this.patch({
        phase: 'error',
        message: this.criticalAllowed(info) ? '重要更新失败，请重试' : '更新失败',
        error: message,
        critical: this.criticalAllowed(info)
      })
    }
  }

  /** Stop retrying a failed delta while keeping the version offer intact. */
  private dropDelta(version: string): void {
    if (this.info?.version === version && (this.info.delta || this.info.deltaUrls)) {
      this.info = { ...this.info, delta: undefined, deltaUrls: undefined }
    }
    if (this.taskInfo?.version === version && (this.taskInfo.delta || this.taskInfo.deltaUrls)) {
      this.taskInfo = { ...this.taskInfo, delta: undefined, deltaUrls: undefined }
    }
  }

  private applyProgress(bytes: number, total: number): void {
    this.patch({ installPercent: total > 0 ? Math.min(100, (bytes / total) * 100) : 0 })
  }

  private async validatePreparedApplication(prepared: string, info: AppUpdateInfo): Promise<void> {
    const required = ['package.json', 'out/main/index.js', 'out/preload/index.js',
      'out/renderer/index.html', 'release-compatibility.json']
    const valid = await Promise.all(required.map(file => isRegularFile(join(prepared, file))))
    if (valid.some(exists => !exists)) throw new Error('更新包内容不完整')
    const metadata = JSON.parse(await fs.readFile(join(prepared, 'package.json'), 'utf8')) as { version?: string } | null
    if (metadata?.version !== info.version) throw new Error('更新包版本与清单不匹配')
    const packaged = parseUpdateCompatibility(JSON.parse(
      await fs.readFile(join(prepared, 'release-compatibility.json'), 'utf8')
    ))
    if (!isExactUpdateCompatibility(packaged, info.compatibility)) {
      throw new Error('更新包兼容信息与清单不一致')
    }
  }

  /**
   * Prepare a new version directory and atomically select it.
   *
   * The delta is applied into an independent staging tree, never over the
   * active `app-<current>` directory. A bad baseline (or any other delta
   * failure) falls back to the verified full application ZIP, not the
   * installer, because this path is only used on a compatible host.
   */
  private async applyHotUpdate(
    archive: string,
    info: AppUpdateInfo,
    delta: AppUpdateDelta | undefined,
    staging: string,
    controller: AbortController
  ): Promise<void> {
    const resources = process.resourcesPath
    const stage = await fs.mkdtemp(join(resources, '.kevin-payload-'))
    const prepared = join(stage, 'verified')
    const target = join(resources, `app-${info.version}`)
    try {
      if (delta) {
        try {
          controller.signal.throwIfAborted()
          await applyAppDelta(
            archive,
            join(resources, `app-${this.current()}`),
            prepared,
            delta.fromVersion,
            info.version,
            info.installSize,
            (bytes, total) => this.applyProgress(bytes, total)
          )
          controller.signal.throwIfAborted()
          await this.validatePreparedApplication(prepared, info)
        } catch (error) {
          if (controller.signal.aborted) throw error
          log(`appUpdate: delta ${delta.name} could not be applied (${(error as Error).message}) — falling back to the verified application ZIP`)
          this.dropDelta(info.version)
          await fs.rm(prepared, { recursive: true, force: true }).catch(() => {})
          await fs.rm(archive, { force: true }).catch(() => {})
          const fallback = join(staging, 'app.zip')
          this.patch({
            phase: 'downloading', percent: 0, transferred: 0, total: info.payloadSize,
            bytesPerSecond: 0, installPercent: 0, message: '正在下载完整更新…'
          })
          await this.downloadVerified({
            info, name: payloadAssetName(info.version), path: fallback, size: info.payloadSize,
            sha256: info.payloadSha256, urls: info.payloadUrls, controller, installer: false
          })
          this.patch({
            phase: 'installing', percent: 100, installPercent: 0,
            installTotal: info.installSize, message: '正在安装更新…'
          })
          await extractPayload(fallback, prepared, info.installSize, (bytes, total) => {
            this.applyProgress(bytes, total)
          })
          controller.signal.throwIfAborted()
          await this.validatePreparedApplication(prepared, info)
        }
      } else {
        await extractPayload(archive, prepared, info.installSize, (bytes, total) => {
          this.applyProgress(bytes, total)
        })
        await this.validatePreparedApplication(prepared, info)
      }
      controller.signal.throwIfAborted()
      const existing = await fs.lstat(target).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
        return null
      })
      if (existing) {
        if (!existing.isDirectory() || (await protectedApplicationVersions()).has(info.version)) {
          throw new Error('待更新的程序目录仍在使用，请重新启动后再试')
        }
        await fs.rm(target, { recursive: true, force: true })
      }
      await renameWithRetry(prepared, target)
      await recordVersionedInstallation(dirname(resources), info.version, target)
    } finally {
      await fs.rm(stage, { recursive: true, force: true }).catch((error) => {
        log(`appUpdate: could not release staging (${String(error)})`)
      })
    }
  }

  /**
   * Runtime (Electron) upgrade: download the full installer, verify it and open
   * it. Files of the running launcher cannot be replaced in place, so the
   * installer takes over (it closes this instance and overwrites the files).
   */
  private async updateViaInstaller(
    info: AppUpdateInfo,
    staging: string,
    controller: AbortController
  ): Promise<void> {
    const name = installerAssetName(info.version)
    const installer = join(staging, name)
    const file = await this.downloadVerified({
      info, name, path: installer, size: info.installerSize, sha256: info.installerSha256,
      urls: info.installerUrls, controller, installer: true
    })
    await this.installWhenReady(file, async () => {
      if (info.installerUnpackedSize) {
        await requireDiskSpace([{ path: app.getPath('temp'), bytes: info.installerUnpackedSize }])
      }

      this.patch({
        phase: 'installing',
        percent: 100,
        installPercent: 100,
        installTotal: info.installerUnpackedSize,
        message: '正在打开安装程序…'
      })
      // The installer takes its own snapshot immediately before writing.
      log(`appUpdate: opening ${installer}`)
      const failure = await shell.openPath(installer)
      if (failure) throw new Error(failure)
      // The installer closes this instance itself before overwriting the files.
      markQuitting()
      app.quit()
    })
  }

  /** Keep every version mentioned by a running instance or recoverable transaction. */
  cleanupOldVersions(): Promise<void> {
    this.cleanupTask ??= this.removeUnusedVersions().finally(() => { this.cleanupTask = undefined })
    return this.cleanupTask
  }

  private async removeUnusedVersions(): Promise<void> {
    if (!app.isPackaged) return
    try {
      const keep = await protectedApplicationVersions()
      // Only directories: the version pointer (`app-version.txt`) also starts
      // with "app-" and must never be removed.
      const entries = await fs.readdir(process.resourcesPath, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isDirectory() || !entry.name.startsWith('app-')) continue
        const version = entry.name.slice(4)
        if (!SAFE_VERSION.test(version) || keep.has(version) ||
            version === this.current() || version === this.pendingVersion) continue
        log(`appUpdate: removing old version directory ${entry.name}`)
        await fs
          .rm(join(process.resourcesPath, entry.name), { recursive: true, force: true })
          .catch(() => {})
      }
    } catch {
      /* nothing to clean */
    }
  }
}
