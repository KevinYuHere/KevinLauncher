import { BrowserWindow, screen, type WebContents } from 'electron'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { KevinHudFrame } from '@shared/kevinHud'
import { log } from './logger'
import { themedHudFrame } from './themeHudSkin'
import { KevinHudLens } from './kevinHudLens'
import {
  displayHintKey,
  measureKevinHudStableFrameWidth,
  measureKevinHudTargetHeight,
  placeKevinHud,
  readKevinHudPositionMode,
  type KevinHudAnchor,
  type KevinHudDisplay,
  type KevinHudDisplayHint,
  type KevinHudMonitor,
  type KevinHudPlacement,
  type KevinHudPositionMode,
  type KevinHudRect
} from './kevinHudPlacement'

/** The only channel this service uses. The HUD preload listens; main only sends. */
export const KEVIN_HUD_FRAME_CHANNEL = 'kevinHud:frame'

/**
 * A game can enter fullscreen just after the HUD was shown and briefly settle
 * its own top-level z-order afterwards. Re-assert the already non-activating
 * topmost window a few times inside this short, finite window. These are not
 * polls: a new transition starts a fresh burst and close/exit cancels it.
 */
const TOP_ORDER_SETTLE_DELAYS_MS = [0, 300, 1_200] as const

/**
 * A game can spend much longer than the entrance burst before its real window
 * settles into fullscreen. Keep a finite, decaying settle after the entrance:
 * one non-activating re-assert per step, no polling and no new window. The
 * controller also re-asserts when the real game HWND appears or changes; this
 * schedule covers a fullscreen switch that happens without a new rectangle
 * (for example while the game is still loading). Close/exit cancels the rest.
 */
const LAUNCH_TOP_ORDER_SETTLE_DELAYS_MS = [
  3_000,
  3_000,
  4_000,
  5_000,
  7_000,
  8_000,
  12_000,
  13_000,
  15_000,
  20_000
] as const

/**
 * When the game returns to the foreground, the short entrance burst above is
 * re-armed. These two extra non-activating re-asserts cover a fullscreen switch
 * that settles after that burst, then stop. Losing the foreground only cancels
 * this foreground-specific settle; the HUD keeps its ordinary visibility.
 */
const FOREGROUND_TOP_ORDER_SETTLE_DELAYS_MS = [2_500, 5_000] as const

/** Merge the resolution/composition changes a display-mode switch emits. */
const DISPLAY_RESTORE_DEBOUNCE_MS = 200

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  const handle = timer as unknown as { unref?: () => void }
  try {
    handle.unref?.()
  } catch {
    // The timer is still valid; unref is only a process-exit convenience.
  }
}

export interface KevinHudWindowOptions {
  /**
   * The HUD-only preload. Defaults to the independent `preload/kevinHud.js`
   * next to the main bundle; the launcher's privileged preload is never used.
   */
  preloadPath?: string
  /**
   * Actual HUD document entry. Defaults to the dev server's `hud.html`
   * (`ELECTRON_RENDERER_URL`) or the packaged `renderer/hud.html`. The service
   * always appends `?kevinHud=1` for the renderer's dedicated HUD branch.
   */
  rendererUrl?: string
}

interface DisplaySnapshot {
  displays: KevinHudDisplay[]
  primaryDisplayId: number
}

/**
 * Everything that can change the native window rectangle. Telemetry updates
 * that leave these values untouched do not need to ask Electron for displays
 * or call `setBounds` again.
 */
interface PlacementInputs {
  monitor: KevinHudMonitor
  anchor: KevinHudAnchor
  x: number
  y: number
  width: number
  height: number
  positionMode: KevinHudPositionMode
  hint: string
}

function samePlacementInputs(left: PlacementInputs, right: PlacementInputs): boolean {
  return (
    left.monitor === right.monitor &&
    left.anchor === right.anchor &&
    left.x === right.x &&
    left.y === right.y &&
    left.width === right.width &&
    left.height === right.height &&
    left.positionMode === right.positionMode &&
    left.hint === right.hint
  )
}

function isHudFrame(value: unknown): value is KevinHudFrame {
  if (!value || typeof value !== 'object') return false
  const frame = value as Partial<KevinHudFrame>
  return !!frame.config && typeof frame.config === 'object'
}

/** A real FPS reading in monitor; announcement and empty samples never qualify. */
function hasPositiveMonitorFps(frame: KevinHudFrame): boolean {
  if (frame.phase !== 'monitor') return false
  const fps = frame.values?.fps
  if (typeof fps !== 'string') return false
  const value = Number.parseFloat(fps)
  return Number.isFinite(value) && value > 0
}

