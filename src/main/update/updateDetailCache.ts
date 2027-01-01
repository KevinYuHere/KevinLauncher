/** Short-lived, read-only estimates. Task invalidation must also fence off late completions. */
const DETAIL_TTL_MS = 15_000

type Scan<T> = {
  directory: string
  controller: AbortController
  promise: Promise<T | undefined>
}
type Result<T> = { directory: string; expires: number; value: T }

export class UpdateDetailCache<T> {
  private readonly entries = new Map<string, Scan<T> | Result<T>>()

  constructor(private readonly reusable: (value: T) => boolean = () => true) {}

  invalidate(matches: (directory: string, key: string) => boolean): void {
    for (const [key, entry] of this.entries) {
      if (!matches(entry.directory, key)) continue
      this.entries.delete(key)
      if ('controller' in entry) entry.controller.abort()
    }
  }

  run(
    key: string, directory: string, fresh: boolean, signal: AbortSignal | undefined,
    scan: (signal: AbortSignal) => Promise<T>
  ): Promise<T | undefined> {
    const current = this.entries.get(key)
    if (current && 'promise' in current) return current.promise
    const now = performance.now()
    if (!fresh && current && current.expires > now) return Promise.resolve(current.value)
    for (const [id, entry] of this.entries) {
      if ('expires' in entry && entry.expires <= now) this.entries.delete(id)
    }
    const controller = new AbortController()
    const token = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    // Publish the pending entry before calling scan, including for synchronous failures.
    const promise = Promise.resolve().then(async () => {
      try {
        token.throwIfAborted()
        const value = await scan(token)
        token.throwIfAborted()
        if (this.reusable(value)) {
          this.entries.set(key, { directory, expires: performance.now() + DETAIL_TTL_MS, value })
        }
        return value
      } catch (error) {
        if (token.aborted) return undefined
        throw error
      } finally {
        if (this.entries.get(key) === pending) this.entries.delete(key)
      }
    })
    const pending = { directory, controller, promise }
    this.entries.set(key, pending)
    return promise
  }
}
