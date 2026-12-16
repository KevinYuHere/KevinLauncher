import { HardLinkService } from '../services/hardLinkService'
import { WindowsFileIdentity } from '../services/windowsFileIdentity'
import { getSophonBuild } from './sophon'
import { getSophonPlan } from './sophonPlan'
import { getScenario, selectionFiles } from './hoyoFiles'
import { HoYoSteps, storageConcurrency, type HoYoActivity, type HoYoStep } from './hoyoSchedule'
import { HoYoWorker, type SophonSetup } from './hoyoWorker'
import { audioEnumNames, detectAudioLanguages, downloadMode, GAME_IDS, getGameBranches, getGameConfig,
  getHoYoPackages, requireGameInfo, selectPackageFiles, type HoYoGame } from './hoyoplay'
import { applyPackages, componentSteps, downloadPackages, moveCachedResources, prepareComponents,
  prepareGameDirectory, preparePackageVerification, verifyUpdatedPackages, writeIni } from './hoyoPackages'
import { validateHoYoInstall } from './hoyoInstall'
import { cleanGameWork, gameWorkKey, validateGameWork } from './hoyoTemp'
import { openSophonCacheOwnership } from './sophonCacheOwnership'
import { log } from '../services/logger'
import type { UpdateMode } from '@shared/types'

