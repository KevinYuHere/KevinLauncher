import { defaultLaunchMethod } from '@shared/appEntry'
import { trialBuild } from '@shared/buildIdentity'
import type { AppEntry, UpdateInfo, UpdateStatus } from '@shared/types'

export interface GameUpdateResult {
  source: string
  info: UpdateInfo
}

/** Match the install hints actually used by the corresponding main-process adapter. */
export function updateInfoSource(entry: AppEntry): string {
  const directory = entry.gameDirectory?.trim()
  if (entry.addonId === 'identityv') {
    return JSON.stringify([entry.addonId, directory, entry.defaultLaunchMethodId,
      entry.launchMethods.map(m => [m.targetPath, m.workingDirectory])])
  }
  return JSON.stringify([entry.addonId, directory || null, directory ? null : defaultLaunchMethod(entry)?.targetPath.trim()])
}

export function infoFor(entry: AppEntry, result?: GameUpdateResult): UpdateInfo | undefined {
  return result && result.source === updateInfoSource(entry) ? result.info : undefined
}

/** A background response must never reinstate a stale pre-download marker after a verified repair. */
export function mergeBackgroundInfo(previous: UpdateInfo | undefined, next: UpdateInfo): UpdateInfo {
  if (!previous?.localReuseChecked || !next.supported ||
      previous.game !== next.game || previous.currentVersion !== next.currentVersion ||
      previous.latestVersion !== next.latestVersion || previous.preDownloadVersion !== next.preDownloadVersion ||
      previous.hasUpdate !== next.hasUpdate || previous.installerReady !== next.installerReady ||
      previous.mainSizeBytes !== next.mainSizeBytes || previous.preDownloadSizeBytes !== next.preDownloadSizeBytes) {
    return next
  }
  const repair = previous.preDownloadFinished === false && (previous.preDownloadRemainingBytes ?? 0) > 0
  return {
    ...next,
    mainFootprint: previous.mainFootprint,
    preDownloadFootprint: previous.preDownloadFootprint,
    mainRemainingBytes: previous.mainRemainingBytes,
    preDownloadRemainingBytes: previous.preDownloadRemainingBytes,
    mainRemainingUnknown: previous.mainRemainingUnknown,
    localReuseChecked: true,
    preDownloadFinished: repair ? false : next.preDownloadFinished,
    message: repair ? previous.message : next.message
  }
}

/** Discard estimates after writes, including when a task pauses. */
export function afterGameTask(previous: UpdateInfo, status: UpdateStatus): UpdateInfo {
  const info = { ...previous }
  delete info.mainFootprint
  delete info.preDownloadFootprint
  delete info.mainRemainingBytes
  delete info.preDownloadRemainingBytes
  delete info.mainRemainingUnknown
  delete info.localReuseChecked
  delete info.message
  if (status.phase === 'done') {
    if (info.game === 'identityv' || status.mode === 'update') {
      info.hasUpdate = false
      delete info.preDownloadFinished
      if (info.game === 'identityv') {
        // Downloaded installers can be reopened without claiming they were installed.
        info.installerReady = true
        info.preDownloadVersion = null
      }
    } else {
      info.preDownloadFinished = true
    }
  } else if (status.phase === 'error' && status.mode === 'preDownload') {
    info.preDownloadFinished = false
  }
  return info
}

export interface DailyChecks {
  day: string
  reads: Map<string, Promise<UpdateInfo>>
}

type Read = (appId: string, detail: boolean, fresh: boolean) => Promise<UpdateInfo>

/** New installs and task completion supersede pending reads, even when the app id is unchanged. */
export class GameUpdateChecks {
  private pending = new Map<string, { source: string }>()
  private daily = new Map<string, string>()

  constructor(private readonly read: Read) {}

  invalidate(appId: string): void {
    this.pending.delete(appId)
  }

  async check(entry: AppEntry, detail: boolean, fresh: boolean, batch?: DailyChecks): Promise<GameUpdateResult | null> {
    const { id } = entry
    const source = updateInfoSource(entry)
    const active = this.pending.get(id)
    if (!detail && !fresh && active?.source === source) return null
    const key = batch && batch.day + source
    if (key && this.daily.get(id) === key) return null
    if (key) this.daily.set(id, key)
    const request = { source }
    this.pending.set(id, request)
    try {
      // Trial previews are per entry. Only share simultaneous background reads
      // for the exact same configured game and install hints in a single sweep.
      const reads = !trialBuild && !detail && !fresh ? batch?.reads : undefined
      let read = reads?.get(source)
      if (!read) {
        read = this.read(id, detail, fresh)
        reads?.set(source, read)
      }
      const info = await read
      return this.pending.get(id) === request ? { source, info } : null
    } catch (error) {
      if (key && this.pending.get(id) === request) this.daily.delete(id)
      throw error
    } finally {
      if (this.pending.get(id) === request) this.pending.delete(id)
    }
  }

  retain(apps: ReadonlyMap<string, AppEntry>): void {
    for (const id of this.daily.keys()) if (!apps.get(id)?.addonId) this.daily.delete(id)
    for (const [id, request] of this.pending) {
      const entry = apps.get(id)
      if (!entry?.addonId || request.source !== updateInfoSource(entry)) this.invalidate(id)
    }
  }
}
