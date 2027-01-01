import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import { enqueueHudSurfaceCall } from '../hudEditSession'
import {
  type HudSettingsConfig,
  normalizeHudSettings,
  errorText,
  type KevinHudSettingsProps
} from './kevinHudSettingsModel'

/**
 * Live updates are throttled to one request per interval (same-frame edits and
 * slider movement merge into the latest draft). 24 ms stays inside the shared
 * 16–50 ms budget while keeping the preview responsive.
 */
export const HUD_LIVE_SYNC_INTERVAL_MS = 24

export type HudLiveDispatchDecision = 'send' | 'wait' | 'skip'

/**
 * Decide whether the latest draft needs another live IPC.
 *
 * - neither an open preview nor a validated live channel (`liveActive`): never
 *   open one implicitly;
 * - a request is in flight: wait so a newer value cannot overtake it;
 * - the applied signature already matches: skip the duplicate IPC.
 *
 * `liveActive` is true only when the caller owns the formal `onUpdateLive`
 * callback. The main process amends an already bound HUD/preview, so this path
 * must not depend on a preview being open.
 */
export function resolveHudLiveDispatch({
  previewActive,
  liveActive = false,
  inFlight,
  signature,
  appliedSignature
}: {
  previewActive: boolean
  liveActive?: boolean
  inFlight: boolean
  signature: string
  appliedSignature: string
}): HudLiveDispatchDecision {
  if (!previewActive && !liveActive) return 'skip'
  if (inFlight) return 'wait'
  if (signature === appliedSignature) return 'skip'
  return 'send'
}

