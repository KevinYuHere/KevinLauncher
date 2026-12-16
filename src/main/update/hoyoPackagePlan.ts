import { promises as fs } from 'node:fs'
import { relative } from 'node:path'
import { md5File, sha256Bytes } from '../services/hash'
import { gamePath, requirePlainGamePath } from './hoyoFiles'
import { temporaryGameFile, validateGameWork } from './hoyoTemp'
import type { PackageFile } from './hoyoplay'

export async function matchesPackageFile(file: string, size: number, md5: string, signal?: AbortSignal): Promise<boolean> {
  if (!md5 || !Number.isSafeInteger(size) || size < 0) return false
  try {
    const entry = await fs.lstat(file)
    if (!entry.isFile() || entry.isSymbolicLink() || entry.size !== size) return false
    return (await md5File(file, signal, size)) === md5.toLowerCase()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

interface ArchiveSource {
  path: string
  size: number
  complete: boolean
  shared: boolean
}

export interface TransferPlan {
  file: PackageFile
  destination: string
  temporary: string
  action: 'skip' | 'transfer'
  size: number
  md5: string
  remaining: number
  start: number
  reported: number
  shared: boolean
}

function packageIdentity(file: PackageFile): { size: number; md5: string } {
  if (!file.md5 || !Number.isSafeInteger(file.size) || file.size < 0) throw new Error('资源缺少大小或 MD5')
  return { size: file.size, md5: file.md5.toLowerCase() }
}

/**
 * The public package archives are addressed by the official name, size and
 * MD5. This private staging path is therefore already a content identity and
 * needs no sidecar. Different archives with the same name never collide.
 */
function sharedTemporary(dir: string, file: PackageFile, destination: string): string {
  const { size, md5 } = packageIdentity(file)
  const key = sha256Bytes(Buffer.from(JSON.stringify(['file-archive-v1', relative(dir, destination), size, md5])))
  return temporaryGameFile(dir, key, 'downloads', destination)
}

/** Only a regular file at a validated path may contribute a prefix. */
async function inspectSource(dir: string, path: string, size: number, md5: string, shared: boolean,
  signal?: AbortSignal
): Promise<ArchiveSource | null> {
  await requirePlainGamePath(dir, path)
  const entry = await fs.lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!entry?.isFile() || entry.isSymbolicLink() || entry.size > size) return null
  if (entry.size === size) {
    return (await md5File(path, signal)) === md5 ? { path, size, complete: true, shared } : null
  }
  return entry.size > 0 ? { path, size: entry.size, complete: false, shared } : null
}

/**
 * Look only at this job's own work directory plus the content-addressed
 * staging path shared by public package archives. Enumerating unrelated work
 * directories would let one task rename or delete another task's breakpoint.
 */
async function findSource(dir: string, file: PackageFile, work: string, shared: boolean,
  signal?: AbortSignal
): Promise<ArchiveSource | undefined> {
  const { size, md5 } = packageIdentity(file)
  const destination = gamePath(dir, file.name)
  const candidates: { path: string; shared: boolean }[] = [
    { path: temporaryGameFile(dir, work, 'downloads', destination), shared: false }
  ]
  if (shared) {
    const path = sharedTemporary(dir, file, destination)
    if (path.toLowerCase() !== candidates[0].path.toLowerCase()) candidates.push({ path, shared: true })
  }
  let partial: ArchiveSource | undefined
  for (const candidate of candidates) {
    signal?.throwIfAborted()
    const found = await inspectSource(dir, candidate.path, size, md5, candidate.shared, signal)
    if (!found) continue
    // A complete, verified archive wins even when another breakpoint is longer.
    if (found.complete) return found
    if (!partial || found.size > partial.size) partial = found
  }
  return partial
}

export async function planTransfers(dir: string, files: PackageFile[], work: string, shared: boolean,
  signal?: AbortSignal
): Promise<TransferPlan[]> {
  if (!/^[a-f0-9]{64}$/.test(work)) throw new Error('游戏更新工作目录无效')
  signal?.throwIfAborted()
  await validateGameWork(dir, work)
  const plans: TransferPlan[] = []
  for (const file of files) {
    signal?.throwIfAborted()
    const { size, md5 } = packageIdentity(file)
    const destination = gamePath(dir, file.name)
    await requirePlainGamePath(dir, destination)
    if (await matchesPackageFile(destination, size, md5, signal)) {
      plans.push({ file, destination, temporary: '', action: 'skip', size, md5, remaining: 0, start: 0, reported: 0, shared })
      continue
    }
    const source = await findSource(dir, file, work, shared, signal)
    if (source?.complete) {
      plans.push({ file, destination, temporary: source.path, action: 'transfer', size, md5, remaining: 0, start: size, reported: 0, shared: source.shared })
      continue
    }
    if (source) {
      plans.push({ file, destination, temporary: source.path, action: 'transfer', size, md5,
        remaining: size - source.size, start: source.size, reported: 0, shared: source.shared })
      continue
    }
    const temporary = shared
      ? sharedTemporary(dir, file, destination)
      : temporaryGameFile(dir, work, 'downloads', destination)
    plans.push({ file, destination, temporary, action: 'transfer', size, md5, remaining: size, start: 0, reported: 0, shared })
  }
  return plans
}

/** Read-only network-byte estimate using the same archive/cache/breakpoint rules as downloadPackages. */
export async function estimatePackageTransfer(dir: string, files: PackageFile[], work: string,
  signal?: AbortSignal
): Promise<number> {
  const plans = await planTransfers(dir, files, work, true, signal)
  return plans.reduce((sum, plan) => sum + plan.remaining, 0)
}