function entryUrl(override?: string): URL {
  const configured = override?.trim()
  let url: URL
  if (configured) {
    url = parseEntryUrl(configured)
  } else {
    const devServer = process.env.ELECTRON_RENDERER_URL?.trim()
    url = devServer
      ? parseEntryUrl(devServer)
      : pathToFileURL(join(__dirname, '../renderer/hud.html'))
  }

  // electron-vite exposes the dev server origin; the HUD is the dedicated
  // multi-page entry, not the launcher document. This also makes an explicit
  // origin-only override work in development.
  if (
    (url.protocol === 'http:' || url.protocol === 'https:') &&
    (url.pathname === '' || url.pathname === '/')
  ) {
    url.pathname = '/hud.html'
  }

  if (url.protocol === 'file:') {
    if (url.host && url.host !== 'localhost') {
      throw new Error('KevinHudWindow: file entries must be local')
    }
  } else if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('KevinHudWindow: rendererUrl must be an http(s) or file URL')
  }
  if (url.username || url.password) {
    throw new Error('KevinHudWindow: rendererUrl must not contain credentials')
  }
  url.searchParams.set('kevinHud', '1')
  url.hash = ''
  return url
}

function parseEntryUrl(value: string): URL {
  if (/^[a-zA-Z]:[\\/]/.test(value) || value.startsWith('\\\\')) {
    if (!isAbsolute(value)) throw new Error('KevinHudWindow: invalid renderer path')
    return pathToFileURL(value)
  }
  try {
    return new URL(value)
  } catch {
    throw new Error('KevinHudWindow: rendererUrl must be an absolute URL or path')
  }
}

function preloadPath(override?: string): string {
  const value = override?.trim() || join(__dirname, '../preload/kevinHud.js')
  if (!isAbsolute(value)) throw new Error('KevinHudWindow: preloadPath must be absolute')
  return value
}

function snapshotHint(hint: KevinHudDisplayHint | null | undefined): KevinHudDisplayHint | null {
  if (!hint || typeof hint !== 'object') return null
  const displayId =
    typeof hint.displayId === 'number' && Number.isFinite(hint.displayId)
      ? hint.displayId
      : null
  const game = hint.gameWindowRect
  const gameWindowRect =
    game &&
    Number.isFinite(game.x) &&
    Number.isFinite(game.y) &&
    Number.isFinite(game.width) &&
    Number.isFinite(game.height)
      ? { x: game.x, y: game.y, width: game.width, height: game.height }
      : null
  return displayId === null && !gameWindowRect ? null : { displayId, gameWindowRect }
}

/**
 * One lazily created, recyclable HUD overlay window.
 *
 * The window is transparent, frameless, non-focusable, non-interactive
 * (click-through), and always-on-top. It never loads the launcher's privileged
 * preload, accepts no navigation, and opens no child windows. Frames are pushed
 * with `kevinHud:frame`; there is no IPC receiver here.
 *
 * `display()` is the normal entry point. `send()` updates an already visible
 * HUD without creating a window. `measure()` computes exactly the placement
 * `display()` would use without opening anything, so the launcher can collapse
 * to the same rectangle first. `close()` destroys the window, drops cached
 * frames and unsubscribes from display changes; the same instance can be reused
 * by a later `display()` call.
 *
 * Phase sizing is part of the window contract:
 * - `announce`, `monitor` and `exit` all use the same target height: the
 *   configured height raised when the selected item typography plus content
 *   padding needs more room. The renderer grows a shorter plate up to that
 *   height inside this same-height native host;
 * - auto width measures the content shown by each phase (identity only during
 *   the announcement, the selected stable metric slots while monitoring);
 * - `exit` keeps the last visible width and its placement, so the reverse
 *   animation never reflows or moves as the window closes.
 *
 * The frame sent to the renderer takes both dimensions from the fitted native
 * host, so auto width, the content-height floor and a work-area safety clamp
 * all agree with what is actually on screen. The renderer can scroll inside a
 * partly fitting host without wrapping the one-row layout or growing it back.
 *
 * Display geometry is snapshotted once and refreshed only by Electron's
 * display-change events, not on every telemetry tick.
 */
export class KevinHudWindow {
  private readonly lens = new KevinHudLens()
  private readonly entry: URL
  private readonly preload: string

