import { afterEach, expect, it, vi } from 'vitest'
import { advanceWallpaper } from '../src/renderer/src/useWallpaperRotation'
import { showToast } from '../src/renderer/src/components/toast'

vi.mock('../src/renderer/src/components/toast', () => ({ showToast: vi.fn() }))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('allows the game launch to continue after an optional rotation fails', async () => {
  const error = new Error('read-only')
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const wallpaperAdvance = vi.fn().mockRejectedValue(error)
  vi.stubGlobal('window', { api: { wallpaperAdvance } })
  await expect(advanceWallpaper('game')).resolves.toBeUndefined()
  expect(wallpaperAdvance).toHaveBeenCalledWith('game')
  expect(log).toHaveBeenCalledWith(error)
  expect(showToast).toHaveBeenCalledWith(expect.stringContaining('壁纸轮换失败'))
})
