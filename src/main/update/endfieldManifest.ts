import { promises as fs, realpath as realpathCallback, type Stats } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { md5Bytes, md5File } from '../services/hash'
import { readEndfieldLimitedResponse, type EndfieldPatch } from './endfieldApi'
import {
  endfieldInstallPath,
  endfieldMissing,
  endfieldPath,
  endfieldRelativePath,
  endfieldVersion
} from './endfieldPaths'

/**
 * VFS/diff manifest served through `v2_patch_info_url` (and normally also
 * inside the patch archive as `patch.json`).
 *
 * Behaviour reference (public, pinned):
 * - misaka10843/Hi3Helper.Plugin.Hypergryph @
 *   7ac7fdb52218a748628c17d986942f0ad09e57c1 (MIT): Hypergryph launcher
 *   protocol, VFS manifest field names and `diffType`/`base_size` semantics.
 * - lTinchl/Xel-Launcher @ b8c30e6004a7a2ba7534dba5a9fd0a77c78165c8:
 *   public Endfield payload field usage.
 *
 * The archive layout below was confirmed against the live CDN during the
 * 1.6.4 -> 1.7.2 update: differential payloads live at exactly
 * `vfs_files/vfs_patch/<patch.patch>`, while whole new files are extracted at
 * exactly their `local_path`. Root-level diffs remain accepted for the older
 * format. This is an independent implementation; no upstream code, assets or
 * test data is reused, and tests use synthetic fixtures only.
 */
export interface EndfieldPatchNode {
  name: string
  md5: string
  size: number
  diffType?: number
  local_path?: string
  patch?: {
    base_file: string
    base_md5: string
    base_size: number
    patch: string
    patch_size?: number
  }[]
  name_path?: string
  base_file_path?: string
  patch_path?: string
}

export interface EndfieldPatchManifest {
  version: string
  schema_version?: number
  vfs_base_path?: string
  files: EndfieldPatchNode[]
}

const md5Pattern = /^[a-f0-9]{32}$/i
const MAX_MANIFEST_BYTES = 16 * 1024 * 1024
const MAX_MANIFEST_FILES = 200_000
const DEFAULT_MD5_CONCURRENCY = 4
const MAX_MD5_CONCURRENCY = 8
const TEMP_SUFFIX = '.endfield-tmp'
const VFS_PATCH_PREFIX = 'vfs_files/vfs_patch/'

export type EndfieldManifestFailureReason =
  | 'missing'
  | 'not-file'
  | 'reparse-point'
  | 'size'
  | 'md5'
  | 'unreadable'

export interface EndfieldManifestFailure {
  node: string
  /** Install-relative target path the manifest describes. */
  target: string
  source: 'installed' | 'archive' | 'recovery'
  reason: EndfieldManifestFailureReason
  /** Chinese, user-facing explanation naming the unverifiable file. */
  detail: string
}

function verificationMessage(failures: readonly EndfieldManifestFailure[]): string {
  const shown = failures.slice(0, 20).map((failure) => failure.detail).join('；')
  const remaining = failures.length > 20 ? `；另有 ${failures.length - 20} 个文件` : ''
  return `终末地更新有 ${failures.length} 个文件无法验证，已停止且未修改游戏目录：${shown}${remaining}`
}

/** Thrown before a staged file is written when the update cannot be proven complete. */
export class EndfieldManifestVerificationError extends Error {
  readonly failures: readonly EndfieldManifestFailure[]

  constructor(failures: readonly EndfieldManifestFailure[], message?: string) {
    super(message ?? verificationMessage(failures))
    this.name = 'EndfieldManifestVerificationError'
    this.failures = [...failures]
  }
}

export type EndfieldManifestPlanKind = 'reuse' | 'local' | 'patch' | 'recover'

export interface EndfieldManifestPlanEntry {
  node: EndfieldPatchNode
  /** Fully resolved install-relative target (vfs_base_path already applied). */
  target: string
  kind: EndfieldManifestPlanKind
  /** Size/mtime observed for a reused installed file during preflight. */
  installedSize?: number
  installedMtimeMs?: number
  /** Exact archive path for a whole new file. */
  localSource?: string
  /** Exact archive path for a differential payload. */
  diffSource?: string
  /** Advertised differential payload size, when the manifest provides it. */
  diffSize?: number
  /** Install-relative base file for a differential payload. */
  baseFile?: string
  baseSize?: number
  baseMd5?: string
  /** mtime observed during preflight; a changed file is re-verified by aborting. */
  baseMtimeMs?: number
  /** Why the archive path could not be used and an official recovery is needed. */
  recoveryDetail?: string
}

export interface EndfieldManifestPlan {
  version: string
  vfsBasePath: string
  gameDir: string
  extractDir: string
  entries: EndfieldManifestPlanEntry[]
  reuseCount: number
  localCount: number
  patchCount: number
  recoveryCount: number
  applyBytes: number
}

export interface EndfieldManifestRecoveryRequest {
  entry: EndfieldManifestPlanEntry
  node: EndfieldPatchNode
  /** Install-relative target that must be produced. */
  target: string
  /** Temporary output file; it is verified against node.size/node.md5 afterwards. */
  output: string
  signal: AbortSignal
}

/**
 * Materialises one target from a formal, independently verified source (for
 * example a verified full-package extraction). The implementation must only
 * use official payloads; the caller re-verifies size and MD5 before committing.
 */
export type EndfieldManifestRecovery = (request: EndfieldManifestRecoveryRequest) => Promise<void>

function checkOptionalRelative(value: unknown, label: string): void {
  if (value === undefined || value === null || value === '') return
  endfieldRelativePath(value, label)
}

/**
 * Validate the manifest before any file is read, patched or staged. Every path
 * must stay inside its documented root and no two entries may write the same
 * target or make one target a parent of another.
 */
