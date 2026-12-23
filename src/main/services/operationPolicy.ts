import type { Claim, ResourceState } from './operationState'

export type Access = 'normal' | 'game' | 'transaction' | 'bypass'
export type ExclusiveUse = 'snapshot' | 'import' | 'move'
export type LauncherRequest = 'download' | 'host' | 'preview'
export type Operation = Access | ExclusiveUse | LauncherRequest | 'install' | 'commitImport' | 'commitMove'

/** Reserve at the instant of approval. Import and move have a second decision
 * after draining; a task admitted before shutdown is allowed to finish. */
export function admission(request: Operation, state: ResourceState, generation = state.generation) {
  switch (request) {
    case 'bypass': return 'allow'
    case 'transaction': return state.closing ? 'closed' : 'allow'
    case 'commitImport': return state.updating ? 'importBlocked' : 'allow'
    case 'commitMove': return state.updating ? 'moveBlocked' : 'allow'
    case 'preview':
    case 'download':
    case 'host':
      if (state.updating) return 'skip'
      if (request === 'preview') return 'allow'
      if (request === 'host' && (state.closing || state.recovery || state.exclusive)) return 'hostBlocked'
      if (state.closing) return 'closed'
      if (state.recovery) return 'recovery'
      return state.exclusive ? 'waitData' : 'allow'
    case 'install':
      if (state.closing) return 'skip'
      if (state.recovery) return 'recovery'
      if (state.games) return 'waitGames'
      return state.installing ? 'installBusy' : 'allow'
    case 'normal':
    case 'game':
      if (state.closing) return 'closed'
      if (state.exclusive) return 'waitData'
      if (state.recovery) return 'recovery'
      if (state.generation !== generation) return 'stale'
      return request === 'game' && state.installing ? 'installBusy' : 'allow'
    case 'snapshot':
    case 'import':
    case 'move':
      if (state.closing) return 'closed'
      if (state.recovery) return 'recovery'
      if (state.exclusive) return 'dataBusy'
      return state.games ? 'gameBusy' : 'allow'
  }
}

/** Only the scheduler defines resource lifetimes. A worker cannot choose a
 * different claim, upgrade itself or release another worker's reservation. */
const claims = {
  normal: 'reader', game: 'game', transaction: null, bypass: null,
  download: 'updating', host: 'updating', preview: 'updating', install: 'installing',
  snapshot: 'exclusive', import: 'exclusive', move: 'exclusive', commitImport: null, commitMove: null
} as const satisfies Record<Operation, Claim | null>

type Denial = Exclude<ReturnType<typeof admission>, 'allow' | 'skip' | 'waitData' | 'waitGames'>
export type OperationPlan =
  | { kind: 'deny'; reason: Denial }
  | { kind: 'skip' }
  | { kind: 'wait'; until: 'games' | 'exclusive' }
  | { kind: 'execute'; claim: Claim | null; recheck?: 'commitImport' | 'commitMove' }

/** A wait does not grant a right to execute. Decide again on the next snapshot. */
export function planOperation(request: Operation, state: ResourceState, generation = state.generation): OperationPlan {
  const decision = admission(request, state, generation)
  switch (decision) {
    case 'waitData': return { kind: 'wait', until: 'exclusive' }
    case 'waitGames': return { kind: 'wait', until: 'games' }
    case 'skip': return { kind: 'skip' }
    case 'allow':
      if (request === 'import') return { kind: 'execute', claim: claims[request], recheck: 'commitImport' }
      if (request === 'move') return { kind: 'execute', claim: claims[request], recheck: 'commitMove' }
      return { kind: 'execute', claim: claims[request] }
    default: return { kind: 'deny', reason: decision }
  }
}
