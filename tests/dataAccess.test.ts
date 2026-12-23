import { describe, expect, it, vi } from 'vitest'
import {
  advanceDataGeneration, runWithDataAccess, withExclusiveDataAccess, launcherUpdateAccess, withShutdownDataAccess
} from '../src/main/ipc/dataAccess'
import { OperationCoordinator } from '../src/main/services/operationCoordinator'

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
    const update = launcherUpdateAccess.installWhenIdle(waiting, install)
    const later = runWithDataAccess('update:start', async () => {
      await second.wait
      throw new Error('game failed')
    })
    const failure = expect(later).rejects.toThrow('game failed')
    first.open()
    await game
    await expect(runWithDataAccess('apps:list', () => 'available')).resolves.toBe('available')
    await expect(withExclusiveDataAccess('snapshot', async () => {})).rejects.toThrow('游戏更新')
    expect(install).not.toHaveBeenCalled()
    second.open()
    await Promise.all([update, failure])
    expect(waiting).toHaveBeenCalledOnce()
    expect(install).toHaveBeenCalledOnce()
  })

  it('prevents a game from entering during installation and reopens admission on failure', async () => {
    const installing = gate()
    const waiting = vi.fn()
    const update = launcherUpdateAccess.installWhenIdle(waiting, async () => {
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
    const update = launcherUpdateAccess.installWhenIdle(vi.fn(), install)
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
    const snapshot = runWithDataAccess('data:export', () => withExclusiveDataAccess('snapshot', async () => {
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
    const replaced = withExclusiveDataAccess('import', async () => {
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

describe('launcher update and data replacement', () => {
  it('keeps backups available while disallowing import and migration during a download', async () => {
    const { launcher, withExclusiveDataAccess: exclusive } = new OperationCoordinator()
    const download = gate()
    const task = launcher.run({ kind: 'download', retry: vi.fn() }, () => download.wait)
    const replace = vi.fn(async () => 'ok')
    await expect(exclusive('import', replace)).rejects.toThrow('再导入数据')
    await expect(exclusive('move', replace)).rejects.toThrow('再迁移数据')
    expect(replace).not.toHaveBeenCalled()
    await expect(exclusive('snapshot', replace)).resolves.toBe('ok')
    download.open()
    await task
    await expect(exclusive('move', replace)).resolves.toBe('ok')
  })

  it('decides replacement after admitted readers drain and releases the gate on errors', async () => {
    const c = new OperationCoordinator()
    const reader = gate()
    const work = c.run('normal', () => reader.wait)
    const download = gate()
    const task = c.launcher.run({ kind: 'download', retry: vi.fn() }, () => download.wait)
    const replacing = c.withExclusiveDataAccess('import', async () => { throw new Error('invalid archive') })
    const queued = vi.fn()
    const pending = c.run('normal', queued)
    download.open()
    await task
    expect(queued).not.toHaveBeenCalled()
    reader.open()
    await expect(replacing).rejects.toThrow('invalid archive')
    await Promise.all([work, pending])
    expect(queued).toHaveBeenCalledOnce()
    await expect(c.run('game', () => true)).resolves.toBe(true)
  })

  it('does not admit a queued game for a replaced data generation, and leaves cancellation live', async () => {
    const c = new OperationCoordinator()
    const done = gate()
    const moving = c.withExclusiveDataAccess('move', async () => {
      await done.wait
      c.advanceDataGeneration()
    })
    const start = vi.fn()
    const blocked = expect(c.run('game', start)).rejects.toMatchObject({ code: 'DATA_MOVED' })
    await c.run('bypass', () => done.open())
    await Promise.all([moving, blocked])
    expect(start).not.toHaveBeenCalled()
  })
})
