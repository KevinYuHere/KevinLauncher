import { DataError } from '@shared/dataErrors'
import { OperationExecutor, type UpdateRequest } from './operationExecutor'
import type { Access, ExclusiveUse } from './operationPolicy'

/** The updater submits work. Only the coordinator owns and releases resources. */
export interface LauncherUpdateAccess {
  isActive(): boolean
  run(request: UpdateRequest, execute: () => Promise<void>): Promise<void>
  withSnapshot(action: () => Promise<void>): Promise<void>
  installWhenIdle(onWaiting: () => void, install: (waited: boolean) => Promise<void>): Promise<void>
}

export class OperationCoordinator {
  private readonly executor = new OperationExecutor()

  readonly launcher: LauncherUpdateAccess = {
    isActive: () => this.executor.current.updating,
    run: (request, run) => this.executor.execute({ ...request, run }),
    withSnapshot: run => this.withExclusiveDataAccess('snapshot', run),
    installWhenIdle: (onWaiting, run) => this.executor.execute({ kind: 'install', onWaiting, run })
  }

  run<T>(kind: Access, run: () => T | Promise<T>): Promise<T> {
    return this.executor.execute({ kind, run })
  }

  readonly withExclusiveDataAccess = <T>(kind: ExclusiveUse, run: () => Promise<T>): Promise<T> =>
    this.executor.execute({ kind, run })

  readonly withShutdownDataAccess = (cancelWork: () => Promise<void>, flush: () => Promise<void>): Promise<void> =>
    this.executor.shutdown(cancelWork, flush)

  readonly currentDataGeneration = (): number => this.executor.current.generation
  readonly advanceDataGeneration = (): void => this.executor.notify({ type: 'dataChanged' })
  readonly isDataRecoveryRequired = (): boolean => !!this.executor.current.recovery
  readonly requireDataRecovery = (cause?: unknown): void => {
    const details = cause instanceof Error ? `：${cause.message}` : ''
    const error = new DataError('RECOVERY_REQUIRED', '数据需要恢复，请重启启动器' + details)
    this.executor.notify({ type: 'recoveryRequired', error })
  }
}
