import type { KevinHudConfig } from '@shared/kevinHud'

interface Snapshot {
  value: KevinHudConfig
  savedAt?: string
}

/** Outlives the editor. A remount can happen before the main process sends
 * back the app list that contains the most recent edit. */
export class HudEditSession {
  private edits = new Map<string, Snapshot>()

  current(id: string, persisted: KevinHudConfig, updatedAt?: string): KevinHudConfig {
    const edit = this.edits.get(id)
    if (!edit) return persisted
    if (
      edit.savedAt &&
      updatedAt &&
      (updatedAt > edit.savedAt ||
        (updatedAt === edit.savedAt && JSON.stringify(persisted) === JSON.stringify(edit.value)))
    ) {
      this.edits.delete(id)
      return persisted
    }
    return edit.value
  }

  async save(
    id: string,
    value: KevinHudConfig,
    persist: (id: string, value: KevinHudConfig) => Promise<unknown>
  ) {
    const edit: Snapshot = { value }
    this.edits.set(id, edit)
    let result: unknown
    try {
      result = await persist(id, value)
    } catch (error) {
      if (this.edits.get(id) === edit) this.edits.delete(id)
      throw error
    }
    if (
      this.edits.get(id) === edit &&
      result &&
      typeof result === 'object' &&
      'updatedAt' in result &&
      typeof result.updatedAt === 'string'
    )
      edit.savedAt = result.updatedAt
  }
}

export const hudEdits = new HudEditSession()

// Game HUD and preview share one native surface, even across editor remounts.
let surfaceQueue: Promise<unknown> = Promise.resolve()
export function enqueueHudSurfaceCall<T>(task: () => Promise<T>): Promise<T> {
  const next = surfaceQueue.then(task)
  surfaceQueue = next.catch(() => undefined)
  return next
}
