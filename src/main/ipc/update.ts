import { app } from 'electron'
import type { AddonId, AppEntry, UpdateInfo, UpdateMode } from '@shared/types'
import { handleIpc } from './access'
import { gameInstallDirectory } from '../services/gameInstallDirectory'
import { realDirectoryPath } from '../services/directoryPath'
import { AppStore } from '../services/appStore'
import { currentAppVersion } from '../services/appVersion'
import { getHoYoUpdateInfo, invalidateHoYoUpdateInfo } from '../update/hoyoplay'
import { withHoYoNetwork } from '../update/hoyoNetwork'
import { getArknightsUpdateInfo } from '../update/arknightsUpdate'
import {
  getNativeGameUpdateInfo, hoyoUpdateGame, isHoYoUpdateAddon, isIdentityVAddon, isNativeGameAddon
} from '../update/nativeGameUpdate'
import { openIdentityVReadyInstaller } from '../update/identityVUpdate'
import { invalidateNativeUpdateDetails } from '../update/nativeUpdateCheck'
import { getUpdatePreview, updates } from './context'
import { trialBuild } from '../services/buildIdentity'

/** Last directory/game queried per app, used to cancel only that game's scan. */
const updateTargets = new Map<string, { game: AddonId; directory: string }>()

async function rememberTarget(appId: string, game: AddonId, directory: string): Promise<void> {
  if (directory && isNativeGameAddon(game) && !isIdentityVAddon(game)) {
    // Native scans use the real path, including when an entry points through a junction.
    directory = await realDirectoryPath(directory).catch(() => directory)
  }
  updateTargets.set(appId, { game, directory })
}

function invalidateAppUpdate(appId: string): void {
  const target = updateTargets.get(appId)
  if (!target?.directory || isIdentityVAddon(target.game)) return
  // Native detail scans reuse the same package/cache state as a real task.
  // Clear them before/after the task so a scan cannot report pre-task numbers.
  if (isNativeGameAddon(target.game)) {
    invalidateNativeUpdateDetails(target.directory)
    return
  }
  // A false-positive HoYo invalidation could abort an unrelated game that
  // happens to share a directory string, so only the miHoYo route does this.
  if (!isHoYoUpdateAddon(target.game)) return
  invalidateHoYoUpdateInfo(target.directory)
}

function unsupportedInfo(game: AddonId, message: string): UpdateInfo {
  return {
    game,
    currentVersion: null,
    latestVersion: null,
    preDownloadVersion: null,
    hasUpdate: false,
    supported: false,
    mainSizeBytes: 0,
    preDownloadSizeBytes: 0,
    message
  }
}

/** `detail` / `fresh` are booleans only; anything else is treated as false. */
function flag(value: unknown): boolean {
  return value === true
}

export async function startGameUpdate(entry: AppEntry, mode: UpdateMode, ...admission: [] | [() => void]) {
  const { id: appId, addonId } = entry
  if (!addonId) throw new Error('请先绑定游戏模块')
  const gameDir = gameInstallDirectory(entry)
  await rememberTarget(appId, addonId, gameDir)
  // Do not let an earlier detailed scan keep hashing the pre-task state.
  invalidateAppUpdate(appId)
  if (isNativeGameAddon(addonId) && !isIdentityVAddon(addonId) && !gameDir.trim()) {
    throw new Error('请先设置游戏安装目录')
  }
  await updates.start(appId, mode, addonId, gameDir, entry, ...admission)
}

