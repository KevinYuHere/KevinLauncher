import { describe, expect, it } from 'vitest'
import { afterLaunchAction, captureAutoRestore, launcherRestoreMode } from '../src/shared/launchWindowPolicy'

describe('launch and exit window decisions', () => {
  it.each(['none','tray','minimize','close'] as const)('uses %s only on fallback and captures auto restore independently', preference => {
    expect(afterLaunchAction(preference, true)).toBe('none')
    expect(afterLaunchAction(preference, false)).toBe(preference)
    expect(captureAutoRestore(preference, true)).toBe(preference === 'none')
    expect(captureAutoRestore(preference, false)).toBe(false)
  })

  it('never assumes automatic restoration when settings cannot be loaded', () => {
    expect(captureAutoRestore(undefined, true)).toBe(false)
  })

  it('requires eligibility and actual absorption, with explicit restore taking priority', () => {
    for (const eligible of [true, false]) for (const absorbed of [true, false]) {
      for (const explicit of [true, false]) for (const automatic of [true, false]) {
        const mode = launcherRestoreMode({ eligible, absorbed, explicit, automatic })
        expect(mode !== 'none').toBe(eligible && absorbed && (explicit || automatic))
        expect(mode === 'explicit').toBe(eligible && absorbed && explicit)
      }
    }
  })
})
