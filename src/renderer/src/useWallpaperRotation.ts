import { useEffect, useRef } from 'react'
import type { AppEntry } from '@shared/types'
import { showToast } from './components/toast'

/** A failed optional wallpaper change must not interrupt a successful game launch or HUD handoff. */
export async function advanceWallpaper(appId: string): Promise<void> {
  try {
    await window.api.wallpaperAdvance(appId)
  } catch (error) {
    console.error(error)
    showToast('壁纸轮换失败，请检查壁纸文件和配置目录。')
  }
}

export function useWallpaperRotation(current: AppEntry | null, visible: boolean): void {
  const started = useRef(new Set<string>())
  const switched = useRef<string | null>(null)
  const id = current?.id
  const trigger = current?.wallpaperSettings?.trigger
  const minutes = current?.wallpaperSettings?.intervalMinutes ?? 30
  const rotatable = (current?.wallpapers.length ?? 0) > 1
  useEffect(() => {
    // Consume the display edge even for a single image. Adding a second image
    // while editing is not another switch or launcher startup.
    if (id && trigger === 'appSwitch') {
      const changed = switched.current !== id
      switched.current = id
      if (changed && rotatable) void advanceWallpaper(id)
      return
    }
    switched.current = null
    if (!id || (trigger !== 'launcherStart' && trigger !== 'interval')) return
    if (trigger === 'interval' && !visible) return
    if (!started.current.has(id)) {
      started.current.add(id)
      if (rotatable) void advanceWallpaper(id)
    }
    if (trigger !== 'interval' || !rotatable) return
    const timer = window.setInterval(() => void advanceWallpaper(id), Math.max(1, minutes) * 60_000)
    return () => window.clearInterval(timer)
  }, [id, trigger, minutes, visible, rotatable])
}
