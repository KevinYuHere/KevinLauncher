import { promises as fs } from 'node:fs'
import { writeFileAtomic } from '../services/atomicFile'
import {
  endfieldMissing,
  endfieldPath,
  endfieldStateName,
  endfieldVersion
} from './endfieldPaths'
import type { EndfieldPackage } from './endfieldApi'

/**
 * A pre-download completion marker is an optimisation, not proof: the update
 * info only does a cheap size check, while the formal update re-verifies every
 * volume's size and MD5 before reuse.
 */
export interface EndfieldPreDownloadState {
  schema: 1
  version: string
  ready: true
  packageDir: string
  total: number
  parts: { name: string; size: number; md5: string }[]
}

const packageDirectoryPattern = /^_kl_endfield\/packages\/[a-f0-9]{64}$/
const md5Pattern = /^[a-f0-9]{32}$/i

export async function endfieldPreDownloadStatePath(gameDir: string, version: string): Promise<string> {
  return endfieldPath(gameDir, `_kl_endfield/pre/${endfieldStateName(version)}.json`)
}

function validateState(value: unknown): EndfieldPreDownloadState {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('终末地预下载记录无效')
  }
  const state = value as Partial<EndfieldPreDownloadState>
  if (state.schema !== 1 || typeof state.version !== 'string' ||
      typeof state.packageDir !== 'string' || !packageDirectoryPattern.test(state.packageDir) ||
      state.ready !== true || !Number.isSafeInteger(state.total) || (state.total ?? -1) < 0 ||
      !Array.isArray(state.parts) || state.parts.length === 0 || state.parts.length > 512) {
    throw new Error('终末地预下载记录无效')
  }
  const version = endfieldVersion(state.version)
  let total = 0
  const seen = new Set<string>()
  const parts: EndfieldPreDownloadState['parts'] = []
  for (const part of state.parts) {
    if (part === null || typeof part !== 'object' ||
        typeof part.name !== 'string' || !part.name ||
        !Number.isSafeInteger(part.size) || part.size <= 0 ||
        typeof part.md5 !== 'string' || !md5Pattern.test(part.md5)) {
      throw new Error('终末地预下载记录无效')
    }
    const key = part.name.toLowerCase()
    if (seen.has(key)) throw new Error('终末地预下载记录包含重复分卷')
    seen.add(key)
    total += part.size
    parts.push({ name: part.name, size: part.size, md5: part.md5.toLowerCase() })
  }
  if (!Number.isSafeInteger(total) || total !== state.total) throw new Error('终末地预下载记录大小不一致')
  return {
    schema: 1,
    version,
    ready: true,
    packageDir: state.packageDir,
    total,
    parts
  }
}

export async function readEndfieldPreDownloadState(
  gameDir: string,
  version?: string
): Promise<EndfieldPreDownloadState | null> {
  const path = version
    ? await endfieldPreDownloadStatePath(gameDir, version)
    : null
  if (!path) return null
  let raw: string
  try {
    const stat = await fs.lstat(path)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024) return null
    raw = await fs.readFile(path, 'utf8')
  } catch (error) {
    if (endfieldMissing(error)) return null
    throw error
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  try {
    return validateState(parsed)
  } catch {
    return null
  }
}

export async function writeEndfieldPreDownloadState(
  gameDir: string,
  version: string,
  packageDir: string,
  parts: readonly EndfieldPackage[]
): Promise<void> {
  const relativePackage = packageDir.replace(/\\/g, '/')
  if (!packageDirectoryPattern.test(relativePackage)) throw new Error('终末地预下载缓存目录无效')
  const state = validateState({
    schema: 1,
    version,
    ready: true,
    packageDir: relativePackage,
    total: parts.reduce((sum, part) => sum + part.size, 0),
    parts: parts.map(({ name, size, md5 }) => ({ name, size, md5 }))
  })
  await writeFileAtomic(await endfieldPreDownloadStatePath(gameDir, state.version), JSON.stringify(state))
}

/**
 * Cheap completion check for the update page: every file must exist at the
 * recorded size. Hashes are checked again by the formal update.
 */
export async function endfieldPreDownloadComplete(
  gameDir: string,
  version: string,
  expected: readonly EndfieldPackage[]
): Promise<boolean> {
  const state = await readEndfieldPreDownloadState(gameDir, version)
  if (!state || state.version !== version || state.parts.length !== expected.length) return false
  const expectedParts = new Map(expected.map((part) => [part.name.toLowerCase(), part]))
  for (const part of state.parts) {
    const match = expectedParts.get(part.name.toLowerCase())
    if (!match || match.size !== part.size || match.md5.toLowerCase() !== part.md5.toLowerCase()) return false
    let path: string
    try {
      path = await endfieldPath(gameDir, `${state.packageDir}/${part.name}`)
    } catch {
      return false
    }
    const stat = await fs.lstat(path).catch((error) => {
      if (endfieldMissing(error)) return null
      throw error
    })
    if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.size !== part.size) return false
  }
  return true
}

export async function clearEndfieldPreDownloadState(gameDir: string, version: string): Promise<void> {
  await fs.rm(await endfieldPreDownloadStatePath(gameDir, version), { force: true })
}
