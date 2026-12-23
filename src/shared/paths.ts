/**
 * Path helpers shared by the main and renderer processes.
 */

export const GAME_FILE_CATALOG_NAME = 'hoyo-file-index.sqlite'

/** Normalises a directory for comparison (separators + trailing slash + case). */
function normalize(dir: string): string {
  return dir.trim().replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
}

/**
 * True when two directories are equal or one contains the other. Used to keep
 * the user data directory and the program directory strictly apart — having one
 * inside the other would make upgrades/uninstalls destroy the user's data.
 */
export function directoriesOverlap(a: string, b: string): boolean {
  const left = normalize(a)
  const right = normalize(b)
  if (!left || !right) return false
  if (left === right) return true
  return left.startsWith(`${right}\\`) || right.startsWith(`${left}\\`)
}

/** The program must be disjoint from BOTH sides of an optional data move.
 * UI previews have only the selection. Main-process callers pass real paths. */
export function programDataOverlap(program: string, data: string, current?: string): boolean {
  return directoriesOverlap(program, data) ||
    (current !== undefined && current !== data && directoriesOverlap(program, current))
}
