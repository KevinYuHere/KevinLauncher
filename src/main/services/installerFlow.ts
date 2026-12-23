import { app } from 'electron'
import { join } from 'path'
import { resolveInstallationLayout } from './installationLayout'
import type { InstallerProgress } from '@shared/types'
import {
  applyPayload, closeRunningInstances, installedVersion,
  writeShortcuts, writeUninstallEntry
} from './install'
import { backupDataDirectory, requireBackup } from './dataBackup'
import {
  currentDataDir, estimateDataCopyBytes, hasData, seedDataDir, writeDataDir
} from './dataDir'
import { currentAppVersion } from './appVersion'
import { clearUpgradeSource, recordUpgradeSource } from './appActivation'
import { AppStore } from './appStore'
import { applyAutoStart } from './autostart'
import { log } from './logger'
import { compareVersions, isSemVerVersion } from '@shared/version'
import { launcherExecutableName, trialBuild } from './buildIdentity'
import { requireDiskSpace } from './diskSpace'
import { directorySize } from './updateDownload'

export async function installLauncher(
  requested: string,
  dataPath: string | undefined,
  onProgress: (progress: InstallerProgress) => void
): Promise<string> {
  const { dir, source, current, target, moving } = await resolveInstallationLayout(requested, dataPath)

  await applyPayload(source, dir, progress => onProgress({ phase: 'copying', ...progress }), {
    beforeStage: async (programSpace, previousDirectory) => {
      if (!(await closeRunningInstances(dir))) {
        throw new Error('安装器未能确认当前启动器已正常退出，请重试安装。')
      }
      // Once the old instance closes, it can no longer race with the backup or
      // change the version pointer we are about to record.
      const version = currentAppVersion()
      const previous = await installedVersion(previousDirectory ?? dir, true)
      const reason = `install ${version}`
      const currentBytes = await estimateDataCopyBytes(current)
      const targetBytes = moving ? await estimateDataCopyBytes(target) : 0
      await requireDiskSpace([
        ...programSpace,
        { path: current, bytes: currentBytes },
        { path: target, bytes: targetBytes }
      ])
      requireBackup(await backupDataDirectory(current, reason))
      if (moving) requireBackup(await backupDataDirectory(target, reason))

      // Leave a real proof before any program directory is switched. When the
      // installer also moves the data directory, write the same proof to both
      // sides so the migration can never resurrect a stale proof from the old
      // directory and overwrite the new one.
      const proofDirs = moving ? [current, target] : [target]
      try {
        if (isSemVerVersion(previous) && isSemVerVersion(version)) {
          const comparison = compareVersions(previous, version)
          if (comparison < 0) {
            for (const dataDir of proofDirs) {
              await recordUpgradeSource(dataDir, previous, version, 'install')
            }
          } else if (comparison > 0) {
            for (const dataDir of proofDirs) await clearUpgradeSource(dataDir, true)
          }
        } else {
          // Fresh install or an unreadable/foreign pointer: no upgrade proof.
          for (const dataDir of proofDirs) await clearUpgradeSource(dataDir, true)
        }
      } catch (error) {
        throw new Error('无法记录升级来源，安装已停止', { cause: error })
      }
      if (moving && !(await hasData(target)) && await hasData(current)) {
        // Seeding copies the just-published backup slot and the quiescent game
        // index as well as the live data. Account for both before replacing the program.
        const dataStage = await directorySize(target) + await estimateDataCopyBytes(current, true)
        await requireDiskSpace([...programSpace, { path: target, bytes: dataStage }])
      }
    },
    afterCommit: async freshInstall => {
      onProgress({ phase: 'shortcuts', done: 0, total: 0, current: '' })
      writeShortcuts(dir)
      await writeUninstallEntry(dir, currentAppVersion())
      if (trialBuild) return
      await seedDataDir(target, currentDataDir(), writeDataDir)
      app.setPath('userData', target)
      if (freshInstall) {
        await AppStore.reload()
        await AppStore.setLauncher({ autoStart: 'window' })
        await applyAutoStart('window', join(dir, launcherExecutableName))
      }
    }
  })
  log(`install: finished (${dir})`)
  return dir
}
