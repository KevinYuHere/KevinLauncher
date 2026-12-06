import { promises as fs } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { shell } from 'electron'
import type { AppEntry, IdentityVInstallerRef, UpdateInfo, UpdateStatus } from '@shared/types'
import type { NativeGameUpdateContext } from './nativeGameUpdate'
import { writeFileAtomic } from '../services/atomicFile'
import { hashFile } from '../services/hash'
import { log } from '../services/logger'
import {
  IDENTITY_V_RELEASES_URL,
  identityVAssetUrl,
  identityVCacheRecord,
  identityVInstallerFileName,
  identityVInstallerReference,
  isAllowedIdentityVAssetRedirect,
  isIdentityVNewerVersion,
  parseIdentityVCacheRecord,
  parseIdentityVInstallerReference,
  parseIdentityVVersion,
  selectIdentityVRelease,
  type IdentityVRelease
} from './identityVRelease'
import {
  findIdentityVInstallation,
  identityVInstallHint,
  type IdentityVInstallation
} from './identityVInstall'

/**
 * Native update driver for Identity V's Windows companion (`idv-login`).
 *
 * The official Windows package is an Inno Setup installer. We never run it
 * ourselves: a verified package is opened through the normal Windows file
 * association (`shell.openPath`), exactly as the user would open a downloaded
 * installer. Updates are never inferred from download timestamps or marker
 * files; the installed version is read from the staged program files.
 *
 * The cache intentionally lives in its own `<userData>/identityv-installer`
 * directory. It is not part of the updater's staging area and is not swept by
 * the updater's cleanup.
 */

const CACHE_DIRECTORY = 'identityv-installer'
const CACHE_METADATA = 'release.json'
const API_TIMEOUT_MS = 20_000
const HEADER_TIMEOUT_MS = 30_000
const IDLE_TIMEOUT_MS = 60_000
const MAX_DOWNLOAD_ATTEMPTS = 3
const RETRY_DELAY_MS = 400
const MAX_REDIRECTS = 5
const USER_AGENT = 'KevinLauncher'

class RetryableDownloadError extends Error {}
class FatalDownloadError extends Error {}
class ResetDownloadError extends Error {}

interface Inspection {
  release: IdentityVRelease | null
  install: IdentityVInstallation | null
  warning: string | null
}

function cacheDirectory(userData: string): string {
  const root = userData?.trim()
  if (!root || !isAbsolute(root)) throw new Error('用户数据目录无效')
  return join(root, CACHE_DIRECTORY)
}

function installerPath(release: IdentityVRelease, userData: string): string {
  return join(cacheDirectory(userData), identityVInstallerFileName(release))
}

/**
 * Installers verified by this process's checks. A reference is only accepted
 * without a matching local download record when it names one of these paths;
 * this keeps a forged renderer reference from opening an unrelated file that
 * happens to live in the cache directory.
 */
const verifiedReadyInstallers = new Set<string>()
const MAX_VERIFIED_READY = 64

function rememberReadyInstaller(path: string): void {
  verifiedReadyInstallers.add(path)
  if (verifiedReadyInstallers.size > MAX_VERIFIED_READY) {
    const oldest = verifiedReadyInstallers.values().next().value
    if (oldest) verifiedReadyInstallers.delete(oldest)
  }
}

