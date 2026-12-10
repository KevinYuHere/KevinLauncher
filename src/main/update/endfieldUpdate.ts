import { promises as fs } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import type { UpdateInfo, UpdateStatus } from '@shared/types'
import { compareVersions } from '@shared/version'
import { requireDiskSpace } from '../services/diskSpace'
import { verifiedDownload } from '../services/downloader'
import { runTaskProcess } from '../services/taskProcess'
import { hpatchzArgs } from './hoyoPatchArgs'
import {
  getEndfieldRelease,
  type EndfieldPackage,
  type EndfieldPatch,
  type EndfieldRelease
} from './endfieldApi'
import {
  endfieldRecoveryPending,
  finishEndfieldCommit,
  createEndfieldCommit,
  endfieldExtractDir,
  endfieldStageDir,
  endfieldWorkDir,
  endfieldCleanupPackagePath,
  readEndfieldCommitTarget,
  type EndfieldCommitCleanup
} from './endfieldCommit'
import {
  applyEndfieldVfsManifest,
  loadEndfieldPatchManifest,
  readEndfieldDeleteList,
  stageEndfieldStaticFiles
} from './endfieldManifest'
import {
  endfieldPackageGroups,
  ensureEndfieldPackageDirectory,
  missingEndfieldPackageBytes,
  downloadEndfieldPackages,
  endfieldPackageDirectory,
  validateEndfieldPackages
} from './endfieldPackages'
import { extractHoYoArchive, gameArchiveBytes } from './hoyoArchive'
import {
  endfieldPreDownloadComplete,
  readEndfieldPreDownloadState,
  writeEndfieldPreDownloadState
} from './endfieldState'
import {
  endfieldMissing,
  endfieldPath,
  inspectEndfieldInstallation,
  readEndfieldVersionAt,
  requireEndfieldDirectory,
  type EndfieldInstallation
} from './endfieldPaths'
import { extractZip } from './zipAes'
import type { NativeGameUpdateContext } from './nativeGameUpdate'
import {
  applyNativeDetailOutcome,
  nativeDetailKey,
  resolveNativeCheck,
  scanNativeUpdateDetail,
  type NativeDetailOutcome,
  type NativeUpdateCheckOptions
} from './nativeUpdateCheck'

const ENDFIELD_GAME = 'endfield'
const PROGRESS_INTERVAL_MS = 250

/**
 * Native archive operations used after the package volumes are downloaded.
 * The production implementation is the repository's Windows archive helper,
 * which reads ZIP64 and manifest-ordered split volumes without joining them in
 * JavaScript. Tests may inject a controlled reader for format-edge cases.
 */
export interface EndfieldArchiveTools {
  measure(paths: readonly string[], destination: string, signal: AbortSignal): Promise<number>
  extract(paths: readonly string[], destination: string, signal: AbortSignal): Promise<void>
}

const nativeArchiveTools: EndfieldArchiveTools = {
  measure: (paths, destination, signal) => gameArchiveBytes([...paths], destination, signal),
  extract: (paths, destination, signal) => extractHoYoArchive([...paths], destination, signal)
}

export interface EndfieldUpdateOverrides {
  /** Test seam / explicit hpatchz location; the production caller omits this. */
  hpatchzPath?: string
  applyPatch?: (baseFile: string, diffFile: string, outFile: string, signal: AbortSignal) => Promise<void>
  /** Test seam for the native multi-volume archive reader. */
  archive?: Partial<EndfieldArchiveTools>
}

interface Reporter {
  (status: Partial<UpdateStatus>, force?: boolean): void
}

function createReporter(context: NativeGameUpdateContext): Reporter {
  let last = 0
  return (status, force = false) => {
    if (context.signal.aborted) return
    const now = Date.now()
    if (!force && now - last < PROGRESS_INTERVAL_MS) return
    last = now
    context.onProgress({ mode: context.mode, ...status })
  }
}

