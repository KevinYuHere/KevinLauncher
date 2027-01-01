import { isMediaFilename } from './mediaReferences'
import type { ThemeRegistrySnapshot } from './themePack'

export const hasGameProfiles = (library: ThemeRegistrySnapshot | null) => !!library && !library.safe &&
  library.packs.some(pack => !library.choice.disabled.includes(pack.manifest.id) && !!Object.keys(pack.gameProfiles ?? {}).length)

export interface ExtensionGameProfile {
  name: string
  uninstallNames?: string[]
  markers: string[]
  launchExecutable: string
  monitorExecutable: string
  screenshotDirectory?: string
}

/** A copy of the user's confirmed paths, independent of future package revisions. */
export interface ExtensionGameBinding {
  installDirectory: string
  pack: string
  profile: string
  launchExecutable: string
  monitorExecutable: string
}

export function isProfilePath(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > 180) return false
  const segments = value.split('/')
  return segments.length <= 8 && segments.every(segment => isMediaFilename(segment) &&
    !/^[ .]/.test(segment) && /^[\p{L}\p{N} ()._-]+$/u.test(segment))
}

export const isProfileExecutable = (value: unknown): value is string =>
  isProfilePath(value) && /\.exe$/i.test(value)

const displayName = (value: unknown): value is string => typeof value === 'string' &&
  !!value && value.length <= 64 && value === value.trim() && !/[\p{C}\p{Zl}\p{Zp}]/u.test(value)

function distinctList(value: unknown, valid: (item: unknown) => item is string): value is string[] {
  return Array.isArray(value) && value.length >= 1 && value.length <= 8 && value.every(valid) &&
    new Set(value.map(item => item.toLowerCase())).size === value.length
}

export function compileGameProfile(value: Record<string, unknown>): ExtensionGameProfile {
  const {name, uninstallNames, markers, launchExecutable, monitorExecutable, screenshotDirectory} = value
  if (Object.keys(value).some(key => !['name','uninstallNames','markers','launchExecutable','monitorExecutable','screenshotDirectory'].includes(key)) ||
      !displayName(name) || (uninstallNames !== undefined && !distinctList(uninstallNames, displayName)) ||
      !distinctList(markers, isProfilePath) || !isProfileExecutable(launchExecutable) || !isProfileExecutable(monitorExecutable) ||
      (screenshotDirectory !== undefined && !isProfilePath(screenshotDirectory))) throw Error('游戏适配声明无效')
  return {name, uninstallNames, markers, launchExecutable, monitorExecutable, screenshotDirectory}
}