export function validateEndfieldPatchManifest(
  value: unknown,
  targetVersion: string
): EndfieldPatchManifest {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('终末地补丁清单格式无效')
  }
  const manifest = value as Partial<EndfieldPatchManifest>
  if (manifest.schema_version !== undefined &&
      (!Number.isSafeInteger(manifest.schema_version) || manifest.schema_version !== 1)) {
    throw new Error('不支持终末地补丁清单版本')
  }
  const expectedVersion = endfieldVersion(targetVersion)
  if (typeof manifest.version !== 'string' || endfieldVersion(manifest.version) !== expectedVersion) {
    throw new Error('补丁清单版本与目标版本不符')
  }
  const vfsBase = manifest.vfs_base_path === undefined || manifest.vfs_base_path === ''
    ? ''
    : endfieldInstallPath(manifest.vfs_base_path, '补丁 VFS 根目录')
  if (!Array.isArray(manifest.files) || manifest.files.length > MAX_MANIFEST_FILES) {
    throw new Error('补丁清单缺少文件列表')
  }

  const targets = new Set<string>()
  const files: EndfieldPatchNode[] = []
  let totalSize = 0
  for (const entry of manifest.files) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('补丁清单文件项无效')
    }
    const node = entry as EndfieldPatchNode
    const name = endfieldInstallPath(node.name, '补丁目标路径')
    const target = resolveManifestTarget(vfsBase, name)
    const key = target.toLowerCase()
    if (targets.has(key)) throw new Error('补丁清单中有重复文件：' + target)
    targets.add(key)
    if (typeof node.md5 !== 'string' || !md5Pattern.test(node.md5) ||
        !Number.isSafeInteger(node.size) || node.size < 0) {
      throw new Error('补丁文件校验信息无效：' + node.name)
    }
    if (!Number.isSafeInteger(totalSize + node.size)) {
      throw new Error('补丁清单文件总大小无效')
    }
    totalSize += node.size
    if (node.diffType !== undefined &&
        (!Number.isSafeInteger(node.diffType) || node.diffType < 0 || node.diffType > 99)) {
      throw new Error('补丁文件类型无效：' + node.name)
    }
    checkOptionalRelative(node.name_path, '补丁备用目标路径')
    checkOptionalRelative(node.base_file_path, '补丁备用基础路径')
    checkOptionalRelative(node.patch_path, '补丁备用差分路径')

    let localPath: string | undefined
    if (node.local_path !== undefined && node.local_path !== null && node.local_path !== '') {
      localPath = endfieldRelativePath(node.local_path, '补丁新文件路径')
    }
    let patchInfo: EndfieldPatchNode['patch']
    if (node.patch !== undefined) {
      if (!Array.isArray(node.patch) || node.patch.length > 1) {
        throw new Error('补丁差分列表无效：' + node.name)
      }
      if (node.patch.length === 1) {
        const patch = node.patch[0]
        if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
          throw new Error('补丁差分信息无效：' + node.name)
        }
        if (typeof patch.base_md5 !== 'string' || !md5Pattern.test(patch.base_md5) ||
            !Number.isSafeInteger(patch.base_size) || patch.base_size < 0) {
          throw new Error('补丁基础文件校验信息无效：' + node.name)
        }
        if (patch.patch_size !== undefined &&
            (!Number.isSafeInteger(patch.patch_size) || patch.patch_size < 0)) {
          throw new Error('补丁差分文件大小无效：' + node.name)
        }
        const baseFile = endfieldInstallPath(patch.base_file, '补丁基础文件路径')
        resolveManifestTarget(vfsBase, baseFile)
        const diff = endfieldRelativePath(patch.patch, '补丁差分文件路径')
        patchInfo = [{
          base_file: baseFile,
          base_md5: patch.base_md5.toLowerCase(),
          base_size: patch.base_size,
          patch: diff,
          patch_size: patch.patch_size
        }]
      }
    }
    if (localPath && patchInfo?.length) throw new Error('补丁文件同时声明了两种来源：' + node.name)
    if (node.diffType === 2 && !localPath) {
      throw new Error('整文件更新缺少新文件：' + node.name)
    }
    files.push({
      name,
      md5: node.md5.toLowerCase(),
      size: node.size,
      diffType: node.diffType,
      local_path: localPath,
      patch: patchInfo
    })
  }

  // A target that is also the parent directory of another target would make
  // extraction order decide the result; reject it up front.
  for (const target of targets) {
    let parent = dirname(target)
    while (parent && parent !== '.' && parent !== target) {
      if (targets.has(parent.toLowerCase())) {
        throw new Error('补丁目标同时被用作目录：' + parent)
      }
      const next = dirname(parent)
      if (next === parent) break
      parent = next
    }
  }

  return {
    version: expectedVersion,
    schema_version: manifest.schema_version,
    vfs_base_path: vfsBase,
    files
  }
}

function resolveManifestTarget(vfsBase: string, entry: string): string {
  if (!vfsBase) return entry
  const prefix = vfsBase.replace(/\/+$/, '')
  const lower = entry.toLowerCase()
  if (lower === prefix.toLowerCase() || lower.startsWith(prefix.toLowerCase() + '/')) return entry
  return prefix + '/' + entry
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function countMessage(error: unknown): string {
  return errorMessage(error)
}

interface PathGuard {
  /** Absolute directory exactly as supplied by the caller. */
  root: string
  /** Native canonical form, used as the expected prefix below the root. */
  canonical: string
  label: string
}

function realpathNative(path: string): Promise<string> {
  return new Promise((resolvePath, rejectPath) => {
    realpathCallback.native(path, (error, resolved) => {
      if (error) rejectPath(error)
      else resolvePath(resolved)
    })
  })
}

function comparisonPath(value: string): string {
  let normalized = resolve(value)
  if (process.platform === 'win32') {
    normalized = normalized
      .replace(/^\\\\\?\\UNC\\/i, '\\\\')
      .replace(/^\\\\\?\\/i, '')
    return normalized.toLowerCase()
  }
  return normalized
}

function samePath(left: string, right: string): boolean {
  return comparisonPath(left) === comparisonPath(right)
}

async function openPathGuard(root: string, label: string): Promise<PathGuard> {
  if (typeof root !== 'string' || !root.trim()) throw new Error(`${label}无效`)
  const absolute = resolve(root)
  const stat = await fs.lstat(absolute).catch((error) => {
    if (endfieldMissing(error)) throw new Error(`${label}不存在：${absolute}`)
    throw error
  })
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`${label}不是实体目录：${absolute}`)
  }
  const canonical = await realpathNative(absolute)
  // A Windows junction is reported by libuv as a directory, so lstat alone is
  // not enough. Reject a reparse-point root instead of updating through it.
  if (process.platform === 'win32' && !samePath(canonical, absolute)) {
    throw new Error(`${label}包含重解析点：${absolute}`)
  }
  return { root: absolute, canonical, label }
}

interface SafePath {
  path: string
  relative: string
}

/**
 * Resolve a validated path and verify that neither the final component nor an
 * existing ancestor below the guard root is a symlink or Windows junction.
 */