function baseInfo(): UpdateInfo {
  return {
    game: ENDFIELD_GAME,
    currentVersion: null,
    latestVersion: null,
    preDownloadVersion: null,
    hasUpdate: false,
    supported: true,
    mainSizeBytes: 0,
    preDownloadSizeBytes: 0
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export type EndfieldUpdateCheckOptions = NativeUpdateCheckOptions

export async function getEndfieldUpdateInfo(
  directory: string,
  signalOrOptions?: AbortSignal | NativeUpdateCheckOptions,
  maybeOptions?: NativeUpdateCheckOptions
): Promise<UpdateInfo> {
  const info = baseInfo()
  let signal: AbortSignal | undefined
  let detail = false
  let fresh = false
  try {
    const check = resolveNativeCheck(signalOrOptions, maybeOptions)
    signal = check.signal
    detail = check.options.detail === true
    fresh = check.options.fresh === true
  } catch (error) {
    info.supported = false
    info.message = errorMessage(error)
    return info
  }
  try {
    if (!directory?.trim()) throw new Error('请先设置游戏安装目录')
    signal?.throwIfAborted()
    const gameDir = await requireEndfieldDirectory(directory)
    // A valid journal already carries the verified target version. Report it
    // before any release lookup so a fully offline installation can discover
    // and manually resume the transaction. A malformed record throws and fails
    // the whole check closed instead of being presented as "no update".
    const pending = await readEndfieldCommitTarget(gameDir)
    if (pending) {
      info.hasUpdate = true
      info.latestVersion = pending.version
      info.message = '上次更新中断，继续更新后可启动游戏'
      const liveVersion = await readEndfieldVersionAt(gameDir, pending.config)
      if (liveVersion) info.currentVersion = liveVersion
      try {
        info.currentVersion = (await inspectEndfieldInstallation(gameDir)).localVersion
      } catch {
        /* the journal still blocks playing; version display is best effort */
      }
      if (liveVersion && compareVersions(pending.version, liveVersion) < 0) {
        info.supported = false
        info.hasUpdate = false
        info.latestVersion = null
        info.message = '终末地更新提交记录的目标版本低于已安装版本，已阻止写入'
      }
      return info
    }

    const installation = await inspectEndfieldInstallation(gameDir)
    info.currentVersion = installation.localVersion
    const release = await getEndfieldRelease(installation.channel, installation.localVersion, signal)
    signal?.throwIfAborted()
    info.latestVersion = release.version || null
    const newer = !!release.version &&
      compareVersions(installation.localVersion, release.version) < 0
    const hasPackage = (release.patch?.parts.length ?? 0) > 0 || release.full.length > 0
    info.hasUpdate = release.action === 1 && newer && hasPackage
    if (newer) {
      info.mainSizeBytes = release.patch?.parts.length
        ? release.patch.size
        : release.full.reduce((sum, part) => sum + part.size, 0)
    }

    const pre = release.prePatch
    const preNewer = !!pre?.version &&
      compareVersions(installation.localVersion, pre.version) < 0
    if (pre && preNewer) {
      info.preDownloadVersion = pre.version ?? null
      info.preDownloadSizeBytes = pre.size
      info.preDownloadFinished = await endfieldPreDownloadComplete(gameDir, pre.version!, pre.parts)
    }

    if (info.hasUpdate) info.message = `可更新至 ${release.version}`
    else if (release.action === 1 && newer && !hasPackage) {
      info.message = '暂无可用更新包（请使用官方启动器更新）'
    } else if (info.preDownloadVersion) info.message = `可预下载 ${info.preDownloadVersion}`
    else info.message = '已是最新版本'

    if (detail) {
      const outcome = await endfieldDetailOutcome(
        gameDir, installation.localVersion, release, signal, fresh
      )
      if (outcome) applyNativeDetailOutcome(info, outcome)
    }
  } catch (error) {
    info.supported = false
    info.hasUpdate = false
    info.message = signal?.aborted ? '已取消' : errorMessage(error)
  }
  return info
}

function endfieldPartsMatch(
  recorded: readonly { name: string; size: number; md5: string }[],
  expected: readonly EndfieldPackage[]
): boolean {
  if (recorded.length !== expected.length) return false
  const byName = new Map(recorded.map((part) => [part.name.toLowerCase(), part]))
  return expected.every((part) => {
    const match = byName.get(part.name.toLowerCase())
    return !!match && match.size === part.size &&
      match.md5.toLowerCase() === part.md5.toLowerCase()
  })
}

function endfieldPackageFingerprint(parts: readonly EndfieldPackage[]): string[] {
  return parts.map((part) => `${part.name.toLowerCase()}:${part.size}:${part.md5.toLowerCase()}`)
}

/**
 * Remaining network bytes for package volumes. This mirrors `downloadFile`:
 * a finished volume is reused only after size + MD5 match, a shorter `.part`
 * keeps its prefix, and a complete `.part` is verified once and then reused
 * instead of being downloaded again.
 */
async function endfieldRemainingBytes(
  directory: string,
  parts: readonly EndfieldPackage[],
  signal: AbortSignal
): Promise<number> {
  signal.throwIfAborted()
  // The detailed check is read-only and must not create the cache directory.
  // When the directory does not exist yet, every volume still needs its full
  // download. A reparse point or an unreadable path remains an error.
  const cache = await fs.lstat(directory).catch((error) => {
    if (endfieldMissing(error)) return null
    throw error
  })
  if (!cache) return parts.reduce((sum, part) => sum + part.size, 0)
  if (cache.isSymbolicLink() || !cache.isDirectory()) {
    throw new Error('更新包缓存目录无效')
  }
  let missing = 0
  for (const part of parts) {
    signal.throwIfAborted()
    const final = await endfieldPath(directory, part.name)
    if (await verifiedDownload(final, part.size, part.md5)) {
      signal.throwIfAborted()
      continue
    }
    const pending = await endfieldPath(directory, part.name + '.part')
    const partial = await fs.stat(pending).then(
      (stat) => stat.isFile() && !stat.isSymbolicLink() ? stat.size : 0,
      (error) => {
        if (endfieldMissing(error)) return 0
        throw error
      }
    )
    if (partial === part.size && await verifiedDownload(pending, part.size, part.md5)) {
      signal.throwIfAborted()
      continue
    }
    signal.throwIfAborted()
    missing += partial > 0 && partial < part.size ? part.size - partial : part.size
  }
  return missing
}

/**
 * Detailed check for the update page: reuse the exact package cache the real
 * downloader checks (size + MD5, plus resumable `.part` prefixes) instead of
 * merely trusting a pre-download record. No remote manifest is read here; the
 * package list already carries everything the download phase needs.
 */
async function endfieldDetailOutcome(
  gameDir: string,
  localVersion: string,
  release: EndfieldRelease,
  signal: AbortSignal | undefined,
  fresh: boolean
): Promise<NativeDetailOutcome | undefined> {
  const patch = release.patch && release.patch.parts.length > 0 ? release.patch : null
  const mainParts = patch ? patch.parts : release.full
  const mainKind: 'patch' | 'full' = patch ? 'patch' : 'full'
  const pre = release.prePatch
  const preNewer = !!pre?.version && compareVersions(localVersion, pre.version) < 0
  const key = nativeDetailKey(ENDFIELD_GAME, gameDir, [
    localVersion,
    release.action,
    release.version,
    mainKind,
    endfieldPackageFingerprint(mainParts),
    preNewer ? [pre!.version, endfieldPackageFingerprint(pre!.parts)] : null
  ])
  return scanNativeUpdateDetail(key, gameDir, fresh, signal, async (scanSignal) => {
    const out: NativeDetailOutcome = {}
    if (release.action === 1 && release.version &&
        compareVersions(localVersion, release.version) < 0 && mainParts.length > 0) {
      const directory = await endfieldPackageDirectory(gameDir, release.version, mainKind, mainParts)
      out.mainRemainingBytes = await endfieldRemainingBytes(directory, mainParts, scanSignal)
    }
    if (preNewer && pre) {
      const directory = await endfieldPackageDirectory(gameDir, pre.version!, 'patch', pre.parts)
      const remaining = await endfieldRemainingBytes(directory, pre.parts, scanSignal)
      out.preDownloadRemainingBytes = remaining
      const state = await readEndfieldPreDownloadState(gameDir, pre.version!)
      const expectedDirectory = relative(gameDir, directory).replace(/\\/g, '/').toLowerCase()
      const matches = !!state &&
        state.version === pre.version &&
        state.packageDir.toLowerCase() === expectedDirectory &&
        endfieldPartsMatch(state.parts, pre.parts)
      out.preDownloadFinished = matches && remaining === 0
      if (state && matches && remaining > 0) {
        out.message = '预下载完成标记与本地缓存不一致，请重新预下载以修复缺失内容'
      } else if (state && !matches) {
        out.message = '预下载记录与官方清单不一致，请重新预下载'
      }
    }
    return out
  })
}

async function hpatchzExecutable(override?: string): Promise<string> {
  if (override) return override
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  const candidates = [
    resourcesPath ? join(resourcesPath, 'hpatchz.exe') : '',
    join(process.cwd(), 'resources', 'hpatchz.exe'),
    join(dirname(process.execPath), 'resources', 'hpatchz.exe')
  ].filter(Boolean)
  for (const candidate of candidates) {
    const stat = await fs.stat(candidate).catch(() => null)
    if (stat?.isFile()) return candidate
  }
  throw new Error('未找到 hpatchz.exe，无法应用终末地增量补丁')
}

async function defaultApplyPatch(
  baseFile: string,
  diffFile: string,
  outFile: string,
  signal: AbortSignal,
  overrides: EndfieldUpdateOverrides
): Promise<void> {
  if (overrides.applyPatch) {
    await overrides.applyPatch(baseFile, diffFile, outFile, signal)
    return
  }
  const executable = await hpatchzExecutable(overrides.hpatchzPath)
  await runTaskProcess(executable, hpatchzArgs(baseFile, diffFile, outFile), { signal })
}

async function directoryBytes(directory: string, signal: AbortSignal): Promise<number> {
  let total = 0
  for await (const entry of await fs.opendir(directory)) {
    signal.throwIfAborted()
    const path = join(directory, entry.name)
    if (entry.isDirectory()) total += await directoryBytes(path, signal)
    else if (entry.isFile()) total += (await fs.stat(path)).size
    else throw new Error('更新暂存目录包含非普通文件：' + path)
  }
  return total
}

async function assertFullStage(stageDir: string): Promise<void> {
  const executable = await endfieldPath(stageDir, 'Endfield.exe')
  const exe = await fs.lstat(executable).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  })
  if (!exe || !exe.isFile() || exe.isSymbolicLink()) {
    throw new Error('完整安装包缺少 Endfield.exe')
  }
}

