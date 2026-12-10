import type { GameDiscoveryResult } from './gameDiscovery'

/**
 * One-time discovery shown on a genuinely fresh profile.
 *
 * The scan is read-only and quick (registry, installed-program records and
 * fixed known paths). It never imports a game: the first-use card renders the
 * candidates and the user selects which, if any, to add. A durable receipt
 * keeps a skipped/empty result from asking again on every launch.
 */
export interface BootDiscoveryState {
  /** The renderer must show the first-use card while this is true. */
  active: boolean
  phase: 'inactive' | 'scanning' | 'ready' | 'failed' | 'done' | 'skipped'
  message: string
  result: GameDiscoveryResult | null
  error: string | null
  reviewed: boolean
}

export interface BootDiscoveryApi {
  bootDiscoveryStatus(): Promise<BootDiscoveryState>
  onBootDiscoveryChanged(callback: (state: BootDiscoveryState) => void): () => void
  /** Retry a failed quick scan; never enumerates disks. */
  bootDiscoveryRetry(): Promise<BootDiscoveryState>
  /** The user finished reviewing (including choosing no games). */
  bootDiscoveryReview(): Promise<BootDiscoveryState>
  /** The user explicitly skipped this first-use prompt. */
  bootDiscoverySkip(): Promise<BootDiscoveryState>
}
