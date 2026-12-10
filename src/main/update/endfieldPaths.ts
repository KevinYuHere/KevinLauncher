import { promises as fs } from 'node:fs'
import { decryptHypergryphConfig } from './hypergryphConfig'
import { isAbsolute, join, resolve } from 'node:path'
import { isFileSystemRoot, realDirectoryPath } from '../services/directoryPath'

const MAX_CONFIG_BYTES = 1024 * 1024
/**
 * Both the official and the Bilibili CDN packages put the authoritative
 * `config.ini` at the installation root (verified against the central
 * directory of the 1.7.2 full package and the 1.6.4 incremental package).
 * `Endfield_Data/config.ini` only appears in older/stale local layouts and is
 * never allowed to override the root file.
 */
const CONFIG_RELATIVE = 'config.ini'
const LEGACY_CONFIG_RELATIVE = 'Endfield_Data/config.ini'

const reserved = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i
const privateRoots = new Set(['_kl_endfield', '_kl_pre', '_kl_delta', '_kl_stage', '_kl_packages', 'diffs'])
const versionPattern = /^\d+(?:\.\d+){1,3}(?:[-+][0-9A-Za-z][0-9A-Za-z.-]*)?$/

export type EndfieldChannel = 'official' | 'bilibili'

export interface EndfieldInstallation {
  /** Canonical, non-reparse install directory. */
  directory: string
  /** Authoritative config path relative to the install directory (`config.ini`). */
  configRelative: string
  configPath: string
  channel: EndfieldChannel
  localVersion: string
}

export function endfieldVersion(value: unknown): string {
  if (typeof value !== 'string') throw new Error('终末地版本号无效')
  const version = value.trim()
  if (version.length > 48 || !versionPattern.test(version)) throw new Error('终末地版本号无效：' + version)
  return version
}