interface PackageDownload {
  directory: string
  relativeDirectory: string
}

async function acquirePackages(
  gameDir: string,
  targetVersion: string,
  kind: 'patch' | 'full',
  parts: EndfieldPatch['parts'],
  signal: AbortSignal,
  report: Reporter,
  message: string
): Promise<PackageDownload> {
  validateEndfieldPackages(parts)
  const directory = await ensureEndfieldPackageDirectory(gameDir, targetVersion, kind, parts)
  const missing = await missingEndfieldPackageBytes(directory, parts, signal)
  await requireDiskSpace([{ path: directory, bytes: missing }])
  const total = parts.reduce((sum, part) => sum + part.size, 0)
  report({
    phase: 'downloading',
    progress: 0,
    downloadedBytes: 0,
    totalBytes: total,
    message
  }, true)
  await downloadEndfieldPackages({
    directory,
    parts,
    signal,
    onProgress: (downloaded, count) => report({
      phase: 'downloading',
      progress: count > 0 ? downloaded / count : 0,
      downloadedBytes: downloaded,
      totalBytes: count,
      message
    })
  })
  report({
    phase: 'downloading',
    progress: 1,
    downloadedBytes: total,
    totalBytes: total,
    message: '更新包校验完成'
  }, true)
  return { directory, relativeDirectory: relative(gameDir, directory).replace(/\\/g, '/') }
}

