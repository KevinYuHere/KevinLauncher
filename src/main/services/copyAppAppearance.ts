import { randomUUID } from 'node:crypto'
import type { AppEntry, AppearanceCopyGroup } from '@shared/types'
import { AppStore, requireApp } from './appStore'
import { applyAutoTheme } from './accent'

export function copyAppAppearance(
  targetId: string,
  sourceId: string,
  group: AppearanceCopyGroup
): Promise<AppEntry> {
  if (targetId === sourceId) throw new Error('请选择其他应用')
  return AppStore.mutate(async (store) => {
    const target = requireApp(store, targetId)
    const source = requireApp(store, sourceId)
    if (group === 'glass') {
      target.glass = structuredClone(source.glass)
    } else if (group === 'wallpaper') {
      target.wallpapers = source.wallpapers.map((item) => ({ ...structuredClone(item), id: randomUUID() }))
      target.wallpaperIndex = source.wallpaperIndex
      target.wallpaperSettings = structuredClone(source.wallpaperSettings)
      target.backgroundBlur = source.backgroundBlur
      target.backgroundDim = source.backgroundDim
      await applyAutoTheme(target)
    } else {
      throw new Error('无法复制这类设置')
    }
    target.updatedAt = new Date().toISOString()
    return target
  })
}