function referenceMatchesRelease(reference: IdentityVInstallerRef, release: IdentityVRelease): boolean {
  return reference.tag === release.tag &&
    reference.assetName === release.asset.name &&
    reference.size === release.asset.size &&
    reference.sha256 === release.asset.sha256
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB'
  const mib = bytes / 1024 / 1024
  return mib >= 1024 ? `${(mib / 1024).toFixed(2)} GB` : `${mib.toFixed(1)} MB`
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return
  const reason = signal.reason
  if (reason instanceof Error) throw reason
  throw new DOMException('已取消', 'AbortError')
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    throwIfAborted(signal)
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal.reason instanceof Error ? signal.reason : new DOMException('已取消', 'AbortError'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

async function fileSize(path: string): Promise<number | null> {
  try {
    const stat = await fs.lstat(path)
    if (!stat.isFile() || stat.isSymbolicLink()) return null
    return stat.size
  } catch {
    return null
  }
}

async function removeFile(path: string): Promise<void> {
  await fs.rm(path, { force: true }).catch(() => undefined)
}

/**
 * A symlink or directory at the cache path must be removed before opening a
 * file there; `fs.open(path, 'w+')` would otherwise follow a symlink.
 */
async function removeIfNotRegularFile(path: string): Promise<void> {
  try {
    const stat = await fs.lstat(path)
    if (!stat.isFile()) await fs.rm(path, { force: true, recursive: true })
  } catch {
    /* missing is fine */
  }
}

async function verifyFile(path: string, size: number, sha256: string, signal?: AbortSignal): Promise<boolean> {
  try {
    throwIfAborted(signal)
    const stat = await fs.lstat(path)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== size) return false
    const digest = await hashFile(path, 'sha256', signal)
    throwIfAborted(signal)
    return digest.toLowerCase() === sha256
  } catch (error) {
    if (signal?.aborted) throwIfAborted(signal)
    if (isAbortError(error)) throw error
    return false
  }
}

async function fetchWithHeaderTimeout(
  url: string | URL,
  init: RequestInit,
  signal: AbortSignal | undefined,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  try {
    return await fetch(url, { ...init, signal: combined })
  } catch (error) {
    throwIfAborted(signal)
    if (timedOut) throw new Error('连接 GitHub 超时')
    throw error
  } finally {
    clearTimeout(timer)
  }
}

async function fetchIdentityVRelease(signal?: AbortSignal): Promise<IdentityVRelease | null> {
  const response = await fetchWithHeaderTimeout(
    IDENTITY_V_RELEASES_URL,
    {
      headers: {
        accept: 'application/vnd.github+json',
        'user-agent': USER_AGENT
      }
    },
    signal,
    API_TIMEOUT_MS
  )
  if (!response.ok) {
    if (response.status === 403 || response.status === 429) {
      throw new Error('GitHub 接口请求过于频繁（限流），请稍后再试')
    }
    if (response.status === 404) throw new Error('IDV Login 的 GitHub 仓库不可用')
    throw new Error(`GitHub 返回 HTTP ${response.status}`)
  }
  let body: unknown
  try {
    body = await response.json()
  } catch {
    throw new Error('GitHub 发行列表不是有效的 JSON')
  }
  return selectIdentityVRelease(body)
}

async function readCachedRelease(userData: string): Promise<IdentityVRelease | null> {
  try {
    const raw = await fs.readFile(join(cacheDirectory(userData), CACHE_METADATA), 'utf8')
    return parseIdentityVCacheRecord(JSON.parse(raw))
  } catch {
    return null
  }
}

async function writeCachedRelease(release: IdentityVRelease, userData: string): Promise<void> {
  try {
    const record = identityVCacheRecord(release, new Date().toISOString())
    await writeFileAtomic(join(cacheDirectory(userData), CACHE_METADATA), `${JSON.stringify(record, null, 2)}\n`)
  } catch (error) {
    // The verified installer remains usable even if the optional offline
    // metadata could not be written.
    log(`identityV: cache metadata write failed: ${(error as Error).message}`)
  }
}

async function inspect(
  entry: AppEntry | undefined,
  directory: string | undefined,
  userData: string,
  signal?: AbortSignal
): Promise<Inspection> {
  throwIfAborted(signal)
  const install = await findIdentityVInstallation(identityVInstallHint(entry, directory))
  let release: IdentityVRelease | null = null
  let warning: string | null = null
  try {
    release = await fetchIdentityVRelease(signal)
  } catch (error) {
    throwIfAborted(signal)
    const cached = await readCachedRelease(userData)
    if (!cached) throw new Error(`无法检查 IDV Login 更新：${(error as Error).message}`)
    release = cached
    warning = `暂时无法连接 GitHub 更新接口，使用上次已校验的安装包信息（${(error as Error).message}）`
    log(`identityV: release check failed, using cached metadata: ${(error as Error).message}`)
  }
  return { release, install, warning }
}

function statusMessage(
  release: IdentityVRelease,
  install: IdentityVInstallation | null,
  installerReady: boolean,
  warning: string | null
): { hasUpdate: boolean; message: string } {
  let hasUpdate = false
  let message: string
  if (!install) {
    hasUpdate = true
    message = `未检测到已安装的 IDV Login，可安装最新发布版 ${release.version.text}（${formatBytes(release.asset.size)}）`
  } else if (!install.version) {
    message = '已找到 IDV Login 安装目录，但无法从程序文件确认当前版本。为避免误覆盖或降级，暂不自动提供更新。'
  } else if (!isIdentityVNewerVersion(release.version.text, install.version)) {
    const installed = parseIdentityVVersion(install.version)
    if (installed?.key === release.version.key) {
      message = `已是最新版本 ${install.version}`
    } else {
      message = `已安装 ${install.version}，不低于最新发布版 ${release.version.text}，不会降级`
    }
  } else {
    hasUpdate = true
    message = `发现新版本 ${release.version.text}（${formatBytes(release.asset.size)}）`
  }
  if (hasUpdate && installerReady) message += '；安装包已下载并校验，可直接打开。'
  if (warning) message = `${warning}；${message}`
  return { hasUpdate, message }
}

/**
 * Check for a newer Windows release. This never downloads or opens anything;
 * `installerReady` only reports that a previously verified package for the
 * selected release already exists in the private cache.
 */
export async function getIdentityVUpdateInfo(
  entry: AppEntry,
  userData: string,
  signal?: AbortSignal
): Promise<UpdateInfo> {
  throwIfAborted(signal)
  const state = await inspect(entry, undefined, userData, signal)
  let hasUpdate = false
  let installerReady = false
  let installerRef: IdentityVInstallerRef | undefined
  let message: string
  if (state.release) {
    // Only verify the cached 60 MB installer when an update is actually
    // offered; an up-to-date auto check stays cheap.
    const base = statusMessage(state.release, state.install, false, state.warning)
    hasUpdate = base.hasUpdate
    const readyPath = installerPath(state.release, userData)
    installerReady = hasUpdate &&
      await verifyFile(readyPath, state.release.asset.size, state.release.asset.sha256, signal)
    if (installerReady) {
      installerRef = identityVInstallerReference(state.release)
      rememberReadyInstaller(readyPath)
      throwIfAborted(signal)
    }
    message = statusMessage(state.release, state.install, installerReady, state.warning).message
  } else {
    message = `${state.warning ? `${state.warning}；` : ''}暂未找到可用的 IDV Login Windows 安装包`
  }
  const result: UpdateInfo = {
    game: 'identityv',
    currentVersion: state.install?.version ?? null,
    latestVersion: state.release?.version.text ?? null,
    preDownloadVersion: null,
    hasUpdate,
    supported: true,
    mainSizeBytes: state.release?.asset.size ?? 0,
    preDownloadSizeBytes: 0,
    message,
    installerReady: state.release && hasUpdate ? installerReady : undefined
  }
  if (installerRef) result.installerRef = installerRef
  if (state.release && hasUpdate) {
    result.mainRemainingBytes = installerReady ? 0 : state.release.asset.size
  }
  return result
}

/**
 * Reopen the exact installer that the last check verified. The reference is
 * untrusted input: it must match a package this process verified or the local
 * trusted download record, name a file the service rebuilds inside its own
 * private cache, and that file is hashed again before it is handed to the
 * Windows shell. No path or URL is accepted from the renderer. This path never
 * fetches release metadata or the asset, and it never starts a download; a
 * missing/damaged cache asks the user to check again instead. It deliberately
 * does not inspect the installed version: the user asked to open the package,
 * not to re-run an update check.
 */
export async function openIdentityVReadyInstaller(
  userData: string,
  installerRef: unknown,
  signal?: AbortSignal
): Promise<void> {
  throwIfAborted(signal)
  cacheDirectory(userData)
  const reference = parseIdentityVInstallerReference(installerRef)
  if (!reference) throw new Error('安装包引用无效，请重新检查更新')
  // Rebuild the canonical cache filename from the validated fields. The
  // renderer cannot contribute a directory, path or URL.
  const installer = join(cacheDirectory(userData), identityVInstallerFileName({
    asset: {
      name: reference.assetName,
      size: reference.size,
      sha256: reference.sha256
    }
  }))
  if (!verifiedReadyInstallers.has(installer)) {
    const cached = await readCachedRelease(userData)
    if (!cached || !referenceMatchesRelease(reference, cached)) {
      throw new Error('安装包缓存信息与检查结果不一致，请重新检查更新')
    }
  }
  await withTargetLock(installer, async () => {
    throwIfAborted(signal)
    await verifyCachedInstaller(
      installer,
      reference.size,
      reference.sha256,
      signal,
      '安装包已损坏或与下载记录不一致，请重新检查更新后再下载'
    )
    throwIfAborted(signal)
    await openCachedInstaller(installer)
  })
  log(`identityV: reopened verified installer ${installer}`)
}

/**
 * Serialize work for the same app/mode. A second concurrent explicit action
 * receives the same operation instead of opening the installer twice or
 * downloading the package in parallel.
 */
const activeRuns = new Map<string, Promise<void>>()

function runKey(context: NativeGameUpdateContext): string {
  const app = context.entry?.id?.trim()
  const directory = context.directory?.trim() || 'default'
  return `${app || directory}|${context.mode}|${context.userData}`
}

export function runIdentityVUpdate(context: NativeGameUpdateContext): Promise<void> {
  const key = runKey(context)
  const active = activeRuns.get(key)
  if (active) return active
  const operation = runIdentityVUpdateInternal(context)
  activeRuns.set(key, operation)
  void operation
    .then(() => undefined, () => undefined)
    .then(() => {
      if (activeRuns.get(key) === operation) activeRuns.delete(key)
    })
  return operation
}

async function runIdentityVUpdateInternal(context: NativeGameUpdateContext): Promise<void> {
  const { mode, signal, userData } = context
  cacheDirectory(userData)
  let downloaded = 0
  let total = 0
  const emit = (patch: Partial<UpdateStatus>): void => {
    try {
      context.onProgress({ ...patch, mode })
    } catch (error) {
      log(`identityV: progress listener failed: ${(error as Error).message}`)
    }
  }
  const report = (done: number, expected: number): void => {
    downloaded = done
    total = expected
    emit({
      phase: 'downloading',
      progress: expected > 0 ? Math.min(1, done / expected) : 0,
      downloadedBytes: done,
      totalBytes: expected,
      message: expected > 0 ? `正在下载 IDV Login 安装包… ${formatBytes(done)} / ${formatBytes(expected)}` : '正在下载 IDV Login 安装包…'
    })
  }

  try {
    emit({ phase: 'checking', progress: 0, downloadedBytes: 0, totalBytes: 0, message: '正在检查 IDV Login 更新…' })
    const state = await inspect(context.entry, context.directory, userData, signal)
    const release = state.release
    if (!release) throw new Error('暂未找到可用的 IDV Login Windows 安装包')
    total = release.asset.size
    const install = state.install
    if (install && install.version === null) {
      throw new Error('已找到 IDV Login 安装目录，但无法确认当前版本；为避免误覆盖或降级，已停止更新。请检查安装目录中的程序文件。')
    }
    if (install?.version && !isIdentityVNewerVersion(release.version.text, install.version)) {
      emit({
        phase: 'done',
        progress: 1,
        downloadedBytes: 0,
        totalBytes: 0,
        message: `已是最新版本 ${install.version}`
      })
      return
    }

    emit({
      phase: 'downloading',
      progress: 0,
      downloadedBytes: 0,
      totalBytes: total,
      message: install
        ? `正在下载 IDV Login ${release.version.text}…`
        : `未检测到已安装版本，正在下载 IDV Login ${release.version.text}…`
    })
    const installer = await ensureInstaller(release, userData, signal, report)
    throwIfAborted(signal)
    // Verify once more immediately before opening so a changed cache file is
    // never handed to the Windows shell.
    await verifyCachedInstaller(
      installer,
      release.asset.size,
      release.asset.sha256,
      signal,
      '安装包在打开前校验失败，已保留缓存以便重新下载'
    )
    throwIfAborted(signal)
    if (mode === 'preDownload') {
      emit({
        phase: 'done',
        progress: 1,
        downloadedBytes: release.asset.size,
        totalBytes: release.asset.size,
        message: '安装包已下载并校验，可在更新页打开官方安装程序'
      })
      return
    }
    await openCachedInstaller(installer)
    emit({
      phase: 'done',
      progress: 1,
      downloadedBytes: release.asset.size,
      totalBytes: release.asset.size,
      message: '已打开官方安装程序；安装完成后重新检查即可（下载完成不等于安装完成）'
    })
    log(`identityV: opened verified installer ${installer}`)
  } catch (error) {
    if (signal.aborted) {
      emit({
        phase: 'paused',
        progress: total > 0 ? Math.min(1, downloaded / total) : 0,
        downloadedBytes: downloaded,
        totalBytes: total,
        message: '已取消；已下载的部分已保留，可继续'
      })
    } else {
      emit({
        phase: 'error',
        progress: total > 0 ? Math.min(1, downloaded / total) : 0,
        downloadedBytes: downloaded,
        totalBytes: total,
        message: (error as Error).message || '更新失败'
      })
    }
    throw error
  }
}

const targetLocks = new Map<string, Promise<void>>()

async function withTargetLock<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = targetLocks.get(key) ?? Promise.resolve()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const tail = previous.catch(() => undefined).then(() => gate)
  targetLocks.set(key, tail)
  try {
    await previous.catch(() => undefined)
    return await task()
  } finally {
    release()
    if (targetLocks.get(key) === tail) targetLocks.delete(key)
  }
}

