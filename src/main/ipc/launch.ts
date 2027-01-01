import { handleIpc } from './access'
import { BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { basename, dirname, isAbsolute } from 'path'
import { promises as fs } from 'node:fs'
import { defaultLaunchMethod, launchMethodById } from '@shared/appEntry'
import type { LaunchResult } from '@shared/types'
import { AppStore } from '../services/appStore'
import { Launcher, type LaunchSpec } from '../services/launcher'
import { gameInstallDirectory } from '../services/gameInstallDirectory'
import { checkedProfileLaunch } from '../services/extensionGameDiscovery'
import { gameRootPolicy } from '../services/extensionGameService'
import { isFileSystemRoot, realDirectoryPath } from '../services/directoryPath'
import { arknightsRecoveryPending } from '../update/arknightsCommit'
import { endfieldRecoveryPending } from '../update/endfieldCommit'
import { nteRecoveryPending } from '../update/nteCommit'
import { log } from '../services/logger'
import { playTime, runtime, updates } from './context'
import { prepareAppLaunchHud, prepareLinkedLaunchHud } from './kevinHud'

/** Runtime key for a linked-launch task (kept distinct from app ids). */
export const linkedRunKey = (id: string): string => `linked:${id}`

/**
 * Attach the HUD only to a launch that Launcher and Runtime both accepted. A
 * HUD preparation problem must never change the launch result; the renderer
 * still runs its ordinary post-launch window action when this returns false.
 */
async function withKevinHud(
  event: IpcMainInvokeEvent,
  result: LaunchResult,
  prepare: (senderId: number, window: BrowserWindow) => Promise<boolean>
): Promise<LaunchResult> {
  if (!result.ok) return result
  if (event.sender.isDestroyed()) return result
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window || window.isDestroyed()) return result
  try {
    const prepared = await prepare(event.sender.id, window)
    return prepared ? { ...result, kevinHudStarted: true } : result
  } catch (error) {
    log(`kevinHud: could not prepare launch (${String(error)})`)
    return result
  }
}

async function launchTracked(
  key: string, name: string, spec: LaunchSpec, monitor: string[], monitorRoot: string | null,
  record = true, gameId: string | null = null, monitorExecutable?: string
): Promise<LaunchResult> {
  const release = runtime.reserveLaunch(key)
  if (!release) return { ok: false, pid: null, elevated: false, error: '这个应用正在启动或运行中' }
  try {
    const { observation, ...result } = await Launcher.launch(spec, name)
    if (!result.ok) return result
    if (monitorExecutable) observation.monitorExecutable = monitorExecutable
    // Identity V's launch target is idv-login's BAT/embedded Python. Its own
    // directory is not a game directory; only an explicitly configured game
    // directory may supply the dwrg.exe location.
    const directory = monitorRoot ||
      (gameId === 'identityv' ? '' : dirname(observation.targetExecutable ?? spec.targetPath))
    if (isAbsolute(directory) && !isFileSystemRoot(directory)) {
      observation.monitorDirectory = await realDirectoryPath(directory).catch(() => undefined)
    }
    runtime.start(key, result.pid, result.elevated, monitor, record, observation, gameId)
    return result
  } finally {
    release()
  }
}

function launchError(error: unknown): string {
  return error instanceof Error && error.message ? error.message : '无法确认游戏目录状态，已阻止启动'
}

/**
 * A launched game must never read a directory whose transaction is still being
 * applied. All transactional updaters are checked regardless of the bound add-on:
 * one installation directory can back several launcher entries, so a launch
 * through another entry (or another game's add-on) must not bypass the gate.
 *
 * The journals are resolved through the same reparse-point guards as the
 * updaters. A malformed record, a linked work tree, or a pending journal blocks
 * the launch; a normal directory without a journal still launches.
 */
export async function assertGameLaunchAllowed(directory: string): Promise<void> {
  if (!directory || !isAbsolute(directory) || isFileSystemRoot(directory)) return
  const root = await realDirectoryPath(directory).catch(() => directory)
  const stat = await fs.lstat(root).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  })
  // A missing directory cannot hold a transaction; the launcher will report the
  // target problem without changing its normal launch behavior. A directory
  // that still resolves to a link cannot be trusted to expose the real journal,
  // so it fails closed instead of bypassing the check.
  if (!stat) return
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error('游戏目录不是实体目录，已阻止启动')
  }
  if (await updates.isUpdatingInstall(root)) {
    throw new Error('游戏正在更新，请等更新完成后再启动')
  }

  for (const [game, check] of [
    ['明日方舟', arknightsRecoveryPending],
    ['终末地', endfieldRecoveryPending],
    ['异环', nteRecoveryPending]
  ] as const) {
    const pending = await check(root).catch((error) => {
      throw new Error(game + '更新提交记录无效，已阻止启动：' + launchError(error))
    })
    if (pending) throw new Error('请先完成上次中断的' + game + '更新')
  }
}

