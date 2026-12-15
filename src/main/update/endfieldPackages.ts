import { promises as fs, createReadStream, createWriteStream } from 'node:fs'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { downloadFile, verifiedDownload } from '../services/downloader'
import { sha256Bytes } from '../services/hash'
import { endfieldFileName, endfieldMissing, endfieldPath, endfieldVersion } from './endfieldPaths'
import type { EndfieldPackage } from './endfieldApi'

export const ENDFIELD_ROOT = '_kl_endfield'
export const ENDFIELD_PACKAGES = ENDFIELD_ROOT + '/packages'

const splitName = /^(.*\.zip)\.(\d{3})$/i

export function validateEndfieldPackages(parts: readonly EndfieldPackage[]): void {
  if (!Array.isArray(parts) || parts.length === 0 || parts.length > 512) {
    throw new Error('终末地更新包分卷列表无效')
  }
  const names = new Set<string>()
  for (const part of parts) {
    const name = endfieldFileName(part?.name).toLowerCase()
    let url: URL
    try {
      url = new URL(part.url)
    } catch {
      throw new Error('终末地更新包地址无效')
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw new Error('终末地更新包地址无效')
    }
    if (names.has(name) || !Number.isSafeInteger(part.size) || part.size <= 0 ||
        typeof part.md5 !== 'string' || !/^[a-f0-9]{32}$/i.test(part.md5)) {
      throw new Error('终末地更新包清单无效')
    }
    names.add(name)
  }
}

export async function endfieldPackageDirectory(
  gameDir: string,
  version: string,
  kind: 'patch' | 'full',
  parts: readonly EndfieldPackage[]
): Promise<string> {
  validateEndfieldPackages(parts)
  const id = sha256Bytes(Buffer.from(JSON.stringify([
    endfieldVersion(version),
    kind,
    parts.map(({ name, size, md5 }) => [name, size, md5.toLowerCase()])
  ])))
  return endfieldPath(gameDir, `${ENDFIELD_PACKAGES}/${id}`)
}

export async function ensureEndfieldPackageDirectory(
  gameDir: string,
  version: string,
  kind: 'patch' | 'full',
  parts: readonly EndfieldPackage[]
): Promise<string> {
  const directory = await endfieldPackageDirectory(gameDir, version, kind, parts)
  await fs.mkdir(directory, { recursive: true })
  const stat = await fs.lstat(directory)
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('更新包缓存目录无效')
  return directory
}

async function packagePartPath(directory: string, name: string): Promise<string> {
  return endfieldPath(directory, endfieldFileName(name))
}

/** Bytes that must still be downloaded, including verified reusable volumes. */
export async function missingEndfieldPackageBytes(
  directory: string,
  parts: readonly EndfieldPackage[],
  signal?: AbortSignal
): Promise<number> {
  let missing = 0
  for (const part of parts) {
    signal?.throwIfAborted()
    const final = await packagePartPath(directory, part.name)
    if (await verifiedDownload(final, part.size, part.md5)) continue
    const pending = await packagePartPath(directory, part.name + '.part')
    const partial = await fs.stat(pending).then(
      (stat) => stat.isFile() && !stat.isSymbolicLink() ? stat.size : 0,
      (error) => {
        if (endfieldMissing(error)) return 0
        throw error
      }
    )
    missing += partial > 0 && partial < part.size ? part.size - partial : part.size
  }
  return missing
}

export async function verifyEndfieldPackages(
  directory: string,
  parts: readonly EndfieldPackage[],
  signal?: AbortSignal
): Promise<void> {
  for (const part of parts) {
    signal?.throwIfAborted()
    const path = await packagePartPath(directory, part.name)
    if (!await verifiedDownload(path, part.size, part.md5)) {
      throw new Error(`终末地更新包校验失败：${part.name}`)
    }
  }
}

export interface DownloadEndfieldPackagesOptions {
  directory: string
  parts: readonly EndfieldPackage[]
  signal: AbortSignal
  onProgress?: (downloaded: number, total: number) => void
}