async function verifyCachedInstaller(
  installer: string,
  size: number,
  sha256: string,
  signal: AbortSignal | undefined,
  failureMessage: string
): Promise<void> {
  if (!await verifyFile(installer, size, sha256, signal)) {
    throw new Error(failureMessage)
  }
}

/** Open a file that was verified from the trusted cache; never downloads. */
async function openCachedInstaller(installer: string): Promise<void> {
  const failure = await shell.openPath(installer)
  if (failure) throw new Error(`无法打开官方安装程序：${failure}`)
}

async function ensureInstaller(
  release: IdentityVRelease,
  userData: string,
  signal: AbortSignal,
  report: (done: number, total: number) => void
): Promise<string> {
  const root = cacheDirectory(userData)
  await fs.mkdir(root, { recursive: true })
  const final = join(root, identityVInstallerFileName(release))
  return withTargetLock(final, async () => {
    throwIfAborted(signal)
    const { size, sha256 } = release.asset
    if (await verifyFile(final, size, sha256, signal)) {
      report(size, size)
      return final
    }
    await removeIfNotRegularFile(final)
    await removeFile(final)
    const part = `${final}.part`
    // A complete, valid partial package is published without touching the
    // network; this is the path that resumes a task after a restart.
    if (await verifyFile(part, size, sha256, signal)) {
      await fs.rename(part, final)
      await writeCachedRelease(release, userData)
      report(size, size)
      return final
    }
    await removeIfNotRegularFile(part)
    const existingPart = await fileSize(part)
    if (existingPart !== null && existingPart > size) await removeFile(part)

    let attempt = 0
    for (;;) {
      throwIfAborted(signal)
      try {
        await downloadToPart(release, part, signal, report)
      } catch (error) {
        throwIfAborted(signal)
        if (isAbortError(error)) throw error
        if (error instanceof ResetDownloadError) {
          await removeFile(part)
          attempt++
          if (attempt >= MAX_DOWNLOAD_ATTEMPTS) throw new Error(`下载安装包失败：${error.message}`)
          continue
        }
        if (error instanceof RetryableDownloadError && attempt < MAX_DOWNLOAD_ATTEMPTS - 1) {
          attempt++
          log(`identityV: download retry ${attempt}/${MAX_DOWNLOAD_ATTEMPTS - 1}: ${error.message}`)
          await delay(RETRY_DELAY_MS * attempt, signal)
          continue
        }
        if (error instanceof RetryableDownloadError) {
          throw new Error(`下载安装包失败：${error.message}。已保留未完成的数据，可稍后继续。`)
        }
        if (error instanceof FatalDownloadError) throw new Error(error.message)
        throw new Error(`下载安装包失败：${(error as Error).message}`)
      }
      throwIfAborted(signal)
      if (await verifyFile(part, size, sha256, signal)) {
        await fs.rename(part, final)
        await writeCachedRelease(release, userData)
        report(size, size)
        log(`identityV: verified installer ready at ${final}`)
        return final
      }
      await removeFile(part)
      attempt++
      log(`identityV: installer digest mismatch (attempt ${attempt})`)
      if (attempt >= MAX_DOWNLOAD_ATTEMPTS) {
        throw new Error('安装包校验失败（SHA-256 不匹配），请稍后重试')
      }
    }
  })
}

