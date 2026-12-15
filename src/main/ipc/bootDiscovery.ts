import {
  bootDiscoveryRetry,
  bootDiscoveryReview,
  bootDiscoverySkip,
  bootDiscoveryStatus,
  onBootDiscoveryChanged
} from '../services/bootDiscovery'
import { handleIpc } from './access'
import { broadcast } from './context'

/**
 * First-use quick lookup. The renderer only displays read-only candidates;
 * adding a game still goes through the normal `apps:add` confirmation path.
 */
export function registerBootDiscoveryIpc(): void {
  onBootDiscoveryChanged(state => broadcast('boot:discoveryChanged', state))
  handleIpc('boot:discoveryStatus', () => bootDiscoveryStatus())
  handleIpc('boot:discoveryRetry', () => bootDiscoveryRetry())
  handleIpc('boot:discoveryReview', () => bootDiscoveryReview())
  handleIpc('boot:discoverySkip', () => bootDiscoverySkip())
}
