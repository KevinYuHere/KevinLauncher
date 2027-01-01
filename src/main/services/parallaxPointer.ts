import { screen, type BrowserWindow, type Point } from 'electron'

// A frameless drag region is HTCAPTION on Windows. Its movement reaches
// WndProc instead of Chromium's DOM. Keep the native drag and snap behavior.
const WM_NCMOUSEMOVE = 0x00a0
const WM_NCMOUSELEAVE = 0x02a2
const tracking = new WeakMap<BrowserWindow, () => void>()

export function setParallaxPointerTracking(window: BrowserWindow, enabled: boolean): void {
  if (process.platform !== 'win32' || window.isDestroyed() || tracking.has(window) === enabled) return
  if (!enabled) {
    tracking.get(window)?.()
    return
  }
  const contents = window.webContents
  function stop(): void {
    contents.off('did-navigate', stop)
    contents.off('render-process-gone', stop)
    if (!window.isDestroyed()) {
      window.unhookWindowMessage(WM_NCMOUSEMOVE)
      window.unhookWindowMessage(WM_NCMOUSELEAVE)
    }
    tracking.delete(window)
  }
  function send(point: Point): void {
    const bounds = window.getContentBounds()
    const x = point.x - bounds.x, y = point.y - bounds.y
    const inside = x >= 0 && x < bounds.width && y >= 0 && y < bounds.height
    const zoom = contents.getZoomFactor()
    contents.send('window:parallaxPointer', inside ? { x: x / zoom, y: y / zoom } : null)
  }
  window.hookWindowMessage(WM_NCMOUSEMOVE, (_wParam, lParam) => {
    // LPARAM carries signed physical screen coordinates, including monitors
    // placed above or to the left of the primary display.
    send(screen.screenToDipPoint({ x: lParam.readInt16LE(0), y: lParam.readInt16LE(2) }))
  })
  window.hookWindowMessage(WM_NCMOUSELEAVE, () => send(screen.getCursorScreenPoint()))
  contents.once('did-navigate', stop)
  contents.once('render-process-gone', stop)
  tracking.set(window, stop)
}
