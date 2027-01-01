import { log } from './logger'

/** One outstanding check. Events arriving during I/O request a single fresh pass. */
export class ReminderClock {
  private timer?: NodeJS.Timeout
  private busy = false
  private again = false
  private enabled = false

  constructor(private readonly check: () => Promise<number>, private readonly name = 'dailyReminders') {}

  readonly wake = (): void => {
    if (this.enabled) this.schedule(50)
  }

  readonly reload = (): void => {
    this.enabled = true
    this.wake()
  }

  private schedule(delay: number): void {
    if (this.busy) {
      this.again = true
      return
    }
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.run(), delay)
    this.timer.unref()
  }

  private async run(): Promise<void> {
    this.busy = true
    let next: number
    try {
      next = await this.check()
    } catch (error) {
      log(this.name + ': check deferred ' + String(error))
      next = Date.now() + 60000
    } finally {
      this.busy = false
    }
    if (this.again) {
      this.again = false
      this.wake()
    } else if (next) this.schedule(Math.max(25, next - Date.now()))
    else this.enabled = false
  }
}
