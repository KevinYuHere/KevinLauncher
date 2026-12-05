import { describe, expect, it } from 'vitest'
import {
  shouldPausePresentation,
  shouldPauseVisuals,
  type VisualActivityState
} from '../src/renderer/src/useWindowVisible'

const CLEAR: VisualActivityState = {
  gameRunning: false,
  windowVisible: true,
  windowForeground: true
}

describe('visual power-saving gate', () => {
  it('keeps continuous decoration running only when every trigger is clear', () => {
    expect(shouldPauseVisuals(CLEAR)).toBe(false)
  })

  it.each([
    ['a tracked game is running', { gameRunning: true }],
    ['the window is hidden, minimized or in the tray', { windowVisible: false }],
    ['the window lost focus to the game', { windowForeground: false }]
  ])('pauses decoration when %s', (_reason, patch) => {
    expect(shouldPauseVisuals({ ...CLEAR, ...patch })).toBe(true)
  })

  it('stays paused until all overlapping triggers clear', () => {
    const partial = { ...CLEAR, gameRunning: true, windowVisible: false, windowForeground: false }
    expect(shouldPauseVisuals(partial)).toBe(true)
    expect(shouldPauseVisuals({ ...partial, gameRunning: false })).toBe(true)
    expect(shouldPauseVisuals({ ...partial, gameRunning: false, windowVisible: true })).toBe(true)
    expect(shouldPauseVisuals({ ...partial, gameRunning: false, windowVisible: true, windowForeground: true })).toBe(false)
  })
})

describe('wallpaper depth + scene atmosphere gate', () => {
  it('does not pause the presentation merely because a game keeps running', () => {
    expect(shouldPausePresentation({ ...CLEAR, gameRunning: true })).toBe(false)
  })

  it.each([
    ['the window is hidden, minimized or in the tray', { windowVisible: false }],
    ['the window lost focus to the game', { windowForeground: false }]
  ])('pauses the presentation when %s', (_reason, patch) => {
    expect(shouldPausePresentation({ ...CLEAR, ...patch })).toBe(true)
  })

  it('follows the real launch sequence without a gameRunning latch', () => {
    const sequence: Array<[string, VisualActivityState, boolean, boolean]> = [
      ['launcher idle', CLEAR, false, false],
      // The IPC launch call is still pending: everything is still frontmost.
      ['launch requested, still foreground', { ...CLEAR }, false, false],
      // The game takes the screen; the launcher loses focus (or is minimized).
      ['game foreground', { ...CLEAR, windowForeground: false }, true, true],
      // The user returns while the game keeps running. Heavy decoration stays
      // paused, but depth and atmosphere must be visible and pointer-driven.
      ['back to launcher, game still running', { ...CLEAR, gameRunning: true }, true, false],
      // Minimize/tray while the game runs keeps the cheap paused path.
      ['launcher minimized', { ...CLEAR, gameRunning: true, windowVisible: false, windowForeground: false }, true, true],
      ['launcher restored and focused', { ...CLEAR, gameRunning: true }, true, false],
      // A quick close must clear both gates immediately.
      ['quick game exit', { ...CLEAR, gameRunning: false }, false, false],
      // A quick relaunch that grabs focus pauses both again.
      ['quick relaunch takes focus', { ...CLEAR, gameRunning: true, windowForeground: false }, true, true],
      ['return again', { ...CLEAR, gameRunning: true }, true, false],
      ['game exits', { ...CLEAR, gameRunning: false }, false, false],
      ['tray hide', { ...CLEAR, windowVisible: false, windowForeground: false }, true, true],
      ['tray summon', CLEAR, false, false],
      ['screen locked', { ...CLEAR, windowForeground: false }, true, true],
      ['unlock and refocus', CLEAR, false, false]
    ]
    for (const [step, state, visualPaused, presentationPaused] of sequence) {
      expect(shouldPauseVisuals(state), `${step}: decoration`).toBe(visualPaused)
      expect(shouldPausePresentation(state), `${step}: presentation`).toBe(presentationPaused)
    }
  })
})
