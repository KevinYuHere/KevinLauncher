import type { AddonId, AppEntry, UpdateInfo, UpdateMode, UpdateStatus } from '@shared/types'
import { gameInstallDirectory } from '../services/gameInstallDirectory'
import type { HoYoGame } from './hoyoplay'
import { getEndfieldUpdateInfo, runEndfieldUpdate } from './endfieldUpdate'
import { getIdentityVUpdateInfo, runIdentityVUpdate } from './identityVUpdate'
import { parseIdentityVInstallerReference } from './identityVRelease'
import { getNteUpdateInfo, runNteUpdate } from './nteUpdate'
import {
  isAbortSignal,
  resolveNativeCheck,
  type NativeUpdateCheckOptions
} from './nativeUpdateCheck'

/**
 * Games whose updater is implemented outside the miHoYo / Arknights pipelines.
 * The ids are stable config values; never reuse a display name as an id.
 */
export const NATIVE_GAME_IDS = ['endfield', 'nte', 'identityv'] as const
export type NativeGameId = (typeof NATIVE_GAME_IDS)[number]

/**
 * Everything a native updater may use. `directory` is the configured game
 * directory (for Identity V it may be the idv-login directory or empty when
 * only the selected launcher executable is configured), `userData` is the
 * launcher data directory, and `onProgress` accepts partial status updates.
 *
 * `entry` is the real application entry loaded from the main-process AppStore;
 * adapters must not accept paths or versions from an uploaded/forged entry.
 */
export interface NativeGameUpdateContext {
  directory: string
  userData: string
  mode: UpdateMode
  signal: AbortSignal
  onProgress: (progress: Partial<UpdateStatus>) => void
  entry?: AppEntry
}

const IDENTITY_V: NativeGameId = 'identityv'

/** Petit Planet uses the existing HoYoPlay pipeline, not a native adapter. */
const HOYO_UPDATE_ADDONS = new Set(['genshin', 'starrail', 'zzz', 'petitplanet'])

export function isHoYoUpdateAddon(game: unknown): boolean {
  return typeof game === 'string' && HOYO_UPDATE_ADDONS.has(game)
}

/** Map an add-on id to the HoYoPlay pipeline; null for every other game. */
export function hoyoUpdateGame(game: unknown): HoYoGame | null {
  return isHoYoUpdateAddon(game) ? (game as HoYoGame) : null
}

export function isNativeGameId(value: unknown): value is NativeGameId {
  return typeof value === 'string' && (NATIVE_GAME_IDS as readonly string[]).includes(value)
}

/** Boolean form used by the IPC/manager dispatch. */
export function isNativeGameAddon(addonId: unknown): boolean {
  return isNativeGameId(addonId)
}

/** Resolve an add-on id to its native updater, or null for other pipelines. */
export function nativeGameFor(addonId: unknown): NativeGameId | null {
  return isNativeGameId(addonId) ? addonId : null
}

export function isIdentityVAddon(addonId: unknown): boolean {
  return addonId === IDENTITY_V
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : '更新服务返回了无效结果'
}

function nullableVersion(value: unknown, field: string): string | null {
  if (value === null) return null
  if (typeof value !== 'string' || !value.trim()) throw new Error(`更新服务返回的 ${field} 无效`)
  return value
}

function byteCount(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`更新服务返回的 ${field} 无效`)
  }
  return Math.ceil(value)
}

function optionalByteCount(value: unknown, field: string): number | undefined {
  return value === undefined ? undefined : byteCount(value, field)
}

