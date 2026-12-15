import { describe, expect, it, vi } from 'vitest'
import {
  advanceDataGeneration, runWithDataAccess, withExclusiveDataAccess, withGameUpdatesIdle, withShutdownDataAccess
} from '../src/main/ipc/dataAccess'

function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void
  const wait = new Promise<void>((resolve) => { open = resolve })
  return { wait, open }
}

describe('data checkpoint coordination', () => {
  it('waits for overlapping games, including a later failed task, without locking normal operations', async () => {
    const first = gate()
    const second = gate()
    const waiting = vi.fn()
    const install = vi.fn(async () => {})
    const game = runWithDataAccess('update:start', () => first.wait)
    const update = withGameUpdatesIdle(waiting, install)
    const later = runWithDataAccess('update:start', async () => {
      await second.wait
      throw new Error('game failed')
    })
    const failure = expect(later).rejects.toThrow('game failed')
    first.open()
    await game
    await expect(runWithDataAccess('apps:list', () => 'available')).resolves.toBe('available')
    await expect(withExclusiveDataAccess(async () => {})).rejects.toThrow('游戏更新')
    expect(install).not.toHaveBeenCalled()
    second.open()
    await Promise.all([update, failure])
    expect(waiting).toHaveBeenCalledOnce()
    expect(install).toHaveBeenCalledOnce()
  })

  it('prevents a game from entering during installation and reopens admission on failure', async () => {
    const installing = gate()
    const waiting = vi.fn()
    const update = withGameUpdatesIdle(waiting, async () => {
      await installing.wait
      throw new Error('backup failed')
    })
    const start = vi.fn()
    await expect(runWithDataAccess('update:start', start)).rejects.toThrow('正在安装更新')
    expect(waiting).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
    installing.open()
    await expect(update).rejects.toThrow('backup failed')
    await runWithDataAccess('update:start', start)
    expect(start).toHaveBeenCalledOnce()
  })

  it('does not turn game cancellation on shutdown into a launcher restart', async () => {
    const ready = gate()
    const game = runWithDataAccess('update:start', () => ready.wait)
    const install = vi.fn(async () => {})
    const update = withGameUpdatesIdle(vi.fn(), install)
    const quit = withShutdownDataAccess(async () => ready.open(), async () => {
      throw new Error('save failed')
    })
    await Promise.all([game, update, expect(quit).rejects.toThrow('save failed')])
    expect(install).not.toHaveBeenCalled()
  })

  it('waits for old operations and closes admissions without waiting on the export itself', async () => {
    const prior = gate()
    const checkpoint = gate()
    const sequence: string[] = []
    const early = runWithDataAccess('apps:update', async () => {
      await prior.wait
      sequence.push('committed')
    })
    const snapshot = runWithDataAccess('data:export', () => withExclusiveDataAccess(async () => {
      sequence.push('snapshot')
      await checkpoint.wait
    }))
    const after = runWithDataAccess('wallpaper:remove', () => sequence.push('removed'))
    prior.open()
    await early
    await vi.waitFor(() => expect(sequence).toEqual(['committed', 'snapshot']))
    checkpoint.open()
    await Promise.all([snapshot, after])
    expect(sequence).toEqual(['committed', 'snapshot', 'removed'])
  })

  it('rejects waiting commands for the old data after replacement', async () => {
    const checkpoint = gate()
    const replaced = withExclusiveDataAccess(async () => {
      await checkpoint.wait
      advanceDataGeneration()
    })
    const write = vi.fn()
    const pending = runWithDataAccess('apps:update', write)
    const rejection = expect(pending).rejects.toMatchObject({ code: 'DATA_MOVED' })
    checkpoint.open()
    await Promise.all([replaced, rejection])
    expect(write).not.toHaveBeenCalled()
    await runWithDataAccess('apps:update', write)
    expect(write).toHaveBeenCalledOnce()
  })
})
