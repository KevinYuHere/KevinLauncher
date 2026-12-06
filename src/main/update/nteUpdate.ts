import { promises as fs } from 'node:fs'
import type { GachaGame, UpdateInfo, UpdateStatus } from '@shared/types'
import { compareVersions } from '@shared/version'
import { requireDiskSpace } from '../services/diskSpace'
import { md5File } from '../services/hash'
import type { NativeGameUpdateContext } from './nativeGameUpdate'
import {
  assertNteGameClosed,
  estimateNtePlan,
  loadNteState,
  nteCachePath,
  nteCacheStatus,
  planNteTarget,
  readLocalNteManifest,
  readNteInstall,
  saveNteState,
  clearNtePredownload,
  type NteInstall,
  type NteLocalManifest,
  type NtePredownloadRecord
} from './nteInstall'
import {
  discoverNtePreRelease,
  discoverNteRelease,
  fetchNteTarget,
  type NteRelease,
  type NteTarget
} from './nteProtocol'
import { downloadNteManifestFiles } from './nteDownload'
import {
  createNteCommit,
  finishNteCommit,
  nteRecoveryPending,
  readNteCommitJournal,
  type NteCommitJournal
} from './nteCommit'
import {
  applyNativeDetailOutcome,
  nativeDetailKey,
  resolveNativeCheck,
  scanNativeUpdateDetail,
  type NativeDetailOutcome,
  type NativeUpdateCheckOptions
} from './nativeUpdateCheck'

const NTE_GAME = 'nte' as GachaGame
const SPACE_RESERVE = 512 * 1024 * 1024

function baseInfo(): UpdateInfo {
  return {
    game: NTE_GAME,
    currentVersion: null,
    latestVersion: null,
    preDownloadVersion: null,
    hasUpdate: false,
    supported: true,
    mainSizeBytes: 0,
    preDownloadSizeBytes: 0
  }
}

function messageFor(release: NteRelease, info: UpdateInfo): string {
  if (info.hasUpdate && info.preDownloadVersion) {
    return `可更新到 ${release.version}，并可预下载 ${info.preDownloadVersion}`
  }
  if (info.hasUpdate) return `发现新版本 ${release.version}`
  if (info.preDownloadVersion) return `可预下载 ${info.preDownloadVersion}`
  return '已是最新版本'
}

/**
 * Cheap update check: metadata plus file sizes/local manifest only. It never
 * hashes the whole installation (the detailed task does that when it writes).
 */
