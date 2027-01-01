import started from '../theme-sdk/bundled-packs.json' with { type: 'json' }
import { isNewerVersion } from '../src/shared/version.ts'

// A release audit can also open immutable earlier payloads. The SDK contains
// all current packs, regardless of the checkout's development version.
export function shippedThemePacks(version) {
  return Object.keys(started).filter(id => !started[id] || !isNewerVersion(started[id], version))
}
