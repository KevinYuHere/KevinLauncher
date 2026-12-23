/** A visual playback path is enough for a preview: it never owns the launch flow. */
export interface LaunchPreviewRun {
  readonly done: Promise<unknown>
  cancel?: () => void
}

export type LaunchPreviewOutcome = 'started' | 'failed' | 'stale'
export type LaunchPreviewPhase = 'idle' | 'playing'

export interface LaunchPreviewState {
  phase: LaunchPreviewPhase
  /** The effect id of the active/last preview request. */
  effect: string
}

export type LaunchPreviewPlay = (
  effect: string,
  origin: HTMLElement | null
) => LaunchPreviewRun | null | void | Promise<LaunchPreviewRun | null | void>

type Listener = (state: LaunchPreviewState) => void

const IDLE: LaunchPreviewState = { phase: 'idle', effect: '' }

/**
 * Owns exactly one in-place launch-effect preview.
 *
 * A preview deliberately has no launch-side contract: it only starts the same
 * visual playback the real launch uses and waits for its `done`. Calling
 * `start` again (or `cancel`) invalidates the previous request, so a slow
 * async request can never paint over a newer selection. Nothing here starts an
 * app, changes the launch button, prepares a HUD or absorbs the launcher.
 */
export class LaunchPreviewController {
  private generation = 0
  private active: LaunchPreviewRun | null = null
  private state: LaunchPreviewState = IDLE
  private readonly listeners = new Set<Listener>()

  get current(): LaunchPreviewState {
    return this.state
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    listener(this.state)
    return () => this.listeners.delete(listener)
  }

  /**
   * Start one preview. `failed` means the selected id has no real visual path
   * (for example a removed/disabled extension); `stale` means a newer request
   * or `cancel` won before an asynchronous play resolved.
   */
  async start(
    effect: string,
    origin: HTMLElement | null,
    play: LaunchPreviewPlay
  ): Promise<LaunchPreviewOutcome> {
    const generation = ++this.generation
    this.stopActive()
    if (!effect || effect === 'none') {
      this.publish(IDLE)
      return 'failed'
    }
    let run: LaunchPreviewRun | null
    try {
      run = (await play(effect, origin)) ?? null
    } catch {
      if (generation !== this.generation) return 'stale'
      this.publish(IDLE)
      return 'failed'
    }
    if (generation !== this.generation) {
      // A newer preview (or cancel) arrived while the path was loading.
      run?.cancel?.()
      return 'stale'
    }
    if (!run) {
      this.publish(IDLE)
      return 'failed'
    }
    this.active = run
    this.publish({ phase: 'playing', effect })
    // `done` can reject on a cancelled/failed effect. A preview must not leak
    // an unhandled rejection, and the button returns to idle in either case.
    void run.done.then(
      () => this.finish(run),
      () => this.finish(run)
    )
    return 'started'
  }

  cancel(): void {
    this.generation++
    this.stopActive()
    this.publish(IDLE)
  }

  private finish(run: LaunchPreviewRun): void {
    if (this.active !== run) return
    this.active = null
    this.publish(IDLE)
  }

  private stopActive(): void {
    const run = this.active
    this.active = null
    try {
      run?.cancel?.()
    } catch {
      // Cleanup must not make a newer preview fail.
    }
  }

  private publish(next: LaunchPreviewState): void {
    if (this.state.phase === next.phase && this.state.effect === next.effect) return
    this.state = next
    for (const listener of this.listeners) listener(next)
  }
}