async function requestAsset(url: string, start: number, signal: AbortSignal): Promise<Response> {
  let current = new URL(url)
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    if (redirects > 0 && !isAllowedIdentityVAssetRedirect(current)) {
      throw new FatalDownloadError('安装包下载被重定向到不受信任的地址')
    }
    const headers: Record<string, string> = {
      accept: 'application/octet-stream',
      'user-agent': USER_AGENT
    }
    if (start > 0) headers.Range = `bytes=${start}-`
    let response: Response
    try {
      response = await fetchWithHeaderTimeout(
        current,
        { headers, redirect: 'manual' },
        signal,
        HEADER_TIMEOUT_MS
      )
    } catch (error) {
      throwIfAborted(signal)
      throw new RetryableDownloadError(`连接下载服务器失败：${(error as Error).message}`)
    }
    if (![301, 302, 303, 307, 308].includes(response.status)) return response
    const location = response.headers.get('location')
    await response.body?.cancel().catch(() => undefined)
    if (!location) throw new FatalDownloadError('下载重定向缺少目标地址')
    let next: URL
    try {
      next = new URL(location, current)
    } catch {
      throw new FatalDownloadError('下载重定向地址无效')
    }
    if (!isAllowedIdentityVAssetRedirect(next)) {
      throw new FatalDownloadError('安装包下载被重定向到不受信任的地址')
    }
    current = next
  }
  throw new FatalDownloadError('安装包下载重定向次数过多')
}