async function safePath(
  guard: PathGuard,
  entry: unknown,
  label: string,
  mode: 'relative' | 'install' = 'relative'
): Promise<SafePath> {
  const normalized = mode === 'install'
    ? endfieldInstallPath(entry, label)
    : endfieldRelativePath(entry, label)
  const path = await endfieldPath(guard.root, normalized)
  await assertNoReparse(guard, path, normalized, label)
  return { path, relative: normalized }
}

async function assertNoReparse(
  guard: PathGuard,
  path: string,
  entry: string,
  label: string
): Promise<void> {
  let candidate = path
  for (;;) {
    const stat = await fs.lstat(candidate).catch((error) => {
      if (endfieldMissing(error)) return null
      throw error
    })
    if (stat) {
      if (stat.isSymbolicLink()) throw new Error(`${label}包含重解析点：${candidate}`)
      const canonical = await realpathNative(candidate)
      const relativePath = relative(guard.root, candidate)
      if (relativePath === '..' || relativePath.startsWith('..' + sep) ||
          relativePath.includes('..' + sep)) {
        throw new Error(`${label}越出允许的目录：${entry}`)
      }
      const expected = join(
        guard.canonical,
        ...(relativePath ? relativePath.split(sep) : [])
      )
      if (!samePath(canonical, expected)) {
        throw new Error(`${label}包含重解析点：${candidate}`)
      }
      return
    }
    const parent = dirname(candidate)
    if (parent === candidate) throw new Error(`${label}路径无效：${entry}`)
    candidate = parent
  }
}

/** Create one directory level at a time, checking reparse points after mkdir. */
async function ensureDirectory(
  guard: PathGuard,
  relativeDirectory: string,
  signal: AbortSignal
): Promise<void> {
  if (!relativeDirectory) return
  const normalized = endfieldInstallPath(relativeDirectory, '更新暂存目录')
  let current = ''
  for (const part of normalized.split('/')) {
    current = current ? `${current}/${part}` : part
    signal.throwIfAborted()
    const safe = await safePath(guard, current, '更新暂存目录', 'install')
    let stat = await fs.lstat(safe.path).catch((error) => {
      if (endfieldMissing(error)) return null
      throw error
    })
    if (!stat) {
      try {
        await fs.mkdir(safe.path)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
      stat = await fs.lstat(safe.path)
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new Error('更新暂存目录被非目录占用：' + current)
      }
      await assertNoReparse(guard, safe.path, current, '更新暂存目录')
    } else if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error('更新暂存目录被非目录占用：' + current)
    }
  }
}

async function listFiles(guard: PathGuard, signal: AbortSignal): Promise<string[]> {
  const files: string[] = []
  const walk = async (directory: string): Promise<void> => {
    const safeDirectory = directory
      ? await safePath(guard, directory, '补丁目录')
      : { path: guard.root, relative: '' }
    for await (const entry of await fs.opendir(safeDirectory.path)) {
      signal.throwIfAborted()
      const item = safeDirectory.relative
        ? `${safeDirectory.relative}/${entry.name}`
        : entry.name
      const normalized = endfieldRelativePath(item, '补丁文件路径')
      if (entry.isSymbolicLink()) throw new Error('补丁包含重解析点：' + normalized)
      if (entry.isDirectory()) {
        // `Dirent.isSymbolicLink()` is false for a Windows junction, so the
        // native-path check in safePath is required here too.
        await safePath(guard, normalized, '补丁目录')
        await walk(normalized)
      } else if (entry.isFile()) {
        files.push(normalized)
      } else {
        throw new Error('补丁包含非普通文件：' + normalized)
      }
    }
  }
  await walk('')
  files.sort()
  return files
}

function patchSourceCandidates(diff: string): string[] {
  const lower = diff.toLowerCase()
  if (lower.startsWith('vfs_files/')) return [diff]
  if (lower.startsWith('vfs_patch/')) return ['vfs_files/' + diff]
  // The live 1.7.2 payload layout; the bare path keeps the older format.
  return [VFS_PATCH_PREFIX + diff, diff]
}

interface CachedHash {
  size: number
  mtimeMs: number
  md5: string
}

interface FileExpectation {
  size: number
  md5: string
}

interface FileInspection {
  ok: boolean
  reason?: EndfieldManifestFailureReason
  expectedSize: number
  expectedMd5: string
  actualSize?: number
  actualMd5?: string
  actualMtimeMs?: number
  detail?: string
}

function cacheKey(path: string): string {
  return process.platform === 'win32' ? path.toLowerCase() : path
}

async function inspectFile(
  guard: PathGuard,
  entry: string,
  expected: FileExpectation,
  mode: 'relative' | 'install',
  signal: AbortSignal,
  cache: Map<string, CachedHash>
): Promise<FileInspection> {
  const base = { expectedSize: expected.size, expectedMd5: expected.md5.toLowerCase() }
  signal.throwIfAborted()
  let safe: SafePath
  try {
    safe = await safePath(guard, entry, '更新文件', mode)
  } catch (error) {
    signal.throwIfAborted()
    if (endfieldMissing(error)) return { ...base, ok: false, reason: 'missing' }
    const message = countMessage(error)
    const reason: EndfieldManifestFailureReason = message.includes('重解析点') ||
      message.includes('不是实体目录')
      ? 'reparse-point'
      : message.includes('被文件占用')
        ? 'not-file'
        : 'unreadable'
    return { ...base, ok: false, reason, detail: message }
  }
  let stat: Stats
  try {
    stat = await fs.lstat(safe.path)
  } catch (error) {
    if (endfieldMissing(error)) return { ...base, ok: false, reason: 'missing' }
    return { ...base, ok: false, reason: 'unreadable', detail: countMessage(error) }
  }
  if (stat.isSymbolicLink()) return { ...base, ok: false, reason: 'reparse-point' }
  if (!stat.isFile()) {
    return { ...base, ok: false, reason: 'not-file', actualSize: stat.size, actualMtimeMs: stat.mtimeMs }
  }
  if (stat.size !== expected.size) {
    return { ...base, ok: false, reason: 'size', actualSize: stat.size, actualMtimeMs: stat.mtimeMs }
  }
  const cached = cache.get(cacheKey(safe.path))
  let actualMd5 = cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs
    ? cached.md5
    : undefined
  if (!actualMd5) {
    try {
      actualMd5 = (await md5File(safe.path, signal)).toLowerCase()
    } catch (error) {
      signal.throwIfAborted()
      if (endfieldMissing(error)) return { ...base, ok: false, reason: 'missing' }
      return { ...base, ok: false, reason: 'unreadable', detail: countMessage(error) }
    }
    cache.set(cacheKey(safe.path), { size: stat.size, mtimeMs: stat.mtimeMs, md5: actualMd5 })
  }
  if (actualMd5 !== base.expectedMd5) {
    return {
      ...base,
      ok: false,
      reason: 'md5',
      actualSize: stat.size,
      actualMd5,
      actualMtimeMs: stat.mtimeMs
    }
  }
  return {
    ...base,
    ok: true,
    actualSize: stat.size,
    actualMd5,
    actualMtimeMs: stat.mtimeMs
  }
}

