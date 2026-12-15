import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppUpdateInfo, AppUpdateState, UpdateChannel } from '@shared/types'
import { dataErrorDetails } from '@shared/dataErrors'
import { showToast } from './components/toast'
import { useDialogFocus } from './components/useDialogFocus'

/** No upgrade running (mirrors the main process' idle state). */
const IDLE_APP_UPDATE: AppUpdateState = {
  phase: 'idle',
  version: null,
  percent: 0,
  transferred: 0,
  total: 0,
  bytesPerSecond: 0,
  installPercent: 0,
  message: ''
}

export function useLauncherUpdate() {
  const [appUpdate, setAppUpdate] = useState<AppUpdateInfo | null>(null)
  const [appUpdateState, setAppUpdateState] = useState<AppUpdateState>(IDLE_APP_UPDATE)
  const criticalDialog = useRef<HTMLDivElement>(null)
  const criticalUpdateError = appUpdateState.phase === 'error' && appUpdateState.critical === true
  useDialogFocus(criticalDialog, criticalUpdateError)
  const [dismissedUpdate, setDismissedUpdate] = useState<string | null>(null)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [updateCheckText, setUpdateCheckText] = useState('')
  const [hostIncomplete, setHostIncomplete] = useState(false)
  useEffect(() => {
    let mounted = true
    void window.api.appUpdateHostNeeded().then((needed) => {
      if (!mounted || !needed) return
      setHostIncomplete(true)
      showToast('当前安装缺少内置壁纸资源，可在启动器设置中完成本次安装。')
    }).catch(console.error)
    return () => { mounted = false }
  }, [])
  /** Newer check requests supersede older results (e.g. a quick channel switch). */
  const updateCheckRevision = useRef(0)
  /** Do not let an event from an older channel re-open the update card mid-check. */
  const suppressUpdateEvents = useRef(false)

  // Launcher self-update: adopt the result of the startup / 24h check (the main
  // process runs it) and of any later check.
  useEffect(() => {
    let alive = true
    let received = false
    const revision = updateCheckRevision.current
    const off = window.api.onAppUpdateAvailable((info) => {
      received = true
      if (!suppressUpdateEvents.current) setAppUpdate(info)
    })
    void window.api.appUpdateStatus().then((status) => {
      if (alive && revision === updateCheckRevision.current && !received &&
          !suppressUpdateEvents.current && status.info) setAppUpdate(status.info)
    }).catch(console.error)
    return () => { alive = false; off() }
  }, [])

  // Download / install progress for the rail indicator.
  useEffect(() => {
    let alive = true
    let received = false
    const off = window.api.onAppUpdateState((state) => {
      received = true
      setAppUpdateState(state)
    })
    void window.api.appUpdateState().then((state) => {
      if (alive && !received) setAppUpdateState(state)
    }).catch(console.error)
    return () => { alive = false; off() }
  }, [])

  // Once the download has taken over, the dialog steps aside; the rail ring shows
  // progress. This also handles a critical update auto-starting without a click.
  // A critical failure closes the normal dialog and shows the blocking retry card.
  useEffect(() => {
    if (!appUpdate) return
    const phase = appUpdateState.phase
    const sameVersion = appUpdateState.version === appUpdate.version
    if (
      sameVersion &&
      (phase === 'downloading' ||
        phase === 'waitingForGame' ||
        phase === 'paused' ||
        phase === 'installing' ||
        phase === 'done' ||
        (phase === 'error' && appUpdateState.critical))
    ) {
      setAppUpdate(null)
    }
  }, [appUpdate, appUpdateState])

  const handleUpdateStart = useCallback((): void => {
    // The dialog steps aside; the rail ring shows the progress from now on.
    setAppUpdate(null)
    void window.api.appUpdateStart()
  }, [])

  const handleUpdateToggle = useCallback((): void => {
    void window.api.appUpdateToggle()
  }, [])

  /**
   * Manual check, or the forced refresh after an update-channel change. A newer
   * request supersedes an older one so a slow answer for the previous channel
   * cannot re-open a stale availability card.
   */
  const handleCheckUpdate = useCallback(async (expectedChannel?: UpdateChannel): Promise<void> => {
    const revision = ++updateCheckRevision.current
    suppressUpdateEvents.current = true
    setCheckingUpdate(true)
    setUpdateCheckText('正在检查…')
    try {
      let status = await window.api.appUpdateCheck()
      // The updater shares an in-flight check. If that one belongs to the
      // previous channel, wait for it and ask again instead of showing its offer.
      for (let retry = 0; retry < 2 && expectedChannel && status.channel &&
        status.channel !== expectedChannel && revision === updateCheckRevision.current; retry++) {
        status = await window.api.appUpdateCheck()
      }
      if (revision !== updateCheckRevision.current) return
      if (expectedChannel && status.channel && status.channel !== expectedChannel) {
        setAppUpdate(null)
        setUpdateCheckText('更新通道已切换，请稍后重新检查')
        return
      }
      if (status.hasUpdate && status.info) {
        // Same dialog as the automatic startup check.
        setDismissedUpdate(null)
        setAppUpdate(status.info)
        setUpdateCheckText(`发现新版本 ${status.info.version}`)
        showToast(`发现新版本 ${status.info.version}`)
      } else if (status.error) {
        setUpdateCheckText(`检查更新失败：${status.error}`)
        showToast(`检查更新失败：${status.error}`)
      } else {
        setAppUpdate(null)
        setUpdateCheckText('已是最新版本')
        showToast('已是最新版本')
      }
    } catch (error) {
      if (revision === updateCheckRevision.current) {
        const message = dataErrorDetails(error)?.message ?? (error instanceof Error ? error.message : String(error))
        setUpdateCheckText(`检查更新失败：${message}`)
        showToast(`检查更新失败：${message}`)
      }
    } finally {
      if (revision === updateCheckRevision.current) {
        suppressUpdateEvents.current = false
        setCheckingUpdate(false)
      }
    }
  }, [showToast])

  // Only discard the old offer once the channel change has been committed.
  const changeUpdateChannel = (channel: UpdateChannel): void => {
    setAppUpdate(null)
    setDismissedUpdate(null)
    setUpdateCheckText('')
    void handleCheckUpdate(channel)
  }

  return {
    appUpdate, appUpdateState, criticalDialog, criticalUpdateError,
    updateOffer: appUpdate?.version === dismissedUpdate ? null : appUpdate,
    dismissUpdate: () => { if (appUpdate) setDismissedUpdate(appUpdate.version) },
    checkingUpdate, updateCheckText, hostIncomplete,
    completingHost: ['downloading', 'waitingForGame', 'installing'].includes(appUpdateState.phase),
    completeHost: () => void window.api.appUpdateCompleteHost().catch((e) => showToast(String(e))),
    handleUpdateStart, handleUpdateToggle, handleCheckUpdate, changeUpdateChannel
  }
}