/**
 * Download or reuse every volume. `downloadFile` resumes `.part` files and
 * checks MD5 before publishing; the explicit verification afterwards is the
 * independent size/MD5 check required before a package may be used.
 */
export async function downloadEndfieldPackages(options: DownloadEndfieldPackagesOptions): Promise<number> {
  const { directory, parts, signal, onProgress } = options
  const total = parts.reduce((sum, part) => sum + part.size, 0)
  let base = 0
  for (const part of parts) {
    signal.throwIfAborted()
    const destination = await packagePartPath(directory, part.name)
    await downloadFile({
      url: part.url,
      dest: destination,
      expectedSize: part.size,
      expectedMd5: part.md5,
      signal,
      onProgress: (downloaded) => onProgress?.(base + downloaded, total)
    })
    signal.throwIfAborted()
    if (!await verifiedDownload(destination, part.size, part.md5)) {
      throw new Error(`终末地更新包校验失败：${part.name}`)
    }
    base += part.size
    onProgress?.(base, total)
  }
  return total
}

export interface EndfieldPackageGroup {
  key: string
  parts: EndfieldPackage[]
}

/**
 * Group split ZIP volumes (`*.zip.001`…) and standalone ZIPs. Each group must
 * be contiguous from 001; a gap would silently extract a truncated archive.
 */
export function endfieldPackageGroups(parts: readonly EndfieldPackage[]): EndfieldPackageGroup[] {
  const groups = new Map<string, { parts: (EndfieldPackage | undefined)[]; expected: number }>()
  const result: EndfieldPackageGroup[] = []
  for (const part of parts) {
    const matched = splitName.exec(part.name)
    if (!matched) {
      result.push({ key: part.name.toLowerCase(), parts: [part] })
      continue
    }
    const key = matched[1].toLowerCase()
    const position = Number(matched[2]) - 1
    if (position < 0) throw new Error('终末地安装包分卷编号无效')
    let group = groups.get(key)
    if (!group) {
      group = { parts: [], expected: 0 }
      groups.set(key, group)
      result.push({ key, parts: group.parts as EndfieldPackage[] })
    }
    if (group.parts[position]) throw new Error('终末地安装包分卷编号重复')
    group.parts[position] = part
    group.expected++
  }
  for (const group of groups.values()) {
    if (group.parts.length !== group.expected || group.parts.some((part) => !part)) {
      throw new Error('终末地安装包分卷不连续')
    }
    // The array was populated sparsely above; compact the references in order.
    const compact = group.parts as EndfieldPackage[]
    for (let i = 0; i < compact.length; i++) {
      if (!compact[i]) throw new Error('终末地安装包分卷不连续')
    }
  }
  return result
}

/**
 * Materialise one split archive as a single readable ZIP. `zipAes` reads a
 * single path, so a split archive needs a joined copy; callers must include the
 * joined size in the free-space check and keep it inside the owned work area.
 */
export async function mergeEndfieldVolumes(
  group: EndfieldPackageGroup,
  packageDirectory: string,
  workDirectory: string,
  signal: AbortSignal
): Promise<string> {
  if (group.parts.length === 1) {
    return packagePartPath(packageDirectory, group.parts[0].name)
  }
  const id = sha256Bytes(Buffer.from(group.parts.map((part) => part.name).join('|')))
  const merged = join(workDirectory, `${id}.zip.joined`)
  await fs.rm(merged, { force: true })
  for (const [index, part] of group.parts.entries()) {
    signal.throwIfAborted()
    const source = await packagePartPath(packageDirectory, part.name)
    await pipeline(
      createReadStream(source),
      createWriteStream(merged, { flags: index === 0 ? 'wx' : 'a' }),
      { signal }
    )
  }
  const expected = group.parts.reduce((sum, part) => sum + part.size, 0)
  const actual = (await fs.stat(merged)).size
  if (actual !== expected) throw new Error('终末地安装包分卷合并后大小不符')
  return merged
}
