import { powerMonitor, type BrowserWindow } from 'electron'

let locked = false
let suspended = false
const drawable = new WeakMap<BrowserWindow, boolean>()
const focused = new WeakMap<BrowserWindow, boolean>()

/**
 * Whether continuous renderer decoration may run for this window. This is the
 * foreground signal, not just "system awake": a blurred window is not
 * foreground while a game owns the screen, and resuming when focus returns must
 * not depend on whether the game process is still running.
 */
export function windowVisualActivity(window: BrowserWindow | null): boolean {
  return (
    !locked &&
    !suspended &&
    (window ? drawable.get(window) !== false && focused.get(window) === true : false)
  )
}

/**
 * Track window visibility/focus and system lock/sleep. `onForegroundChange`
 * reports the launcher polling foreground (visible, focused, unlocked, awake).
 */
export function observeWindowActivity(
  window: BrowserWindow,
  startsHidden = false,
  onForegroundChange?: (foreground: boolean) => void
): void {
  drawable.set(window, !startsHidden)
  focused.set(window, false)
  locked = powerMonitor.getSystemIdleState(1) === 'locked'
  suspended = false
  let visible = false
  let minimized = false
  let focusedNow = false
  let reported: boolean | undefined
  const report = (): void => {
    const foreground = !locked && !suspended && visible && !minimized && focusedNow
    if (foreground === reported) return
    reported = foreground
    onForegroundChange?.(foreground)
  }
  const send = (): void => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send('window:activity', windowVisualActivity(window))
    }
  }
  /** A show/restore can land with the window already focused. */
  const syncFocus = (): void => {
    const value = typeof window.isFocused === 'function' ? window.isFocused() : focusedNow
    focusedNow = value
    focused.set(window, value)
  }
  const show = (): void => {
    drawable.set(window, true)
    visible = true
    minimized = false
    syncFocus()
    send()
    report()
  }
  const hide = (): void => {
    drawable.set(window, false)
    visible = false
    focusedNow = false
    focused.set(window, false)
    send()
    report()
  }
  const minimize = (): void => {
    drawable.set(window, false)
    visible = false
    minimized = true
    focusedNow = false
    focused.set(window, false)
    send()
    report()
  }
  const restore = (): void => {
    drawable.set(window, true)
    visible = true
    minimized = false
    syncFocus()
    send()
    report()
  }
  const focus = (): void => {
    focusedNow = true
    focused.set(window, true)
    send()
    report()
  }
  const blur = (): void => {
    focusedNow = false
    focused.set(window, false)
    send()
    report()
  }
  window.on('show', show)
  window.on('restore', restore)
  window.on('hide', hide)
  window.on('minimize', minimize)
  window.on('focus', focus)
  window.on('blur', blur)
  const lock = (): void => { locked = true; send(); report() }
  const unlock = (): void => { locked = false; send(); report() }
  const suspend = (): void => { suspended = true; send(); report() }
  const resume = (): void => {
    suspended = false
    locked = powerMonitor.getSystemIdleState(1) === 'locked'
    send()
    report()
  }
  powerMonitor.on('lock-screen', lock)
  powerMonitor.on('unlock-screen', unlock)
  powerMonitor.on('suspend', suspend)
  powerMonitor.on('resume', resume)
  report()
  window.once('closed', () => {
    powerMonitor.off('lock-screen', lock)
    powerMonitor.off('unlock-screen', unlock)
    powerMonitor.off('suspend', suspend)
    powerMonitor.off('resume', resume)
  })
}
