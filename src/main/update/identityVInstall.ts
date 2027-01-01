import { promises as fs } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { defaultLaunchMethod } from '@shared/appEntry'
import type { AppEntry } from '@shared/types'
import { parseInstalledIdentityVVersion } from './identityVRelease'

/**
 * Locate the installed `idv-login` program rather than trusting a launch
 * target or a download marker.
 *
 * Upstream installs are deliberately not registered as Inno uninstall entries
 * (`CreateUninstallRegKey=no`, `Uninstallable=no` in inno/idv-login.iss). The
 * installer writes the chosen root to
 * `%ProgramData%\idv-login\install_root.flag` for later updates, so that flag
 * is used as one hint. The real version is read from the staged program files
 * (`src/buildinfo.pyc`; the build workflow writes `VERSION="<tag>"` there).
 */

export interface IdentityVInstallHint {
  gameDirectory?: string | null
  launchMethods?: ReadonlyArray<{ targetPath?: string | null; workingDirectory?: string | null }> | null
  /**
   * The selected default launch target when it is the installed
   * `点我启动工具.bat`. A concrete binding is authoritative: it must be checked
   * before every other hint, and an invalid binding is reported instead of
   * falling through to a different installation.
   */
  boundLaunchTarget?: string | null
}

export type IdentityVInstallSource = 'entry' | 'launch' | 'inno' | 'default'

export interface IdentityVInstallation {
  directory: string
  /** `null` when the install dir is recognizable but its version is unreadable. */
  version: string | null
  source: IdentityVInstallSource
}

export interface IdentityVInstallOptions {
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  includeDefaultDirectories?: boolean
}

const MAX_BUILDINFO_BYTES = 1024 * 1024
const IDENTITY_V_LAUNCH_FILE = '点我启动工具.bat'

async function isFile(path: string): Promise<boolean> {
  try {
    return (await fs.lstat(path)).isFile()
  } catch {
    return false
  }
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await fs.lstat(path)).isDirectory()
  } catch {
    return false
  }
}

function absolute(value: string | null | undefined): string | null {
  const text = value?.trim()
  if (!text || !isAbsolute(text)) return null
  return resolve(text)
}

/**
 * The exact installed default entry. A differently named `.bat` or a previous
 * `idv-login.exe` shortcut is not a concrete tool binding.
 */
function identityVLaunchBat(value: string | null | undefined): string | null {
  const target = absolute(value)
  if (!target || basename(target).toLowerCase() !== IDENTITY_V_LAUNCH_FILE) return null
  return target
}

/**
 * A real install has the staged source tree plus at least two of the three
 * upstream deployment markers. Requiring several markers keeps an arbitrary
 * game folder or another tool with a `src` directory from being mistaken for
 * this installation.
 */
export async function looksLikeIdentityVInstallation(directory: string): Promise<boolean> {
  const root = absolute(directory)
  if (!root || dirname(root) === root) return false
  if (!await isDirectory(root) || !await isDirectory(join(root, 'src'))) return false
  const markers = await Promise.all([
    isFile(join(root, '点我启动工具.bat')),
    isFile(join(root, 'python-embed', 'python.exe')),
    isFile(join(root, 'assets', 'mpay.dll'))
  ])
  return markers.filter(Boolean).length >= 2
}

async function readVersionFile(path: string): Promise<string | null> {
  try {
    const stat = await fs.stat(path)
    if (!stat.isFile() || stat.size > MAX_BUILDINFO_BYTES) return null
    // buildinfo contains ASCII only. latin1 preserves every byte if the pyc
    // contains non-UTF-8 marshalled strings before the version constant.
    return parseInstalledIdentityVVersion((await fs.readFile(path)).toString('latin1'))
  } catch {
    return null
  }
}

/** Read the actual installed version from the program files. */
export async function readIdentityVInstalledVersion(directory: string): Promise<string | null> {
  const root = absolute(directory)
  if (!root) return null
  // The shipped install has the compiled module; a development/source install
  // may have the generated .py only. Prefer the compiled file, then fall back.
  return (await readVersionFile(join(root, 'src', 'buildinfo.pyc'))) ??
    (await readVersionFile(join(root, 'src', 'buildinfo.py')))
}

