import type { AfterLaunchAction } from './types'

/** The renderer falls back to its captured preference only if the handoff
 * was not accepted. A prepared ticket alone does not own the window. */
export function afterLaunchAction(preference: AfterLaunchAction, accepted: boolean): AfterLaunchAction {
  return accepted ? 'none' : preference
}

/** Captured in the main process before commit. Missing settings do not opt in. */
export function captureAutoRestore(preference: AfterLaunchAction | undefined, absorb: boolean): boolean {
  return absorb && preference === 'none'
}

export type RestoreMode = 'none' | 'explicit' | 'automatic'

/** The lifecycle supplies eligibility (including natural end for automatic
 * restoration). Explicit restore takes precedence over the focus-safe path. */
export function launcherRestoreMode(input: {
  eligible: boolean
  absorbed: boolean
  explicit: boolean
  automatic: boolean
}): RestoreMode {
  if (!input.eligible || !input.absorbed) return 'none'
  if (input.explicit) return 'explicit'
  return input.automatic ? 'automatic' : 'none'
}