  private browserWindow: BrowserWindow | null = null
  private frame: KevinHudFrame | null = null
  private hint: KevinHudDisplayHint | null = null
  private bounds: KevinHudRect | null = null
  private loaded = false
  private screenListener: (() => void) | null = null
  private metricsListener: (() => void) | null = null
  private displays: DisplaySnapshot | null = null
  private applied: PlacementInputs | null = null
  private lastVisibleWidth: number | null = null
  private topOrderEpoch = 0
  private readonly topOrderTimers = new Set<ReturnType<typeof setTimeout>>()
  /** The current top-order burst was started by a Genshin foreground gain. */
  private foregroundTopOrderArmed = false
  private firstMonitorFpsReasserted = false
  private launchSettleStarted = false
  private launchSettleIndex = 0
  private launchSettleTimer: ReturnType<typeof setTimeout> | null = null
  private displayRestoreEpoch = 0
  private displayRestoreTimer: ReturnType<typeof setTimeout> | null = null
  /** Last observed ownership; null means the helper has not reported it yet. */
  private gameForeground: boolean | null = null
  private foregroundSettleEpoch = 0
  private readonly foregroundSettleTimers = new Set<ReturnType<typeof setTimeout>>()

  constructor(options: KevinHudWindowOptions = {}) {
    this.preload = preloadPath(options.preloadPath)
    this.entry = entryUrl(options.rendererUrl)
  }

  /**
   * Compute the exact DIP rectangle `display(frame, hint)` would use, without
   * creating or showing a window. Call this before the HUD opens so the main
   * window's departure can target the real announcement/monitor surface. The
   * hint is explicit: a previous `display()` hint is never reused here.
   */
  measure(
    frame: KevinHudFrame,
    displayHint: KevinHudDisplayHint | null = null
  ): KevinHudRect | null {
    if (!isHudFrame(frame)) return null
    frame = themedHudFrame(frame)
    const snapshot = this.displaySnapshot()
    if (!snapshot) return null
    const hint = snapshotHint(displayHint)
    // Use exactly the same retained exit width as display(). A second HUD
    // window must never measure a different rectangle than the one it shows.
    const inputs = this.placementInputs(frame, hint)
    try {
      const placement = this.placementFor(snapshot, hint, inputs)
      return placement ? { ...placement.bounds } : null
    } catch (error) {
      log('kevin hud: measure failed', error)
      return null
    }
  }

  /**
   * Show or update the HUD for a frame. Creates the BrowserWindow on demand.
   * `displayHint` selects the game display / game-window physical rect when the
   * config's monitor is `game`. Returns the applied DIP bounds when a window is
   * available, otherwise null.
   */
  display(
    frame: KevinHudFrame,
    displayHint: KevinHudDisplayHint | null = null
  ): KevinHudRect | null {
    if (!isHudFrame(frame)) return this.getBounds()
    frame = themedHudFrame(frame)

    const existing = this.browserWindow
    if (existing && existing.isDestroyed()) this.release()
    const live = this.browserWindow
    const previousFrame = this.frame
    const previousHint = this.hint
    this.frame = frame
    this.hint = snapshotHint(displayHint)

    if (live && !live.isDestroyed()) {
      this.placeAndResize(live, frame)
      this.sendLatest(live)
      // A changed hint is the first concrete sign of the game's own window, so
      // refresh the z-order once. Funnel it through observeFrame as well so
      // display() and send() share the same phase cleanup (notably exit).
      this.observeFrame(
        live,
        previousFrame,
        frame,
        displayHintKey(previousHint) !== displayHintKey(this.hint)
      )
      // A deliberate show/preview may reuse this hidden-but-open surface. A
      // normal monitor hint can do the same: the HUD's ordinary visibility does
      // not depend on which application currently owns the foreground.
      if (!live.isVisible()) this.showInactive(live, false)
      return this.getBounds()
    }

    const inputs = this.placementInputs(frame)
    const snapshot = this.getDisplaySnapshot()
    if (!snapshot) {
      log('kevin hud: no display available')
      return null
    }
    const placement = this.placementFor(snapshot, this.hint, inputs)
    if (!placement) {
      log('kevin hud: no display available')
      return null
    }
    if (!this.createWindow(frame, placement, inputs)) return null
    return this.getBounds()
  }

  /**
   * Push a fresh frame to an existing HUD. Does not create a window; returns
   * false when the HUD is not currently open. The latest frame is retained and
   * sent once loading completes.
   */
  send(frame: KevinHudFrame): boolean {
    if (!isHudFrame(frame)) return false
    frame = themedHudFrame(frame)
    const win = this.browserWindow
    if (!win || win.isDestroyed()) {
      if (win) this.release()
      return false
    }
    const previousFrame = this.frame
    this.frame = frame
    this.placeAndResize(win, frame)
    this.sendLatest(win)
    this.observeFrame(win, previousFrame, frame)
    return true
  }