async function cleanupFor(
  gameDir: string,
  targetVersion: string,
  currentDirectory: string
): Promise<EndfieldCommitCleanup> {
  const packages = new Set<string>([endfieldCleanupPackagePath(gameDir, currentDirectory)])
  const pre = await readEndfieldPreDownloadState(gameDir, targetVersion)
  if (pre) packages.add(pre.packageDir)
  return { packages: [...packages], preVersion: targetVersion }
}

interface ExtractRequest {
  targetDir: string
  packageDirectory: string
  parts: EndfieldPatch['parts']
  patch: EndfieldPatch | null
  signal: AbortSignal
  report: Reporter
  overrides: EndfieldUpdateOverrides
}

async function requireRealDirectory(directory: string): Promise<void> {
  const stat = await fs.lstat(directory)
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error('终末地更新解压目录不是实体目录：' + directory)
  }
}

/**
 * Hypergryph ships split ZIP volumes whose entries are larger than 4 GiB and
 * may be ZIP64. The Windows archive helper receives the manifest-ordered volume
 * paths and reads them as one seekable stream, so no joined multi-gigabyte copy
 * is created and no 64-bit offset is parsed in JavaScript. The preflight pass
 * uses the same reader to reject out-of-range entries and to obtain the
 * uncompressed size for the free-space check before the first write.
 *
 * Legacy WinZip AES payloads (`cd_key`) still use the local streamed decoder,
 * which is the only route that owns the AES password. It receives the same
 * ordered volumes and presents them as one virtual stream, so it does not
 * create a joined copy either.
 */
