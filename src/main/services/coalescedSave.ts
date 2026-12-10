/** Send the first edit immediately. While it is writing, keep only the latest
 * full snapshot for each key. Every caller waits for its snapshot or its successor. */
export function coalescedSave<K, V, R>(write: (key: K, value: V) => Promise<R>) {
  type Batch = { value: V; done: Promise<R>; resolve: (value: R) => void; reject: (error: unknown) => void }
  const pending = new Map<K, Batch>()
  const active = new Set<K>()
  async function drain(key: K) {
    active.add(key)
    try {
      while (pending.has(key)) {
        const batch = pending.get(key)!
        pending.delete(key)
        try {
          batch.resolve(await write(key, batch.value))
        } catch (error) {
          batch.reject(error)
        }
      }
    } finally {
      active.delete(key)
    }
  }
  return (key: K, value: V): Promise<R> => {
    const waiting = pending.get(key)
    if (waiting) {
      waiting.value = value
      return waiting.done
    }
    let resolve!: Batch['resolve']
    let reject!: Batch['reject']
    const done = new Promise<R>((success, failure) => {
      resolve = success
      reject = failure
    })
    pending.set(key, { value, done, resolve, reject })
    if (!active.has(key)) void drain(key)
    return done
  }
}
