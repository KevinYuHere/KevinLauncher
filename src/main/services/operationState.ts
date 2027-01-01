import type { DataError } from '@shared/dataErrors'

/** The only process-local occupancy record. Jobs and promises live outside it. */
export interface ResourceState {
  readonly active: number
  readonly games: number
  readonly exclusive: boolean
  readonly updating: boolean
  readonly installing: boolean
  readonly closing: boolean
  readonly generation: number
  readonly recovery?: DataError
}

export const idleResources: ResourceState = Object.freeze({
  active: 0, games: 0, exclusive: false, updating: false, installing: false,
  closing: false, generation: 0
})

export type Claim = 'reader' | 'game' | 'exclusive' | 'updating' | 'installing'
export type ResourceEvent =
  | { type: 'reserved' | 'settled'; claim: Claim }
  | { type: 'dataChanged' }
  | { type: 'closing' | 'shutdownFailed' }
  | { type: 'recoveryRequired'; error: DataError }

/** Fold one event into a new snapshot. A game holds a reader slot as well.
 * Success, cancellation and exceptions all end the same reservation. */
export function transition(state: ResourceState, event: ResourceEvent): ResourceState {
  switch (event.type) {
    case 'dataChanged': return { ...state, generation: state.generation + 1 }
    case 'closing': return { ...state, closing: true }
    case 'shutdownFailed': return { ...state, closing: false }
    case 'recoveryRequired': return { ...state, recovery: event.error }
    case 'reserved':
    case 'settled': {
      const acquire = event.type === 'reserved'
      const delta = acquire ? 1 : -1
      switch (event.claim) {
        case 'reader': return { ...state, active: state.active + delta }
        case 'game': return { ...state, active: state.active + delta, games: state.games + delta }
        default: return { ...state, [event.claim]: acquire }
      }
    }
  }
}