function inspectionIssue(check: FileInspection): string {
  switch (check.reason) {
    case 'missing':
      return '文件缺失'
    case 'not-file':
      return '不是普通文件'
    case 'reparse-point':
      return check.detail ?? '包含重解析点'
    case 'size':
      return `大小不符（期望 ${check.expectedSize}，实际 ${check.actualSize ?? '未知'}）`
    case 'md5':
      return 'MD5 不符'
    case 'unreadable':
      return check.detail ? `无法读取：${check.detail}` : '无法读取'
    default:
      return check.detail ?? '校验失败'
  }
}

function fatalInspection(reason: EndfieldManifestFailureReason | undefined): boolean {
  return reason === 'reparse-point' || reason === 'not-file' || reason === 'unreadable'
}

function failure(
  node: EndfieldPatchNode,
  target: string,
  source: EndfieldManifestFailure['source'],
  reason: EndfieldManifestFailureReason,
  detail: string
): EndfieldManifestFailure {
  return { node: node.name, target, source, reason, detail }
}

function normaliseConcurrency(value: number | undefined): number {
  if (value === undefined) return DEFAULT_MD5_CONCURRENCY
  if (!Number.isSafeInteger(value)) return DEFAULT_MD5_CONCURRENCY
  return Math.max(1, Math.min(MAX_MD5_CONCURRENCY, value))
}

async function runBounded<T>(
  items: readonly T[],
  concurrency: number,
  signal: AbortSignal,
  worker: (item: T, index: number) => Promise<void>
): Promise<void> {
  let next = 0
  let firstError: unknown
  const workers = Array.from(
    { length: Math.min(concurrency, Math.max(1, items.length)) },
    async () => {
      for (;;) {
        if (firstError) return
        if (signal.aborted) {
          firstError = signal.reason ?? new Error('已取消')
          return
        }
        const index = next++
        if (index >= items.length) return
        try {
          await worker(items[index], index)
        } catch (error) {
          if (!firstError) firstError = error
          return
        }
      }
    }
  )
  await Promise.all(workers)
  if (firstError) throw firstError
}

interface DiffResolution {
  ok: boolean
  relative?: string
  detail?: string
  fatal?: boolean
  reason?: EndfieldManifestFailureReason
}

async function resolveDiffSource(
  guard: PathGuard,
  patchInfo: NonNullable<EndfieldPatchNode['patch']>[number],
  signal: AbortSignal
): Promise<DiffResolution> {
  for (const candidate of patchSourceCandidates(patchInfo.patch)) {
    signal.throwIfAborted()
    let safe: SafePath
    try {
      safe = await safePath(guard, candidate, '补丁差分文件')
    } catch (error) {
      signal.throwIfAborted()
      if (endfieldMissing(error)) continue
      return {
        ok: false,
        fatal: true,
        reason: 'reparse-point',
        detail: countMessage(error)
      }
    }
    let stat: Stats
    try {
      stat = await fs.lstat(safe.path)
    } catch (error) {
      if (endfieldMissing(error)) continue
      return {
        ok: false,
        fatal: true,
        reason: 'unreadable',
        detail: countMessage(error)
      }
    }
    if (stat.isSymbolicLink()) {
      return {
        ok: false,
        fatal: true,
        reason: 'reparse-point',
        detail: `补丁差分文件包含重解析点：${candidate}`
      }
    }
    if (!stat.isFile()) {
      return {
        ok: false,
        fatal: true,
        reason: 'not-file',
        detail: `补丁差分文件不是普通文件：${candidate}`
      }
    }
    if (patchInfo.patch_size !== undefined && stat.size !== patchInfo.patch_size) {
      return {
        ok: false,
        reason: 'size',
        detail: `补丁差分文件大小不符：${candidate}`
      }
    }
    return { ok: true, relative: safe.relative }
  }
  return {
    ok: false,
    reason: 'missing',
    detail: `补丁差分文件缺失：${patchInfo.patch}`
  }
}

interface SourceDecision {
  kind: 'local' | 'patch' | 'recover' | 'failure'
  localSource?: string
  diffSource?: string
  diffSize?: number
  baseFile?: string
  baseSize?: number
  baseMd5?: string
  baseMtimeMs?: number
  failure?: EndfieldManifestFailure
  recoveryDetail?: string
}

