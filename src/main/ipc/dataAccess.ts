import { OperationCoordinator } from '../services/operationCoordinator'

const operations = new OperationCoordinator()
export const {
  launcher: launcherUpdateAccess, withExclusiveDataAccess, withShutdownDataAccess,
  currentDataGeneration, advanceDataGeneration, isDataRecoveryRequired, requireDataRecovery
} = operations

/** Transactions acquire access around their own work, not the file picker. */
const TRANSACTIONS = new Set(['data:export', 'data:import', 'dataDir:set', 'gameDiscovery:scan', 'gameDiscovery:cancel'])

export function runWithDataAccess<T>(channel: string, action: () => T | Promise<T>): Promise<T> {
  // Cancellation and close must stay available while draining other requests.
  if (channel === 'update:cancel' || channel === 'wallpaper:modelCancel' || channel === 'window:close') {
    return operations.run('bypass', action)
  }
  if (TRANSACTIONS.has(channel)) return operations.run('transaction', action)
  return operations.run(channel === 'update:start' ? 'game' : 'normal', action)
}
