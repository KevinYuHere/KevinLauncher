import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  createJellySprings,
  jellyTransform,
  settleJelly,
  shouldAnimateJelly
} from '../src/renderer/src/drag/useJelly'

const source = (path: string): string => readFileSync(path, 'utf8')

describe('segmented highlight while continuous motion is paused', () => {
  it('lands directly on the newly measured option instead of the stale transform', () => {
    const state = createJellySprings({ x: 3, y: 0 })
    // Previous selection was the first stop (x = 3). The next one is measured
    // from real layout at x = 97; no index arithmetic is involved.
    expect(jellyTransform(state, { x: 3, y: 0 })).toBe(
      'translate(3.00px, 0.00px) scale(1.0000, 1.0000)'
    )
    state.pos.vel = 88
    state.posy.vel = -12
    settleJelly(state, { x: 97, y: 0 })
    expect(jellyTransform(state, { x: 97, y: 0 })).toBe(
      'translate(97.00px, 0.00px) scale(1.0000, 1.0000)'
    )
    expect(state.pos.vel).toBe(0)
    expect(state.posy.vel).toBe(0)
    expect(state.task).toBe(false)
  })

  it('keeps the press feedback static rather than starting another spring', () => {
    const state = createJellySprings({ x: 0, y: 0 })
    settleJelly(state, { x: 0, y: 0, pressed: true, bulge: 1.2 })
    expect(jellyTransform(state, { x: 0, y: 0, pressed: true, bulge: 1.2 })).toContain(
      'scale(1.2000, 1.2000)'
    )
    settleJelly(state, { x: 0, y: 0 })
    expect(jellyTransform(state, { x: 0, y: 0 })).toContain('scale(1.0000, 1.0000)')
  })

  it('runs the spring only when the shared gate, pause marker and reduced motion all allow it', () => {
    expect(shouldAnimateJelly(true, false, false)).toBe(true)
    expect(shouldAnimateJelly(false, false, false)).toBe(false)
    expect(shouldAnimateJelly(true, true, false)).toBe(false)
    expect(shouldAnimateJelly(true, false, true)).toBe(false)
  })

  it('uses the live layout stop and wires the pause path into the shared control', () => {
    const segmented = source('src/renderer/src/components/Segmented.tsx')
    const jelly = source('src/renderer/src/drag/useJelly.ts')
    const main = source('src/renderer/src/assets/main.css')
    expect(segmented).toContain('x: button.offsetLeft')
    expect(segmented).toContain('width: button.offsetWidth')
    expect(segmented).toContain('x: active.offsetLeft')
    expect(segmented).toContain('width: active.offsetWidth')
    expect(segmented).toContain('useJelly(thumbRef')
    expect(jelly).toContain('data-visual-paused')
    expect(jelly).toContain('shouldAnimateJelly(springsActive(), visualPaused')
    expect(jelly).toContain('settleJelly(state, current)')
    expect(main).toMatch(/\[data-visual-paused\][^{]*:is\(\.seg-thumb, \.tab-thumb\)[^{]*\{[^}]*transition: none/s)
    expect(main).toMatch(/prefers-reduced-motion: reduce[\s\S]*?:is\(\.seg-thumb, \.tab-thumb\)[^{]*\{[^}]*transition: none/s)
  })
})