async function decideSource(
  node: EndfieldPatchNode,
  target: string,
  vfsBase: string,
  installed: FileInspection,
  guard: PathGuard,
  extract: PathGuard,
  gameCache: Map<string, CachedHash>,
  extractCache: Map<string, CachedHash>,
  recover: EndfieldManifestRecovery | undefined,
  signal: AbortSignal
): Promise<SourceDecision> {
  if (fatalInspection(installed.reason)) {
    return {
      kind: 'failure',
      failure: failure(
        node,
        target,
        'installed',
        installed.reason ?? 'unreadable',
        `已安装路径不安全：${target}（${inspectionIssue(installed)}）`
      )
    }
  }

  if (node.local_path) {
    const local = await inspectFile(
      extract,
      node.local_path,
      { size: node.size, md5: node.md5 },
      'relative',
      signal,
      extractCache
    )
    if (local.ok) return { kind: 'local', localSource: node.local_path }
    const detail = `补丁新文件校验失败：${node.name}（${inspectionIssue(local)}）`
    if (!fatalInspection(local.reason) && recover) {
      return { kind: 'recover', recoveryDetail: detail }
    }
    return {
      kind: 'failure',
      failure: failure(node, target, 'archive', local.reason ?? 'unreadable', detail)
    }
  }

  const patchInfo = node.patch?.[0]
  if (!patchInfo) {
    const detail = `已安装文件无法验证：${target}（${inspectionIssue(installed)}）；` +
      '补丁包未提供该文件，也没有可验证的完整更新方案'
    if (recover) return { kind: 'recover', recoveryDetail: detail }
    return {
      kind: 'failure',
      failure: failure(node, target, 'installed', installed.reason ?? 'unreadable', detail)
    }
  }

  const baseFile = resolveManifestTarget(vfsBase, patchInfo.base_file)
  const base = await inspectFile(
    guard,
    baseFile,
    { size: patchInfo.base_size, md5: patchInfo.base_md5 },
    'install',
    signal,
    gameCache
  )
  const diff = await resolveDiffSource(extract, patchInfo, signal)
  const problems: EndfieldManifestFailure[] = []
  if (!base.ok) {
    problems.push(failure(
      node,
      target,
      'archive',
      base.reason ?? 'unreadable',
      `补丁基础文件校验失败：${patchInfo.base_file}（${inspectionIssue(base)}）`
    ))
  }
  if (!diff.ok) {
    problems.push(failure(
      node,
      target,
      'archive',
      diff.reason ?? 'unreadable',
      diff.detail ?? `补丁差分文件缺失：${patchInfo.patch}`
    ))
  }
  if (problems.length === 0 && diff.relative) {
    return {
      kind: 'patch',
      baseFile,
      diffSource: diff.relative,
      diffSize: patchInfo.patch_size,
      baseSize: patchInfo.base_size,
      baseMd5: patchInfo.base_md5,
      baseMtimeMs: base.actualMtimeMs
    }
  }
  const detail = problems.map((problem) => problem.detail).join('；')
  const fatal = fatalInspection(base.reason) || diff.fatal === true
  if (!fatal && recover) return { kind: 'recover', recoveryDetail: detail }
  const first = problems[0]
  return {
    kind: 'failure',
    failure: first
      ? { ...first, detail }
      : failure(node, target, 'archive', 'unreadable', detail)
  }
}

export interface PlanEndfieldVfsManifestOptions {
  extractDir: string
  gameDir: string
  manifest: EndfieldPatchManifest
  signal: AbortSignal
  /**
   * Presence only: invalid installed files become `recover` entries instead of
   * aborting. The callback is not invoked while planning.
   */
  recover?: EndfieldManifestRecovery
  /** MD5 streams in flight, clamped to 1..8 (default 4). */
  concurrency?: number
  /** Installed-file verification progress. */
  onVerifyProgress?: (done: number, total: number) => void
}

/**
 * Pure read-only preflight: authenticate every installed target against the
 * manifest and decide, for each file, whether it can be reused, rebuilt from
 * the archive, or must be restored from an official full/target source.
 *
 * No file is created or changed here. A target that cannot be verified is
 * collected and reported as one `EndfieldManifestVerificationError` before any
 * staging write begins.
 */
export async function planEndfieldVfsManifest(
  options: PlanEndfieldVfsManifestOptions
): Promise<EndfieldManifestPlan> {
  const { extractDir, gameDir, manifest, signal, recover, concurrency, onVerifyProgress } = options
  signal.throwIfAborted()
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('终末地补丁清单格式无效')
  }
  const targetVersion = typeof manifest.version === 'string' ? manifest.version : ''
  const normalized = validateEndfieldPatchManifest(manifest, targetVersion)
  const vfsBase = normalized.vfs_base_path ?? ''
  const gameGuard = await openPathGuard(gameDir, '游戏安装目录')
  const extractGuard = await openPathGuard(extractDir, '补丁解压目录')
  const limit = normaliseConcurrency(concurrency)
  const gameCache = new Map<string, CachedHash>()
  const extractCache = new Map<string, CachedHash>()
  const targets = normalized.files.map((node) =>
    resolveManifestTarget(vfsBase, node.name)
  )
  const inspections = new Array<FileInspection>(normalized.files.length)
  let verified = 0

  await runBounded(normalized.files, limit, signal, async (node, index) => {
    inspections[index] = await inspectFile(
      gameGuard,
      targets[index],
      { size: node.size, md5: node.md5 },
      'install',
      signal,
      gameCache
    )
    verified++
    onVerifyProgress?.(verified, normalized.files.length)
  })

  const decisions = new Array<SourceDecision | null>(normalized.files.length).fill(null)
  const repairable: number[] = []
  for (const [index, node] of normalized.files.entries()) {
    const installed = inspections[index]
    if (installed.ok) continue
    if (fatalInspection(installed.reason)) {
      decisions[index] = {
        kind: 'failure',
        failure: failure(
          node,
          targets[index],
          'installed',
          installed.reason ?? 'unreadable',
          `已安装路径不安全：${targets[index]}（${inspectionIssue(installed)}）`
        )
      }
    } else {
      repairable.push(index)
    }
  }

  await runBounded(repairable, limit, signal, async (index) => {
    signal.throwIfAborted()
    decisions[index] = await decideSource(
      normalized.files[index],
      targets[index],
      vfsBase,
      inspections[index],
      gameGuard,
      extractGuard,
      gameCache,
      extractCache,
      recover,
      signal
    )
  })

  const entries: EndfieldManifestPlanEntry[] = []
  const failures: EndfieldManifestFailure[] = []
  let applyBytes = 0
  for (const [index, node] of normalized.files.entries()) {
    const target = targets[index]
    if (inspections[index].ok) {
      entries.push({
        node,
        target,
        kind: 'reuse',
        installedSize: inspections[index].actualSize,
        installedMtimeMs: inspections[index].actualMtimeMs
      })
      continue
    }
    const decision = decisions[index]
    if (!decision || decision.kind === 'failure') {
      failures.push(decision?.failure ?? failure(
        node,
        target,
        'installed',
        inspections[index].reason ?? 'unreadable',
        `已安装文件无法验证：${target}（${inspectionIssue(inspections[index])}）`
      ))
      continue
    }
    if (decision.kind === 'recover') {
      entries.push({
        node,
        target,
        kind: 'recover',
        recoveryDetail: decision.recoveryDetail
      })
      applyBytes += node.size
      continue
    }
    if (decision.kind === 'local') {
      entries.push({
        node,
        target,
        kind: 'local',
        localSource: decision.localSource
      })
      applyBytes += node.size
      continue
    }
    entries.push({
      node,
      target,
      kind: 'patch',
      diffSource: decision.diffSource,
      diffSize: decision.diffSize,
      baseFile: decision.baseFile,
      baseSize: decision.baseSize,
      baseMd5: decision.baseMd5,
      baseMtimeMs: decision.baseMtimeMs
    })
    applyBytes += node.size
  }

  if (failures.length > 0) throw new EndfieldManifestVerificationError(failures)

  return {
    version: normalized.version,
    vfsBasePath: vfsBase,
    gameDir: gameGuard.root,
    extractDir: extractGuard.root,
    entries,
    reuseCount: entries.filter((entry) => entry.kind === 'reuse').length,
    localCount: entries.filter((entry) => entry.kind === 'local').length,
    patchCount: entries.filter((entry) => entry.kind === 'patch').length,
    recoveryCount: entries.filter((entry) => entry.kind === 'recover').length,
    applyBytes
  }
}

