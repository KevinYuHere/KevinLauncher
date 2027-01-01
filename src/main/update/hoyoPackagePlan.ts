import { promises as fs, type Stats } from 'node:fs'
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
  verified?: Stats
  shared: boolean
}

export type TransferKind = 'archive' | 'repair'
type PlanPurpose = TransferKind | 'estimate'

interface PlannedFile {
  file: PackageFile
  destination: string
  size: number
  remaining: number
}

export interface TransferPlan extends PlannedFile {
  action: 'transfer'
  kind: TransferKind
  temporary: string
  md5: string
  start: number
  verified?: Stats
  shared: boolean
}

/** Only temporary files can supply a resumable prefix. Older versions kept
 * private and content-addressed breakpoints in the game work directory. */
async function findSource(dir: string, destination: string, work: string, purpose: PlanPurpose,
  size: number, md5: string, signal?: AbortSignal
): Promise<ArchiveSource | undefined> {
  const adjacent = destination + '.tmp'
  const candidates = [
    { path: adjacent, shared: false },
    { path: temporaryGameFile(dir, work, 'downloads', destination), shared: false }
  ]
  if (purpose !== 'repair') {
    const key = sha256Bytes(Buffer.from(JSON.stringify(['file-archive-v1', relative(dir, destination), size, md5])))
    candidates.push({ path: temporaryGameFile(dir, key, 'downloads', destination), shared: true })
  }
  let partial: ArchiveSource | undefined
  for (const { path, shared } of candidates) {
    signal?.throwIfAborted()
    const entry = await requirePlainGamePath(dir, path)
    if (!entry?.isFile()) continue
    if (entry.size >= size) {
      // The active downloader bounds its .tmp before the single publishing check.
      if (purpose === 'archive' && path === adjacent) return { path, size, shared }
      if (entry.size === size && await md5File(path, signal, size) === md5) {
        return { path, size, shared, verified: entry }
      }
    }
    const prefix = entry.size < size ? entry.size : 0
    if (!partial || prefix > partial.size) partial = { path, size: prefix, shared }
  }
  return partial
}

type PackagePlan = TransferPlan | (PlannedFile & { action: 'skip' })

export async function planTransfers(dir: string, files: PackageFile[], work: string, purpose: PlanPurpose,
  signal?: AbortSignal
): Promise<PackagePlan[]> {
  if (!/^[a-f0-9]{64}$/.test(work)) throw new Error('游戏更新工作目录无效')
  signal?.throwIfAborted()
  await validateGameWork(dir, work)
  const plans: PackagePlan[] = []
  for (const file of files) {
    signal?.throwIfAborted()
    if (!Number.isSafeInteger(file.size) || file.size < 0) throw new Error('无效的游戏资源大小')
    const destination = gamePath(dir, file.name)
    const existing = await requirePlainGamePath(dir, destination)
    // FILE game and voice packages are complete by name. Loose game files
    // selected for repair must still match their manifest before reuse.
    if (existing?.isFile() && (purpose !== 'repair' ||
      await matchesPackageFile(destination, file.size, file.md5 ?? '', signal))) {
      plans.push({ file, destination, action: 'skip', size: file.size, remaining: 0 })
      continue
    }
    if (!file.md5) throw new Error('资源缺少大小或 MD5')
    const size = file.size, md5 = file.md5.toLowerCase()
    const source = await findSource(dir, destination, work, purpose, size, md5, signal)
    const start = source?.size ?? 0
    plans.push({ file, destination, temporary: source?.path ?? destination + '.tmp', action: 'transfer',
      kind: purpose === 'repair' ? 'repair' : 'archive', size, md5,
      remaining: size - start, start, verified: source?.verified, shared: source?.shared ?? false })
  }
  return plans
}

/** Read-only network-byte estimate using the same archive/cache/breakpoint rules as downloadPackages. */
export async function estimatePackageTransfer(dir: string, files: PackageFile[], work: string,
  signal?: AbortSignal
): Promise<number> {
  const plans = await planTransfers(dir, files, work, 'estimate', signal)
  return plans.reduce((sum, plan) => sum + plan.remaining, 0)
}
