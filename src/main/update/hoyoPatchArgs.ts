import { isAbsolute, toNamespacedPath } from 'node:path'

/** Maximum length accepted by the ANSI CRT file APIs used by the bundled hpatchz. */
const MAX_PATH = 260

/**
 * hpatchz opens command-line files through the ANSI CRT, so a long Windows
 * path needs the extended-length namespace. Keep empty arguments (a patch with
 * no base file), short paths and other platforms unchanged.
 */
export function hpatchzArgs(source: string, diff: string, target: string): string[] {
  const file = (path: string): string =>
    process.platform === 'win32' && isAbsolute(path) && path.length >= MAX_PATH
      ? toNamespacedPath(path)
      : path
  return ['-f', file(source), file(diff), file(target)]
}
