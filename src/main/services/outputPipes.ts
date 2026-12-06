import type { Writable } from 'node:stream'

const guarded = new WeakSet<Writable>()
const brokenPipe = (error: unknown) =>
  !!error && typeof error === 'object' && 'code' in error && error.code === 'EPIPE'

/** The parent of a GUI process may close either inherited pipe while the app stays open. */
export function guardOutputPipe(stream: Writable): void {
  if (guarded.has(stream)) return
  guarded.add(stream)
  const write = stream.write
  let closed = false
  stream.on('error', (error) => {
    if (brokenPipe(error)) {
      closed = true
      return
    }
    // Retain the standard unhandled-error behavior when nobody else handles it.
    if (stream.listenerCount('error') === 1) throw error
  })
  stream.write = function (this: Writable, ...args: Parameters<Writable['write']>) {
    if (!closed) {
      try {
        return Reflect.apply(write, this, args) as boolean
      } catch (error) {
        if (!brokenPipe(error)) throw error
        closed = true
      }
    }
    const callback = args.at(-1)
    if (typeof callback === 'function') process.nextTick(callback)
    return true
  } as Writable['write']
}

export function guardProcessOutput(): void {
  if (process.stdout) guardOutputPipe(process.stdout)
  if (process.stderr) guardOutputPipe(process.stderr)
}
