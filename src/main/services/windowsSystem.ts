import { win32 } from 'node:path'

/** Resolve Windows' own tools independently of the launcher's working directory and PATH. */
export function windowsSystemPath(...parts: string[]): string {
  const root = process.env.SystemRoot
  if (!root || !/^[a-z]:[\\/]/i.test(root)) throw new Error('无法定位 Windows 系统目录')
  return win32.join(root, 'System32', ...parts)
}