function fallbackInfo(game: NativeGameId, message: string): UpdateInfo {
  return {
    game: game as AddonId,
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

/**
 * Validate the adapter result before it reaches the renderer. The adapters own
 * remote data validation; this second check keeps a malformed adapter result
 * from silently becoming a fake "up to date" / fake version in the UI.
 */
export function validateNativeUpdateInfo(game: NativeGameId, raw: unknown): UpdateInfo {
  if (!raw || typeof raw !== 'object') throw new Error('更新服务返回了无效结果')
  const value = raw as Partial<UpdateInfo>
  if (value.game !== (game as string)) throw new Error('更新服务返回了不匹配的游戏信息')
  if (typeof value.hasUpdate !== 'boolean' || typeof value.supported !== 'boolean') {
    throw new Error('更新服务返回了无效的版本状态')
  }
  const info: UpdateInfo = {
    game: game as AddonId,
    currentVersion: nullableVersion(value.currentVersion, '当前版本'),
    latestVersion: nullableVersion(value.latestVersion, '最新版本'),
    preDownloadVersion: nullableVersion(value.preDownloadVersion, '预下载版本'),
    hasUpdate: value.hasUpdate,
    supported: value.supported,
    mainSizeBytes: byteCount(value.mainSizeBytes, '更新包大小'),
    preDownloadSizeBytes: byteCount(value.preDownloadSizeBytes, '预下载大小')
  }
  if (value.preDownloadFinished !== undefined) {
    if (typeof value.preDownloadFinished !== 'boolean') throw new Error('更新服务返回了无效的预下载状态')
    info.preDownloadFinished = value.preDownloadFinished
  }
  if (value.installerReady !== undefined) {
    if (typeof value.installerReady !== 'boolean') throw new Error('更新服务返回了无效的安装包状态')
    info.installerReady = value.installerReady
  }
  if (value.installerRef !== undefined) {
    if (game !== IDENTITY_V) throw new Error('更新服务返回了无效的安装包引用')
    const installerRef = parseIdentityVInstallerReference(value.installerRef)
    if (!installerRef) throw new Error('更新服务返回了无效的安装包引用')
    info.installerRef = installerRef
  }
  const mainRemaining = optionalByteCount(value.mainRemainingBytes, '剩余更新大小')
  if (mainRemaining !== undefined) info.mainRemainingBytes = mainRemaining
  const preRemaining = optionalByteCount(value.preDownloadRemainingBytes, '剩余预下载大小')
  if (preRemaining !== undefined) info.preDownloadRemainingBytes = preRemaining
  if (value.mainRemainingUnknown !== undefined) {
    if (typeof value.mainRemainingUnknown !== 'boolean') throw new Error('更新服务返回了无效的剩余量状态')
    info.mainRemainingUnknown = value.mainRemainingUnknown
  }
  if (value.localReuseChecked !== undefined) {
    if (typeof value.localReuseChecked !== 'boolean') throw new Error('更新服务返回了无效的本地校验状态')
    info.localReuseChecked = value.localReuseChecked
  }
  if (value.message !== undefined) {
    if (typeof value.message !== 'string') throw new Error('更新服务返回了无效的说明')
    if (value.message) info.message = value.message
  }
  if (info.hasUpdate && value.latestVersion === null) {
    throw new Error('更新服务报告了更新，但未提供最新版本')
  }
  if (game === IDENTITY_V && info.preDownloadVersion !== null) {
    throw new Error('第三方启动器不支持预下载版本')
  }
  return info
}

export type NativeGameUpdateCheckOptions = NativeUpdateCheckOptions

/**
 * Check a native game. Errors become an unsupported result with a readable
 * message, matching the existing game check behavior (the caller still gets a
 * version panel instead of a stale/blank state).
 */
export async function getNativeGameUpdateInfo(
  entry: AppEntry,
  userData: string,
  signalOrOptions?: AbortSignal | NativeUpdateCheckOptions,
  maybeOptions?: NativeUpdateCheckOptions
): Promise<UpdateInfo> {
  if (!entry || typeof entry !== 'object') throw new Error('缺少应用信息，无法检查更新')
  const game = nativeGameFor(entry.addonId)
  if (!game) throw new Error('这个应用没有绑定原生游戏更新模块')
  if (typeof userData !== 'string' || !userData.trim()) throw new Error('缺少用户数据目录')
  const check = resolveNativeCheck(signalOrOptions, maybeOptions)
  const { signal } = check
  const detail = check.options.detail === true
  const fresh = check.options.fresh === true
  const directory = gameInstallDirectory(entry)
  if (!directory.trim() && game !== IDENTITY_V) return fallbackInfo(game, '请先设置游戏安装目录')
  try {
    let raw: unknown
    if (game === IDENTITY_V) {
      // Identity V has its own cached-installer check; it has no local-reuse
      // estimate to scan.
      raw = await getIdentityVUpdateInfo(entry, userData, signal)
    } else if (!check.explicit) {
      raw = game === 'endfield'
        ? await getEndfieldUpdateInfo(directory, signal)
        : await getNteUpdateInfo(directory, signal)
    } else if (detail) {
      const options = { detail: true, fresh }
      raw = game === 'endfield'
        ? await getEndfieldUpdateInfo(directory, signal, options)
        : await getNteUpdateInfo(directory, signal, options)
    } else {
      // An explicit non-detailed query is the cheap home-page check. A bare
      // historical call (only the third AbortSignal) keeps the adapter's
      // default behavior so existing callers and fixtures stay compatible.
      raw = game === 'endfield'
        ? await getEndfieldUpdateInfo(directory, signal, { background: true })
        : await getNteUpdateInfo(directory, signal, { background: true })
    }
    return validateNativeUpdateInfo(game, raw)
  } catch (error) {
    return fallbackInfo(game, errorMessage(error))
  }
}

/**
 * Run one native updater. Concurrency, cancellation draining, progress
 * throttling and the final task state are the UpdateManager's responsibility;
 * adapters only report partial status and throw a real error on failure.
 */
export async function runNativeGameUpdate(context: NativeGameUpdateContext): Promise<void> {
  if (!context || typeof context !== 'object') throw new Error('缺少更新任务信息')
  const entry = context.entry
  if (!entry || typeof entry !== 'object') throw new Error('缺少应用信息，无法更新')
  const game = nativeGameFor(entry.addonId)
  if (!game) throw new Error('这个应用没有绑定原生游戏更新模块')
  if (context.mode !== 'update' && context.mode !== 'preDownload') throw new Error('无效的更新方式')
  if (typeof context.directory !== 'string') throw new Error('游戏目录无效')
  if (typeof context.userData !== 'string' || !context.userData.trim()) throw new Error('缺少用户数据目录')
  if (typeof context.onProgress !== 'function') throw new Error('缺少进度回调')
  if (!isAbortSignal(context.signal)) throw new Error('更新任务的取消信号无效')
  if (!context.directory.trim() && game !== IDENTITY_V) throw new Error('请先设置游戏安装目录')
  if (game === IDENTITY_V && context.mode === 'preDownload') {
    throw new Error('第三方启动器不支持预下载')
  }
  context.signal.throwIfAborted()

  if (game === 'endfield') await runEndfieldUpdate(context)
  else if (game === 'nte') await runNteUpdate(context)
  else await runIdentityVUpdate(context)

  // An adapter that ignored the signal must not turn a user cancellation into
  // a successful installation.
  context.signal.throwIfAborted()
}