/** Read the installer's saved install root, if present and well formed. */
export async function readIdentityVSavedInstallRoot(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const programData = env.ProgramData?.trim() || 'C:\\ProgramData'
  const flag = join(programData, 'idv-login', 'install_root.flag')
  try {
    const stat = await fs.stat(flag)
    if (!stat.isFile() || stat.size > 16 * 1024) return null
    const text = (await fs.readFile(flag)).toString('utf8')
      .replace(/^\uFEFF/, '')
      .replace(/\u0000/g, '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean)
    if (!text) return null
    const unquoted = text.replace(/^"(.*)"$/, '$1').trim()
    return absolute(unquoted)
  } catch {
    return null
  }
}

function candidateKey(path: string, platform: NodeJS.Platform): string {
  const resolved = resolve(path)
  return platform === 'win32' ? resolved.toLowerCase() : resolved
}

async function installCandidates(
  hint: IdentityVInstallHint | null | undefined,
  options: IdentityVInstallOptions
): Promise<Array<{ directory: string; source: IdentityVInstallSource }>> {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const candidates: Array<{ directory: string; source: IdentityVInstallSource }> = []
  const add = (value: string | null | undefined, source: IdentityVInstallSource): void => {
    const path = absolute(value)
    if (path) candidates.push({ directory: path, source })
  }

  // The configured entry has the strongest identity: if it points at a real
  // install we must not fall through to an unrelated copy elsewhere.
  add(hint?.gameDirectory, 'entry')
  for (const method of hint?.launchMethods ?? []) {
    add(method.workingDirectory, 'launch')
    const target = absolute(method.targetPath)
    if (target) {
      add(target, 'launch')
      add(dirname(target), 'launch')
    }
  }
  add(await readIdentityVSavedInstallRoot(env), 'inno')

  if (options.includeDefaultDirectories !== false) {
    const programData = env.ProgramData?.trim()
    if (programData) add(join(programData, 'IDV-Login'), 'default')
    if (platform === 'win32') {
      // The upstream installer prefers this literal path when it is writable.
      add('D:\\ProgramData\\IDV-Login', 'default')
      add('C:\\ProgramData\\IDV-Login', 'default')
    }
    const publicRoot = env.PUBLIC?.trim()
    if (publicRoot) add(join(publicRoot, 'Documents', 'IDV-Login'), 'default')
    const localAppData = env.LOCALAPPDATA?.trim()
    if (localAppData) add(join(localAppData, 'Programs', 'IDV-Login'), 'default')
  }

  const seen = new Set<string>()
  return candidates.filter(({ directory }) => {
    const key = candidateKey(directory, platform)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/**
 * Find the first candidate (in priority order) that matches the install
 * layout, then read its version. If a matched install cannot report a version
 * we return it with `version: null`; we never continue searching and risk
 * mixing files from two different installations. A bound default
 * `点我启动工具.bat` is authoritative: only its parent is checked, and a bad
 * binding returns `null` instead of another copy's version.
 */
export async function findIdentityVInstallation(
  hint?: IdentityVInstallHint | null,
  options: IdentityVInstallOptions = {}
): Promise<IdentityVInstallation | null> {
  // A bound default `点我启动工具.bat` names one concrete tool copy. Its parent
  // is authoritative even when the game directory, another launch method or
  // the installer flag point at a different copy. Never fall through on a
  // broken/stale binding: that would report a version from the wrong tool.
  const bound = identityVLaunchBat(hint?.boundLaunchTarget)
  if (bound) {
    const directory = dirname(bound)
    if (!await isFile(bound) || !await looksLikeIdentityVInstallation(directory)) return null
    return {
      directory,
      version: await readIdentityVInstalledVersion(directory),
      source: 'launch'
    }
  }

  for (const candidate of await installCandidates(hint, options)) {
    if (!await looksLikeIdentityVInstallation(candidate.directory)) continue
    return {
      directory: candidate.directory,
      version: await readIdentityVInstalledVersion(candidate.directory),
      source: candidate.source
    }
  }
  return null
}

/**
 * Build hints from both the configured game directory and the selected launch
 * target. The updater may pass either one; both are useful and must not hide
 * the other when they differ. A default `点我启动工具.bat` is passed as the
 * authoritative binding so its own parent wins over every other guess.
 */
export function identityVInstallHint(entry: AppEntry | undefined, directory?: string): IdentityVInstallHint {
  const primary = directory?.trim() || entry?.gameDirectory?.trim() || null
  const methods: Array<{ targetPath?: string | null; workingDirectory?: string | null }> =
    [...(entry?.launchMethods ?? [])]
  const configured = entry?.gameDirectory?.trim()
  if (configured && configured !== primary) methods.unshift({ workingDirectory: configured })
  const launchMethods = entry?.launchMethods ?? []
  const defaultMethod = entry && launchMethods.length > 0 ? defaultLaunchMethod(entry) : null
  const boundLaunchTarget = identityVLaunchBat(defaultMethod?.targetPath)
  return {
    gameDirectory: primary,
    launchMethods: methods,
    ...(boundLaunchTarget ? { boundLaunchTarget } : {})
  }
}
