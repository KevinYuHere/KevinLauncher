import { describe, expect, it } from 'vitest'
import { LatestRead } from '../src/renderer/src/latestRead'

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

describe('LatestRead', () => {
  it('keeps the newest state when an older read resolves last', async () => {
    const published: string[][] = []
    const latest = new LatestRead<string[]>((value) => published.push(value))
    const starting = deferred<string[]>()
    const idle = deferred<string[]>()

    const first = latest.run(() => starting.promise)
    const second = latest.run(() => idle.promise)

    // The game closed before the "starting" read answered; the stale answer
    // must not bring the launch button back to "starting".
    idle.resolve([])
    await second
    starting.resolve(['game'])
    await first

    expect(published).toEqual([[]])
  })

  it('publishes sequential reads in issue order', async () => {
    const published: string[][] = []
    const latest = new LatestRead<string[]>((value) => published.push(value))

    await latest.run(async () => ['game'])
    await latest.run(async () => [])

    expect(published).toEqual([['game'], []])
  })

  it('a read issued after the newest one still publishes', async () => {
    const published: string[][] = []
    const latest = new LatestRead<string[]>((value) => published.push(value))
    const stale = deferred<string[]>()

    const old = latest.run(() => stale.promise)
    await latest.run(async () => ['running'])
    stale.resolve(['starting'])
    await old
    await latest.run(async () => ['running'])
    await latest.run(async () => [])

    expect(published).toEqual([['running'], ['running'], []])
  })

  it('does not publish a rejected read', async () => {
    const published: string[][] = []
    const latest = new LatestRead<string[]>((value) => published.push(value))

    await expect(latest.run(async () => {
      throw new Error('ipc failed')
    })).rejects.toThrow('ipc failed')

    expect(published).toEqual([])
  })
})