async function extractEndfieldPackages(request: ExtractRequest): Promise<void> {
  const groups = endfieldPackageGroups(request.parts)
  if (groups.length !== 1) {
    throw new Error('终末地安装包包含多个独立归档，暂不支持自动更新')
  }
  await fs.mkdir(request.targetDir, { recursive: true })
  await requireRealDirectory(request.targetDir)
  request.report({
    phase: 'extracting',
    progress: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    message: '正在解压更新包…'
  }, true)

  // The group is rebuilt from the official volume names, so `.001`, `.002`, …
  // are concatenated in archive order even if the API array is shuffled.
  const paths: string[] = []
  for (const part of groups[0].parts) {
    paths.push(await endfieldPath(request.packageDirectory, part.name))
  }

  if (request.patch?.cdKey) {
    await extractZip({
      volumes: paths,
      destDir: request.targetDir,
      password: request.patch.cdKey,
      signal: request.signal,
      beforeExtract: (size) => requireDiskSpace([{ path: request.targetDir, bytes: size }]),
      onProgress: (extracted, total) => request.report({
        phase: 'extracting',
        progress: total > 0 ? extracted / total : 0,
        downloadedBytes: extracted,
        totalBytes: total,
        message: '正在解压更新包…'
      })
    })
    return
  }

  const archive: EndfieldArchiveTools = { ...nativeArchiveTools, ...request.overrides.archive }
  const uncompressed = await archive.measure(paths, request.targetDir, request.signal)
  await requireDiskSpace([{ path: request.targetDir, bytes: uncompressed }])
  request.signal.throwIfAborted()
  await archive.extract(paths, request.targetDir, request.signal)
  request.report({
    phase: 'extracting',
    progress: 1,
    downloadedBytes: uncompressed,
    totalBytes: uncompressed,
    message: '更新包解压完成'
  }, true)
}

async function runPreDownload(
  installation: EndfieldInstallation,
  release: EndfieldRelease,
  signal: AbortSignal,
  report: Reporter
): Promise<void> {
  const pre = release.prePatch
  if (!pre || pre.parts.length === 0) throw new Error('当前没有可预下载的版本')
  if (!pre.version) throw new Error('预下载版本号缺失')
  if (compareVersions(installation.localVersion, pre.version) >= 0) {
    report({ phase: 'done', progress: 1, downloadedBytes: 0, totalBytes: 0, message: '已是最新版本' }, true)
    return
  }
  const download = await acquirePackages(
    installation.directory,
    pre.version,
    'patch',
    pre.parts,
    signal,
    report,
    `正在预下载 ${pre.version}…`
  )
  signal.throwIfAborted()
  await writeEndfieldPreDownloadState(
    installation.directory,
    pre.version,
    download.relativeDirectory,
    pre.parts
  )
  const total = pre.parts.reduce((sum, part) => sum + part.size, 0)
  report({
    phase: 'done',
    progress: 1,
    downloadedBytes: total,
    totalBytes: total,
    message: `预下载完成：${pre.version}`
  }, true)
}

