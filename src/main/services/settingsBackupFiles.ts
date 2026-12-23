import { join } from 'path'
import { isMediaFilename, MEDIA_DIRECTORIES } from '@shared/mediaReferences'
import { ENDFIELD_SYNC_DIRECTORY, isEndfieldSyncAppId } from '../gacha/endfieldSyncState'

export const ROOT_FILES: ReadonlySet<string> = new Set<string>(['config.json', 'playtime.json', 'auth.json', 'theme-choice.json', 'theme-modules.json'])
export const MEDIA_DIRS: ReadonlySet<string> = new Set<string>(MEDIA_DIRECTORIES)
export const ENDFIELD_SYNC_PATH = join('gacha', ENDFIELD_SYNC_DIRECTORY)

/** File names this importer owns. Accepts native and archive (`/`) separators. */
export function isImportFile(name: string): boolean {
  const [directory, file, ...children] = name.split(/[\\/]/)
  if (!file) return ROOT_FILES.has(name.toLowerCase())
  if (directory.toLowerCase() === 'gacha' && file.toLowerCase() === ENDFIELD_SYNC_DIRECTORY) {
    const [leaf] = children
    return children.length === 1 && isMediaFilename(leaf) && /\.json$/i.test(leaf) &&
      isEndfieldSyncAppId(leaf.slice(0, -5))
  }
  if (children.length || !isMediaFilename(file)) return false
  if (directory.toLowerCase()==='theme-packs') return /^[a-z][a-z0-9.-]+\.kltheme$/.test(file) && !file.startsWith('official.')
  if (MEDIA_DIRS.has(directory.toLowerCase())) return true
  return directory.toLowerCase() === 'gacha' && /^[a-z0-9_-]+\.json$/i.test(file)
}