export async function getNteUpdateInfo(
  directory: string,
  signalOrOptions?: AbortSignal | NativeUpdateCheckOptions,
  maybeOptions?: NativeUpdateCheckOptions
): Promise<UpdateInfo> {
  const info = baseInfo()
  let abort: AbortSignal
  let detail = false
  let fresh = false
  let background = false
  try {
    const check = resolveNativeCheck(signalOrOptions, maybeOptions)
    abort = check.signal ?? new AbortController().signal
    detail = check.options.detail === true
    fresh = check.options.fresh === true
    background = check.options.background === true || check.options.detail === false
  } catch (error) {
    info.supported = false
    info.message = (error as Error).message
    return info
  }
  let install: NteInstall
  try {
    install = await readNteInstall(directory, abort)
  } catch (error) {
    info.supported = false
    info.message = (error as Error).message
    return info
  }
  info.currentVersion = install.version
  // A pending journal is entirely local and already carries the authenticated
  // target identity. Report it before any release request so an interrupted
  // transaction can be discovered and completed offline. Corruption throws and
  // is reported as unsupported: never as an ordinary "no update" state.
  let pending: NteCommitJournal | null
  try {
    pending = await readNteCommitJournal(install.root)
  } catch (error) {
    info.supported = false
    info.hasUpdate = false
    info.message = (error as Error).message
    return info
  }
  if (pending) {
    // Replaying a journal below the installed version would replace newer live
    // files with older ones. Treat that as a bad record rather than a fake
    // update; the launch gate still keeps the game closed.
    if (compareVersions(pending.version, install.version) < 0) {
      info.supported = false
      info.hasUpdate = false
      info.message = 'NTE 更新提交日志的目标版本低于已安装版本，已阻止写入'
      return info
    }
    info.latestVersion = pending.version
    // A crash after the version file was written still needs the journal
    // cleanup/verification, so this is a recoverable update even when the
    // installed version already equals the target.
    info.hasUpdate = true
    info.message = '上次更新中断，继续更新后可启动游戏'
    return info
  }

  let release: NteRelease
  try {
    release = await discoverNteRelease(abort)
  } catch (error) {
    info.message = (error as Error).message
    return info
  }
  info.latestVersion = release.version
  info.hasUpdate = compareVersions(install.version, release.version) < 0

  const advertisedPre = release.preDownload
  const preNewer = !!advertisedPre &&
    compareVersions(advertisedPre.version, release.version) > 0 &&
    compareVersions(advertisedPre.version, install.version) > 0
  if (preNewer) info.preDownloadVersion = advertisedPre.version

  if (background) {
    // The home-page check stops after version/branch metadata. It does not
    // fetch a target XML, hash local files or claim a pre-download completed.
    info.message = messageFor(release, info)
    return info
  }
  if (detail) {
    return getNteDetailedInfo(info, install, release, preNewer, abort, fresh)
  }

  let preInstall: NteRelease | null = null
  let preTarget: NteTarget | null = null
  let preLocal: NteLocalManifest | null = null
  let preLocalRead = false
  try {
    const advertised = release.preDownload
    if (advertised && compareVersions(advertised.version, release.version) > 0 &&
        compareVersions(advertised.version, install.version) > 0) {
      preInstall = await discoverNtePreRelease(release, abort)
      if (preInstall) {
        info.preDownloadVersion = preInstall.version
        preTarget = await fetchNteTarget(
          preInstall,
          preInstall.branch,
          preInstall.version,
          preInstall.listHash,
          preInstall.diffHash,
          abort
        )
        preLocal = await readLocalNteManifest(install, abort)
        preLocalRead = true
        const estimate = await estimateNtePlan(install.root, preTarget.manifest, preLocal, abort)
        info.preDownloadSizeBytes = estimate.changedBytes
      }
    }
  } catch (error) {
    if (abort.aborted) throw abort.reason ?? error
    // The main update remains usable; report the pre-download problem in the
    // message instead of pretending a preview exists.
    info.preDownloadVersion = null
    info.preDownloadSizeBytes = 0
    info.message = (error as Error).message
  }

  try {
    let local: NteLocalManifest | null = preLocalRead ? preLocal : null
    if (info.hasUpdate) {
      const target = await fetchNteTarget(
        release,
        release.branch,
        release.version,
        release.listHash,
        release.diffHash,
        abort
      )
      if (!preLocalRead) local = await readLocalNteManifest(install, abort)
      const estimate = await estimateNtePlan(install.root, target.manifest, local, abort)
      info.mainSizeBytes = estimate.changedBytes
      if (estimate.localManifestMissing) {
        info.message = '无法读取官方本地资源清单，预计下载量按较保守的上限显示'
      }
    }
    if (preTarget) {
      const state = await loadNteState(install.root)
      const record = state.state.predownload
      const matches = record?.version === preTarget.version &&
        record.branch === preTarget.branch &&
        record.listHash === preTarget.listHash
      if (matches && record) {
        const estimate = await estimateNtePlan(install.root, preTarget.manifest, preLocal, abort)
        let complete = true
        for (const entry of estimate.changed) {
          if (!(await nteCacheStatus(install.root, entry)).complete) {
            complete = false
            break
          }
        }
        info.preDownloadFinished = complete
        if (!complete) {
          info.message = '预下载完成标记与本地缓存不一致，请重新预下载以修复缺失内容'
        }
      } else {
        info.preDownloadFinished = false
      }
    }
    if (!info.message || info.message === '无法读取官方本地资源清单，预计下载量按较保守的上限显示') {
      info.message = messageFor(release, info)
    }
  } catch (error) {
    if (abort.aborted) throw abort.reason ?? error
    info.message = (error as Error).message
  }
  return info
}