export function registerUpdateIpc(beforeManual?: (id: string, mode: UpdateMode) => Promise<void>): void {
  updates.onProgress(status => {
    if (status.phase === 'done' || status.phase === 'error' || status.phase === 'paused') {
      invalidateAppUpdate(status.appId)
    }
  })

  handleIpc('update:info', async (_e, appId: unknown, detail?: unknown, fresh?: unknown) => {
    if (typeof appId !== 'string' || !appId) throw new Error('无效的应用')
    const entry = await AppStore.findApp(appId)
    if (!entry) throw new Error('应用不存在，可能已被移除')
    const preview = trialBuild ? getUpdatePreview(appId) : undefined
    if (trialBuild && entry.addonId) {
      return {
        game: entry.addonId,
        currentVersion: null,
        latestVersion: preview?.hasUpdate ? '9.9.9' : null,
        preDownloadVersion: preview?.preDownloadVersion ?? null,
        hasUpdate: preview?.hasUpdate === true,
        supported: !!preview,
        mainSizeBytes: 0,
        preDownloadSizeBytes: 0,
        message: preview ? '本地模拟更新（不会下载真实游戏文件）' : '本地试用版不会连接真实游戏更新服务器'
      }
    }
    // Plain apps have no game module — report "unsupported" instead of throwing.
    if (!entry.addonId) {
      return unsupportedInfo('genshin', '这个应用还没有绑定游戏模块，无法检查或更新游戏')
    }
    const gameDir = gameInstallDirectory(entry)
    // Cheap queries have no local scan to cancel. Keep the task's directory
    // intact and avoid a redundant realpath lookup on the home screen.
    const querySpecified = detail !== undefined || fresh !== undefined
    if (!querySpecified || flag(detail)) await rememberTarget(appId, entry.addonId, gameDir)

    if (isNativeGameAddon(entry.addonId)) {
      // The service reads the real AppStore entry; renderer-supplied entries or
      // file paths are never accepted here. Forward the explicit query flags;
      // a bare `update:info` keeps the historical two-argument call so older
      // callers and fixtures retain their documented behavior.
      return querySpecified
        ? getNativeGameUpdateInfo(entry, app.getPath('userData'), undefined, {
            detail: flag(detail),
            fresh: flag(fresh)
          })
        : getNativeGameUpdateInfo(entry, app.getPath('userData'))
    }
    if (entry.addonId === 'arknights') {
      return getArknightsUpdateInfo(gameDir)
    }
    const hoyo = hoyoUpdateGame(entry.addonId)
    if (!hoyo) {
      return unsupportedInfo(entry.addonId, '这个游戏暂时不支持由本启动器检查更新')
    }
    return withHoYoNetwork(app.getPath('userData'), 'desktop',
      () => getHoYoUpdateInfo(hoyo, gameDir, { detail: flag(detail), fresh: flag(fresh) }),
      currentAppVersion()) as Promise<UpdateInfo>
  })

  handleIpc('update:start', async (_e, appId: unknown, mode: unknown, installerRef?: unknown) => {
    if (typeof appId !== 'string' || !appId) throw new Error('无效的应用')
    if (mode !== 'update' && mode !== 'preDownload') throw new Error('无效的更新方式')
    // Preview mode: fake the download instead of hitting the real servers.
    const preview = trialBuild ? getUpdatePreview(appId) : undefined
    if (preview) {
      updates.simulate(appId, mode, mode === 'preDownload' ? preview.stopAt : undefined)
      return
    }
    if (trialBuild) throw new Error('本地试用版不会连接真实游戏更新服务器')
    const entry = await AppStore.findApp(appId)
    if (!entry?.addonId) throw new Error('这个应用还没有绑定游戏模块，无法检查或更新游戏')
    // A renderer-supplied reference is only a hint for the exact cached
    // installer it just saw. Identity V's service validates it against its own
    // trusted download record and re-hashes the local file; paths and URLs are
    // never accepted from the renderer and this branch never touches network.
    if (isIdentityVAddon(entry.addonId) && mode === 'update' && installerRef !== undefined) {
      await openIdentityVReadyInstaller(app.getPath('userData'), installerRef)
      return
    }
    await beforeManual?.(appId, mode)
    await startGameUpdate(entry, mode)
  })

  handleIpc('update:cancel', (_e, appId: unknown) => {
    if (typeof appId !== 'string' || !appId) throw new Error('无效的应用')
    invalidateAppUpdate(appId)
    updates.cancel(appId)
  })

  handleIpc('update:status', (_e, appId: unknown) => {
    if (typeof appId !== 'string' || !appId) throw new Error('无效的应用')
    return updates.status(appId)
  })
}
