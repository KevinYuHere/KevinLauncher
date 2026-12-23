import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppUpdateState } from '@shared/types'
import type { UpgradeMigrationState } from '@shared/upgradeMigration'
import {
  UpgradeTaskDriver,
  type UpgradeTaskView,
  type UpgradeWallpaperProcessor
} from './upgradeTaskDriver'

export interface UpgradeTasks {
  status: UpgradeMigrationState | null
  stage: string
  lastError: string
  busy: boolean
  retrying: boolean
  needsHost: boolean
  hostUpdate: AppUpdateState | null
  retry(): Promise<void>
  finish(): Promise<void>
  skipDiscovery(): Promise<void>
  repairHost(): Promise<void>
}

export interface UseUpgradeTasksOptions {
  /** Injected test seam; production uses the real local wallpaper pipeline. */
  processWallpaper?: UpgradeWallpaperProcessor
}

/**
 * Drives the one-time upgrade migration for the loading screen.
 *
 * A state broadcast is a wake-up, not just a label refresh: that is what lets
 * the queue continue after the user confirms/skips the discovery review. The
 * driver guarantees one pump, one in-flight wallpaper and one completion
 * notification per queue, and stops completely while a manual review or the
 * host-update prompt is on screen.
 */
export function useUpgradeTasks(
  initial: UpgradeMigrationState | null,
  onDone: (status: UpgradeMigrationState) => void,
  options: UseUpgradeTasksOptions = {}
): UpgradeTasks {
  const [view, setView] = useState<UpgradeTaskView>(() => ({
    status: initial,
    stage: '',
    lastError: '',
    busy: false,
    retrying: false,
    needsHost: false
  }))
  const [hostUpdate, setHostUpdate] = useState<AppUpdateState | null>(null)
  const onDoneRef = useRef(onDone)
  onDoneRef.current = onDone
  const initialRef = useRef(initial)
  initialRef.current = initial
  const processorRef = useRef(options.processWallpaper)
  processorRef.current = options.processWallpaper
  const driverRef = useRef<UpgradeTaskDriver | null>(null)
  // StrictMode runs the mount effect twice; this survives that remount so the
  // same queue can never raise two completion hand-offs.
  const notified = useRef(new Set<string>())

  useEffect(() => {
    const driver = new UpgradeTaskDriver({
      api: window.api,
      initial: initialRef.current,
      processWallpaper: processorRef.current,
      completion: {
        has: (key) => notified.current.has(key),
        mark: (key) => { notified.current.add(key) }
      },
      onDone: (status) => onDoneRef.current(status),
      onChange: setView
    })
    driverRef.current = driver
    driver.start()
    return () => {
      driver.dispose()
      if (driverRef.current === driver) driverRef.current = null
    }
  }, [])

  useEffect(() => {
    const off = window.api.onAppUpdateState(setHostUpdate)
    return off
  }, [])

  const retry = useCallback(async (): Promise<void> => {
    await driverRef.current?.retry()
  }, [])
  const finish = useCallback(async (): Promise<void> => {
    await driverRef.current?.finish()
  }, [])
  const skipDiscovery = useCallback(async (): Promise<void> => {
    await driverRef.current?.skipDiscovery()
  }, [])
  const repairHost = useCallback(async (): Promise<void> => {
    await driverRef.current?.repairHost()
  }, [])

  return {
    status: view.status,
    stage: view.stage,
    lastError: view.lastError,
    busy: view.busy,
    retrying: view.retrying,
    needsHost: view.needsHost,
    hostUpdate,
    retry,
    finish,
    skipDiscovery,
    repairHost
  }
}

export default useUpgradeTasks