async function verifyStagedFile(
  guard: PathGuard,
  entry: string,
  node: EndfieldPatchNode,
  signal: AbortSignal
): Promise<FileInspection> {
  return inspectFile(
    guard,
    entry,
    { size: node.size, md5: node.md5 },
    'install',
    signal,
    new Map<string, CachedHash>()
  )
}

function temporaryRelative(target: string, reserved: ReadonlySet<string>): string {
  const slash = target.lastIndexOf('/')
  const parent = slash >= 0 ? target.slice(0, slash) : ''
  for (;;) {
    const name = `.${randomUUID()}${TEMP_SUFFIX}`
    const candidate = parent ? `${parent}/${name}` : name
    if (!reserved.has(candidate.toLowerCase())) return candidate
  }
}

export interface ApplyEndfieldManifestPlanOptions {
  plan: EndfieldManifestPlan
  stageDir: string
  signal: AbortSignal
  applyPatch: (baseFile: string, diffFile: string, outFile: string) => Promise<void>
  recover?: EndfieldManifestRecovery
  onProgress?: (done: number, total: number) => void
}

function validatePlanEntry(entry: EndfieldManifestPlanEntry): void {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new Error('终末地更新计划项无效')
  }
  if (entry.kind !== 'reuse' && entry.kind !== 'local' &&
      entry.kind !== 'patch' && entry.kind !== 'recover') {
    throw new Error('终末地更新计划项类型无效')
  }
  const node = entry.node
  if (!node || typeof node !== 'object' || typeof node.name !== 'string' ||
      typeof node.md5 !== 'string' || !md5Pattern.test(node.md5) ||
      !Number.isSafeInteger(node.size) || node.size < 0) {
    throw new Error('终末地更新计划项校验信息无效')
  }
  endfieldInstallPath(entry.target, '终末地更新计划目标')
  if (entry.installedSize !== undefined &&
      (!Number.isSafeInteger(entry.installedSize) || entry.installedSize < 0)) {
    throw new Error('终末地更新计划项已安装大小无效')
  }
  if (entry.installedMtimeMs !== undefined && !Number.isFinite(entry.installedMtimeMs)) {
    throw new Error('终末地更新计划项已安装时间戳无效')
  }
  if (entry.kind === 'local') {
    endfieldRelativePath(entry.localSource, '补丁新文件路径')
  } else if (entry.kind === 'patch') {
    endfieldInstallPath(entry.baseFile, '补丁基础文件路径')
    endfieldRelativePath(entry.diffSource, '补丁差分文件路径')
    if (!Number.isSafeInteger(entry.baseSize) || (entry.baseSize ?? -1) < 0 ||
        typeof entry.baseMd5 !== 'string' || !md5Pattern.test(entry.baseMd5)) {
      throw new Error('终末地更新计划项基础校验信息无效')
    }
    if (entry.diffSize !== undefined &&
        (!Number.isSafeInteger(entry.diffSize) || entry.diffSize < 0)) {
      throw new Error('终末地更新计划项差分大小无效')
    }
    if (entry.baseMtimeMs !== undefined && !Number.isFinite(entry.baseMtimeMs)) {
      throw new Error('终末地更新计划项基础时间戳无效')
    }
  }
}

/**
 * Apply a preflighted plan into the staging directory only. Every output is
 * written to a random sibling temporary file, checked against the target
 * size/MD5, and only then renamed into the staging tree. The live game
 * directory is never written here; the separate journal/commit owns that.
 */