function headerNumber(value: string | null): number | null {
  if (!value || !/^\d+$/.test(value)) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : null
}

async function readChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal
): Promise<ReadableStreamReadResult<Uint8Array>> {
  throwIfAborted(signal)
  let timedOut = false
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true
      void reader.cancel().catch(() => undefined)
      reject(new Error('下载响应停滞'))
    }, IDLE_TIMEOUT_MS)
  })
  try {
    return await Promise.race([reader.read(), timeout])
  } catch (error) {
    throwIfAborted(signal)
    if (timedOut) throw new RetryableDownloadError('下载响应停滞，已保留未完成的数据')
    if (error instanceof RetryableDownloadError) throw error
    throw new RetryableDownloadError(`下载连接中断：${(error as Error).message}`)
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function downloadToPart(
  release: IdentityVRelease,
  part: string,
  signal: AbortSignal,
  report: (done: number, total: number) => void
): Promise<void> {
  const { size, sha256, url, name } = release.asset
  if (url !== identityVAssetUrl(release.tag, name)) {
    throw new FatalDownloadError('安装包下载地址不是受信任的 GitHub 地址')
  }
  let start = await fileSize(part) ?? 0
  if (start > size) {
    await removeFile(part)
    start = 0
  }
  if (start === size) {
    if (await verifyFile(part, size, sha256, signal)) return
    await removeFile(part)
    start = 0
  }

  const response = await requestAsset(url, start, signal)
  let begin = start
  if (response.status === 416) {
    await response.body?.cancel().catch(() => undefined)
    if (start > 0) throw new ResetDownloadError('服务端要求从零重新下载')
    throw new FatalDownloadError('下载服务器拒绝了安装包请求')
  }
  if (response.status === 206) {
    const range = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(response.headers.get('content-range') ?? '')
    const first = range ? headerNumber(range[1]) : null
    const last = range ? headerNumber(range[2]) : null
    const full = range ? headerNumber(range[3]) : null
    const length = headerNumber(response.headers.get('content-length'))
    if (first !== start || last === null || full !== size || last < first || last >= full ||
        (length !== null && length !== last - first + 1)) {
      await response.body?.cancel().catch(() => undefined)
      throw new ResetDownloadError('下载服务器返回了无效的分段范围')
    }
  } else if (response.status === 200) {
    const length = headerNumber(response.headers.get('content-length'))
    if (length !== null && length !== size) {
      await response.body?.cancel().catch(() => undefined)
      throw new FatalDownloadError('安装包下载长度与发行信息不符')
    }
    // The server ignored Range. Discard the local prefix and write the full
    // response from the beginning.
    if (start > 0) begin = 0
  } else {
    const status = response.status
    await response.body?.cancel().catch(() => undefined)
    if (status === 408 || status === 425 || status === 429 || status >= 500) {
      throw new RetryableDownloadError(`下载服务器暂时不可用（HTTP ${status}）`)
    }
    throw new FatalDownloadError(`下载安装包失败：HTTP ${status}`)
  }
  if (!response.body) throw new RetryableDownloadError('下载服务器没有返回安装包内容')

  let handle: Awaited<ReturnType<typeof fs.open>> | null = null
  const reader = response.body.getReader()
  const cancelReader = (): void => {
    void reader.cancel().catch(() => undefined)
  }
  signal.addEventListener('abort', cancelReader, { once: true })
  try {
    handle = await fs.open(part, begin === 0 ? 'w+' : 'r+')
    const stat = await handle.stat()
    if (stat.size < begin) throw new ResetDownloadError('未完成的数据长度小于续传位置')
    await handle.truncate(begin)
    if (begin === 0) report(0, size)
    let position = begin
    for (;;) {
      throwIfAborted(signal)
      const { done, value } = await readChunk(reader, signal)
      if (done) break
      if (!value || value.byteLength === 0) continue
      if (position + value.byteLength > size) {
        await reader.cancel().catch(() => undefined)
        throw new FatalDownloadError('安装包响应超过声明大小')
      }
      let offset = 0
      while (offset < value.byteLength) {
        const { bytesWritten } = await handle.write(value, offset, value.byteLength - offset, position + offset)
        if (bytesWritten <= 0) throw new Error('无法写入安装包缓存')
        offset += bytesWritten
      }
      position += value.byteLength
      report(position, size)
    }
    if (position !== size) {
      throw new RetryableDownloadError('下载连接提前结束，已保留未完成的数据')
    }
    await handle.sync()
  } finally {
    signal.removeEventListener('abort', cancelReader)
    if (handle) await handle.close().catch(() => undefined)
  }
}
