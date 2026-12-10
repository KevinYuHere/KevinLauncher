import { promises as fs } from 'node:fs'
import type { GachaGame, UpdateInfo, UpdateStatus } from '@shared/types'
import { compareVersions } from '@shared/version'
import { md5File } from '../services/hash'
import type { NativeGameUpdateContext } from './nativeGameUpdate'
import {
  assertNteGameClosed,
  estimateNtePlan,
  loadNteState,
  nteCachePath,
  planNteTarget,
  readLocalNteManifest,
  readNteInstall,
  saveNteState,
  clearNtePredownload,
  type NteInstall,
  type NteLocalManifest,
  type NtePlanOptions,
  type NtePredownloadRecord
} from './nteInstall'
import {
  discoverNtePreRelease,
  discoverNteRelease,
  fetchNteTarget,
  type NteFileEntry,
  type NteRelease,
  type NteTarget
} from './nteProtocol'
import {
  createNteCommit,
  finishNteCommit,
  nteRecoveryPending,
  readNteCommitJournal,
  type NteCommitJournal
} from './nteCommit'
import {
  executeNteTransfers,
  prepareNteTransfers,
  type NteTransferArtifact,
  type NteTransferPlan,
  type NteTransferProgress
} from './nteTransfers'
import {
  applyNativeDetailOutcome,
  nativeDetailKey,
  resolveNativeCheck,
  scanNativeUpdateDetail,
  type NativeDetailOutcome,
  type NativeUpdateCheckOptions
} from './nativeUpdateCheck'

const NTE_GAME = 'nte' as GachaGame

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

interface NteCacheProbeState {
  complete: boolean
  /** Missing bytes before this cache entry can be used; no live-install scan. */
  remainingBytes: number
}

/**
 * Read-only cache state used by the detailed/local checks. A same-size file is
 * hashed here, but a corrupt file is never deleted or repaired: explicit checks
 * must stay free of disk mutations and the real task owns repair.
 */
async function nteCacheReadOnlyState(
  root: string,
  entry: Pick<NteFileEntry, 'md5' | 'size'>,
  signal: AbortSignal
): Promise<NteCacheProbeState> {
  const cache = nteCachePath(root, entry.md5, entry.size)
  const stat = await fs.lstat(cache).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  })
  if (stat) {
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('更新缓存被链接或不是普通文件')
    if (stat.size === entry.size) {
      signal.throwIfAborted()
      const digest = await md5File(cache, signal).catch((error) => {
        signal.throwIfAborted()
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
        throw error
      })
      if (digest.toLowerCase() === entry.md5.toLowerCase()) {
        return { complete: true, remainingBytes: 0 }
      }
    }
  }
  const part = await fs.lstat(cache + '.part').catch((error) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  })
  if (part && (part.isSymbolicLink() || !part.isFile())) throw new Error('更新缓存分片被链接或不是普通文件')
  const partial = part && part.size <= entry.size ? part.size : 0
  return { complete: false, remainingBytes: Math.max(0, entry.size - partial) }
}

interface NteCacheProbe {
  status: (entry: NteFileEntry) => Promise<{ remainingBytes: number; present: boolean }>
  readiness: (artifacts: readonly NteTransferArtifact[]) => Promise<{
    complete: boolean
    remainingBytes: number
  }>
}

/** One hash per cache identity for a check; later calls reuse the result. */
function nteCacheProbe(root: string, signal: AbortSignal): NteCacheProbe {
  const memo = new Map<string, Promise<NteCacheProbeState>>()
  const stateFor = (entry: Pick<NteFileEntry, 'md5' | 'size'>): Promise<NteCacheProbeState> => {
    const key = `${entry.md5.toLowerCase()}.${entry.size}`
    const known = memo.get(key)
    if (known) return known
    const pending = nteCacheReadOnlyState(root, entry, signal)
    memo.set(key, pending)
    return pending
  }
  return {
    status: async (entry) => {
      const state = await stateFor(entry)
      return { remainingBytes: state.remainingBytes, present: state.complete }
    },
    readiness: async (artifacts) => {
      let complete = true
      let remainingBytes = 0
      for (const artifact of artifacts) {
        signal.throwIfAborted()
        const state = await stateFor(artifact.entry)
        complete &&= state.complete
        remainingBytes += state.remainingBytes
      }
      if (!Number.isSafeInteger(remainingBytes)) throw new Error('NTE 缓存剩余量溢出')
      return { complete, remainingBytes }
    }
  }
}

