import {
  onUpgradeMigrationChanged,  upgradeMigrationAction,
  upgradeMigrationAdvance,
  upgradeMigrationComplete,
  upgradeMigrationFailed,
  upgradeMigrationFinish,
  upgradeMigrationNext,
  upgradeMigrationRelease,
  upgradeMigrationRetry,
  upgradeMigrationSingle,
  upgradeMigrationStatus
} from '../services/upgradeMigration'
import type { UpgradeMigrationSingleReason } from '@shared/upgradeMigration'
import { handleIpc } from './access'
import { broadcast } from './context'

/**
 * One-time upgrade migration. The loading screen owns image work; these
 * handlers only expose the durable queue and validated persistence.
 */
export function registerUpgradeMigrationIpc(): void {
  onUpgradeMigrationChanged(state => broadcast('upgrade:migrationChanged', state))
  handleIpc('upgrade:migrationAction', (_event, id, command) => upgradeMigrationAction(id, command))
  handleIpc('upgrade:migrationAdvance', () => upgradeMigrationAdvance())
  handleIpc('upgrade:migrationStatus', () => upgradeMigrationStatus())
  handleIpc('upgrade:migrationNext', () => upgradeMigrationNext())
  handleIpc('upgrade:migrationRelease', () => upgradeMigrationRelease())
  handleIpc('upgrade:migrationComplete', (_event, taskId: string, layers: Uint8Array[], bottom: boolean) =>
    upgradeMigrationComplete(taskId, layers, bottom)
  )
  handleIpc('upgrade:migrationFailed', (_event, taskId: string, error: string) =>
    upgradeMigrationFailed(taskId, error)
  )
  handleIpc('upgrade:migrationSingle', (_event, taskId: string, reason: UpgradeMigrationSingleReason) =>
    upgradeMigrationSingle(taskId, reason)
  )
  handleIpc('upgrade:migrationRetry', async () => {
    const result = await upgradeMigrationRetry()
    broadcast('themes:changed')
    broadcast('modules:changed')
    broadcast('launcher:changed')
    return result
  })
  handleIpc('upgrade:migrationFinish', async () => {
    const result = await upgradeMigrationFinish()
    broadcast('themes:changed')
    broadcast('modules:changed')
    broadcast('launcher:changed')
    broadcast('apps:changed')
    return result
  })
}
