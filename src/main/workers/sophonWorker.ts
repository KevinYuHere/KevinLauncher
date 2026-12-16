import { parentPort } from 'worker_threads'
import { join } from 'path'
import { HardLinkService } from '../services/hardLinkService'
import { WindowsFileIdentity } from '../services/windowsFileIdentity'
import { log } from '../services/logger'
import { withHoYoNetwork } from '../update/hoyoNetwork'
import { prepareChunkFiles, downloadSophonBuild, type PreparedChunkFiles, type SophonProgress } from '../update/sophon'
import { collectPatchFiles, runSophonPatch } from '../update/sophonPatch'
import { openSophonCacheOwnership } from '../update/sophonCacheOwnership'
import type { SophonCommand, SophonSetup } from '../update/hoyoWorker'
import { localWork, storageConcurrency, type HoYoActivity } from '../update/hoyoSchedule'

let task: SophonSetup | undefined
let links: HardLinkService | undefined
let concurrency: ReturnType<typeof storageConcurrency> | undefined
let prepared: PreparedChunkFiles | undefined, verification: PreparedChunkFiles | undefined
let patch: Awaited<ReturnType<typeof collectPatchFiles>> | undefined
const applied = new Set<string>(), verified = new Set<string>()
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
  const { dir, plan, version, predownload, hpatchz, blacklist, work, cacheTarget } = task
  let last = 0
  const activity: HoYoActivity = {
    phase(message, phase, mainProgress) {
      last = 0
      parentPort?.postMessage({ type: 'phase', message, phase, mainProgress })
    },
    progress(done, total, fraction) {
      const now = Date.now()
      if (done !== total && now - last < 200) return
      last = now
      parentPort?.postMessage({ type: 'progress', done, total, fraction })
    }
  }
  const opts = { links, categoriesSelected: true, blacklist, skipUnchanged: true, work, activity, concurrency: concurrency?.download }
  const target = plan.kind === 'chunk' ? plan.build : plan.mainBuild
  const report = (done: number, total: number) => parentPort?.postMessage({ type: 'progress', done, total })
  const notify = (p: SophonProgress) => {
    // Completion may also include reused chunks. Never publish those as traffic.
    if (p.currentFile || !p.downloaded) activity.progress(p.downloaded, p.total, p.fraction)
  }
  if (!prepared && !patch) {
    // Build every list this command needs first, then publish them together.
    // If either fetch fails, a retry starts from scratch instead of skipping
    // the target-manifest protection that the patch cleanup requires.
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
    await downloadSophonBuild(target, dir, notify, signal, { ...opts, prepared: verification, repair: true, finished: verified })
    return
  }
  const cache = predownload && cacheTarget ? await openSophonCacheOwnership(dir, cacheTarget) : undefined
  try {
    if (plan.kind === 'patch') {
      if (predownload) activity.phase('正在预下载差量包…', 'downloading')
      else activity.phase('正在应用游戏补丁…', 'extracting')
      // The prepared target build is the authoritative list of paths that must
      // survive patch cleanup, including files still shared after a category
      // migration. Never infer it from the patch manifest alone.
      const targetPaths = verification?.files.map(({ asset }) => asset.name)
      await runSophonPatch(plan.patch, version, dir, predownload, hpatchz, blacklist, predownload ? report : activity.progress, signal,
        links, patch, applied, work, cache?.record, targetPaths, predownload ? concurrency?.download : concurrency?.patch)
    } else {
      activity.phase(predownload ? '正在预下载游戏资源…' : '正在更新游戏资源…', 'downloading')
      await downloadSophonBuild(target, dir, notify, signal, { ...opts, prepared, originDir: dir, localBuild: plan.localBuild,
        cacheDir: join(dir, 'chunk'), cacheOnly: predownload, verifyAfterUpdate: !predownload,
        finished: applied, recordCache: cache?.record })
    }
  } finally {
    await cache?.save().catch(error => log('无法登记游戏预下载缓存文件', error))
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
