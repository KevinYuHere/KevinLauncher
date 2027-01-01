import { expect, it, vi } from 'vitest'
import { destroyTray, ensureTray, sendTrayNotification, setMainWindowProvider } from '../src/main/services/behavior'

const tray = vi.hoisted(() => ({
  on: vi.fn(), setToolTip: vi.fn(), setContextMenu: vi.fn(), displayBalloon: vi.fn(), destroy: vi.fn()
}))
vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => '.' },
  nativeImage: { createFromPath: () => ({ isEmpty: () => false }) },
  Menu: { buildFromTemplate: vi.fn() },
  Tray: class { constructor() { return tray } }
}))

it('uses the existing Windows tray, never raises the window on submission and opens settings on click', async () => {
  const show = vi.fn()
  const open = vi.fn()
  const current = vi.fn()
  setMainWindowProvider(() => ({
    isDestroyed: () => false, isMinimized: () => false, show, focus: vi.fn(), webContents: { send: vi.fn() }
  } as unknown as Electron.BrowserWindow))
  expect(() => sendTrayNotification('t', 'c', open)).toThrow('托盘')
  await ensureTray()
  sendTrayNotification('每日提醒', '内容', open)
  expect(tray.displayBalloon).toHaveBeenCalledWith({
    title: '每日提醒', content: '内容', noSound: true, respectQuietTime: true
  })
  expect(show).not.toHaveBeenCalled()
  sendTrayNotification('t', 'c', current)
  tray.on.mock.calls.find(([event]) => event === 'balloon-click')![1]()
  expect(show).toHaveBeenCalledOnce()
  expect(current).toHaveBeenCalledOnce()
  expect(open).not.toHaveBeenCalled()
  destroyTray()
  expect(() => sendTrayNotification('t', 'c', current)).toThrow('托盘')
})
