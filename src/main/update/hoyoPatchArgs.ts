import { isAbsolute, toNamespacedPath } from 'node:path'

/** Use the extended-length namespace for long Win32 paths in native patch tools. */
const MAX_PATH = 260

export function patchFilePath(path: string): string {
  return process.platform === 'win32' && isAbsolute(path) && path.length >= MAX_PATH
    ? toNamespacedPath(path)
    : path
}

export function hpatchzArgs(source: string, diff: string, target: string): string[] {
  return ['-f', patchFilePath(source), patchFilePath(diff), patchFilePath(target)]
}