/**
 * Detailed check for the update page. It reuses the same content-addressed
 * cache and `.part` prefix as the download phase, verifies a same-size cache
 * once before counting it (read-only; a running task owns repair), and
 * deduplicates identical content shared by several manifest files. It never
 * hashes the whole installation here; the real task performs that final
 * live-file pass when it starts.
 */
async function getNteDetailedInfo(
  info: UpdateInfo,
  install: NteInstall,
  release: NteRelease,
  preNewer: boolean,
  signal: AbortSignal,
  fresh: boolean
): Promise<UpdateInfo> {
  const pre = preNewer ? release.preDownload : null
  const key = nativeDetailKey(NTE_GAME, install.root, [
    install.version,
    release.branch,
    release.version,
    release.listHash,
    release.diffHash,
    pre ? [pre.branch, pre.version] : null
  ])
  const outcome = await scanNativeUpdateDetail(key, install.root, fresh, signal, async (scanSignal) => {
    return nteDetailOutcome(install, release, preNewer, scanSignal)
  })
  if (outcome) {
    applyNativeDetailOutcome(info, outcome)
  } else {
    // Only an internal invalidation returns undefined; an externally cancelled
    // scan must reach the caller as a rejection.
    signal.throwIfAborted()
  }
  if (!info.message) info.message = messageFor(release, info)
  return info
}

async function ntePartialPartBytes(
  root: string,
  entry: { size: number; md5: string },
  signal: AbortSignal
): Promise<number> {
  const part = nteCachePath(root, entry.md5, entry.size) + '.part'
  const stat = await fs.lstat(part).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  })
  if (!stat) return 0
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('更新缓存分片被链接或不是普通文件')
  signal.throwIfAborted()
  return stat.size <= entry.size ? stat.size : 0
}

