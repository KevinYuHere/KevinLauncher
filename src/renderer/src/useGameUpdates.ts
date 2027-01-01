import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AppEntry, UpdateInfo, UpdateStatus } from '@shared/types'
import { afterGameTask, GameUpdateChecks, mergeBackgroundInfo, updateInfoSource, type DailyChecks, type GameUpdateResult } from './gameUpdateChecks'

/** Local calendar date as `YYYY-MM-DD` (used to run daily update checks). */
function localDate(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function useGameUpdates(apps: AppEntry[], view: string, currentId: string | null) {
  const [updateInfos, setUpdateInfos] = useState<Record<string, GameUpdateResult>>({})
  const [updateStatuses, setUpdateStatuses] = useState<Record<string, UpdateStatus>>({})
  const updateProgressRevisions = useRef(new Map<string, number>())
  const completedUpdateIds = useRef(new Map<string, string>())
  const viewRef = useRef(view)
  viewRef.current = view
  const currentIdRef = useRef(currentId)
  currentIdRef.current = currentId

  const [checks] = useState(() => new GameUpdateChecks((...args) => window.api.updateInfo(...args)))
  const entries = useMemo(() => new Map(apps.map(app => [app.id, app])), [apps])
  const entriesRef = useRef(entries)
  entriesRef.current = entries

  const checkUpdate = useCallback(async (
    appId: string, detail = false, fresh = false, batch?: DailyChecks
  ): Promise<UpdateInfo | null> => {
    const entry = entriesRef.current.get(appId)
    if (!entry) return null
    const result = await checks.check(entry, detail, fresh, batch)
    const latest = entriesRef.current.get(appId)
    if (!result || !latest || result.source !== updateInfoSource(latest)) return null
    setUpdateInfos(prev => {
      const previous = prev[appId]
      const info = !detail && !fresh && previous?.source === result.source
        ? mergeBackgroundInfo(previous.info, result.info) : result.info
      return { ...prev, [appId]: { source: result.source, info } }
    })
    return result.info
  }, [checks])

  const runDailyChecks = useCallback(() => {
    const batch: DailyChecks = { day: localDate(), reads: new Map() }
    checks.retain(entriesRef.current)
    for (const entry of entriesRef.current.values()) {
      if (entry.addonId) void checkUpdate(entry.id, false, false, batch).catch(console.error)
    }
  }, [checks, checkUpdate])

  useEffect(runDailyChecks, [entries, runDailyChecks])
  useEffect(() => window.api.onWindowShown(runDailyChecks), [runDailyChecks])

  // Live update/download progress (feeds the home-screen controls).
  useEffect(() => {
    return window.api.onUpdateProgress((status) => {
      updateProgressRevisions.current.set(status.appId, (updateProgressRevisions.current.get(status.appId) ?? 0) + 1)
      setUpdateStatuses((prev) => ({ ...prev, [status.appId]: status }))
      const { phase, appId, taskId } = status
      if (phase !== 'done' && phase !== 'error' && phase !== 'paused') return
      if (phase !== 'paused' && taskId) {
        const key = `${taskId}:${phase}`
        if (completedUpdateIds.current.get(appId) === key) return
        completedUpdateIds.current.set(appId, key)
      }
      checks.invalidate(appId)
      setUpdateInfos(prev => {
        const cur = prev[appId]
        if (!cur) return prev
        return { ...prev, [appId]: { ...cur, info: afterGameTask(cur.info, status) } }
      })
      if (phase === 'paused') return
      // Only rescan local caches if this game's update page is visible.
      void checkUpdate(appId, viewRef.current === 'update' && currentIdRef.current === appId, true).catch(console.error)
    })
  }, [checks, checkUpdate])

  // The central queue can keep running while no renderer is attached. Recover
  // in-memory status only; never request a game version or read a cache here.
  const statusIds = JSON.stringify(view === 'downloads' ? apps.filter(a => a.addonId).map(a => a.id) :
    currentId ? [currentId] : [])
  useEffect(() => {
    let alive = true
    for (const id of JSON.parse(statusIds) as string[]) {
      const revision = updateProgressRevisions.current.get(id)
      void window.api.updateStatus(id).then(status => {
        if (!alive || revision !== updateProgressRevisions.current.get(id)) return
        setUpdateStatuses(prev => ({ ...prev, [id]: status }))
      }).catch(console.error)
    }
    return () => { alive = false }
  }, [statusIds])

  return { updateInfos, updateStatuses, checkUpdate }
}
