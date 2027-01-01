/**
 * Publishes only the newest completed read of mutable main-process state.
 *
 * The renderer re-reads the runtime after every change event. Two reads can be
 * in flight at once (for example "launch started" followed immediately by
 * "game closed"); an older answer must never overwrite the newer state, or the
 * launch button can stay on "starting" until the next unrelated event.
 */
export class LatestRead<T> {
  private issued = 0

  constructor(private readonly publish: (value: T) => void) {}

  /** Read `source` and publish it unless a newer read was issued meanwhile. */
  async run(source: () => Promise<T>): Promise<void> {
    const ticket = ++this.issued
    const value = await source()
    if (ticket === this.issued) this.publish(value)
  }
}
