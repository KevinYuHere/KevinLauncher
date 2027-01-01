import type { AppEntry } from '@shared/types'
import { AppStore } from '../services/appStore'
import { notifyAppsChanged } from './context'

/** Publish a change only after the app transaction commits. */
export async function changeApp(appId: string, change: (entry: AppEntry) => void | Promise<void>): Promise<AppEntry> {
  const entry = await AppStore.mutateApp(appId, change)
  notifyAppsChanged()
  return entry
}
