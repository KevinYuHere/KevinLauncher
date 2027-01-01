import type { HomeModuleId } from '@shared/types'
import type { Size } from './drag/resolve'

export interface HomeAnchor {
  left?: number
  right?: number
  top?: number
  bottom?: number
}

export interface HomeMeasurements {
  stage: Size
  modules: Partial<Record<HomeModuleId, Size>>
}

const inset = 26
const gap = 12

/** Lay out the visible default anchors before paint. A saved axis takes precedence
 * in HomeModule and the drag resolver still owns every user move. */
export function homeAnchors({ stage, modules }: HomeMeasurements, linkedBar = false): Record<HomeModuleId, HomeAnchor> {
  const anchors = {
    wallpaper: { left: inset, top: linkedBar ? 44 : inset },
    info: { left: inset, bottom: inset },
    launch: { right: inset, bottom: inset },
    playtime: { right: inset, bottom: inset },
    linkedLaunch: { right: inset, bottom: inset }
  }
  let right = inset
  let bottom = inset
  let height = 0
  for (const id of ['launch', 'playtime', 'linkedLaunch'] as const) {
    const box = modules[id]
    if (!box) continue
    if (height && right + box.w + inset > stage.w) {
      bottom += height + gap
      right = inset
      height = 0
    }
    height = Math.max(height, box.h)
    anchors[id] = { right, bottom: bottom + (height - box.h) / 2 }
    right += box.w + gap
    if (modules.info && right + modules.info.w + inset > stage.w) {
      anchors.info.bottom = Math.min(bottom + height + gap, Math.max(inset, stage.h - modules.info.h))
    }
  }
  // Spend the bottom inset first when a second action row and a two-line
  // title share a short window with the wallpaper picker.
  if (modules.info && modules.wallpaper) {
    const top = anchors.wallpaper.top + modules.wallpaper.h + gap
    const missing = top + modules.info.h + anchors.info.bottom - stage.h
    if (missing > 0) {
      const shift = Math.min(missing, inset - 8)
      for (const id of ['info', 'launch', 'playtime', 'linkedLaunch'] as const) anchors[id].bottom -= shift
    }
  }
  return anchors
}
