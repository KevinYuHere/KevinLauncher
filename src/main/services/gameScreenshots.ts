import { app } from 'electron'
import type { AddonId, AppEntry } from '@shared/types'
import { resolveGameScreenshotSuggestion } from './gameDiscovery'

/**
 * Only the three newly added games have a verified official screenshot folder.
 * Other games and Identity V keep their existing gallery entry unchanged.
 */
const SCREENSHOT_SUGGESTION_GAMES: ReadonlySet<AddonId> = new Set([
  'petitplanet',
  'endfield',
  'nte'
])

type ScreenshotEntry = Pick<AppEntry, 'addonId' | 'gameDirectory' | 'screenshotDirectory'>

export function isScreenshotSuggestionGame(addonId: AddonId | null | undefined): boolean {
  return addonId != null && SCREENSHOT_SUGGESTION_GAMES.has(addonId)
}

/**
 * Windows' known Pictures folder. Electron reports the shell-known folder, so
 * a redirected Pictures location is preferred over the literal profile path.
 * A caller-side failure is harmless: discovery still tries the literal
 * `%USERPROFILE%\Pictures` fallback.
 */
export function knownPicturesDirectories(): string[] {
  try {
    const value = app.getPath('pictures')
    return typeof value === 'string' && value.trim() ? [value] : []
  } catch {
    return []
  }
}

export async function suggestScreenshotDirectoryForGame(
  game: AddonId | null | undefined,
  gameDirectory: string | null | undefined
): Promise<string | null> {
  if (!game || !gameDirectory || !isScreenshotSuggestionGame(game)) return null
  return resolveGameScreenshotSuggestion(game, gameDirectory, {
    picturesDirectories: knownPicturesDirectories()
  })
}

/**
 * A stored custom directory is never replaced by a suggestion. A missing
 * directory remains missing until the player explicitly confirms the one-click
 * action in the gallery empty state.
 */
export async function suggestScreenshotDirectoryForApp(
  entry: ScreenshotEntry
): Promise<string | null> {
  if (entry.screenshotDirectory) return null
  return suggestScreenshotDirectoryForGame(entry.addonId, entry.gameDirectory)
}

/**
 * Apply the freshly re-checked suggestion to an entry that still has no
 * directory. Kept separate from IPC so the confirmation rules are unit-tested.
 */
export async function applySuggestedScreenshotDirectory(entry: ScreenshotEntry): Promise<string> {
  if (entry.screenshotDirectory) throw new Error('已设置截图目录，不会自动替换')
  const directory = await suggestScreenshotDirectoryForApp(entry)
  if (!directory) throw new Error('没有找到可用的游戏截图目录，请手动选择')
  entry.screenshotDirectory = directory
  return directory
}
