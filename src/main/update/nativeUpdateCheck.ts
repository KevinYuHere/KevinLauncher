import { resolve } from 'node:path'
import type { UpdateInfo } from '@shared/types'

/**
 * Options shared by the native update-info checks.
 *
 * `detail` asks for a local-reuse scan (the update page / an explicit check).
 * `fresh` bypasses a completed detailed result, while still joining an
 * identical scan that is already running. `background` is an explicit
 * home-page/automatic check: it must not read remote manifests or hash local
 * files beyond the cheap version/marker state.
 */
export interface NativeUpdateCheckOptions {
  detail?: boolean
  fresh?: boolean
  background?: boolean
  /** Optional cancellation signal, accepted in the options object for parity. */
  signal?: AbortSignal
}

export interface ResolvedNativeCheck {
  signal?: AbortSignal
  options: NativeUpdateCheckOptions
  /** True when the caller supplied detail/fresh/background flags. */
  explicit: boolean
}

export function isAbortSignal(value: unknown): value is AbortSignal {
  return !!value && typeof value === 'object' &&
    typeof (value as AbortSignal).aborted === 'boolean' &&
    typeof (value as AbortSignal).addEventListener === 'function'
}

function isOptions(value: unknown): value is NativeUpdateCheckOptions {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    ('detail' in value || 'fresh' in value || 'background' in value || 'signal' in value)
}

function hasCheckFlags(value: NativeUpdateCheckOptions): boolean {
  return 'detail' in value || 'fresh' in value || 'background' in value
}

function optionSignal(options: NativeUpdateCheckOptions): AbortSignal | undefined {
  if (options.signal === undefined) return undefined
  if (!isAbortSignal(options.signal)) throw new Error('更新检查的取消信号无效')
  return options.signal
}

/**
 * Keep the historical third `AbortSignal` argument working and accept an
 * options object in the same position or as a fourth argument. An object that
 * is neither a signal nor a known options shape is still rejected, so a forged
 * renderer value cannot silently turn into a "fresh" check.
 */
export function resolveNativeCheck(
  signalOrOptions?: AbortSignal | NativeUpdateCheckOptions,
  maybeOptions?: NativeUpdateCheckOptions
): ResolvedNativeCheck {
  if (signalOrOptions === undefined) {
    const options = { ...(maybeOptions ?? {}) }
    return { signal: optionSignal(options), options, explicit: hasCheckFlags(options) }
  }
  if (isAbortSignal(signalOrOptions)) {
    const options = { ...(maybeOptions ?? {}) }
    return {
      signal: signalOrOptions,
      options,
      explicit: hasCheckFlags(options)
    }
  }
  if (isOptions(signalOrOptions)) {
    const options = { ...signalOrOptions, ...(maybeOptions ?? {}) }
    return { signal: optionSignal(options), options, explicit: hasCheckFlags(options) }
  }
  throw new Error('更新检查的取消信号无效')
}

export interface NativeDetailOutcome {
  /** Advertised sizes resolved by the detailed scan (NTE needs its manifest). */
  mainSizeBytes?: number
  preDownloadSizeBytes?: number
  mainRemainingBytes?: number
  preDownloadRemainingBytes?: number
  mainRemainingUnknown?: boolean
  preDownloadFinished?: boolean
  preDownloadVersion?: string | null
  /** False when a required manifest/cache verification could not finish. */
  localReuseChecked?: boolean
  message?: string
}

/** Apply a completed detail scan without inventing a successful zero-byte state. */
export function applyNativeDetailOutcome(info: UpdateInfo, outcome: NativeDetailOutcome): void {
  if (outcome.localReuseChecked === false) info.localReuseChecked = false
  else info.localReuseChecked = true
  if (outcome.mainSizeBytes !== undefined) info.mainSizeBytes = outcome.mainSizeBytes
  if (outcome.preDownloadSizeBytes !== undefined) info.preDownloadSizeBytes = outcome.preDownloadSizeBytes
  if (outcome.mainRemainingBytes !== undefined) info.mainRemainingBytes = outcome.mainRemainingBytes
  if (outcome.preDownloadRemainingBytes !== undefined) {
    info.preDownloadRemainingBytes = outcome.preDownloadRemainingBytes
  }
  if (outcome.mainRemainingUnknown !== undefined) {
    info.mainRemainingUnknown = outcome.mainRemainingUnknown
  }
  if (outcome.preDownloadVersion !== undefined) info.preDownloadVersion = outcome.preDownloadVersion
  if (outcome.preDownloadFinished !== undefined) info.preDownloadFinished = outcome.preDownloadFinished
  if (outcome.message) info.message = outcome.message
}

/** Re-entering the update page briefly reuses the last detailed scan. */
const DETAIL_TTL_MS = 15_000
const detailCache = new Map<string, { directory: string; at: number; value: NativeDetailOutcome }>()
const detailPending = new Map<string, {
  directory: string
  controller: AbortController
  promise: Promise<NativeDetailOutcome | undefined>
}>()

function normalizedDirectory(directory: string): string {
  return resolve(directory).replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
}

function ownsDirectory(candidate: string, directory?: string): boolean {
  if (!directory) return true
  const base = normalizedDirectory(directory)
  const value = normalizedDirectory(candidate)
  return value === base || value.startsWith(base + '\\') || base.startsWith(value + '\\')
}

/** Stop in-flight scans and drop cached totals after a task changes the install. */
export function invalidateNativeUpdateDetails(directory?: string): void {
  for (const [key, run] of detailPending) {
    if (!ownsDirectory(run.directory, directory)) continue
    detailPending.delete(key)
    run.controller.abort()
  }
  for (const [key, entry] of detailCache) {
    if (ownsDirectory(entry.directory, directory)) detailCache.delete(key)
  }
}

/** Alias mirroring `invalidateHoYoUpdateInfo` for callers that use that name. */
export const invalidateNativeUpdateInfo = invalidateNativeUpdateDetails

export function nativeDetailKey(game: string, directory: string, payload: unknown): string {
  return JSON.stringify([game, normalizedDirectory(directory), payload])
}

/**
 * Join an identical scan, reuse a recent completed result, or start one
 * cancellable scan. A manual refresh (`fresh`) bypasses the completed result
 * but never starts a second full verification beside an already running one.
 */
export function scanNativeUpdateDetail(
  key: string,
  directory: string,
  fresh: boolean,
  signal: AbortSignal | undefined,
  scan: (signal: AbortSignal) => Promise<NativeDetailOutcome>
): Promise<NativeDetailOutcome | undefined> {
  signal?.throwIfAborted()
  if (!fresh) {
    const cached = detailCache.get(key)
    if (cached && Date.now() - cached.at < DETAIL_TTL_MS) return Promise.resolve(cached.value)
    if (cached) detailCache.delete(key)
  }
  const running = detailPending.get(key)
  if (running) return running.promise
  const controller = new AbortController()
  const token = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  const promise = (async (): Promise<NativeDetailOutcome | undefined> => {
    try {
      const value = await scan(token)
      token.throwIfAborted()
      // A partial/failed scan is not a reusable detailed result.
      if (value.localReuseChecked !== false) {
        detailCache.set(key, { directory, at: Date.now(), value })
      }
      return value
    } catch (error) {
      if (token.aborted) {
        if (signal?.aborted) throw signal.reason ?? error
        return undefined
      }
      throw error
    } finally {
      if (detailPending.get(key)?.controller === controller) detailPending.delete(key)
    }
  })()
  detailPending.set(key, { directory, controller, promise })
  return promise
}