  /**
   * Re-assert topmost order for the already open HUD after an external
   * fullscreen/window transition. This never creates, shows, focuses or moves
   * the window: it only re-requests the layer a live surface already owns and
   * optionally repaints it once so a stale transparent frame cannot stick.
   * Returns false when no loaded, non-exiting window is available.
   */
  assertTopOrder(repaint = true): boolean {
    const win = this.browserWindow
    if (!win || win.isDestroyed() || !this.loaded) return false
    if (this.frame?.phase === 'exit') return false
    this.requestTopOrder(win, repaint)
    return true
  }

  /**
   * Track native foreground ownership for the bound Genshin HUD.
   *
   * Ownership loss is only a signal: it arms the next gain and cancels the
   * retries that belonged to the previous gain. It never hides the window,
   * closes the lens, or cancels launch/display recovery, so the HUD keeps the
   * ordinary visibility it has when another application is focused.
   *
   * The first `true` (or a later `false` to `true`) re-presents a genuinely
   * missing surface without activation and requests the bounded top-order /
   * compositor recovery. A visible surface is repainted and re-ordered, never
   * hidden on a same-transition. `null` clears the state before a fresh
   * announcement or preview without forcing a show.
   *
   * The state is only ever explicit when the native helper proves ownership;
   * old helpers report `null` and keep the historical always-on-top behavior.
   * This never creates, focuses, closes or moves the window.
   */
  setGameForeground(foreground: boolean | null): void {
    const win = this.browserWindow
    if (!win || win.isDestroyed() || !this.loaded) return
    if (this.frame?.phase === 'exit') return

    if (foreground === null) {
      this.gameForeground = null
      this.cancelForegroundRecovery()
      return
    }

    if (foreground === this.gameForeground) return

    this.gameForeground = foreground
    // Both directions drop the previous gain's delayed retries. Leaving the
    // foreground must not touch any other recovery, geometry or lens state.
    this.cancelForegroundRecovery()
    if (!foreground) return

    // The game owns the foreground again. Re-present the same click-through
    // surface (a fresh composition paint, never a new/focused window) and
    // repaint once so a stale hidden frame cannot stick.
    if (!win.isVisible()) this.showInactive(win, false, true)
    else this.requestTopOrder(win, true, true)
    this.startForegroundSettle(win)
  }

  /** Drop only the retries that belong to a Genshin foreground gain. */
  private cancelForegroundRecovery(): void {
    this.cancelForegroundSettle()
    if (this.foregroundTopOrderArmed) this.cancelTopOrderTimers()
  }