export async function applyEndfieldManifestPlan(
  options: ApplyEndfieldManifestPlanOptions
): Promise<void> {
  const { plan, stageDir, signal, applyPatch, recover, onProgress } = options
  signal.throwIfAborted()
  if (!plan || typeof plan !== 'object' || !Array.isArray(plan.entries) ||
      typeof plan.gameDir !== 'string' || typeof plan.extractDir !== 'string') {
    throw new Error('终末地更新计划无效')
  }
  const gameGuard = await openPathGuard(plan.gameDir, '游戏安装目录')
  const extractGuard = await openPathGuard(plan.extractDir, '补丁解压目录')
  const stageGuard = await openPathGuard(stageDir, '更新暂存目录')
  if (samePath(stageGuard.root, gameGuard.root)) {
    throw new Error('更新暂存目录不能是游戏安装目录')
  }
  if (samePath(stageGuard.root, extractGuard.root)) {
    throw new Error('更新暂存目录不能是补丁解压目录')
  }

  const reserved = new Set<string>()
  for (const entry of plan.entries) {
    validatePlanEntry(entry)
    const key = endfieldInstallPath(entry.target, '终末地更新计划目标').toLowerCase()
    if (reserved.has(key)) throw new Error('终末地更新计划包含重复目标：' + entry.target)
    reserved.add(key)
  }

  const recoveries = plan.entries.filter((entry) => entry.kind === 'recover')
  if (recoveries.length > 0 && !recover) {
    throw new EndfieldManifestVerificationError(recoveries.map((entry) => failure(
      entry.node,
      entry.target,
      'recovery',
      'missing',
      `缺少可验证的完整更新方案：${entry.target}`
    )))
  }

  const total = plan.entries.reduce(
    (sum, entry) => entry.kind === 'reuse' ? sum : sum + entry.node.size,
    0
  )
  let completed = 0
  const recoveryFailures: EndfieldManifestFailure[] = []

  for (const entry of plan.entries) {
    signal.throwIfAborted()
    if (entry.kind === 'reuse') continue
    const target = endfieldInstallPath(entry.target, '补丁目标路径')
    const slash = target.lastIndexOf('/')
    const parent = slash >= 0 ? target.slice(0, slash) : ''
    await ensureDirectory(stageGuard, parent, signal)
    const tempRelative = temporaryRelative(target, reserved)
    const temp = await safePath(stageGuard, tempRelative, '更新临时文件', 'install')
    await fs.rm(temp.path, { force: true })

    try {
      if (entry.kind === 'local') {
        const source = await safePath(extractGuard, entry.localSource, '补丁新文件')
        const stat = await fs.lstat(source.path).catch((error) => {
          if (endfieldMissing(error)) return null
          throw error
        })
        if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.size !== entry.node.size) {
          throw new Error('补丁新文件校验失败：' + entry.node.name)
        }
        await fs.copyFile(source.path, temp.path)
        const checked = await verifyStagedFile(stageGuard, tempRelative, entry.node, signal)
        if (!checked.ok) throw new Error('补丁新文件校验失败：' + entry.node.name)
      } else if (entry.kind === 'patch') {
        const base = await safePath(gameGuard, entry.baseFile, '补丁基础文件', 'install')
        const baseStat = await fs.lstat(base.path).catch((error) => {
          if (endfieldMissing(error)) return null
          throw error
        })
        if (!baseStat || !baseStat.isFile() || baseStat.isSymbolicLink() ||
            baseStat.size !== entry.baseSize ||
            (entry.baseMtimeMs !== undefined && baseStat.mtimeMs !== entry.baseMtimeMs)) {
          throw new Error('补丁基础文件校验失败：' + entry.baseFile)
        }
        const diff = await safePath(extractGuard, entry.diffSource, '补丁差分文件')
        const diffStat = await fs.lstat(diff.path).catch((error) => {
          if (endfieldMissing(error)) return null
          throw error
        })
        if (!diffStat || !diffStat.isFile() || diffStat.isSymbolicLink() ||
            (entry.diffSize !== undefined && diffStat.size !== entry.diffSize)) {
          throw new Error('补丁差分文件缺失或大小不符：' + entry.diffSource)
        }
        if (diffStat.size === 0) {
          await fs.copyFile(base.path, temp.path)
        } else {
          await applyPatch(base.path, diff.path, temp.path)
        }
        const checked = await verifyStagedFile(stageGuard, tempRelative, entry.node, signal)
        if (!checked.ok) throw new Error('补丁结果校验失败：' + entry.node.name)
      } else {
        try {
          await recover!({
            entry,
            node: entry.node,
            target,
            output: temp.path,
            signal
          })
          const checked = await verifyStagedFile(stageGuard, tempRelative, entry.node, signal)
          if (!checked.ok) {
            const detail = `回补文件校验失败：${target}（${inspectionIssue(checked)}）`
            recoveryFailures.push(failure(entry.node, target, 'recovery', checked.reason ?? 'md5', detail))
            await fs.rm(temp.path, { recursive: true, force: true }).catch(() => undefined)
            continue
          }
        } catch (error) {
          if (signal.aborted) throw signal.reason ?? error
          const detail = `回补失败：${target}（${countMessage(error)}）`
          recoveryFailures.push(failure(entry.node, target, 'recovery', 'unreadable', detail))
          await fs.rm(temp.path, { recursive: true, force: true }).catch(() => undefined)
          continue
        }
      }

      await ensureDirectory(stageGuard, parent, signal)
      const destination = await safePath(stageGuard, target, '更新目标文件', 'install')
      const existing = await fs.lstat(destination.path).catch((error) => {
        if (endfieldMissing(error)) return null
        throw error
      })
      if (existing) {
        if (existing.isSymbolicLink()) {
          await fs.rm(destination.path, { force: true })
        } else if (!existing.isFile()) {
          throw new Error('更新目标被非普通文件占用：' + target)
        } else {
          await fs.rm(destination.path, { force: true })
        }
      }
      await fs.rename(temp.path, destination.path)
    } catch (error) {
      await fs.rm(temp.path, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }

    completed += entry.node.size
    onProgress?.(completed, total)
  }

  // Reused files are the only targets this function did not rewrite, so make
  // one cheap stability pass before the caller commits the version marker.
  await runBounded(
    plan.entries.filter((entry) => entry.kind === 'reuse'),
    normaliseConcurrency(undefined),
    signal,
    async (entry) => {
      const path = await safePath(gameGuard, entry.target, '已安装文件', 'install')
      const stat = await fs.lstat(path.path).catch((error) => {
        if (endfieldMissing(error)) return null
        throw error
      })
      if (!stat || !stat.isFile() || stat.isSymbolicLink() ||
          (entry.installedSize !== undefined && stat.size !== entry.installedSize) ||
          (entry.installedMtimeMs !== undefined && stat.mtimeMs !== entry.installedMtimeMs)) {
        throw new Error('已安装文件在更新期间发生变化，请重试：' + entry.target)
      }
    }
  )
  signal.throwIfAborted()
  if (recoveryFailures.length > 0) {
    throw new EndfieldManifestVerificationError(recoveryFailures)
  }
}

export interface ApplyEndfieldManifestOptions {
  extractDir: string
  gameDir: string
  stageDir: string
  manifest: EndfieldPatchManifest
  signal: AbortSignal
  applyPatch: (baseFile: string, diffFile: string, outFile: string) => Promise<void>
  /** Official, independently verified full/target source for unrepairable files. */
  recover?: EndfieldManifestRecovery
  concurrency?: number
  onProgress?: (done: number, total: number) => void
  onVerifyProgress?: (done: number, total: number) => void
}

/**
 * Preflight the whole manifest, then stage only verified outputs. If planning
 * finds a file that cannot be proven complete, it throws before writing even
 * one staged file, so the live installation and its version marker are intact.
 */
export async function applyEndfieldVfsManifest(
  options: ApplyEndfieldManifestOptions
): Promise<void> {
  const plan = await planEndfieldVfsManifest({
    extractDir: options.extractDir,
    gameDir: options.gameDir,
    manifest: options.manifest,
    signal: options.signal,
    recover: options.recover,
    concurrency: options.concurrency,
    onVerifyProgress: options.onVerifyProgress
  })
  await applyEndfieldManifestPlan({
    plan,
    stageDir: options.stageDir,
    signal: options.signal,
    applyPatch: options.applyPatch,
    recover: options.recover,
    onProgress: options.onProgress
  })
}

/**
 * Build a recovery source from an extracted, independently verified official
 * full package. Only the exact target path is consulted; no basename search is
 * performed, and the source file itself is checked before it is copied.
 */