export async function prepareHoYoJob(game: HoYoGame, dir: string, mode: UpdateMode, paths: {
  worker: string; hpatchz: string; userData: string; launcherVersion: string
}, signal: AbortSignal, activity: HoYoActivity = { phase() {}, progress() {} }): Promise<HoYoSteps> {
  const ini = await validateHoYoInstall(dir, game)
  const local = ini.get('game_version')!
  await requireGameInfo(game, signal)
  const config = await getGameConfig(game, signal)
  if (!config) throw new Error('未找到该游戏的启动器配置')
  const flow = downloadMode(config)
  const audio = await detectAudioLanguages(game, dir, config)
  const scenario = await getScenario(dir, config)
  const predownload = mode === 'preDownload'
  const steps: HoYoStep[] = [ctx => prepareGameDirectory(dir, config, audio, scenario, ctx.signal)]
  let worker: HoYoWorker | undefined
  let links: HardLinkService | undefined
  const platform = new WindowsFileIdentity()
  let fileVerification: Awaited<ReturnType<typeof preparePackageVerification>> | undefined
  const closeLinks = async () => {
    const owner = links
    links = undefined
    if (owner) await owner.close()
    else await platform.close()
  }
  let version: string
  let work: string
  const close = async () => {
    try { await worker?.close() } finally { fileVerification?.park(); await closeLinks() }
  }
  const prepareExtra = () => predownload ? null : prepareComponents(game, dir, ini, signal)
  try {
    if (flow === 'chunk') {
      const branches = await getGameBranches(game, signal)
      if (!branches.main) throw new Error('未找到对应的游戏分支')
      // A pre-download exists only when the official branch response carries a
      // newer pre_download branch. Never synthesize one from the main branch.
      if (predownload && !branches.preDownload) throw new Error('官方尚未发布预下载版本')
      const target = predownload ? branches.preDownload! : branches.main
      const warm = await getSophonBuild(branches.main, undefined, signal)
      const { ignoreFields, blacklist } = await selectionFiles(game, dir, config)
      version = target.tag
      work = gameWorkKey(game, local, version, mode)
      await validateGameWork(dir, work)
      const main = branches.main
      const prepareChunks = async () => {
        const plan = await getSophonPlan(main, target, local, signal, audio, ignoreFields, warm, scenario)
        worker = new HoYoWorker(paths.worker)
        const setup: SophonSetup = { dir, gameId: GAME_IDS[game], userData: paths.userData, launcherVersion: paths.launcherVersion,
          plan, version: local, predownload, hpatchz: paths.hpatchz, blacklist, work,
          cacheTarget: gameWorkKey(game, local, version, 'sophon-cache') }
        await worker.run({ type: 'prepare', setup }, { signal, ...activity })
      }
      const [chunk, extra] = await Promise.allSettled([prepareChunks(), prepareExtra()])
      if (chunk.status === 'rejected') throw chunk.reason
      if (extra.status === 'rejected') throw extra.reason
      steps.push(async ctx => {
        if (!predownload) await moveCachedResources(dir, config, ctx.signal)
        await worker!.run({ type: 'update' }, ctx)
      })
      if (!predownload) steps.push(async ctx => {
        ctx.phase('正在校验更新文件…', 'checking', 1)
        await moveCachedResources(dir, config, ctx.signal)
        await worker!.run({ type: 'verify' }, ctx)
      })
      if (extra.value) steps.push(...componentSteps(dir, ini, extra.value, work))
    } else {
      const packages = await getHoYoPackages(game, local, signal)
      const target = predownload ? packages.preDownload : packages.main
      if (!target) throw new Error('未找到对应的游戏压缩包')
      version = target.version
      work = gameWorkKey(game, local, version, mode)
      await validateGameWork(dir, work)
      const files = selectPackageFiles(target, audio)
      const [verify, extra, storage] = await Promise.allSettled([
        predownload ? undefined : preparePackageVerification(dir, target.resListUrl, audio, signal, work),
        prepareExtra(), platform.seekPenalty(dir)
      ])
      if (verify.status === 'rejected') throw verify.reason
      if (extra.status === 'rejected') throw extra.reason
      const concurrency = storageConcurrency(storage.status === 'fulfilled' ? storage.value : null)
      const verification = verify.value
      fileVerification = verification
      steps.push(async ctx => {
        const checkedFiles = await verification?.load(ctx.signal)
        if (!predownload) await moveCachedResources(dir, config, ctx.signal)
        ctx.phase(predownload ? '正在预下载…' : '正在下载游戏更新…', 'downloading')
        await downloadPackages(dir, files, ctx.signal, ctx.progress, work, concurrency.download)
        if (checkedFiles) {
          ctx.phase('正在解压并应用游戏更新…', 'extracting', 1)
          links ??= new HardLinkService(paths.userData, GAME_IDS[game], platform)
          await applyPackages(dir, files, paths.hpatchz, ctx.signal, links, work, checkedFiles, concurrency.patch)
        }
      })
      if (verification) steps.push(async ctx => {
        const checkedFiles = await verification.load(ctx.signal)
        if (!verification.progress.pending) ctx.phase('正在校验更新文件…', 'checking', 1)
        await moveCachedResources(dir, config, ctx.signal)
        await verifyUpdatedPackages(dir, checkedFiles, ctx.signal, ctx.progress, work, ctx, concurrency.download, verification.progress)
      })
      if (extra.value) steps.push(...componentSteps(dir, ini, extra.value, work))
    }
    steps.push(async ctx => {
      ctx.phase('正在保存游戏版本…', 'checking', 1)
      if (predownload) ini.set('predownload', [local, version, audioEnumNames(audio)].join(','))
      else { ini.set('game_version', version); ini.delete('predownload') }
      ctx.signal.throwIfAborted()
      await cleanGameWork(dir, work)
      await writeIni(dir, game, ini)
      if (flow === 'chunk' && !predownload) {
        try {
          const cache = await openSophonCacheOwnership(dir, gameWorkKey(game, local, version, 'sophon-cache'))
          await cache.release()
          await cache.save()
        } catch (error) { log('游戏已更新，暂时无法回收归档缓存', error) }
      }
    })
    return new HoYoSteps(steps, close, async () => {
      try {
        await worker?.run({ type: 'park' }, { signal: new AbortController().signal, progress() {}, phase() {} })
      } finally { fileVerification?.park(); await closeLinks() }
    })
  } catch (error) {
    await close()
    throw error
  }
}