  /** Current BrowserWindow DIP bounds, or null after close / before first display. */
  getBounds(): KevinHudRect | null {
    const win = this.browserWindow
    if (!win || win.isDestroyed()) return null
    try {
      const bounds = win.getBounds()
      return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }
    } catch (error) {
      log('kevin hud: getBounds failed', error)
      return this.bounds ? { ...this.bounds } : null
    }
  }

  isOpen(): boolean {
    return !!this.browserWindow && !this.browserWindow.isDestroyed()
  }

  /**
   * Strict capability check for the HUD IPC sender. The exact live WebContents
   * instance must belong to the current HUD BrowserWindow; comparing URLs,
   * window ids, or reconstructed objects is deliberately not enough.
   */
  ownsWebContents(contents: WebContents): boolean {
    if (!contents || typeof contents !== 'object') return false
    const win = this.browserWindow
    if (!win || win.isDestroyed()) return false
    try {
      if (typeof contents.isDestroyed !== 'function' || contents.isDestroyed()) return false
      return win.webContents === contents
    } catch {
      return false
    }
  }

  /**
   * Recycle the overlay. Idempotent; safe during app shutdown and while the
   * document is still loading. The instance remains reusable.
   */
  close(): void {
    const win = this.browserWindow
    this.release()
    if (win && !win.isDestroyed()) {
      try {
        win.destroy()
      } catch (error) {
        log('kevin hud: destroy failed', error)
      }
    }
  }

  private placementInputs(
    frame: KevinHudFrame,
    hint: KevinHudDisplayHint | null = this.hint
  ): PlacementInputs {
    const exiting = frame.phase === 'exit'
    return {
      monitor: frame.config.monitor,
      anchor: frame.config.anchor,
      x: frame.config.x,
      y: frame.config.y,
      width: Math.max(
        1,
        Math.round(
          // One stable host width for announce and monitor prevents a native
          // setBounds between the two frames from snapping under the content
          // handover. Exit keeps its retained visible width.
          measureKevinHudStableFrameWidth(
            frame,
            exiting ? this.lastVisibleWidth : null
          )
        )
      ),
      height: measureKevinHudTargetHeight(frame),
      positionMode: readKevinHudPositionMode(frame.config),
      hint: displayHintKey(hint)
    }
  }

  private placementFor(
    snapshot: DisplaySnapshot,
    hint: KevinHudDisplayHint | null,
    inputs: PlacementInputs
  ): KevinHudPlacement | null {
    return placeKevinHud({
      displays: snapshot.displays,
      primaryDisplayId: snapshot.primaryDisplayId,
      displayHint: hint,
      monitor: inputs.monitor,
      anchor: inputs.anchor,
      x: inputs.x,
      y: inputs.y,
      width: inputs.width,
      height: inputs.height,
      positionMode: inputs.positionMode
    })
  }

  /**
   * Screen geometry is read once per open HUD and invalidated only by the
   * display listeners. Re-reading it for every monitor sample would add native
   * work without changing the result.
   */
  private getDisplaySnapshot(): DisplaySnapshot | null {
    if (this.displays) return this.displays
    const snapshot = this.displaySnapshot()
    if (snapshot) this.displays = snapshot
    return snapshot
  }

  private displaySnapshot(): DisplaySnapshot | null {
    try {
      const primary = screen.getPrimaryDisplay()
      const displays = screen.getAllDisplays().map((display): KevinHudDisplay => {
        let physicalBounds: KevinHudRect | undefined
        if (process.platform === 'win32') {
          try {
            const physical = screen.dipToScreenRect(null, display.bounds)
            physicalBounds = {
              x: physical.x,
              y: physical.y,
              width: physical.width,
              height: physical.height
            }
          } catch {
            // The DIP fallback in placement handles displays without a mapping.
          }
        }
        return {
          id: display.id,
          bounds: { ...display.bounds },
          workArea: { ...display.workArea },
          scaleFactor: display.scaleFactor,
          physicalBounds
        }
      })
      return { displays, primaryDisplayId: primary.id }
    } catch (error) {
      log('kevin hud: cannot read displays', error)
      return null
    }
  }

  private createWindow(
    frame: KevinHudFrame,
    placement: KevinHudPlacement,
    inputs: PlacementInputs
  ): boolean {
    // A recycled HUD must never inherit the previous window's deferred work.
    this.cancelTopOrderTimers()
    this.cancelDisplayRestore()
    this.cancelLaunchTopOrderSettle()
    this.cancelForegroundSettle()
    this.gameForeground = null
    this.firstMonitorFpsReasserted = false
    let win: BrowserWindow
    try {
      win = new BrowserWindow({
        x: placement.bounds.x,
        y: placement.bounds.y,
        width: placement.bounds.width,
        height: placement.bounds.height,
        show: false,
        frame: false,
        transparent: true,
        backgroundColor: '#00000000',
        backgroundMaterial: 'none',
        focusable: false,
        skipTaskbar: true,
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        closable: true,
        hasShadow: false,
        roundedCorners: false,
        thickFrame: false,
        autoHideMenuBar: true,
        alwaysOnTop: true,
        title: 'Kevin HUD',
        type: process.platform === 'win32' ? 'toolbar' : undefined,
        webPreferences: {
          preload: this.preload,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          nodeIntegrationInWorker: false,
          nodeIntegrationInSubFrames: false,
          webSecurity: true,
          allowRunningInsecureContent: false,
          webviewTag: false,
          spellcheck: false,
          backgroundThrottling: false
        }
      })
    } catch (error) {
      log('kevin hud: BrowserWindow creation failed', error)
      return false
    }

    this.browserWindow = win
    this.loaded = false
    this.bounds = { ...placement.bounds }
    if (this.applyBounds(win, placement.bounds)) this.applied = inputs
    this.rememberVisibleSize(frame)
    this.attachWindow(win)

    try {
      win.setMenuBarVisibility(false)
      win.setSkipTaskbar(true)
      win.setIgnoreMouseEvents(true)
      win.setAlwaysOnTop(true, 'screen-saver')
    } catch (error) {
      log('kevin hud: window setup failed', error)
      this.discard(win)
      return false
    }

    this.startDisplayListeners()
    try {
      const loading = win.loadURL(this.entry.href)
      void loading.catch((error) => {
        if (this.browserWindow !== win || win.isDestroyed()) return
        log('kevin hud: load failed', error)
        this.discard(win)
      })
    } catch (error) {
      log('kevin hud: load failed', error)
      this.discard(win)
      return false
    }
    return true
  }

  private attachWindow(win: BrowserWindow): void {
    const contents = win.webContents
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', (event) => event.preventDefault())
    contents.on('will-redirect', (event) => event.preventDefault())
    contents.on('will-attach-webview', (event) => event.preventDefault())

    contents.on('did-finish-load', () => {
      if (this.browserWindow !== win || win.isDestroyed()) return
      this.loaded = true
      this.sendLatest(win)
      this.showInactive(win)
    })
    contents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
      if (!isMainFrame || code === -3) return
      if (this.browserWindow !== win) return
      log('kevin hud: load failed', code, description)
      this.discard(win)
    })
    contents.on('render-process-gone', (_event, details) => {
      if (this.browserWindow !== win) return
      log('kevin hud: renderer gone', details.reason)
      this.discard(win)
    })
    win.once('closed', () => {
      if (this.browserWindow !== win) return
      this.release()
    })
  }

  private showInactive(win: BrowserWindow, launchSettle = true, foregroundRecovery = false): void {
    try {
      if (win.isDestroyed()) return
      win.setAlwaysOnTop(true, 'screen-saver')
      if (!win.isVisible()) win.showInactive()
      if (this.frame) this.lens.sync(win, this.frame)
    } catch (error) {
      log('kevin hud: show failed', error)
      return
    }
    // Do not focus or activate: moveTop only re-requests z-order for the now
    // visible, already click-through window. The first reassert also repaints
    // the transparent surface once so a stale fullscreen frame cannot stick.
    this.requestTopOrder(win, true, foregroundRecovery)
    if (launchSettle) this.startLaunchTopOrderSettle(win)
  }

  /**
   * Start the one bounded launch settle for this native window. It deliberately
   * survives later short bursts (announce/monitor/first FPS/hint changes); each
   * burst only restarts its own 0/300/1200 ms timers. Starting again is a no-op
   * so a resumed/reloaded window cannot accumulate a second schedule.
   */
  private startLaunchTopOrderSettle(win: BrowserWindow): void {
    if (this.launchSettleStarted) return
    this.launchSettleStarted = true
    this.scheduleLaunchTopOrder(win)
  }

  private scheduleLaunchTopOrder(win: BrowserWindow): void {
    if (this.launchSettleTimer !== null) return
    if (this.launchSettleIndex >= LAUNCH_TOP_ORDER_SETTLE_DELAYS_MS.length) return
    const delay = LAUNCH_TOP_ORDER_SETTLE_DELAYS_MS[this.launchSettleIndex]
    this.launchSettleIndex += 1
    const timer = setTimeout(() => {
      this.launchSettleTimer = null
      if (this.browserWindow !== win || win.isDestroyed() || !this.loaded) return
      if (this.frame?.phase === 'exit') return
      // Repaint as well as re-order: a late fullscreen switch can leave the
      // transparent surface composited from an old frame even when the HWND
      // rectangle itself did not change.
      this.reassertTopOrder(win, true)
      this.scheduleLaunchTopOrder(win)
    }, delay)
    this.launchSettleTimer = timer
    unrefTimer(timer)
  }

  /**
   * Re-arm the short foreground burst after the game returns. The longer launch
   * settle is deliberately not restarted on every alt-tab; these two extra
   * re-asserts cover a still-settling fullscreen transition and then stop.
   */
  private startForegroundSettle(win: BrowserWindow): void {
    this.cancelForegroundSettle()
    if (this.gameForeground !== true) return
    const epoch = this.foregroundSettleEpoch
    for (const delay of FOREGROUND_TOP_ORDER_SETTLE_DELAYS_MS) {
      const timer = setTimeout(() => {
        this.foregroundSettleTimers.delete(timer)
        if (epoch !== this.foregroundSettleEpoch) return
        if (this.gameForeground !== true) return
        if (this.browserWindow !== win || win.isDestroyed() || !this.loaded) return
        if (this.frame?.phase === 'exit') return
        this.reassertTopOrder(win, false)
      }, delay)
      this.foregroundSettleTimers.add(timer)
      unrefTimer(timer)
    }
  }

  private cancelForegroundSettle(): void {
    this.foregroundSettleEpoch += 1
    for (const timer of this.foregroundSettleTimers) clearTimeout(timer)
    this.foregroundSettleTimers.clear()
  }

  private cancelLaunchTopOrderSettle(): void {
    this.launchSettleStarted = false
    this.launchSettleIndex = 0
    if (this.launchSettleTimer === null) return
    clearTimeout(this.launchSettleTimer)
    this.launchSettleTimer = null
  }

  /**
   * Re-assert topmost order immediately and a few times over a finite settle
   * window. Every new transition owns the burst; exit/close cancels the rest.
   */
  private requestTopOrder(
    win: BrowserWindow,
    repaint: boolean,
    foregroundRecovery = false
  ): void {
    if (this.browserWindow !== win || win.isDestroyed() || !this.loaded) return
    this.cancelTopOrderTimers()
    if (this.frame?.phase === 'exit') return
    this.foregroundTopOrderArmed = foregroundRecovery
    const epoch = this.topOrderEpoch
    for (const delay of TOP_ORDER_SETTLE_DELAYS_MS) {
      if (delay === 0) {
        this.reassertTopOrder(win, repaint)
        continue
      }
      const timer = setTimeout(() => {
        this.topOrderTimers.delete(timer)
        if (epoch !== this.topOrderEpoch) return
        if (this.browserWindow !== win || win.isDestroyed()) return
        if (this.frame?.phase === 'exit') return
        this.reassertTopOrder(win, false)
      }, delay)
      this.topOrderTimers.add(timer)
      unrefTimer(timer)
    }
  }

  private reassertTopOrder(win: BrowserWindow, repaint: boolean): void {
    try {
      if (win.isDestroyed() || !win.isVisible()) return
      win.setAlwaysOnTop(true, 'screen-saver')
      win.moveTop()
      if (repaint && this.loaded && !win.webContents.isDestroyed()) {
        win.webContents.invalidate()
      }
    } catch (error) {
      // Keep the existing window and its normal error handling intact. A failed
      // z-order reassert must not destroy a HUD that is still usable.
      log('kevin hud: topmost reassert failed', error)
    }
  }

  private cancelTopOrderTimers(): void {
    this.topOrderEpoch += 1
    this.foregroundTopOrderArmed = false
    for (const timer of this.topOrderTimers) clearTimeout(timer)
    this.topOrderTimers.clear()
  }

  /**
   * Apply the one-shot z-order recoveries for a frame that reached the live
   * window. A slow game start can spend the short settle burst before a real
   * FPS sample exists, so the first positive monitor sample gets one extra
   * re-assert and repaint. It is consumed once per open: later changes, empty
   * samples and recoveries keep the normal lightweight send path. Exit cancels
   * every pending re-assert so the reverse animation is never moved afterwards.
   */
  private observeFrame(
    win: BrowserWindow,
    previous: KevinHudFrame | null,
    next: KevinHudFrame,
    hintChanged = false
  ): void {
    if (next.phase === 'exit') {
      // The reverse animation owns the surface; nothing may move it afterwards.
      this.cancelTopOrderTimers()
      this.cancelLaunchTopOrderSettle()
      this.cancelForegroundSettle()
      return
    }
    const enteredMonitor = previous?.phase === 'announce' && next.phase === 'monitor'
    const firstFps = !this.firstMonitorFpsReasserted && hasPositiveMonitorFps(next)
    if (firstFps) this.firstMonitorFpsReasserted = true
    if (hintChanged || enteredMonitor || firstFps) {
      // The first FPS usually arrives after the game switched to fullscreen;
      // repainting once clears the stale pre-fullscreen transparent surface.
      this.requestTopOrder(win, firstFps)
    }
  }

  private placeAndResize(win: BrowserWindow, frame: KevinHudFrame): void {
    const inputs = this.placementInputs(frame)
    if (this.applied && samePlacementInputs(this.applied, inputs)) {
      this.rememberVisibleSize(frame)
      return
    }
    const snapshot = this.getDisplaySnapshot()
    if (!snapshot) return
    const placement = this.placementFor(snapshot, this.hint, inputs)
    if (!placement) return
    if (!this.applyBounds(win, placement.bounds)) return
    this.applied = inputs
    this.rememberVisibleSize(frame)
  }

  private applyBounds(win: BrowserWindow, bounds: KevinHudRect): boolean {
    try {
      if (win.isDestroyed()) return false
      const current = win.getBounds()
      if (
        current.x !== bounds.x ||
        current.y !== bounds.y ||
        current.width !== bounds.width ||
        current.height !== bounds.height
      ) {
        win.setBounds(bounds, false)
      }
      const actual = win.getBounds()
      this.bounds = {
        x: actual.x,
        y: actual.y,
        width: actual.width,
        height: actual.height
      }
      return true
    } catch (error) {
      log('kevin hud: setBounds failed', error)
      return false
    }
  }

  private rememberVisibleSize(frame: KevinHudFrame): void {
    if (frame.phase === 'exit') return
    const bounds = this.bounds
    if (!bounds) return
    if (Number.isFinite(bounds.width) && bounds.width > 0) {
      this.lastVisibleWidth = Math.round(bounds.width)
    }
  }

  private effectiveFrame(frame: KevinHudFrame): KevinHudFrame {
    const bounds = this.bounds
    if (
      !bounds ||
      !Number.isFinite(bounds.width) ||
      !Number.isFinite(bounds.height) ||
      bounds.width <= 0 ||
      bounds.height <= 0
    ) {
      return frame
    }
    // Width follows the fitted host so auto width and work-area clamping cannot
    // leave the plate wider than the native surface. Height follows the host
    // too: the target already includes the content typography floor, and a
    // work-area clamp may shorten it; the renderer must fill the host it was
    // actually given instead of drawing its original configured height and
    // leaving a gap (or clipping a taller minimum).
    const width = Math.max(1, Math.round(bounds.width))
    const height = Math.max(1, Math.round(bounds.height))
    if (frame.config.width === width && frame.config.height === height) return frame
    return {
      ...frame,
      config: { ...frame.config, width, height }
    }
  }

  private sendLatest(win: BrowserWindow): void {
    const frame = this.frame
    if (!this.loaded || !frame || win.isDestroyed()) return
    try {
      win.webContents.send(KEVIN_HUD_FRAME_CHANNEL, this.effectiveFrame(frame))
      this.lens.sync(win, frame)
    } catch (error) {
      log('kevin hud: frame send failed', error)
    }
  }

  private readonly onDisplayChange = (): void => {
    this.restoreForDisplayChange(false)
  }

  private readonly onDisplayMetricsChanged = (): void => {
    this.scheduleDisplayRestore()
  }

  /**
   * Resolution and composition-mode switches arrive as a burst of
   * `display-metrics-changed` events. Debounce them into one placement and one
   * z-order/repaint recovery; added/removed displays keep the immediate path.
   */
  private scheduleDisplayRestore(): void {
    this.cancelDisplayRestore()
    this.displays = null
    this.applied = null
    const win = this.browserWindow
    const frame = this.frame
    if (!win || win.isDestroyed() || !frame) return
    // Any pending open/transition burst is superseded by this merged recovery.
    this.cancelTopOrderTimers()
    const epoch = this.displayRestoreEpoch
    const timer = setTimeout(() => {
      this.displayRestoreTimer = null
      if (epoch !== this.displayRestoreEpoch) return
      this.restoreForDisplayChange(true)
    }, DISPLAY_RESTORE_DEBOUNCE_MS)
    this.displayRestoreTimer = timer
    unrefTimer(timer)
  }

  private restoreForDisplayChange(repaint: boolean): void {
    this.cancelDisplayRestore()
    this.displays = null
    this.applied = null
    const win = this.browserWindow
    const frame = this.frame
    if (!win || win.isDestroyed() || !frame) return
    this.cancelTopOrderTimers()
    this.placeAndResize(win, frame)
    this.sendLatest(win)
    if (frame.phase !== 'exit') this.reassertTopOrder(win, repaint)
  }

  private cancelDisplayRestore(): void {
    this.displayRestoreEpoch += 1
    if (this.displayRestoreTimer === null) return
    clearTimeout(this.displayRestoreTimer)
    this.displayRestoreTimer = null
  }

  private startDisplayListeners(): void {
    if (this.screenListener) return
    const listener = this.onDisplayChange
    const metrics = this.onDisplayMetricsChanged
    this.screenListener = listener
    this.metricsListener = metrics
    try {
      screen.on('display-added', listener)
      screen.on('display-removed', listener)
      screen.on('display-metrics-changed', metrics)
    } catch (error) {
      log('kevin hud: display listener setup failed', error)
      this.stopDisplayListeners()
    }
  }

  private stopDisplayListeners(): void {
    const listener = this.screenListener
    const metrics = this.metricsListener
    this.screenListener = null
    this.metricsListener = null
    if (!listener && !metrics) return
    try {
      if (listener) {
        screen.removeListener('display-added', listener)
        screen.removeListener('display-removed', listener)
      }
      if (metrics) screen.removeListener('display-metrics-changed', metrics)
    } catch (error) {
      log('kevin hud: display listener cleanup failed', error)
    }
  }

  private discard(win: BrowserWindow): void {
    if (this.browserWindow === win) this.release()
    if (!win.isDestroyed()) {
      try {
        win.destroy()
      } catch (error) {
        log('kevin hud: destroy failed', error)
      }
    }
  }

  private release(): void {
    this.lens.close()
    this.cancelTopOrderTimers()
    this.cancelDisplayRestore()
    this.cancelLaunchTopOrderSettle()
    this.cancelForegroundSettle()
    this.gameForeground = null
    this.browserWindow = null
    this.frame = null
    this.hint = null
    this.bounds = null
    this.loaded = false
    this.displays = null
    this.applied = null
    this.lastVisibleWidth = null
    this.firstMonitorFpsReasserted = false
    this.stopDisplayListeners()
  }
}
