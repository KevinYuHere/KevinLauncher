// Independently implemented resource scheduler and resumable job sequence.
import { availableParallelism } from 'os'
import { retryHoYo } from './hoyoFiles'

export function storageConcurrency(seekPenalty: boolean | null) {
  const cores = availableParallelism()
  return seekPenalty ? { download: 2, patch: 1 } : { download: cores, patch: cores }
}

export async function forEachResource<T>(
  items: readonly T[], signal: AbortSignal, action: (item: T, signal: AbortSignal) => Promise<void>,
  retry = true, concurrency = availableParallelism()
): Promise<void> {
  signal.throwIfAborted()
  if (!items.length) return
  const stop = new AbortController()
  const token = AbortSignal.any([signal, stop.signal])
  let index = 0
  let failure: { reason: unknown } | undefined
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    try {
      while (!token.aborted && index < items.length) {
        const item = items[index++]
        if (retry) await retryHoYo(() => action(item, token), token)
        else await action(item, token)
      }
    } catch (reason) {
      failure ??= { reason }
      stop.abort()
    }
  })
  await Promise.all(workers)
  if (failure) throw failure.reason
  signal.throwIfAborted()
}

/** Resource names key the counters only. The activity's third argument is a numeric fraction. */
export function resourceProgress(total: number, report: (done: number, total: number) => void) {
  let done = 0
  const counts = new Map<string, number>()
  return (name: string, bytes: number): void => {
    done += bytes - (counts.get(name) ?? 0)
    counts.set(name, bytes)
    // A temporary patch slice can exceed its output size. Do not inflate the final total.
    report(done, Math.max(total, done))
  }
}

export type HoYoPhase = 'checking' | 'downloading' | 'extracting'
export interface HoYoActivity {
  progress(done: number, total: number, fraction?: number, received?: number): void
  phase(message: string, phase: HoYoPhase, mainProgress?: 0 | 1): void
}
export interface HoYoStepContext extends HoYoActivity {
  signal: AbortSignal
}

/** Weight completed work by file size, independently of bytes transferred. */
export function localWork(activity: HoYoActivity | undefined, message: string, total: number,
  mainProgress: 0 | 1
): (size: number) => void {
  let done = 0
  activity?.phase(message, 'checking', mainProgress)
  return size => {
    done += size
    activity?.progress(done, total)
  }
}
export type HoYoStep = (context: HoYoStepContext) => Promise<void>

/** Retain completed steps throughout pause/retry; only the active step is re-entered. */
export class HoYoSteps {
  private next = 0
  constructor(private readonly steps: HoYoStep[], private readonly dispose: () => Promise<void>,
    private readonly suspend?: () => Promise<void>
  ) {}
  async run(context: HoYoStepContext): Promise<void> {
    while (this.next < this.steps.length) {
      context.signal.throwIfAborted()
      await this.steps[this.next](context)
      this.next++
    }
  }
  close(): Promise<void> { return this.dispose() }
  park(): Promise<void> { return this.suspend?.() ?? Promise.resolve() }
}
