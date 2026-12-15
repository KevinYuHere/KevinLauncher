import { BrowserWindow } from 'electron'
import { handleIpc } from './access'
import { ensureTray } from '../services/behavior'
import { windowVisualActivity } from '../services/windowActivity'
import { setParallaxPointerTracking } from '../services/parallaxPointer'

/** Frameless-window controls used by the custom title bar. */
export function registerWindowIpc(): void {
  handleIpc('window:trackParallax', (event, enabled) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (window && typeof enabled === 'boolean') setParallaxPointerTracking(window, enabled)
  })
  handleIpc('window:activity', (e) => windowVisualActivity(BrowserWindow.fromWebContents(e.sender)))
  handleIpc('window:minimize', (e) => {
    BrowserWindow.fromWebContents(e.sender)?.minimize()
  })
  handleIpc('window:toggleMaximize', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win) return false
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
    return win.isMaximized()
  })
  handleIpc('window:close', (e) => {
    BrowserWindow.fromWebContents(e.sender)?.close()
  })
  handleIpc('window:hideToTray', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win) return
    win.hide()
    void ensureTray()
  })
  handleIpc('window:isMaximized', (e) => {
    return BrowserWindow.fromWebContents(e.sender)?.isMaximized() ?? false
  })
  /**
   * One frame for the launch transition. `capturePage()` is intentionally
   * called once here, never in a render loop and never while hidden. JPEG keeps
   * the IPC payload small; the renderer only uploads the decoded texture once.
   */
  handleIpc('window:captureLaunchFrame', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win || win.isDestroyed() || win.isMinimized()) return null
    try {
      const image = await Promise.race([
        win.capturePage(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 450))
      ])
      if (!image || image.isEmpty()) return null
      return `data:image/jpeg;base64,${image.toJPEG(88).toString('base64')}`
    } catch {
      return null
    }
  })
}