async function runFormalUpdate(
  installation: EndfieldInstallation,
  release: EndfieldRelease,
  signal: AbortSignal,
  report: Reporter,
  overrides: EndfieldUpdateOverrides
): Promise<void> {
  const targetVersion = release.version
  if (!targetVersion || release.action !== 1 ||
      compareVersions(installation.localVersion, targetVersion) >= 0) {
    report({ phase: 'done', progress: 1, downloadedBytes: 0, totalBytes: 0, message: '已是最新版本' }, true)
    return
  }
  const patch = release.patch && release.patch.parts.length > 0 ? release.patch : null
  const parts = patch ? patch.parts : release.full
  if (parts.length === 0) throw new Error('暂无可用更新包（请使用官方启动器更新）')
  const kind: 'patch' | 'full' = patch ? 'patch' : 'full'
  const download = await acquirePackages(
    installation.directory,
    targetVersion,
    kind,
    parts,
    signal,
    report,
    patch ? '正在下载增量更新包…' : '正在下载完整更新包…'
  )
  const cleanup = await cleanupFor(installation.directory, targetVersion, download.directory)
  let committed = false
  try {
    const work = await endfieldWorkDir(installation.directory)
    await fs.rm(work, { recursive: true, force: true })
    await fs.mkdir(work, { recursive: true })
    // Re-check after mkdir: a junction must not redirect the transaction.
    await endfieldWorkDir(installation.directory)

    if (patch) {
      const extract = await endfieldExtractDir(installation.directory)
      const stage = await endfieldStageDir(installation.directory)
      await fs.mkdir(extract, { recursive: true })
      await fs.mkdir(stage, { recursive: true })
      await requireRealDirectory(extract)
      await requireRealDirectory(stage)
      await extractEndfieldPackages({
        targetDir: extract,
        packageDirectory: download.directory,
        parts,
        patch,
        signal,
        report,
        overrides
      })
      const manifest = await loadEndfieldPatchManifest({
        extractDir: extract,
        targetVersion,
        patch,
        signal
      })
      const deletions = await readEndfieldDeleteList(extract)
      const extractedBytes = await directoryBytes(extract, signal)
      const vfsBytes = manifest.files.reduce(
        (sum, node) => node.local_path || node.patch?.length ? sum + node.size : sum,
        0
      )
      await requireDiskSpace([{ path: stage, bytes: extractedBytes + vfsBytes }])
      report({
        phase: 'extracting',
        progress: 0,
        downloadedBytes: 0,
        totalBytes: extractedBytes + vfsBytes,
        message: '正在应用增量补丁…'
      }, true)
      await stageEndfieldStaticFiles(extract, stage, signal)
      await applyEndfieldVfsManifest({
        extractDir: extract,
        gameDir: installation.directory,
        stageDir: stage,
        manifest,
        signal,
        applyPatch: (base, diff, out) => defaultApplyPatch(base, diff, out, signal, overrides),
        onProgress: (done, total) => report({
          phase: 'extracting',
          progress: total > 0 ? done / total : 0,
          downloadedBytes: done,
          totalBytes: total,
          message: '正在应用增量补丁…'
        })
      })
      if (await readEndfieldVersionAt(stage, installation.configRelative) !== targetVersion) {
        throw new Error('更新包中的游戏版本与目标版本不符')
      }
      report({
        phase: 'extracting',
        progress: 0,
        downloadedBytes: 0,
        totalBytes: 0,
        message: '正在校验更新文件…'
      }, true)
      await createEndfieldCommit(installation.directory, {
        version: targetVersion,
        config: installation.configRelative,
        deletions,
        cleanup,
        signal,
        onHashProgress: (done, total) => report({
          phase: 'extracting',
          progress: total > 0 ? done / total : 0,
          downloadedBytes: done,
          totalBytes: total,
          message: '正在校验更新文件…'
        })
      })
    } else {
      const stage = await endfieldStageDir(installation.directory)
      await fs.mkdir(stage, { recursive: true })
      await requireRealDirectory(stage)
      await extractEndfieldPackages({
        targetDir: stage,
        packageDirectory: download.directory,
        parts,
        patch: null,
        signal,
        report,
        overrides
      })
      if (await readEndfieldVersionAt(stage, installation.configRelative) !== targetVersion) {
        throw new Error('更新包中的游戏版本与目标版本不符')
      }
      await assertFullStage(stage)
      report({
        phase: 'extracting',
        progress: 0,
        downloadedBytes: 0,
        totalBytes: 0,
        message: '正在校验更新文件…'
      }, true)
      await createEndfieldCommit(installation.directory, {
        version: targetVersion,
        config: installation.configRelative,
        cleanup,
        signal,
        onHashProgress: (done, total) => report({
          phase: 'extracting',
          progress: total > 0 ? done / total : 0,
          downloadedBytes: done,
          totalBytes: total,
          message: '正在校验更新文件…'
        })
      })
    }

    report({
      phase: 'extracting',
      progress: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      message: '正在提交已验证的游戏文件…'
    }, true)
    const finished = await finishEndfieldCommit(
      installation.directory,
      signal,
      (completed, total) => report({
        phase: 'extracting',
        progress: total > 0 ? completed / total : 0,
        downloadedBytes: completed,
        totalBytes: total,
        message: '正在提交已验证的游戏文件…'
      })
    )
    if (!finished) throw new Error('缺少终末地更新提交记录')
    committed = true
    if (await readEndfieldVersionAt(installation.directory, installation.configRelative) !== targetVersion) {
      throw new Error('更新完成后游戏版本与目标版本不符')
    }
    // The transaction is complete and the journal is gone. Only now is it safe
    // to surface a cancellation requested while files were being swapped.
    signal.throwIfAborted()
    const total = parts.reduce((sum, part) => sum + part.size, 0)
    report({
      phase: 'done',
      progress: 1,
      downloadedBytes: total,
      totalBytes: total,
      message: '更新完成'
    }, true)
  } finally {
    const pending = await endfieldRecoveryPending(installation.directory).catch(() => true)
    if (!pending && !committed) {
      await fs.rm(await endfieldWorkDir(installation.directory), { recursive: true, force: true })
        .catch(() => undefined)
    }
  }
}

