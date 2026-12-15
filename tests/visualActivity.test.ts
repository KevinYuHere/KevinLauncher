import { describe, expect, it } from 'vitest'
import {
  shouldPauseVisuals,
  type VisualActivityState
} from '../src/renderer/src/useWindowVisible'

const ACTIVE: VisualActivityState = {
  windowVisible: true,
  windowForeground: true
}

describe('visual power-saving gate', () => {
  it('pauses only when the document is hidden or the window is not foreground', () => {
    expect(shouldPauseVisuals(ACTIVE)).toBe(false)
    expect(shouldPauseVisuals({ ...ACTIVE, windowVisible: false })).toBe(true)
    expect(shouldPauseVisuals({ ...ACTIVE, windowForeground: false })).toBe(true)
  })

  it('stays paused until both visibility and foreground return', () => {
    const inactive = { windowVisible: false, windowForeground: false }
    expect(shouldPauseVisuals(inactive)).toBe(true)
    expect(shouldPauseVisuals({ ...inactive, windowVisible: true })).toBe(true)
    expect(shouldPauseVisuals({ ...inactive, windowForeground: true })).toBe(true)
    expect(shouldPauseVisuals(ACTIVE)).toBe(false)
  })

  it('follows tray, lock and focus resume edges without latching', () => {
    const sequence: Array<[string, VisualActivityState, boolean]> = [
      ['launcher idle', ACTIVE, false],
      // The game takes the screen; the launcher loses focus (or is minimized).
      ['game foreground', { ...ACTIVE, windowForeground: false }, true],
      // Returning to the launcher resumes every visual even while the game runs.
      ['back to launcher', ACTIVE, false],
      ['tray hide', { windowVisible: false, windowForeground: false }, true],
      ['tray summon', ACTIVE, false],
      ['screen locked', { ...ACTIVE, windowForeground: false }, true],
      ['unlock and refocus', ACTIVE, false],
      ['minimize', { ...ACTIVE, windowVisible: false }, true],
      ['restore', ACTIVE, false]
    ]
    for (const [step, state, paused] of sequence) {
      expect(shouldPauseVisuals(state), step).toBe(paused)
    }
  })
})