function transferPlanProgress(
  transfer: NteTransferPlan,
  networkProgress: number | null
): Partial<UpdateStatus> {
  if (transfer.remainingBytes > 0) {
    return {
      phase: 'downloading',
      progress: 0,
      downloadedBytes: 0,
      totalBytes: transfer.selectedBytes,
      message: transfer.mode === 'preDownload' ? '正在预下载…' : '正在下载更新…'
    }
  }
  return {
    phase: 'downloading',
    progress: networkProgress ?? 1,
    downloadedBytes: 0,
    totalBytes: 0,
    message: transfer.mode === 'preDownload' ? '预下载内容已就绪，正在校验缓存…' : '本地内容已就绪，正在应用更新…'
  }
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
  let preChanged: readonly NteFileEntry[] | null = null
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
        preChanged = estimate.changed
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
    if (preTarget && preChanged) {
      // Completeness is derived from the real cache artifacts, never from a
      // previous "predownload finished" record. A record whose files vanished is
      // therefore reported as incomplete and can be repaired by predownloading.
      const probe = nteCacheProbe(install.root, abort)
      const transfer = await prepareNteTransfers(
        install,
        preTarget,
        preChanged,
        preLocal,
        'preDownload',
        abort,
        { cacheStatus: probe.status }
      )
      const ready = await probe.readiness(transfer.artifacts)
      info.preDownloadFinished = ready.complete
      if (!ready.complete) {
        info.message = '预下载缓存不完整，请重新预下载以修复缺失内容'
      }
    } else {
      info.preDownloadFinished = false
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

async function nteDetailOutcome(
  install: NteInstall,
  release: NteRelease,
  preNewer: boolean,
  signal: AbortSignal
): Promise<NativeDetailOutcome> {
  const out: NativeDetailOutcome = {}
  const messages: string[] = []
  const probe = nteCacheProbe(install.root, signal)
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
      const transfer = await prepareNteTransfers(
        install,
        target,
        plan.changed,
        await localManifest(),
        'update',
        signal,
        { cacheStatus: probe.status }
      )
      const ready = await probe.readiness(transfer.artifacts)
      out.mainRemainingBytes = ready.remainingBytes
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
      const transfer = await prepareNteTransfers(
        install,
        target,
        plan.changed,
        await localManifest(),
        'preDownload',
        signal,
        { cacheStatus: probe.status }
      )
      const ready = await probe.readiness(transfer.artifacts)
      out.preDownloadRemainingBytes = ready.remainingBytes
      out.preDownloadFinished = ready.complete
      if (!ready.complete) {
        messages.push('预下载缓存不完整，请重新预下载以修复缺失内容')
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

function emitProgress(
  context: NativeGameUpdateContext,
  progress: Partial<UpdateStatus>
): void {
  context.onProgress({
    mode: context.mode,
    ...progress
  })
}

/**
 * Map the transfer executor's byte accounting onto the update status. Network
 * progress always uses the real/estimated transfer denominator; the executor's
 * aggregate "checking 0" event is intentionally ignored because the detailed
 * plan has already reported checking up to 1.
 */
interface NteTransferProgressState {
  network: number
  totalDownloadBytes: number
  downloadedBytes: number
}

function emitTransferProgress(
  context: NativeGameUpdateContext,
  progress: NteTransferProgress,
  state: NteTransferProgressState
): void {
  const totalDownloadBytes = progress.totalDownloadBytes
  const network = totalDownloadBytes > 0
    ? Math.min(1, progress.downloadedBytes / totalDownloadBytes)
    : null
  const output = progress.total > 0 ? Math.min(1, progress.completed / progress.total) : 1
  const grew = totalDownloadBytes > state.totalDownloadBytes
  if (progress.phase === 'fallback') {
    // A fallback adds the full resource to the denominator. Restarting this one
    // bar is truthful; cached-patch "downloading 0" events must not regress it.
    state.network = network ?? output
  } else if (grew || progress.phase === 'downloading' && progress.downloadedBytes > 0) {
    // A rejected same-size cache grows the expected bytes from 0 to the real
    // payload. Recomputing on that growth (and not only on an explicit route
    // fallback) keeps a corrupt "already cached" artifact from showing 100%.
    state.network = grew ? (network ?? 0) : Math.max(state.network, network ?? 0)
  }
  state.totalDownloadBytes = totalDownloadBytes
  state.downloadedBytes = Math.max(state.downloadedBytes, progress.downloadedBytes)
  switch (progress.phase) {
    case 'downloading':
    case 'fallback':
      emitProgress(context, {
        phase: 'downloading',
        progress: state.network,
        downloadedBytes: progress.downloadedBytes,
        totalBytes: progress.totalDownloadBytes,
        message: progress.phase === 'fallback'
          ? '差量数据不可用，正在回退完整下载…'
          : context.mode === 'preDownload' ? '正在预下载…' : '正在下载更新…'
      })
      break
    case 'applying':
      emitProgress(context, {
        phase: 'extracting',
        progress: output,
        downloadedBytes: progress.downloadedBytes,
        totalBytes: progress.totalDownloadBytes,
        message: '正在应用官方增量补丁…'
      })
      break
    case 'verifying':
      emitProgress(context, {
        phase: context.mode === 'preDownload' ? 'downloading' : 'extracting',
        progress: output,
        downloadedBytes: progress.downloadedBytes,
        totalBytes: progress.totalDownloadBytes,
        message: context.mode === 'preDownload' ? '正在校验预下载缓存…' : '正在校验更新文件…'
      })
      break
    // The aggregate checking pass was already reported by planNteTarget; never
    // reset that bar to the executor's initial 0.
    case 'checking':
    case 'done':
      break
  }
}

function emitTransferStart(context: NativeGameUpdateContext, transfer: NteTransferPlan): void {
  emitProgress(context, transferPlanProgress(transfer, null))
}

/**
 * Checking is one aggregate pass over all target files. The manager throttles
 * repeated broadcasts; values only grow while checking is still running, so the
 * phase bar never jumps back to zero between files. Starting the download or
 * extraction phase is an explicit phase change and may restart its own bar.
 */
function checkingPlanOptions(context: NativeGameUpdateContext): NtePlanOptions {
  return {
    onProgress: (done, total) => {
      emitProgress(context, {
        phase: 'checking',
        progress: total > 0 ? Math.min(1, done / total) : 0,
        message: '正在检查本地游戏文件…'
      })
    }
  }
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
    checkingPlanOptions(context)
  )
  const transfer = await prepareNteTransfers(
    install,
    target,
    plan.changed,
    local,
    'update',
    context.signal
  )
  emitTransferStart(context, transfer)
  const transferBytes: NteTransferProgressState = {
    network: transfer.remainingBytes > 0 ? 0 : 1,
    totalDownloadBytes: transfer.remainingBytes,
    downloadedBytes: 0
  }
  if (transfer.operations.length > 0) {
    await executeNteTransfers(
      install,
      target,
      transfer,
      'update',
      context.signal,
      (progress) => emitTransferProgress(context, progress, transferBytes)
    )
    context.signal.throwIfAborted()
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
    downloadedBytes: transferBytes.downloadedBytes,
    totalBytes: transferBytes.totalDownloadBytes,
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
    checkingPlanOptions(context)
  )
  const transfer = await prepareNteTransfers(
    install,
    target,
    plan.changed,
    local,
    'preDownload',
    context.signal
  )
  emitTransferStart(context, transfer)
  const transferBytes: NteTransferProgressState = {
    network: transfer.remainingBytes > 0 ? 0 : 1,
    totalDownloadBytes: transfer.remainingBytes,
    downloadedBytes: 0
  }
  if (transfer.artifacts.length > 0) {
    await executeNteTransfers(
      install,
      target,
      transfer,
      'preDownload',
      context.signal,
      (progress) => emitTransferProgress(context, progress, transferBytes)
    )
    context.signal.throwIfAborted()
  }
  const state = await loadNteState(install.root)
  if (!state.writable) throw new Error('无法保存预下载状态')
  // The record is only written after every selected cache artifact was
  // verified by the executor. It is metadata, never the completeness source.
  await saveNteState({
    schema: 1,
    directory: install.root,
    predownload: predownloadRecord(target, plan.changed.length)
  })
  emitProgress(context, {
    phase: 'downloading',
    progress: 1,
    downloadedBytes: transferBytes.downloadedBytes,
    totalBytes: transferBytes.totalDownloadBytes,
    message: `预下载 ${target.version} 完成`
  })
}
