import { parentPort } from 'worker_threads'
import { join } from 'path'
import { HardLinkService } from '../services/hardLinkService'
import { WindowsFileIdentity } from '../services/windowsFileIdentity'
import { receivedHoYoBytes, withHoYoNetwork } from '../update/hoyoNetwork'
import { prepareChunkFiles, downloadSophonBuild, type PreparedChunkFiles, type SophonProgress } from '../update/sophon'
import { collectPatchFiles, runSophonPatch } from '../update/sophonPatch'
import { clearSophonCaches } from '../update/hoyoCleanup'
import type { SophonCommand, SophonSetup } from '../update/hoyoWorker'
import { localWork, storageConcurrency, type HoYoActivity } from '../update/hoyoSchedule'

let task: SophonSetup | undefined
let links: HardLinkService | undefined
let concurrency: ReturnType<typeof storageConcurrency> | undefined
let prepared: PreparedChunkFiles | undefined, verification: PreparedChunkFiles | undefined
let patch: Awaited<ReturnType<typeof collectPatchFiles>> | undefined
const applied = new Set<string>(), verified = new Set<string>(), pendingRepair = new Set<string>()
let controller: AbortController | undefined

async function execute(message: SophonCommand, signal: AbortSignal): Promise<void> {
  if (message.type === 'dispose' || message.type === 'park') {
    await links?.close()
    links = undefined
    prepared = undefined
    verification = undefined
    patch = undefined
    return
  }
  if (message.type === 'prepare') task = message.setup
  if (!task) throw new Error('游戏更新上下文缺失')
  if (!links) {
    const platform = new WindowsFileIdentity()
    links = new HardLinkService(task.userData, task.gameId, platform)
    concurrency ??= storageConcurrency(await platform.seekPenalty(task.dir))
    signal.throwIfAborted()
  }
  const { dir, plan, version, predownload, patchReader, blacklist, work } = task
  let last = 0
  let startBytes = receivedHoYoBytes()
  const activity: HoYoActivity = {
    phase(message, phase, mainProgress) {
      last = 0
      startBytes = receivedHoYoBytes()
      parentPort?.postMessage({ type: 'phase', message, phase, mainProgress })
    },
    progress(done, total, fraction) {
      const now = Date.now()
      if ((fraction === undefined ? done !== total : fraction < 1) && now - last < 200) return
      // A zero-byte start must not suppress the first received prefix before a stall.
      if (done > 0 || fraction) last = now
      parentPort?.postMessage({ type: 'progress', done, total, fraction, received: receivedHoYoBytes() - startBytes })
    }
  }
  const opts = { links, categoriesSelected: true, blacklist, skipUnchanged: true, work, activity, concurrency: concurrency?.download }
  const target = plan.kind === 'chunk' ? plan.build : plan.mainBuild
  const notify = (p: SophonProgress) => activity.progress(p.downloaded, p.total, p.fraction)
  if (!prepared && !patch) {
    // Build every list this command needs first, then publish them together.
    // If either fetch fails, a retry starts from scratch instead of skipping
    // the verification manifest required by the next step.
    let nextPatch: Awaited<ReturnType<typeof collectPatchFiles>> | undefined
    let nextPrepared: PreparedChunkFiles | undefined
    let nextVerification: PreparedChunkFiles | undefined
    const total = plan.kind === 'patch'
      ? plan.patch.categories.length + (predownload ? 0 : target.categories.length)
      : target.categories.length + (plan.localBuild?.categories.length ?? 0)
    const advance = localWork(activity, '正在准备更新清单…', total, message.type === 'verify' ? 1 : 0)
    const onManifest = () => advance(1)
    if (plan.kind === 'patch') {
      const [patchResult, verificationResult] = await Promise.all([
        collectPatchFiles(plan.patch, version, blacklist, signal, onManifest),
        predownload ? Promise.resolve(undefined) : prepareChunkFiles(target, opts, signal, onManifest)
      ])
      nextPatch = patchResult
      nextVerification = verificationResult
    } else {
      const result = await prepareChunkFiles(target, { ...opts, localBuild: plan.localBuild }, signal, onManifest)
      nextPrepared = result
      // Verification reads the same target manifest, including assets
      // unchanged from the local build. It needs no local-file shortcuts.
      if (!predownload) nextVerification = { files: result.files, oldFiles: new Map(), oldChunks: new Map() }
    }
    patch = nextPatch
    prepared = nextPrepared
    verification = nextVerification
  }
  if (message.type === 'prepare') return
  if (plan.kind === 'patch' && !predownload && (message.type === 'update' || message.type === 'verify') && !verification) {
    throw new Error('游戏更新目标清单缺失')
  }
  if (message.type === 'verify') {
    await downloadSophonBuild(target, dir, notify, signal, {
      ...opts, prepared: verification, repair: true, finished: verified, pendingRepair
    })
    return
  }
  if (plan.kind === 'patch') {
    if (predownload) activity.phase('正在预下载差量包…', 'downloading')
    else activity.phase('正在应用游戏补丁…', 'extracting')
    await runSophonPatch(plan.patch, version, dir, predownload, patchReader, blacklist, activity.progress, signal,
      links, patch, applied, work, predownload ? concurrency?.download : concurrency?.patch)
  } else {
    activity.phase(predownload ? '正在预下载游戏资源…' : '正在更新游戏资源…', 'downloading')
    await downloadSophonBuild(target, dir, notify, signal, { ...opts, prepared, originDir: dir, localBuild: plan.localBuild,
      cacheDir: join(dir, 'chunk'), cacheOnly: predownload, verifyAfterUpdate: !predownload, finished: applied })
  }
  if (!predownload) {
    signal.throwIfAborted()
    activity.phase('正在清理旧版本文件…', 'checking', 1)
    await clearSophonCaches(dir, links)
  }
}

parentPort?.on('message', async (msg: SophonCommand | { type: 'cancel' }) => {
  if (msg.type === 'cancel') { controller?.abort(); return }
  controller = new AbortController()
  const signal = controller.signal
  try {
    const userData = msg.type === 'prepare' ? msg.setup.userData : task?.userData
    const version = msg.type === 'prepare' ? msg.setup.launcherVersion : task?.launcherVersion
    if (userData) await withHoYoNetwork(userData, 'runner', () => execute(msg, signal), version)
    else await execute(msg, signal)
    parentPort?.postMessage({ type: 'done' })
  } catch (error) {
    parentPort?.postMessage({ type: 'error', message: (error as Error).message })
  } finally { controller = undefined }
})
