import { describe, expect, it, vi } from 'vitest'
import { DataError } from '../src/shared/dataErrors'
import { OperationExecutor } from '../src/main/services/operationExecutor'
import { OperationCoordinator } from '../src/main/services/operationCoordinator'
import { idleResources, transition, type Claim, type ResourceEvent } from '../src/main/services/operationState'
import { planOperation, type Operation } from '../src/main/services/operationPolicy'

describe('resource event protocol', () => {
  it('replays a history without mutating any previous observation', () => {
    const events: ResourceEvent[] = [
      { type: 'reserved', claim: 'game' }, { type: 'reserved', claim: 'reader' },
      { type: 'reserved', claim: 'game' }, { type: 'settled', claim: 'game' },
      { type: 'settled', claim: 'reader' }, { type: 'settled', claim: 'game' },
      { type: 'reserved', claim: 'exclusive' }, { type: 'dataChanged' },
      { type: 'settled', claim: 'exclusive' }, { type: 'closing' }, { type: 'shutdownFailed' }
    ]
    let state = idleResources
    const history = [state]
    for (const e of events) {
      state = transition(Object.freeze(state), e)
      history.push(state)
    }
    expect(history.map(s => s.active)).toEqual([0, 1, 2, 3, 2, 1, 0, 0, 0, 0, 0, 0])
    expect(history.map(s => s.games)).toEqual([0, 1, 1, 2, 1, 1, 0, 0, 0, 0, 0, 0])
    expect(history[7]).toMatchObject({ generation: 0, exclusive: true })
    expect(history[8]).toMatchObject({ generation: 1, exclusive: true })
    expect(state).toEqual({ ...idleResources, generation: 1 })
    expect(events.reduce(transition, idleResources)).toEqual(state)
  })

  it('assigns one lifetime to each operation and never reserves on a wait, denial or skip', () => {
    const expected: Record<Operation, Claim | null> = {
      normal: 'reader', game: 'game', bypass: null, transaction: null,
      snapshot: 'exclusive', import: 'exclusive', move: 'exclusive',
      install: 'installing', download: 'updating', preview: 'updating', host: 'updating',
      commitMove: null, commitImport: null
    }
    for (const request of Object.keys(expected) as Operation[]) {
      const plan = planOperation(request, idleResources)
      expect(plan).toMatchObject({ kind: 'execute', claim: expected[request] })
      if (plan.kind === 'execute' && plan.claim) {
        const claimed = transition(idleResources, { type: 'reserved', claim: plan.claim })
        expect(transition(claimed, { type: 'settled', claim: plan.claim })).toEqual(idleResources)
      }
    }
    const current = { ...idleResources, games: 1, active: 1, updating: true }
    expect(planOperation('install', current)).toEqual({ kind: 'wait', until: 'games' })
    expect(planOperation('move', current)).toEqual({ kind: 'deny', reason: 'gameBusy' })
    expect(planOperation('download', current)).toEqual({ kind: 'skip' })
    expect(planOperation('import', idleResources)).toHaveProperty('recheck', 'commitImport')
    expect(planOperation('move', idleResources)).toHaveProperty('recheck', 'commitMove')
    expect(planOperation('snapshot', idleResources)).not.toHaveProperty('recheck')
  })

  it('publishes claims before effects and releases all of them on a nested failure', async () => {
    const e = new OperationExecutor()
    const initial = e.current
    const failure = new Error('checkpoint')
    await expect(e.execute({ kind: 'host', run: async () => {
      expect(e.current).toMatchObject({ updating: true, installing: false })
      await e.execute({ kind: 'install', onWaiting: vi.fn(), run: async () => {
        expect(e.current.installing).toBe(true)
        await e.execute({ kind: 'snapshot', run: () => {
          expect(e.current).toMatchObject({ updating: true, installing: true, exclusive: true })
          throw failure
        } })
      } })
    } })).rejects.toBe(failure)
    expect(e.current).toEqual(initial)
    expect(initial).toEqual(idleResources)
  })

  it('does not release an earlier game when another job fails synchronously', async () => {
    const e = new OperationExecutor()
    const hold = Promise.withResolvers<void>()
    const game = e.execute({ kind: 'game', run: () => hold.promise })
    const failed = e.execute({ kind: 'game', run: () => { throw new Error('invalid job') } })
    expect(e.current).toMatchObject({ active: 2, games: 2 })
    await expect(failed).rejects.toThrow('invalid job')
    expect(e.current).toMatchObject({ active: 1, games: 1 })
    hold.resolve()
    await game
    expect(e.current).toEqual(idleResources)
  })

  it('keeps a recovery event even if shutdown rolls back', async () => {
    const e = new OperationExecutor()
    const error = new DataError('RECOVERY_REQUIRED', 'recover')
    await expect(e.shutdown(async () => {
      e.notify({ type: 'recoveryRequired', error })
      throw new Error('cancel failed')
    }, vi.fn())).rejects.toThrow('cancel failed')
    expect(e.current).toMatchObject({ closing: false, recovery: error })
    await expect(e.execute({ kind: 'game', run: vi.fn() })).rejects.toBe(error)
    await expect(e.execute({ kind: 'bypass', run: () => 'ok' })).resolves.toBe('ok')
  })
})

describe('settlement ordering', () => {
  it('admits an immediate follow-up from the first caller before rechecking installation', async () => {
    const c = new OperationCoordinator()
    const trace: string[] = []
    const first = c.run('game', () => trace.push('first'))
    const install = c.launcher.installWhenIdle(vi.fn(), async () => { trace.push('install') })
    await first
    await c.run('game', () => trace.push('next'))
    await install
    expect(trace).toEqual(['first', 'next', 'install'])
  })

  it('checks recovery when the original cohort finishes even while a later job is active', async () => {
    const c = new OperationCoordinator()
    const end = Promise.withResolvers<void>()
    const first = c.run('game', () => {})
    const install = vi.fn()
    const result = vi.fn()
    const pending = c.launcher.installWhenIdle(vi.fn(), install).catch(result)
    const later = c.run('game', () => end.promise)
    c.requireDataRecovery()
    try {
      await first
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(result).toHaveBeenCalledWith(expect.objectContaining({ code: 'RECOVERY_REQUIRED' }))
      expect(install).not.toHaveBeenCalled()
    } finally {
      end.resolve()
      await Promise.all([later, pending])
    }
  })

  it('invalidates every queued request from an old generation and releases the next wait group separately', async () => {
    const c = new OperationCoordinator()
    const first = c.withExclusiveDataAccess('import', async () => c.advanceDataGeneration())
    const writer = vi.fn()
    const blocked = Promise.allSettled([c.run('game', writer), c.run('normal', writer)])
    await first
    for (const r of await blocked) expect(r).toMatchObject({ status: 'rejected', reason: { code: 'DATA_MOVED' } })
    expect(writer).not.toHaveBeenCalled()
    const hold = Promise.withResolvers<void>()
    const second = c.withExclusiveDataAccess('snapshot', () => hold.promise)
    const next = c.run('game', writer)
    await Promise.resolve()
    expect(writer).not.toHaveBeenCalled()
    hold.resolve()
    await Promise.all([second, next])
    expect(writer).toHaveBeenCalledOnce()
  })
})
