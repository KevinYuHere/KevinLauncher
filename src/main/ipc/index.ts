import { powerMonitor } from 'electron'
import { registerReminderIpc } from './reminders'
import { registerDailyBoardIpc } from './dailyBoard'
import { onBeforeShutdown } from '../services/shutdown'
import { log } from '../services/logger'
import type { PlaySessionRecord } from '../services/playTimeStore'
import { broadcast, gacha, playTime, runtime, updates } from './context'
import { isDataRecoveryRequired, runWithDataAccess, withShutdownDataAccess } from './dataAccess'
import { registerAnnualReportIpc } from './annualReport'
import { registerAppsIpc } from './apps'
import { registerThemeIpc } from './appearance'
import { dispatchModuleEvent, registerThemeModulesIpc } from './themeModules'
import { moduleHost } from '../services/moduleHost'
import { finishThemeSession } from '../services/themeRegistry'
import { registerAppUpdateIpc } from './appUpdate'
import { registerBackupIpc } from './backup'
import { registerFontsIpc } from './fonts'
import { cancelGachaFetches, gachaBusy, registerGachaIpc } from './gacha'
import { historyBusy, registerGameHistoryImportIpc } from './gameHistoryImport'
import { inProgress } from '@shared/updateAgenda'
import { registerGalleryIpc } from './gallery'
import { registerGameDiscoveryIpc } from './gameDiscovery'
import { registerHousekeepingIpc } from './housekeeping'
import { registerInstallerIpc } from './installer'
import { registerKevinHudIpc } from './kevinHud'
import { registerLaunchIpc } from './launch'
import { registerLinkedLaunchIpc } from './linkedLaunch'
import { registerMediaIpc } from './media'
import { registerUpdateIpc } from './update'
import { registerQueueIpc } from './updateQueue'
import { registerWallpaperIpc } from './wallpaper'
import { registerWindowIpc } from './window'
import { registerUpgradeMigrationIpc } from './upgradeMigration'
import { registerBootDiscoveryIpc } from './bootDiscovery'

export { appUpdate, registerUpdatePreview, runtime, updates } from './context'
export { warmUpFonts } from './fonts'

function recordSessions(records: PlaySessionRecord[], flush = false): void {
  if (!records.length) return
  void runWithDataAccess('playtime:session-ended', async () => {
    for (const record of records) await playTime.addSession(record)
    if (flush) await playTime.flush()
    broadcast('playtime:changed')
  }).catch((error) => log(`playTime: could not record ended session (${String(error)})`))
}

/**
 * Registers every IPC handler and wires the cross-cutting events. Domain
 * handlers live in the sibling modules; this file only orchestrates them.
 * The returned startup hook runs once the desktop tray is available.
 */
export function registerIpc(mode: 'app' | 'install' | 'uninstall' = 'app'): (() => void) | undefined {
  registerInstallerIpc()
  registerWindowIpc()
  if (mode !== 'app') return

  runtime.onChanged(() => broadcast('runtime:changed'))
  moduleHost.connect({running:()=>runtime.list(), status:id=>updates.status(id),total:id=>playTime.readableTotal(id),
    week:(id,start,now)=>playTime.readableWeek(id,start,now),event:dispatchModuleEvent})
  runtime.onChanged(()=>moduleHost.observe())
  runtime.onConfirmedEnd((id,start,end,ms)=>moduleHost.ended(id,start,end,ms))
  updates.onProgress((status) => broadcast('update:progress', status))

  if (!isDataRecoveryRequired()) void playTime.load().catch((error) => log(`playTime: ${String(error)}`))
  runtime.onSessionEnded((record) => recordSessions([record]))
  powerMonitor.on('suspend', () => recordSessions(runtime.suspendSessions(), true))
  powerMonitor.on('resume', () => runtime.resumeObservations())
  // On exit, close out sessions that are still running and flush pending saves
  // so the last stretch of play time is not lost.
  onBeforeShutdown(async (beforeDispose) => {
    const resumePolling = runtime.pausePolling()
    try {
      await withShutdownDataAccess(async () => {
        cancelGachaFetches()
        await updates.stopTasks()
      }, async () => {
        if (!isDataRecoveryRequired()) {
          for (const record of runtime.checkpointSessions()) await playTime.addSession(record)
          const results = await Promise.allSettled([playTime.flush(), gacha.flush()])
          const failure = results.find((result) => result.status === 'rejected')
          if (failure) throw failure.reason
        }
        await beforeDispose?.()
        const disposals = await Promise.allSettled([gacha.dispose(), runtime.dispose()])
        await finishThemeSession()
        for (const result of disposals) {
          if (result.status === 'rejected') log(`shutdown: service disposal failed (${String(result.reason)})`)
        }
      })
    } catch (error) {
      updates.resumeTasks()
      resumePolling()
      throw error
    }
  })

  registerAnnualReportIpc()
  registerDailyBoardIpc()
  const queue = registerQueueIpc()
  registerAppsIpc(id => {
    if (queue.reserved(id) || runtime.isRunning(id) || inProgress(updates.status(id)) || gachaBusy(id) || historyBusy(id)) {
      throw new Error('请先退出该应用，等待更新和记录同步结束后再归档')
    }
  })
  registerThemeIpc()
  registerThemeModulesIpc()
  registerGameDiscoveryIpc()
  registerBootDiscoveryIpc()
  registerFontsIpc()
  registerKevinHudIpc()
  registerLaunchIpc(id => queue.reserved(id, true))
  registerLinkedLaunchIpc()
  registerWallpaperIpc()
  registerMediaIpc()
  registerUpgradeMigrationIpc()
  const reloadReminders = registerReminderIpc()
  const reloadSchedules = () => { reloadReminders(); queue.reload() }
  registerBackupIpc(reloadSchedules)
  registerGachaIpc(historyBusy)
  registerGameHistoryImportIpc()
  registerUpdateIpc(queue.beforeManual)
  registerAppUpdateIpc()
  registerGalleryIpc()
  registerHousekeepingIpc()
  return reloadSchedules
}