export function createEndfieldDirectoryRecovery(directory: string): EndfieldManifestRecovery {
  let guardPromise: Promise<PathGuard> | undefined
  return async (request) => {
    request.signal.throwIfAborted()
    guardPromise ??= openPathGuard(directory, '终末地完整更新来源目录')
    const guard = await guardPromise
    const source = await safePath(guard, request.target, '回补来源文件', 'install')
    const stat = await fs.lstat(source.path).catch((error) => {
      if (endfieldMissing(error)) return null
      throw error
    })
    if (!stat || !stat.isFile() || stat.isSymbolicLink()) {
      throw new Error('回补来源文件无效：' + request.target)
    }
    if (stat.size !== request.node.size) {
      throw new Error('回补来源文件大小不符：' + request.target)
    }
    const digest = (await md5File(source.path, request.signal)).toLowerCase()
    if (digest !== request.node.md5) {
      throw new Error('回补来源文件校验失败：' + request.target)
    }
    await fs.copyFile(source.path, request.output)
  }
}

/** Read the small remote manifest with a hard size limit and verify its MD5. */
async function fetchManifest(patch: EndfieldPatch, signal: AbortSignal): Promise<Buffer> {
  if (!patch.manifestUrl || !patch.manifestMd5) throw new Error('补丁清单地址或校验值缺失')
  const timeout = AbortSignal.timeout(30_000)
  const combined = AbortSignal.any([signal, timeout])
  let response: Response
  try {
    response = await fetch(patch.manifestUrl, { signal: combined })
  } catch (error) {
    if (signal.aborted) throw signal.reason ?? error
    throw new Error('下载终末地补丁清单失败：' + errorMessage(error))
  }
  if (!response.ok) throw new Error(`下载终末地补丁清单失败：HTTP ${response.status}`)
  const bytes = await readEndfieldLimitedResponse(response, MAX_MANIFEST_BYTES)
  if (patch.manifestSize !== undefined && bytes.length !== patch.manifestSize) {
    throw new Error('补丁清单大小校验失败')
  }
  if (md5Bytes(bytes) !== patch.manifestMd5.toLowerCase()) {
    throw new Error('补丁清单校验失败')
  }
  return bytes
}

export interface LoadEndfieldManifestOptions {
  extractDir: string
  targetVersion: string
  patch: EndfieldPatch
  signal: AbortSignal
}

/**
 * Prefer the `patch.json` already authenticated by the archive, then fall back
 * to `v2_patch_info_url`. A local file that does not match the API's advertised
 * size/MD5 is never trusted.
 */
export async function loadEndfieldPatchManifest(
  options: LoadEndfieldManifestOptions
): Promise<EndfieldPatchManifest> {
  const { extractDir, targetVersion, patch, signal } = options
  const guard = await openPathGuard(extractDir, '补丁解压目录')
  let local: Buffer | null = null
  try {
    const localPath = await safePath(guard, 'patch.json', '补丁清单')
    const stat = await fs.lstat(localPath.path)
    if (stat.isFile() && !stat.isSymbolicLink() && stat.size <= MAX_MANIFEST_BYTES) {
      local = await fs.readFile(localPath.path)
    }
  } catch (error) {
    if (!endfieldMissing(error)) throw error
  }
  const localValid = !!local &&
    (patch.manifestSize === undefined || local.length === patch.manifestSize) &&
    (patch.manifestMd5 === undefined || md5Bytes(local) === patch.manifestMd5.toLowerCase())

  let bytes = localValid ? local : null
  if (!bytes) {
    if (!patch.manifestUrl) throw new Error('补丁清单缺失或校验失败')
    bytes = await fetchManifest(patch, signal)
  }
  signal.throwIfAborted()
  let parsed: unknown
  try {
    parsed = JSON.parse(bytes.toString('utf8'))
  } catch {
    throw new Error('补丁清单 JSON 无效')
  }
  return validateEndfieldPatchManifest(parsed, targetVersion)
}

/** Read `delete_files.txt` from the extracted patch; absent means no deletes. */
export async function readEndfieldDeleteList(extractDir: string): Promise<string[]> {
  const guard = await openPathGuard(extractDir, '补丁解压目录')
  const safe = await safePath(guard, 'delete_files.txt', '删除清单')
  const stat = await fs.lstat(safe.path).catch((error) => {
    if (endfieldMissing(error)) return null
    throw error
  })
  if (!stat) return []
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_MANIFEST_BYTES) {
    throw new Error('删除清单无效')
  }
  const text = (await fs.readFile(safe.path, 'utf8')).replace(/^\uFEFF/, '')
  const seen = new Set<string>()
  const deletions: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const value = line.trim()
    if (!value) continue
    const relativePath = endfieldInstallPath(value, '删除路径')
    const key = relativePath.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    deletions.push(relativePath)
  }
  return deletions
}

/**
 * Copy every non-VFS file from the extracted archive into the staging tree.
 * `config.ini` is not special here: it is written like any other static file,
 * and the transaction moves it last.
 */
export async function stageEndfieldStaticFiles(
  extractDir: string,
  stageDir: string,
  signal: AbortSignal
): Promise<void> {
  const extractGuard = await openPathGuard(extractDir, '补丁解压目录')
  const stageGuard = await openPathGuard(stageDir, '更新暂存目录')
  for (const item of await listFiles(extractGuard, signal)) {
    signal.throwIfAborted()
    const lower = item.toLowerCase()
    const first = lower.split('/')[0]
    if (lower === 'vfs_files' || lower.startsWith('vfs_files/') ||
        lower === 'vfs_patch' || lower.startsWith('vfs_patch/') ||
        lower === 'patch.json' || lower === 'delete_files.txt' ||
        first.startsWith('diff_')) continue
    const target = endfieldInstallPath(item, '更新静态文件路径')
    const slash = target.lastIndexOf('/')
    const parent = slash >= 0 ? target.slice(0, slash) : ''
    await ensureDirectory(stageGuard, parent, signal)
    const source = await safePath(extractGuard, item, '补丁文件')
    const destination = await safePath(stageGuard, target, '更新暂存文件', 'install')
    const sourceStat = await fs.lstat(source.path)
    if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) {
      throw new Error('补丁包含非普通文件：' + item)
    }
    await fs.copyFile(source.path, destination.path)
    const copied = await fs.lstat(destination.path)
    if (!copied.isFile() || copied.isSymbolicLink() || copied.size !== sourceStat.size) {
      throw new Error('更新静态文件复制校验失败：' + target)
    }
  }
}
