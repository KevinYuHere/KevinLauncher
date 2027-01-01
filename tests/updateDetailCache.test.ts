import { afterEach, expect, it, vi } from 'vitest'
import { UpdateDetailCache } from '../src/main/update/updateDetailCache'
import { invalidateNativeUpdateDetails, scanNativeUpdateDetail } from '../src/main/update/nativeUpdateCheck'

afterEach(() => {
  invalidateNativeUpdateDetails()
  vi.restoreAllMocks()
})

it('joins a manual refresh even with a recent result and retires a failed refresh', async () => {
  const cache = new UpdateDetailCache<number>()
  const scan = vi.fn(async () => 1)
  const check = () => cache.run('a', 'dir', false, undefined, scan)
  expect(await check()).toBe(1)
  const refresh = cache.run('a', 'dir', true, undefined, async () => 2)
  expect(await Promise.all([refresh, check()])).toEqual([2, 2])
  await expect(cache.run('a', 'dir', true, undefined, () => { throw new Error('sync') })).rejects.toThrow('sync')
  expect(await check()).toBe(1)
  expect(scan).toHaveBeenCalledTimes(2)
})

it('an invalidated scan ignoring abort cannot overwrite its replacement', async () => {
  const cache = new UpdateDetailCache<number>()
  const old = Promise.withResolvers<number>()
  const started = Promise.withResolvers<void>()
  const pending = cache.run('a', 'dir', false, undefined, () => {
    started.resolve()
    return old.promise
  })
  await started.promise
  cache.invalidate(dir => dir === 'dir')
  expect(await cache.run('a', 'dir', false, undefined, async () => 2)).toBe(2)
  old.resolve(1)
  expect(await pending).toBeUndefined()
  expect(await cache.run('a', 'dir', false, undefined, async () => 3)).toBe(2)
})

it('only reuses successful estimates for 15 seconds', async () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
  const scan = vi.fn(async () => ({ localReuseChecked: true, mainRemainingBytes: 45 }))
  const check = () => scanNativeUpdateDetail('key', 'd', false, undefined, scan)
  scan.mockResolvedValueOnce({ localReuseChecked: false, mainRemainingBytes: 0 })
  await check()
  await check()
  clock.mockReturnValue(14999)
  await check()
  expect(scan).toHaveBeenCalledTimes(2)
  clock.mockReturnValue(15000)
  await check()
  expect(scan).toHaveBeenCalledTimes(3)
})

it('distinguishes cancellation by the caller from task invalidation', async () => {
  const ctrl = new AbortController()
  const pending = scanNativeUpdateDetail('key', 'd', false, ctrl.signal, async () => ({}))
  ctrl.abort(new Error('stop'))
  await expect(pending).rejects.toThrow('stop')
  const task = scanNativeUpdateDetail('key', 'd', false, undefined, async () => ({}))
  invalidateNativeUpdateDetails('d')
  expect(await task).toBeUndefined()
})