export function useHudPreview(
  { onPreview, onDismissPreview, onUpdateLive }: Pick<KevinHudSettingsProps, 'onPreview' | 'onDismissPreview' | 'onUpdateLive'>,
  appIdRef: MutableRefObject<string>,
  draftRef: MutableRefObject<HudSettingsConfig>,
  open: boolean
) {
  const [previewOn, setPreviewOn] = useState(false)
  const [previewBusy, setPreviewBusy] = useState(false)
  const [previewError, setPreviewError] = useState('')
  const previewRequestRef = useRef(0)
  const mountedRef = useRef(true)
  const signedConfigRef = useRef('')
  /** Last config actually handed to a live surface, keyed by app id. */
  const appliedLiveRef = useRef(new Map<string, string>())
  const previewOnRef = useRef(false)
  const previewOpeningRef = useRef(false)
  const liveEpochRef = useRef(0)
  const liveTimerRef = useRef<number | null>(null)
  const liveDirtyRef = useRef(false)
  const liveInFlightRef = useRef(false)
  const flushLiveRef = useRef<() => Promise<void>>(async () => undefined)
  const scheduleLiveRef = useRef<(delayMs?: number) => void>(() => undefined)
  const onPreviewRef = useRef(onPreview)
  const onDismissPreviewRef = useRef(onDismissPreview)
  const onUpdateLiveRef = useRef(onUpdateLive)
  onPreviewRef.current = onPreview
  onDismissPreviewRef.current = onDismissPreview
  onUpdateLiveRef.current = onUpdateLive

  const dismissOverlay = useCallback((): void => {
    void enqueueHudSurfaceCall(onDismissPreviewRef.current).catch(() => undefined)
  }, [])

  // Opening or closing preview also hands the surface back to the running
  // game. Deliver its last edit before cancelling the editor's throttle.
  const finishPendingLive = useCallback((apply = onUpdateLiveRef.current): void => {
    if (!apply || (!liveDirtyRef.current && liveTimerRef.current === null)) return
    const target = appIdRef.current
    const config = normalizeHudSettings(draftRef.current)
    const signature = JSON.stringify(config)
    const applied = appliedLiveRef.current
    if (!liveInFlightRef.current && applied.get(target) === signature) return
    applied.set(target, signature)
    void enqueueHudSurfaceCall(() => apply(target, config)).catch(() => {
      if (applied.get(target) === signature) applied.delete(target)
    })
  }, [])

  /** Drop a queued live refresh and ignore any response still in flight. */
  const cancelLiveSync = useCallback((): void => {
    if (liveTimerRef.current !== null) {
      window.clearTimeout(liveTimerRef.current)
      liveTimerRef.current = null
    }
    liveDirtyRef.current = false
    liveEpochRef.current += 1
  }, [])

  /**
   * Throttle, not debounce: a busy slider still reaches the overlay at most once
   * per interval. The flush reads `draftRef` at fire time, so every later edit
   * is merged before the request is built.
   */
  const scheduleLiveUpdate = useCallback(
    (delayMs = HUD_LIVE_SYNC_INTERVAL_MS): void => {
      if (!mountedRef.current) return
      // A formal live callback can amend an already running HUD; only the
      // legacy fallback needs an open preview.
      if (!previewOnRef.current && !onUpdateLiveRef.current) return
      liveDirtyRef.current = true
      // The explicit open already carries the latest draft; do not duplicate
      // it with a live refresh while that request is still pending.
      if (previewOpeningRef.current) return
      if (liveInFlightRef.current || liveTimerRef.current !== null) return
      liveTimerRef.current = window.setTimeout(() => {
        liveTimerRef.current = null
        void flushLiveRef.current()
      }, delayMs)
    },
    []
  )

  const flushLiveUpdate = useCallback(async (): Promise<void> => {
    const hasLiveCallback = !!onUpdateLiveRef.current
    if (!mountedRef.current || (!previewOnRef.current && !hasLiveCallback)) {
      liveDirtyRef.current = false
      return
    }
    if (previewOpeningRef.current) {
      liveDirtyRef.current = true
      return
    }
    const targetAppId = appIdRef.current
    const config = normalizeHudSettings(draftRef.current)
    const signature = JSON.stringify(config)
    const decision = resolveHudLiveDispatch({
      previewActive: previewOnRef.current,
      liveActive: hasLiveCallback,
      inFlight: liveInFlightRef.current,
      signature,
      appliedSignature: appliedLiveRef.current.get(targetAppId) ?? ''
    })
    if (decision === 'skip') {
      liveDirtyRef.current = false
      return
    }
    if (decision === 'wait') {
      liveDirtyRef.current = true
      return
    }

    const epoch = liveEpochRef.current
    liveInFlightRef.current = true
    liveDirtyRef.current = false
    // The legacy callback may only refresh an open preview; the formal live
    // callback is safe for an already bound real HUD and needs no preview.
    const applyLive = onUpdateLiveRef.current ?? onPreviewRef.current
    try {
      await enqueueHudSurfaceCall(() => applyLive(targetAppId, config))
      if (
        !mountedRef.current ||
        liveEpochRef.current !== epoch ||
        appIdRef.current !== targetAppId
      ) {
        return
      }
      appliedLiveRef.current.set(targetAppId, signature)
      if (previewOnRef.current) setPreviewError('')
      // A change made while this request was in flight still needs one more
      // call; the finally block starts that latest-only follow-up.
      if (JSON.stringify(normalizeHudSettings(draftRef.current)) !== signature) {
        liveDirtyRef.current = true
      }
    } catch (error) {
      if (
        !mountedRef.current ||
        liveEpochRef.current !== epoch ||
        appIdRef.current !== targetAppId
      ) {
        return
      }
      // Closing/clearing preview ownership is only correct while a preview is
      // actually open. A real HUD update failure must let the next edit retry
      // instead of tearing preview state down or disabling the live path.
      if (!previewOnRef.current) return
      previewOnRef.current = false
      signedConfigRef.current = ''
      setPreviewOn(false)
      setPreviewError(
        `无法继续同步预览：${errorText(error, '预览已不可用')}。已停止自动同步，请重新打开预览。`
      )
      dismissOverlay()
    } finally {
      liveInFlightRef.current = false
      if (
        mountedRef.current &&
        (previewOnRef.current || onUpdateLiveRef.current) &&
        liveDirtyRef.current
      ) {
        scheduleLiveRef.current(0)
      }
    }
  }, [dismissOverlay])

  flushLiveRef.current = flushLiveUpdate
  scheduleLiveRef.current = scheduleLiveUpdate

  // Flush the last slider movement before releasing this app's preview.
  const releasePreview = useCallback((unmounting: boolean) => {
    const fallback = unmounting && previewOnRef.current ? onPreviewRef.current : undefined
    finishPendingLive(onUpdateLiveRef.current ?? fallback)
    const ownedPreview = !!signedConfigRef.current || previewOpeningRef.current
    if (unmounting) mountedRef.current = false
    previewRequestRef.current += 1
    cancelLiveSync()
    previewOpeningRef.current = false
    previewOnRef.current = false
    if (ownedPreview) {
      signedConfigRef.current = ''
      dismissOverlay()
    }
  }, [cancelLiveSync, dismissOverlay, finishPendingLive])

  useEffect(() => {
    mountedRef.current = true
    return () => releasePreview(true)
  }, [releasePreview])

  const resetPreview = useCallback(() => {
    releasePreview(false)
    setPreviewOn(false)
    setPreviewError('')
  }, [releasePreview])

  const dismissPreview = useCallback((): void => {
    previewRequestRef.current += 1
    finishPendingLive()
    cancelLiveSync()
    previewOnRef.current = false
    previewOpeningRef.current = false
    signedConfigRef.current = ''
    setPreviewOn(false)
    setPreviewError('')
    dismissOverlay()
  }, [cancelLiveSync, dismissOverlay, finishPendingLive])

  const endPreview = useCallback((): void => {
    if (!previewOn && !signedConfigRef.current) return
    dismissPreview()
  }, [dismissPreview, previewOn])

  const startPreview = useCallback(async (): Promise<void> => {
    if (previewBusy) return
    const targetAppId = appIdRef.current
    const request = ++previewRequestRef.current
    const previewConfig = normalizeHudSettings(draftRef.current)
    const previewSignature = JSON.stringify(previewConfig)
    finishPendingLive()
    cancelLiveSync()
    previewOnRef.current = false
    previewOpeningRef.current = true
    setPreviewOn(false)
    setPreviewBusy(true)
    setPreviewError('')
    try {
      await enqueueHudSurfaceCall(() => onPreviewRef.current(targetAppId, previewConfig))
      if (!mountedRef.current || request !== previewRequestRef.current || appIdRef.current !== targetAppId) return
      signedConfigRef.current = previewSignature
      previewOnRef.current = true
      setPreviewOn(true)
      // Edits made while the open request was pending are newer than the
      // snapshot the overlay received; send one live update for the latest.
      if (JSON.stringify(normalizeHudSettings(draftRef.current)) !== previewSignature) {
        scheduleLiveUpdate(0)
      }
    } catch (error) {
      if (mountedRef.current && request === previewRequestRef.current) {
        previewOnRef.current = false
        setPreviewOn(false)
        setPreviewError(
          errorText(error, '无法打开 HUD 预览，请确认主窗口仍在运行')
        )
      }
    } finally {
      // A newer open owns the flag; an app switch / dismiss already reset it.
      if (request === previewRequestRef.current) previewOpeningRef.current = false
      if (mountedRef.current) {
        setPreviewBusy(false)
        // A change queued while the open was pending still belongs on the
        // live surface, even when the explicit open itself failed.
        if (liveDirtyRef.current) scheduleLiveUpdate(0)
      }
    }
  }, [
    cancelLiveSync,
    finishPendingLive,
    previewBusy,
    scheduleLiveUpdate
  ])

  // The preview control lives inside the form, so closing the form must close
  // the on-screen overlay as well — otherwise it would be left without a way
  // to dismiss it from this page.
  useEffect(() => {
    if (open) return
    if (previewOn || signedConfigRef.current) dismissPreview()
  }, [dismissPreview, open, previewOn])

  return { previewOn, previewBusy, previewError, startPreview, endPreview, scheduleLiveUpdate, resetPreview }
}