/**
 * Native Endfield update entry point.
 *
 * The function owns pre-download staging, package verification/reuse, split-ZIP
 * extraction, HDiff application, the transactional commit and cancellation. It
 * never downloads game data in tests or in the update-info path.
 */
export async function runEndfieldUpdate(
  context: NativeGameUpdateContext,
  overrides: EndfieldUpdateOverrides = {}
): Promise<void> {
  if (!context || typeof context.onProgress !== 'function' || !context.signal) {
    throw new Error('终末地更新上下文无效')
  }
  if (context.mode !== 'update' && context.mode !== 'preDownload') {
    throw new Error('终末地更新模式无效')
  }
  const addon = String(context.entry?.addonId ?? '')
  if (addon && addon !== ENDFIELD_GAME) throw new Error('该应用不是明日方舟：终末地')
  context.signal.throwIfAborted()
  const report = createReporter(context)
  const directory = await requireEndfieldDirectory(context.directory)

  if (await endfieldRecoveryPending(directory)) {
    if (context.mode !== 'update') throw new Error('请先完成上次中断的终末地更新')
    report({
      phase: 'extracting',
      progress: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      message: '正在完成上次中断的更新…'
    }, true)
    const finished = await finishEndfieldCommit(
      directory,
      context.signal,
      (completed, total) => report({
        phase: 'extracting',
        progress: total > 0 ? completed / total : 0,
        downloadedBytes: completed,
        totalBytes: total,
        message: '正在完成上次中断的更新…'
      })
    )
    if (!finished) throw new Error('缺少终末地更新提交记录')
    await inspectEndfieldInstallation(directory)
    context.signal.throwIfAborted()
    report({
      phase: 'done',
      progress: 1,
      downloadedBytes: 0,
      totalBytes: 0,
      message: '已完成上次中断的更新'
    }, true)
    return
  }

  const installation = await inspectEndfieldInstallation(directory)
  const release = await getEndfieldRelease(
    installation.channel,
    installation.localVersion,
    context.signal
  )
  if (context.mode === 'preDownload') {
    await runPreDownload(installation, release, context.signal, report)
  } else {
    await runFormalUpdate(installation, release, context.signal, report, overrides)
  }
}

export { endfieldPackageDirectory, ensureEndfieldPackageDirectory }