export function registerLaunchIpc(installReserved?: (id: string) => boolean): void {
  handleIpc('apps:launch', async (e, id: string, methodId?: string) => {
    const store = await AppStore.load()
    const entry = store.apps.find((a) => a.id === id)
    if (!entry) throw new Error('应用不存在，可能已被移除')
    const method = launchMethodById(entry, methodId) ?? defaultLaunchMethod(entry)
    if (!method || !method.targetPath.trim()) {
      return {
        ok: false,
        pid: null,
        elevated: false,
        error: '尚未配置启动文件，请在「模块管理 → 启动按钮」中设置'
      }
    }
    // Check both the configured installation and the selected launch target.
    // They may differ (an official launcher in another directory, or a stale
    // entry), and either one can point at a directory with an unfinished
    // transaction. This also covers several entries sharing one installation.
    let profile: Awaited<ReturnType<typeof checkedProfileLaunch>> | undefined
    try {
      if (entry.extensionGame) profile = await checkedProfileLaunch(entry, method.targetPath, gameRootPolicy())
      const directories = new Set<string>()
      for (const candidate of [gameInstallDirectory(entry), dirname(method.targetPath)]) {
        if (!candidate || !isAbsolute(candidate) || isFileSystemRoot(candidate)) continue
        directories.add(await realDirectoryPath(candidate).catch(() => candidate))
      }
      for (const directory of directories) await assertGameLaunchAllowed(directory)
      if (installReserved?.(id)) throw new Error('游戏正在更新，请等更新完成后再启动')
    } catch (error) {
      return { ok: false, pid: null, elevated: false, error: launchError(error) }
    }

    const spec: LaunchSpec = {
      ...(profile?.standardUserOnly && {standardUserOnly: true}),
      targetPath: method.targetPath,
      arguments: method.arguments,
      workingDirectory: method.workingDirectory,
      runAsAdmin: method.runAsAdmin,
      environmentVariables: entry.environmentVariables
    }
    const result = await launchTracked(
      entry.id, entry.name, spec, entry.monitorProcessNames, entry.gameDirectory, true, entry.addonId, profile?.monitor
    )
    return withKevinHud(e, result, (senderId, window) =>
      prepareAppLaunchHud({
        senderId,
        window,
        appId: entry.id,
        launchPid: result.pid
      })
    )
  })

  // Linked launch: one file that starts several apps. Tracked as its own task
  // (key `linked:<id>`); it never touches an app's launch state.
  handleIpc('linked:launch', async (e, id: string, ownerAppId?: unknown) => {
    const list = await AppStore.linkedLaunches()
    const entry = list.find((item) => item.id === id)
    if (!entry) throw new Error('关联启动不存在，可能已被删除')
    if (!entry.targetPath.trim()) {
      return {
        ok: false,
        pid: null,
        elevated: false,
        error: '尚未配置启动文件，请在「关联启动」页面中设置'
      }
    }

    try {
      await assertGameLaunchAllowed(dirname(entry.targetPath))
    } catch (error) {
      return { ok: false, pid: null, elevated: false, error: launchError(error) }
    }
    const spec: LaunchSpec = {
      targetPath: entry.targetPath,
      arguments: entry.arguments,
      workingDirectory: entry.workingDirectory,
      runAsAdmin: entry.runAsAdmin
    }
    const result = await launchTracked(linkedRunKey(entry.id), entry.name, spec, [basename(entry.targetPath)], null, false)
    return withKevinHud(e, result, (senderId, window) =>
      prepareLinkedLaunchHud({
        senderId,
        window,
        linkedId: entry.id,
        // A malformed hint is not treated as "no hint"; it rejects HUD authority.
        ownerAppId: ownerAppId === undefined
          ? undefined
          : typeof ownerAppId === 'string' ? ownerAppId : '',
        launchPid: result.pid
      })
    )
  })

  handleIpc('runtime:list', () => runtime.list())
  handleIpc('runtime:stop', (_e, appId: string) => runtime.stop(appId))

  handleIpc('playtime:totals', async () => {
    await playTime.load()
    return playTime.totalsMap()
  })
  handleIpc('playtime:summary', async (_e, appId: string, days?: number) => {
    await playTime.load()
    return playTime.summary(appId, days)
  })
}
