import { describe, expect, it } from 'vitest'
import { homeAnchors, type HomeMeasurements } from '../src/renderer/src/homeLayout'
import { rectsOverlap, type Rect } from '../src/renderer/src/drag/resolve'
import type { HomeModuleId } from '../src/shared/types'

const regular = {
  launch: { w: 138, h: 54 },
  playtime: { w: 132, h: 54 },
  linkedLaunch: { w: 160, h: 48 },
  info: { w: 279, h: 163 },
  wallpaper: { w: 96, h: 44 }
}

function checkBoxes(measurements: HomeMeasurements, linkedBar = false) {
  const anchors = homeAnchors(measurements, linkedBar)
  const { stage, modules } = measurements
  const placed: Rect[] = []
  for (const id of Object.keys(modules) as HomeModuleId[]) {
    const { w, h } = modules[id]!
    const a = anchors[id]
    const x = Math.round(a.left ?? stage.w - a.right! - w)
    const y = Math.round(a.top ?? stage.h - a.bottom! - h)
    const box = { id, w, h, x, y }
    expect(x >= 0 && y >= 0 && x + w <= stage.w && y + h <= stage.h).toBe(true)
    for (const other of placed) expect(rectsOverlap(box, other, 10), id+' vs '+other.id).toBe(false)
    placed.push(box)
  }
}

describe('homepage default placement', () => {
  it('keeps the normal offsets and centres shorter pills on the launch control', () => {
    const stage = { w: 836, h: 534 }
    const a = homeAnchors({ stage, modules: regular })
    expect(a.info).toEqual({ left:26, bottom:26 })
    expect(a.wallpaper.top).toBe(26)
    expect(homeAnchors({ stage, modules: regular }, true).wallpaper.top).toBe(44)
    expect(a.playtime).toEqual({ right:176, bottom:26 })
    expect(a.linkedLaunch).toEqual({ right:320, bottom:29 })
    const { playtime: _, ...withoutTime } = regular
    expect(homeAnchors({ stage, modules:withoutTime }).linkedLaunch.right).toBe(176)
  })

  it('uses the bottom inset to separate the wallpaper picker and a tall title', () => {
    checkBoxes({ stage:{ w:386,h:434 }, modules:{ ...regular,info:{ w:334,h:191 } } },true)
  })

  it('leaves space for extra update controls, optional links and long counters', () => {
    for (const w of [386,406,516,575,702,836,936,1216,1856]) {
      for (const launch of [regular.launch, { w:314, h:54 }]) {
        for (const playtime of [regular.playtime, { w:181, h:54 }]) {
          const modules = { ...regular, launch, playtime }
          checkBoxes({ stage:{ w,h:534 }, modules })
          const { linkedLaunch: _, ...withoutLink } = modules
          checkBoxes({ stage:{ w,h:534 }, modules:withoutLink })
        }
      }
    }
  })
})