/** Validate a relative path from a remote manifest or archive. */
export function endfieldRelativePath(value: unknown, label = '补丁路径'): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label}无效`)
  if (value.length > 3072 || /[\u0000-\u001f]/.test(value)) throw new Error(`${label}无效：${value}`)
  const normalized = value.replace(/\\/g, '/')
  if (isAbsolute(normalized) || /^[A-Za-z]:/.test(normalized) || normalized.startsWith('/')) {
    throw new Error(`${label}无效：${value}`)
  }
  const parts = normalized.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..' || part.length > 240 ||
    /[<>:"|?*]/.test(part) || /[. ]$/.test(part) || reserved.test(part))) {
    throw new Error(`${label}无效：${value}`)
  }
  return normalized
}

/** A path that may be written under the game installation root. */
export function endfieldInstallPath(value: unknown, label = '补丁路径'): string {
  const relative = endfieldRelativePath(value, label)
  const root = relative.split('/')[0].toLowerCase()
  if (privateRoots.has(root) || root === '_kl_endfield') {
    throw new Error(`${label}指向启动器工作目录：${relative}`)
  }
  return relative
}

export function endfieldFileName(value: unknown): string {
  const name = endfieldRelativePath(value, '下载包文件名')
  if (name.includes('/')) throw new Error('下载包文件名无效：' + value)
  return name
}

export function endfieldMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/**
 * Resolve a relative path under `root` while checking every existing component
 * for a reparse point. Anything that does not exist yet is returned as a path
 * for the caller to create; the caller must check again immediately before a
 * write because a junction can be planted between checks.
 */
export async function endfieldPath(root: string, relative: unknown): Promise<string> {
  const parts = endfieldRelativePath(relative).split('/')
  let path = resolve(root)
  const rootStat = await fs.lstat(path)
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error('终末地更新目录不是实体目录：' + path)
  }
  for (const [index, part] of parts.entries()) {
    path = join(path, part)
    try {
      const found = await fs.lstat(path)
      if (found.isSymbolicLink()) throw new Error('终末地更新目录包含重解析点：' + path)
      if (index < parts.length - 1 && !found.isDirectory()) {
        throw new Error('终末地更新目录被文件占用：' + path)
      }
    } catch (error) {
      if (!endfieldMissing(error)) throw error
      return join(path, ...parts.slice(index + 1))
    }
  }
  return path
}

export async function requireEndfieldDirectory(directory: string): Promise<string> {
  if (typeof directory !== 'string' || !directory.trim() || !isAbsolute(directory)) {
    throw new Error('请先设置游戏安装目录')
  }
  const canonical = await realDirectoryPath(directory.trim())
  if (isFileSystemRoot(canonical)) throw new Error('不能更新磁盘根目录')
  const stat = await fs.lstat(canonical)
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('游戏安装目录不是实体目录')
  return canonical
}

function parseVersionText(text: string): string {
  const match = /^\s*version\s*=\s*([^\r\n#;]+)/im.exec(text)
  if (!match) return ''
  const value = match[1].trim().replace(/^["']|["']$/g, '')
  return versionPattern.test(value) && value.length <= 48 ? value : ''
}


/** Read and decrypt a Hypergryph config file, returning an empty string on failure. */
export async function readEndfieldConfigText(path: string): Promise<string> {
  const stat = await fs.lstat(path).catch((error) => {
    if (endfieldMissing(error)) return null
    throw error
  })
  if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_CONFIG_BYTES) return ''
  const raw = await fs.readFile(path)
  if (raw.length > 0 && raw.length % 16 === 0) {
    const decrypted = decryptHypergryphConfig(raw)
    if (decrypted && parseVersionText(decrypted)) return decrypted
  }
  const plain = raw.toString('utf8')
  if (!plain.includes('\u0000') && parseVersionText(plain)) return plain
  return ''
}

export async function readEndfieldVersionFile(path: string): Promise<string> {
  return parseVersionText(await readEndfieldConfigText(path))
}

export async function readEndfieldVersionAt(directory: string, relative: string): Promise<string> {
  try {
    return await readEndfieldVersionFile(await endfieldPath(directory, relative))
  } catch {
    return ''
  }
}

/**
 * Return an existing regular config file without following reparse points.
 * A present but non-regular path is an error, not an invitation to fall back to
 * another candidate: the caller must be able to trust which file it read.
 */
async function existingConfigFile(directory: string, relative: string): Promise<string | null> {
  let path: string
  try {
    path = await endfieldPath(directory, relative)
  } catch (error) {
    if (endfieldMissing(error)) return null
    throw error
  }
  const stat = await fs.lstat(path).catch((error) => {
    if (endfieldMissing(error)) return null
    throw error
  })
  if (!stat) return null
  if (stat.isSymbolicLink()) throw new Error('游戏配置文件不能是重解析点：' + relative)
  if (!stat.isFile()) throw new Error('游戏配置路径不是普通文件：' + relative)
  return path
}

async function regularFileExists(directory: string, relative: string): Promise<boolean> {
  let path: string
  try {
    path = await endfieldPath(directory, relative)
  } catch (error) {
    if (endfieldMissing(error)) return false
    throw error
  }
  const stat = await fs.lstat(path).catch((error) => {
    if (endfieldMissing(error)) return null
    throw error
  })
  if (!stat) return false
  if (stat.isSymbolicLink()) throw new Error('终末地渠道标识不是普通文件：' + path)
  return stat.isFile()
}

function configChannel(text: string): EndfieldChannel | null {
  const match = /^\s*channel\s*=\s*(\d+)\s*$/im.exec(text)
  if (!match) return null
  if (match[1] === '1') return 'official'
  if (match[1] === '2') return 'bilibili'
  return null
}

/**
 * Verify that `directory` is an Endfield installation and distinguish the
 * domestic official client from the Bilibili client using channel-specific
 * launcher files. Guessing would risk replacing files with a package from the
 * wrong channel, so an ambiguous client is rejected.
 */
export async function inspectEndfieldInstallation(directory: string): Promise<EndfieldInstallation> {
  const canonical = await requireEndfieldDirectory(directory)
  const exe = await endfieldPath(canonical, 'Endfield.exe')
  const exeStat = await fs.lstat(exe).catch((error) => {
    if (endfieldMissing(error)) return null
    throw error
  })
  if (!exeStat || !exeStat.isFile() || exeStat.isSymbolicLink()) {
    throw new Error('未找到 Endfield.exe，请选择已安装的终末地目录')
  }

  // The root config is authoritative. A stale `Endfield_Data/config.ini` may
  // coexist with it after an upgrade; letting the legacy file win would select
  // the wrong release and freeze the commit marker at the wrong path.
  const configRelative = CONFIG_RELATIVE
  const configPath = await existingConfigFile(canonical, CONFIG_RELATIVE)
  if (!configPath) {
    const legacyConfig = await existingConfigFile(canonical, LEGACY_CONFIG_RELATIVE)
    if (legacyConfig) {
      throw new Error(
        '检测到旧版 Endfield_Data/config.ini，但缺少根目录 config.ini；' +
        '为避免读取错误版本，已停止更新。请先通过官方启动器修复游戏安装'
      )
    }
    throw new Error('未找到终末地版本配置（config.ini）')
  }
  const configText = await readEndfieldConfigText(configPath)
  const localVersion = parseVersionText(configText)
  if (!localVersion) {
    throw new Error('无法读取终末地根目录 config.ini 中的客户端版本，请通过官方启动器修复游戏安装')
  }

  // Channel identity comes only from the installed launcher files. Bilibili
  // increments may omit these markers, and package contents must never migrate
  // an existing installation to another channel.
  const biliMarker = (await regularFileExists(canonical, 'PCGameSDK.dll')) ||
    (await regularFileExists(canonical, 'BLPlatform64/PCGamePlatform.exe'))
  const officialMarker = await regularFileExists(canonical, 'hgsdk.dll')
  if (biliMarker === officialMarker) {
    throw new Error(biliMarker
      ? '无法区分终末地官服与 B 服客户端，已停止更新'
      : '无法识别终末地客户端渠道（官服或 B 服），已停止更新')
  }
  const markerChannel: EndfieldChannel = biliMarker ? 'bilibili' : 'official'
  const declared = configChannel(configText)
  if (declared && declared !== markerChannel) {
    throw new Error('终末地配置中的渠道与客户端文件不一致，已停止更新')
  }

  return { directory: canonical, configRelative, configPath, channel: markerChannel, localVersion }
}

/** Version-named state file must never escape its directory. */
export function endfieldStateName(version: string): string {
  return endfieldVersion(version).replace(/[^0-9A-Za-z._-]/g, '_')
}