async function nteUnverifiedCacheRemaining(
  root: string,
  entry: { size: number; md5: string },
  status: { partialBytes: number },
  signal: AbortSignal
): Promise<number> {
  if (entry.size > 0 && status.partialBytes === entry.size) {
    // A full-length `.part` is published by the downloader only after its own
    // MD5 check. Verify it once here instead of claiming zero transfer.
    const part = nteCachePath(root, entry.md5, entry.size) + '.part'
    let digest = ''
    try {
      digest = await md5File(part, signal)
    } catch (error) {
      signal.throwIfAborted()
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    return digest.toLowerCase() === entry.md5.toLowerCase() ? 0 : entry.size
  }
  return Math.max(0, entry.size - status.partialBytes)
}

async function nteRemainingBytes(
  root: string,
  entries: readonly { size: number; md5: string }[],
  signal: AbortSignal,
  memo: Map<string, number>
): Promise<number> {
  let total = 0
  const counted = new Set<string>()
  for (const entry of entries) {
    signal.throwIfAborted()
    const identity = `${entry.md5.toLowerCase()}.${entry.size}`
    // Several manifest files may share one content-addressed cache entry.
    // Count the network cost once, and hash an unverified cache only once.
    if (counted.has(identity)) continue
    counted.add(identity)
    let remaining = memo.get(identity)
    if (remaining === undefined) {
      const status = await nteCacheStatus(root, entry)
      if (status.verified) {
        remaining = 0
      } else if (status.present) {
        // A same-size cache is only reusable after its own MD5 check. This is a
        // read-only probe: never delete or rewrite a cache beside a running
        // task, and never trust the completion marker alone.
        const cache = nteCachePath(root, entry.md5, entry.size)
        let digest = ''
        try {
          digest = await md5File(cache, signal)
        } catch (error) {
          signal.throwIfAborted()
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        }
        if (digest.toLowerCase() === entry.md5.toLowerCase()) {
          remaining = 0
        } else {
          // A corrupt finished cache is removed by the task. The short/complete
          // `.part` prefix can still be resumed, so count only the missing tail.
          const partialBytes = await ntePartialPartBytes(root, entry, signal)
          remaining = await nteUnverifiedCacheRemaining(root, entry, { partialBytes }, signal)
        }
      } else {
        remaining = await nteUnverifiedCacheRemaining(root, entry, status, signal)
      }
      memo.set(identity, remaining)
    }
    total += remaining
  }
  return total
}

async function nteDetailOutcome(
  install: NteInstall,
  release: NteRelease,
  preNewer: boolean,
  signal: AbortSignal
): Promise<NativeDetailOutcome> {
  const out: NativeDetailOutcome = {}
  const messages: string[] = []
  const cacheMemo = new Map<string, number>()
  let complete = true
  let localLoaded = false
  let local: NteLocalManifest | null = null
  const localManifest = async (): Promise<NteLocalManifest | null> => {
    if (!localLoaded) {
      local = await readLocalNteManifest(install, signal)
      localLoaded = true
    }
    return local
  }

  if (compareVersions(install.version, release.version) < 0) {
    try {
      const target = await fetchNteTarget(
        release,
        release.branch,
        release.version,
        release.listHash,
        release.diffHash,
        signal
      )
      const plan = await estimateNtePlan(install.root, target.manifest, await localManifest(), signal)
      out.mainSizeBytes = plan.changedBytes
      out.mainRemainingBytes = await nteRemainingBytes(install.root, plan.changed, signal, cacheMemo)
      if (plan.localManifestMissing) {
        // Without the official local list every target file is treated as
        // changed. Keep the conservative number as an upper bound but do not
        // present it as an exact transfer size.
        out.mainRemainingUnknown = true
        messages.push('无法读取官方本地资源清单，剩余量按保守上限估算，更新时会重新校验')
      }
    } catch (error) {
      if (signal.aborted) throw signal.reason ?? error
      complete = false
      out.mainRemainingUnknown = true
      messages.push((error as Error).message)
    }
  }

  if (preNewer) {
    try {
      const pre = await discoverNtePreRelease(release, signal)
      if (!pre) throw new Error('当前没有可预下载的版本')
      out.preDownloadVersion = pre.version
      const target = await fetchNteTarget(pre, pre.branch, pre.version, pre.listHash, pre.diffHash, signal)
      const plan = await estimateNtePlan(install.root, target.manifest, await localManifest(), signal)
      out.preDownloadSizeBytes = plan.changedBytes
      const remaining = await nteRemainingBytes(install.root, plan.changed, signal, cacheMemo)
      out.preDownloadRemainingBytes = remaining
      const state = await loadNteState(install.root)
      const record = state.state.predownload
      const matches = record?.version === target.version &&
        record.branch === target.branch &&
        record.listHash === target.listHash
      out.preDownloadFinished = matches && remaining === 0
      if (matches && remaining > 0) {
        messages.push('预下载完成标记与本地缓存不一致，请重新预下载以修复缺失内容')
      }
      if (plan.localManifestMissing) {
        messages.push('无法读取官方本地资源清单，预下载量按较保守的上限显示')
      }
    } catch (error) {
      if (signal.aborted) throw signal.reason ?? error
      complete = false
      out.preDownloadVersion = null
      out.preDownloadSizeBytes = 0
      out.preDownloadFinished = false
      messages.push((error as Error).message)
    }
  }

  if (!complete) out.localReuseChecked = false
  if (messages.length > 0) out.message = messages.join('；')
  return out
}

/**
 * Download space is measured on the game volume. A completed cache entry costs
 * no extra space; a resumable `.part` prefix is subtracted.
 */
async function requireNteDownloadSpace(
  install: NteInstall,
  changed: readonly { path: string; size: number; md5: string }[]
): Promise<void> {
  let bytes = 0
  for (const entry of changed) {
    const status = await nteCacheStatus(install.root, entry)
    if (!status.complete) bytes += Math.max(0, entry.size - status.partialBytes)
  }
  if (bytes > 0) {
    await requireDiskSpace([{ path: install.root, bytes: bytes + SPACE_RESERVE }])
  }
}

function emitProgress(
  context: NativeGameUpdateContext,
  progress: Partial<UpdateStatus>
): void {
  context.onProgress({
    mode: context.mode,
    ...progress
  })
}

function predownloadRecord(target: NteTarget, count: number): NtePredownloadRecord {
  return {
    version: target.version,
    branch: target.branch,
    listHash: target.listHash,
    totalBytes: target.manifest.totalBytes,
    count,
    completedAt: new Date().toISOString()
  }
}

async function resumeCommit(
  context: NativeGameUpdateContext,
  install: NteInstall,
  journal: NteCommitJournal
): Promise<NteInstall> {
  emitProgress(context, {
    phase: 'extracting',
    progress: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    message: '正在完成上次中断的更新…'
  })
  await assertNteGameClosed(install.root, context.signal)
  await finishNteCommit(journal, context.signal, {
    fresh: false,
    onProgress: (progress) => {
      emitProgress(context, {
        phase: 'extracting',
        progress: progress.total > 0 ? Math.min(1, progress.done / progress.total) : 1,
        message: progress.message
      })
    }
  })
  return readNteInstall(install.root, context.signal)
}

function assertContext(context: NativeGameUpdateContext): void {
  if (!context || typeof context.directory !== 'string' || typeof context.userData !== 'string' ||
      (context.mode !== 'update' && context.mode !== 'preDownload') ||
      !context.signal || typeof context.onProgress !== 'function') {
    throw new Error('NTE 更新上下文无效')
  }
  context.signal.throwIfAborted()
}

/** Perform a real update or pre-download; no game account or protection bypass. */
export async function runNteUpdate(context: NativeGameUpdateContext): Promise<void> {
  assertContext(context)
  const install = await readNteInstall(context.directory, context.signal)
  // A paused/resumed pre-download must only fill the cache. Completing the
  // journal here would publish game files before the user starts the formal
  // update, so a pending (or corrupt) journal stops pre-download instead.
  if (context.mode === 'preDownload') {
    if (await nteRecoveryPending(install.root)) {
      throw new Error('请先完成上次中断的更新，再预下载')
    }
    await runPredownload(context, install)
    return
  }

  const pending = await readNteCommitJournal(install.root)
  if (pending) {
    await resumeCommit(context, install, pending)
    context.signal.throwIfAborted()
    emitProgress(context, {
      phase: 'done',
      progress: 1,
      downloadedBytes: 0,
      totalBytes: 0,
      message: '已完成上次中断的更新'
    })
    return
  }

  const release = await discoverNteRelease(context.signal)
  if (compareVersions(install.version, release.version) >= 0) {
    emitProgress(context, {
      phase: 'downloading',
      progress: 1,
      downloadedBytes: 0,
      totalBytes: 0,
      message: '已是最新版本'
    })
    return
  }
  const target = await fetchNteTarget(
    release,
    release.branch,
    release.version,
    release.listHash,
    release.diffHash,
    context.signal
  )
  const local = await readLocalNteManifest(install, context.signal)
  emitProgress(context, { phase: 'checking', progress: 0, message: '正在检查本地游戏文件…' })
  const plan = await planNteTarget(
    install.root,
    target.manifest,
    local,
    context.signal,
    (_path, done, total) => {
      emitProgress(context, {
        phase: 'checking',
        progress: total > 0 ? done / total : 0,
        message: '正在检查本地游戏文件…'
      })
    }
  )
  const downloadedTotal = plan.changedBytes
  if (plan.changed.length > 0) {
    await requireNteDownloadSpace(install, plan.changed)
    emitProgress(context, {
      phase: 'downloading',
      progress: 0,
      downloadedBytes: 0,
      totalBytes: downloadedTotal,
      message: '正在下载更新…'
    })
    await downloadNteManifestFiles(
      install.root,
      target.manifest,
      plan.changed,
      target.resourceRoots,
      target.branch,
      context.signal,
      (progress) => {
        emitProgress(context, {
          phase: 'downloading',
          progress: progress.total > 0 ? Math.min(1, progress.completed / progress.total) : 1,
          downloadedBytes: progress.completed,
          totalBytes: progress.total
        })
      }
    )
  }

  await assertNteGameClosed(install.root, context.signal)
  emitProgress(context, {
    phase: 'extracting',
    progress: 0,
    message: plan.changed.length > 0 ? '正在校验更新文件…' : '正在更新版本状态…'
  })
  const journal: NteCommitJournal = await createNteCommit(
    install.root,
    target,
    plan.changed,
    context.signal,
    (done, total) => {
      emitProgress(context, {
        phase: 'extracting',
        progress: total > 0 ? done / total : 1,
        message: '正在校验更新文件…'
      })
    },
    // The download pass above hash-verified every changed cache entry.
    false
  )
  await finishNteCommit(journal, context.signal, {
    fresh: true,
    onProgress: (progress) => {
      emitProgress(context, {
        phase: 'extracting',
        progress: progress.total > 0 ? Math.min(1, progress.done / progress.total) : 1,
        message: progress.message
      })
    }
  })
  const state = await loadNteState(install.root)
  if (state.writable && state.state.predownload?.version === target.version) {
    await clearNtePredownload(install.root)
  }
  emitProgress(context, {
    phase: 'extracting',
    progress: 1,
    downloadedBytes: downloadedTotal,
    totalBytes: downloadedTotal,
    message: '更新完成'
  })
}

async function runPredownload(context: NativeGameUpdateContext, install: NteInstall): Promise<void> {
  const release = await discoverNteRelease(context.signal)
  const advertised = release.preDownload
  if (!advertised) throw new Error('当前没有可预下载的版本')
  const pre = await discoverNtePreRelease(release, context.signal)
  if (!pre) throw new Error('当前没有可预下载的版本')
  if (compareVersions(install.version, pre.version) >= 0) {
    emitProgress(context, {
      phase: 'downloading',
      progress: 1,
      downloadedBytes: 0,
      totalBytes: 0,
      message: '已是最新版本'
    })
    return
  }
  const target = await fetchNteTarget(
    pre,
    pre.branch,
    pre.version,
    pre.listHash,
    pre.diffHash,
    context.signal
  )
  const local = await readLocalNteManifest(install, context.signal)
  emitProgress(context, { phase: 'checking', progress: 0, message: '正在检查本地游戏文件…' })
  const plan = await planNteTarget(
    install.root,
    target.manifest,
    local,
    context.signal,
    (_path, done, total) => {
      emitProgress(context, {
        phase: 'checking',
        progress: total > 0 ? done / total : 0,
        message: '正在检查本地游戏文件…'
      })
    }
  )
  const total = plan.changedBytes
  if (plan.changed.length > 0) {
    await requireNteDownloadSpace(install, plan.changed)
    emitProgress(context, {
      phase: 'downloading',
      progress: 0,
      downloadedBytes: 0,
      totalBytes: total,
      message: `正在预下载 ${target.version}…`
    })
    await downloadNteManifestFiles(
      install.root,
      target.manifest,
      plan.changed,
      target.resourceRoots,
      target.branch,
      context.signal,
      (progress) => {
        emitProgress(context, {
          phase: 'downloading',
          progress: progress.total > 0 ? Math.min(1, progress.completed / progress.total) : 1,
          downloadedBytes: progress.completed,
          totalBytes: progress.total
        })
      }
    )
  }
  const state = await loadNteState(install.root)
  if (!state.writable) throw new Error('无法保存预下载状态')
  await saveNteState({
    schema: 1,
    directory: install.root,
    predownload: predownloadRecord(target, plan.changed.length)
  })
  emitProgress(context, {
    phase: 'downloading',
    progress: 1,
    downloadedBytes: total,
    totalBytes: total,
    message: `预下载 ${target.version} 完成`
  })
}
