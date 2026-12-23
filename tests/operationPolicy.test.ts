import { describe, expect, it, vi } from 'vitest'
import { admission } from '../src/main/services/operationPolicy'
import { idleResources } from '../src/main/services/operationState'
import { DataError } from '../src/shared/dataErrors'
import { OperationCoordinator } from '../src/main/services/operationCoordinator'

const idle = { ...idleResources, generation: 1 }

describe('operation admission', () => {
  it('keeps cancellation available and applies shutdown, recovery and generation checks in order', () => {
    const locked = { ...idle, installing: true, recovery: new DataError('RECOVERY_REQUIRED', '恢复'), exclusive: true }
    const stopped = { ...locked, closing: true }
    expect(admission('bypass', stopped, 0)).toBe('allow')
    expect(admission('game', stopped, 0)).toBe('closed')
    expect(admission('transaction', stopped)).toBe('closed')
    expect(admission('install', stopped)).toBe('skip')
    expect(admission('normal', locked, 0)).toBe('waitData')
    expect(admission('game', { ...locked, exclusive: false }, 0)).toBe('recovery')
    expect(admission('game', { ...idle, installing: true }, 0)).toBe('stale')
    expect(admission('game', { ...idle, installing: true })).toBe('installBusy')
  })

  it('distinguishes admission from the post-drain checks for replacement', () => {
    const busy = { ...idle, updating: true }
    expect(admission('import', busy)).toBe('allow')
    expect(admission('move', busy)).toBe('allow')
    expect(admission('snapshot', busy)).toBe('allow')
    expect(admission('commitImport', { ...busy, exclusive: true })).toBe('importBlocked')
    expect(admission('commitMove', { ...busy, exclusive: true })).toBe('moveBlocked')
    expect(admission('commitMove', { ...idle, exclusive: true, closing: true })).toBe('allow')
    expect(admission('snapshot', { ...busy, games: 1 })).toBe('gameBusy')
  })

  it('defers the download offer but rejects a host repair during a data move', async () => {
    const c = new OperationCoordinator()
    const move = Promise.withResolvers<void>()
    const moving = c.withExclusiveDataAccess('move', () => move.promise)
    const retry = vi.fn()
    const execute = vi.fn(async () => {})
    const update = c.launcher.run({ kind: 'download', retry }, execute)
    await expect(c.launcher.run({ kind: 'host' }, execute)).rejects.toThrow('数据正在迁移')
    expect(c.launcher.isActive()).toBe(false)
    expect(retry).not.toHaveBeenCalled()
    move.resolve()
    await Promise.all([moving, update])
    expect(retry).toHaveBeenCalledOnce()
    expect(execute).not.toHaveBeenCalled()
  })

  it('reserves synchronously, suppresses reentrant updates and releases on failure', async () => {
    const { launcher } = new OperationCoordinator()
    const nested = vi.fn(async () => {})
    const host = launcher.run({ kind: 'host' }, async () => {
      expect(launcher.isActive()).toBe(true)
      await launcher.run({ kind: 'download', retry: vi.fn() }, nested)
      throw new Error('host unavailable')
    })
    await expect(host).rejects.toThrow('host unavailable')
    expect(nested).not.toHaveBeenCalled()
    expect(launcher.isActive()).toBe(false)
    await launcher.run({ kind: 'host' }, nested)
    expect(nested).toHaveBeenCalledOnce()
  })

  it('drains a finite stream of overlapping games before installing once', async () => {
    const c = new OperationCoordinator()
    const start = () => {
      const stop = Promise.withResolvers<void>()
      return { stop: stop.resolve, done: c.run('game', () => stop.promise) }
    }
    let game = start()
    const waiting = vi.fn()
    const install = vi.fn(async () => {
      await expect(c.run('game', vi.fn())).rejects.toThrow('正在安装更新')
    })
    const update = c.launcher.run({ kind: 'download', retry: vi.fn() },
      () => c.launcher.installWhenIdle(waiting, install))
    for (let i = 0; i < 32; i++) {
      const next = start()
      await c.run('bypass', game.stop)
      await game.done
      expect(install).not.toHaveBeenCalled()
      game = next
    }
    game.stop()
    await Promise.all([game.done, update])
    expect(waiting).toHaveBeenCalledOnce()
    expect(install).toHaveBeenCalledOnce()
    expect(install).toHaveBeenCalledWith(true)
    expect(c.launcher.isActive()).toBe(false)
  })

  it('rechecks recovery after the last game and allows cancellation after recovery is required', async () => {
    const c = new OperationCoordinator()
    const end = Promise.withResolvers<void>()
    const game = c.run('game', () => end.promise)
    const install = vi.fn()
    const update = c.launcher.installWhenIdle(vi.fn(), install)
    c.requireDataRecovery()
    await c.run('bypass', end.resolve)
    await game
    await expect(update).rejects.toMatchObject({ code: 'RECOVERY_REQUIRED' })
    expect(install).not.toHaveBeenCalled()
  })
})
