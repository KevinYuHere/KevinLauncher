import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { installVisualPause } from './visualPause'

export function windowVisible(): boolean {
  return !document.hidden
}

function subscribe(onChange: () => void): () => void {
  document.addEventListener('visibilitychange', onChange)
  return () => document.removeEventListener('visibilitychange', onChange)
}

export function useWindowVisible(): boolean {
  return useSyncExternalStore(subscribe, windowVisible)
}

export interface VisualActivityState {
  /** Any game tracked by the launcher is running. */
  gameRunning: boolean
  /** The document is not hidden (covers minimize and tray). */
  windowVisible: boolean
  /**
   * The main process reports this window as drawable, focused, unlocked and
   * awake. It is the foreground signal: focus loss is included so a game
   * taking the screen pauses the decoration even before `document.hidden`
   * flips.
   */
  windowForeground: boolean
}

/**
 * Power-saving gate for the launcher's continuous decoration.
 *
 * A running game, a hidden/minimized/tray window, focus loss, a locked screen
 * or sleep suspend video playback, CSS animations and SMIL. Heavy theme
 * surfaces stay paused while a game runs in the background, as before.
 */
export function shouldPauseVisuals(state: VisualActivityState): boolean {
  return !state.windowVisible || !state.windowForeground || state.gameRunning
}

/**
 * The wallpaper depth and scene atmosphere are the launcher's current visual
 * identity, not disposable decoration. They only pause when the launcher is
 * actually not frontmost: hidden/minimized/tray, focus loss, lock or sleep.
 * A game still running in the background is intentionally not a trigger, so
 * returning to the launcher restores the selected depth and atmosphere (and
 * their pointer response) even before that game exits.
 */
export function shouldPausePresentation(state: VisualActivityState): boolean {
  return !state.windowVisible || !state.windowForeground
}

export interface VisualActivity {
  /** All continuous visuals (CSS animation, video, shaders, decoration). */
  active: boolean
  /** Wallpaper depth + scene atmosphere only. */
  presentation: boolean
}

export function useVisualActivity(gameRunning: boolean): VisualActivity {
  const visible = useWindowVisible()
  const [foreground, setForeground] = useState(true)

  useEffect(() => {
    let current = true
    // Any activity event that arrives while a read is in flight wins. This
    // prevents a stale `windowActivity()` answer from overwriting the fresh
    // foreground notification sent by the focus/restore path.
    let eventRevision = 0
    let readRevision = 0
    const apply = (value: boolean): void => {
      eventRevision += 1
      if (current) setForeground(value)
    }
    const off = window.api.onWindowActivity(apply)
    const refresh = (): void => {
      const read = ++readRevision
      const seen = eventRevision
      void window.api.windowActivity().then((value) => {
        if (current && read === readRevision && seen === eventRevision) setForeground(value)
      }).catch(console.error)
    }
    refresh()
    // `focus` alone can arrive after the visible frame on tray/restore paths,
    // and a notification can be missed while the renderer is backgrounded.
    // Re-read the authoritative foreground state on every resume edge instead
    // of leaving the previous pause latched.
    const onResume = (): void => refresh()
    window.addEventListener('focus', onResume)
    window.addEventListener('pageshow', onResume)
    document.addEventListener('visibilitychange', onResume)
    const offShown = window.api.onWindowShown(onResume)
    return () => {
      current = false
      off()
      offShown()
      window.removeEventListener('focus', onResume)
      window.removeEventListener('pageshow', onResume)
      document.removeEventListener('visibilitychange', onResume)
    }
  }, [])

  // SMIL animations ignore `animation-play-state`; freeze their SVG timelines
  // while the shared marker is present. CSS animations are handled by main.css
  // and the wallpaper video by App.tsx.
  useLayoutEffect(() => installVisualPause(), [])

  const state = {
    gameRunning,
    windowVisible: visible,
    windowForeground: foreground
  }
  return {
    active: !shouldPauseVisuals(state),
    presentation: !shouldPausePresentation(state)
  }
}
