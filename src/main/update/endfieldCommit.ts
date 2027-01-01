import { promises as fs } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, relative } from 'node:path'
import { compareVersions } from '@shared/version'
import { writeFileAtomic } from '../services/atomicFile'
import { hashFile } from '../services/hash'
import { allowGameFileWrite } from '../services/writableGameFile'
import {
  endfieldInstallPath,
  endfieldMissing,
  endfieldPath,
  endfieldStateName,
  endfieldVersion,
  readEndfieldVersionAt,
  readEndfieldVersionFile
} from './endfieldPaths'

export const ENDFIELD_WORK = '_kl_endfield/work'
export const ENDFIELD_STAGE = ENDFIELD_WORK + '/stage'
export const ENDFIELD_EXTRACT = ENDFIELD_WORK + '/extract'
const JOURNAL = '_kl_endfield/commit.json'
const CHECKPOINT = ENDFIELD_WORK + '/progress.json'
const packageDirectoryPattern = /^_kl_endfield\/packages\/[a-f0-9]{64}$/
const sha256Pattern = /^[a-f0-9]{64}$/

type Action =
  | { kind: 'install'; path: string; size: number; sha256: string }
  | { kind: 'remove'; path: string }

interface Journal {
  schema: 1
  id: string
  version: string
  config: string
  actions: Action[]
  cleanup?: { packages: string[]; preVersion?: string }
}

export interface EndfieldCommitCleanup {
  /** Package cache directories, relative to the game root. */
  packages?: readonly string[]
  /** Staged predownload state to remove after a successful commit. */
  preVersion?: string
}

/**
 * The validated target identity frozen in a pending journal. The update check
 * shows this offline identity so an interrupted installation can be discovered
 * and resumed without contacting the release API.
 */
export interface EndfieldCommitTarget {
  id: string
  version: string
  config: string
  actionCount: number
}

export interface CreateEndfieldCommitOptions {
  version: string
  /** Config path the live installation uses (`config.ini` at the game root). */
  config: string
  deletions?: readonly string[]
  cleanup?: EndfieldCommitCleanup
  signal?: AbortSignal
  onHashProgress?: (completed: number, total: number) => void
}

export async function endfieldStageDir(gameDir: string): Promise<string> {
  return endfieldPath(gameDir, ENDFIELD_STAGE)
}

export async function endfieldExtractDir(gameDir: string): Promise<string> {
  return endfieldPath(gameDir, ENDFIELD_EXTRACT)
}

export async function endfieldWorkDir(gameDir: string): Promise<string> {
  return endfieldPath(gameDir, ENDFIELD_WORK)
}

async function collectStageFiles(root: string, signal?: AbortSignal): Promise<string[]> {
  const files: string[] = []
  const walk = async (dir: string): Promise<void> => {
    for await (const entry of await fs.opendir(dir)) {
      signal?.throwIfAborted()
      const rel = endfieldInstallPath(dir === root ? entry.name : `${dir.slice(root.length + 1).replace(/\\/g, '/')}/${entry.name}`)
      const full = await endfieldPath(root, rel)
      if (entry.isDirectory()) await walk(full)
      else if (entry.isFile()) files.push(rel)
      else throw new Error('更新暂存目录包含非普通文件：' + rel)
    }
  }
  await walk(root)
  return files
}

function validateJournal(value: unknown): Journal {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('终末地更新提交记录无效')
  }
  const journal = value as Partial<Journal>
  if (journal.schema !== 1 || typeof journal.id !== 'string' || !journal.id ||
      typeof journal.version !== 'string' || typeof journal.config !== 'string' ||
      !Array.isArray(journal.actions)) {
    throw new Error('终末地更新提交记录无效')
  }
  const config = endfieldInstallPath(journal.config)
  // Our writer freezes the authoritative root config as the final marker. A
  // record pointing elsewhere is not a target this launcher can have produced.
  if (config.toLowerCase() !== 'config.ini') {
    throw new Error('终末地更新提交记录的目标配置无效')
  }
  const version = endfieldVersion(journal.version)
  const seen = new Set<string>()
  const actions: Action[] = []
  for (const action of journal.actions) {
    if (action === null || typeof action !== 'object' || Array.isArray(action)) {
      throw new Error('终末地更新提交记录无效')
    }
    const path = endfieldInstallPath(action.path)
    const key = path.toLowerCase()
    if (seen.has(key)) throw new Error('终末地更新提交记录包含重复路径')
    seen.add(key)
    if (action.kind === 'remove') {
      actions.push({ kind: 'remove', path })
    } else if (action.kind === 'install' && Number.isSafeInteger(action.size) && action.size >= 0 &&
        typeof action.sha256 === 'string' && sha256Pattern.test(action.sha256)) {
      actions.push({ kind: 'install', path, size: action.size, sha256: action.sha256 })
    } else {
      throw new Error('终末地更新提交记录无效')
    }
  }
  const marker = actions.at(-1)
  if (!marker || marker.kind !== 'install' || marker.path.toLowerCase() !== config.toLowerCase()) {
    throw new Error('终末地更新提交记录缺少最终版本文件')
  }
  let cleanup: Journal['cleanup']
  if (journal.cleanup !== undefined) {
    if (journal.cleanup === null || typeof journal.cleanup !== 'object' ||
        !Array.isArray(journal.cleanup.packages)) {
      throw new Error('终末地更新清理记录无效')
    }
    const packages: string[] = []
    for (const entry of journal.cleanup.packages) {
      if (typeof entry !== 'string' || !packageDirectoryPattern.test(entry)) {
        throw new Error('终末地更新清理记录无效')
      }
      packages.push(entry)
    }
    cleanup = {
      packages,
      preVersion: journal.cleanup.preVersion === undefined
        ? undefined
        : endfieldVersion(journal.cleanup.preVersion)
    }
  }
  return { schema: 1, id: journal.id, version, config, actions, cleanup }
}

async function readJournal(gameDir: string): Promise<Journal | null> {
  const path = await endfieldPath(gameDir, JOURNAL)
  try {
    return validateJournal(JSON.parse(await fs.readFile(path, 'utf8')))
  } catch (error) {
    if (endfieldMissing(error)) return null
    if (error instanceof SyntaxError) throw new Error('终末地更新提交记录已损坏')
    throw error
  }
}

/**
 * Persist the frozen transaction before the first live file changes. The atomic
 * write keeps the record complete; syncing it makes the journal survive a power
 * loss that happens immediately after the first rename.
 */
async function syncJournal(path: string): Promise<void> {
  const handle = await fs.open(path, 'r+')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

/**
 * Read the validated target identity of a pending journal. Reads, paths and
 * versions are verified by `readJournal`; a missing record is `null` while an
 * unreadable or malformed one throws so callers can fail closed.
 */
export async function readEndfieldCommitTarget(gameDir: string): Promise<EndfieldCommitTarget | null> {
  const journal = await readJournal(gameDir)
  if (!journal) return null
  return {
    id: journal.id,
    version: journal.version,
    config: journal.config,
    actionCount: journal.actions.length
  }
}

/**
 * A pending journal blocks launches in the caller. A malformed journal is not
 * treated as "no update": that would let the game start with a half-applied
 * installation.
 */
export async function endfieldRecoveryPending(gameDir: string): Promise<boolean> {
  return (await readJournal(gameDir)) !== null
}

function assertNoPathAncestors(actions: readonly Action[]): void {
  const paths = new Set(actions.map((action) => action.path.toLowerCase()))
  for (const action of actions) {
    const parts = action.path.toLowerCase().split('/')
    let prefix = ''
    for (const part of parts.slice(0, -1)) {
      prefix = prefix ? `${prefix}/${part}` : part
      if (paths.has(prefix)) {
        throw new Error('更新提交路径同时被文件和目录占用：' + prefix)
      }
    }
  }
}

/**
 * Freeze every staged output and target path before the first live file is
 * touched. The marker config stays last so the version only advances after the
 * rest of the transaction is complete.
 */
export async function createEndfieldCommit(
  gameDir: string,
  options: CreateEndfieldCommitOptions
): Promise<void> {
  if (await readJournal(gameDir)) throw new Error('终末地已有待收尾的更新，请先完成恢复')
  const version = endfieldVersion(options.version)
  const config = endfieldInstallPath(options.config)
  const stage = await endfieldStageDir(gameDir)
  const stageStat = await fs.lstat(stage).catch((error) => {
    if (endfieldMissing(error)) return null
    throw error
  })
  if (!stageStat || !stageStat.isDirectory() || stageStat.isSymbolicLink()) {
    throw new Error('终末地更新暂存目录缺失')
  }

  const configFile = await endfieldPath(stage, config)
  if (await readEndfieldVersionFile(configFile) !== version) {
    throw new Error('更新包中的游戏版本与目标版本不符')
  }

  const paths = (await collectStageFiles(stage, options.signal)).sort()
  const names = new Set<string>()
  const installs: Action[] = []
  let marker: Action | undefined
  options.onHashProgress?.(0, paths.length)
  for (const [index, path] of paths.entries()) {
    options.signal?.throwIfAborted()
    const key = path.toLowerCase()
    if (names.has(key)) throw new Error('更新暂存目录包含重复路径：' + path)
    names.add(key)
    const file = await endfieldPath(stage, path)
    const stat = await fs.lstat(file)
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('更新暂存目录包含非普通文件：' + path)
    await endfieldPath(gameDir, path)
    const action: Action = {
      kind: 'install',
      path,
      size: stat.size,
      sha256: await hashFile(file, 'sha256', options.signal)
    }
    if (key === config.toLowerCase()) marker = action
    else installs.push(action)
    options.onHashProgress?.(index + 1, paths.length)
  }
  if (!marker) throw new Error('更新包缺少新的游戏版本文件')

  const removals: Action[] = []
  for (const deletion of options.deletions ?? []) {
    options.signal?.throwIfAborted()
    const path = endfieldInstallPath(deletion, '删除路径')
    const key = path.toLowerCase()
    if (key === config.toLowerCase() || names.has(key)) continue
    names.add(key)
    await endfieldPath(gameDir, path)
    removals.push({ kind: 'remove', path })
  }
  const actions = [...installs, ...removals, marker]
  assertNoPathAncestors(actions)
  // This is the last point before a live file can change. Honouring an abort
  // here still leaves the old version untouched; after the journal is durable
  // the transaction must run to completion.
  options.signal?.throwIfAborted()

  let cleanup: Journal['cleanup']
  if (options.cleanup) {
    const packages: string[] = []
    for (const entry of options.cleanup.packages ?? []) {
      const normalized = entry.replace(/\\/g, '/')
      if (!packageDirectoryPattern.test(normalized)) throw new Error('终末地更新包清理路径无效')
      packages.push(normalized)
    }
    cleanup = {
      packages,
      preVersion: options.cleanup.preVersion === undefined
        ? undefined
        : endfieldVersion(options.cleanup.preVersion)
    }
  }
  const journalPath = await endfieldPath(gameDir, JOURNAL)
  await writeFileAtomic(journalPath, JSON.stringify({
    schema: 1,
    id: randomUUID(),
    version,
    config,
    actions,
    cleanup
  } satisfies Journal))
  await syncJournal(journalPath)
}

async function readCursor(checkpoint: string, journal: Journal): Promise<number> {
  let raw: string
  try {
    raw = await fs.readFile(checkpoint, 'utf8')
  } catch (error) {
    if (endfieldMissing(error)) return 0
    throw error
  }
  try {
    const data = JSON.parse(raw) as { id: string; cursor: number }
    if (data.id === journal.id && Number.isSafeInteger(data.cursor) &&
        data.cursor >= 0 && data.cursor <= journal.actions.length) {
      return data.cursor
    }
  } catch {
    /* A damaged cursor is safe to rebuild: every action is idempotent. */
  }
  // Replaying verifies already-applied files against the frozen journal instead
  // of trusting a torn progress file. It is slower but never skips a file.
  return 0
}

async function lstatOrNull(path: string): Promise<Awaited<ReturnType<typeof fs.lstat>> | null> {
  return fs.lstat(path).catch((error) => {
    if (endfieldMissing(error)) return null
    throw error
  })
}

async function verifyInstalled(path: string, size: number, sha256: string): Promise<boolean> {
  const stat = await lstatOrNull(path)
  if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.size !== size) return false
  return await hashFile(path, 'sha256') === sha256
}

/**
 * The stage tree can be removed by a crash inside `cleanupJournal`: packages,
 * the cursor and `_kl_endfield/work` are deleted before the durable journal.
 * When that happens `endfieldPath(stage, …)` itself throws ENOENT because the
 * stage root is gone, even though every live file was already committed. Check
 * the stage root once so recovery can verify the live tree instead.
 */
async function stageTreeExists(stage: string): Promise<boolean> {
  const stat = await lstatOrNull(stage)
  if (!stat) return false
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error('终末地更新暂存目录无效')
  }
  return true
}

/**
 * Verify every frozen postcondition directly against the live installation.
 * A cursor only records that a step was attempted; it is never proof that the
 * final bytes, the version marker or a deletion are still in place.
 */
async function verifyLiveCommit(gameDir: string, journal: Journal): Promise<void> {
  for (const action of journal.actions) {
    const destination = await endfieldPath(gameDir, action.path)
    if (action.kind === 'install') {
      if (!await verifyInstalled(destination, action.size, action.sha256)) {
        throw new Error('终末地更新文件未通过最终校验：' + action.path)
      }
      continue
    }
    const installed = await lstatOrNull(destination)
    if (!installed) continue
    if (!installed.isFile() || installed.isSymbolicLink()) {
      throw new Error('终末地更新删除目标不是普通文件：' + action.path)
    }
    // Replay is idempotent: the journal still requires this path to be absent.
    // The game is launch-gated until the journal is gone, so this cannot
    // remove a file created by a normal game start.
    await allowGameFileWrite(destination)
    await fs.unlink(destination)
    if (await lstatOrNull(destination)) {
      throw new Error('终末地更新删除记录未完成：' + action.path)
    }
  }

  const marker = journal.actions.at(-1)
  if (!marker || marker.kind !== 'install') {
    throw new Error('终末地更新提交记录缺少最终版本文件')
  }
  const markerPath = await endfieldPath(gameDir, marker.path)
  if (await readEndfieldVersionFile(markerPath) !== journal.version) {
    throw new Error('终末地更新版本文件与提交记录不一致')
  }
}

async function cleanupJournal(gameDir: string, journal: Journal, checkpoint: string): Promise<void> {
  for (const entry of journal.cleanup?.packages ?? []) {
    const path = await endfieldPath(gameDir, entry)
    await fs.rm(path, { recursive: true, force: true })
  }
  if (journal.cleanup?.preVersion) {
    await fs.rm(await endfieldPath(gameDir, `_kl_endfield/pre/${endfieldStateName(journal.cleanup.preVersion)}.json`), {
      force: true
    })
  }
  await fs.rm(checkpoint, { force: true })
  await fs.rm(await endfieldWorkDir(gameDir), { recursive: true, force: true })
  await fs.unlink(await endfieldPath(gameDir, JOURNAL)).catch((error) => {
    if (!endfieldMissing(error)) throw error
  })
}

/**
 * Apply or resume a frozen transaction. Each action is idempotent: if a crash
 * happened between a rename and its checkpoint, the live file is verified
 * against the journal instead of being replaced or rejected.
 *
 * Once a journal exists, cancellation is deliberately ignored until every
 * action has been applied and every live postcondition has been verified. The
 * caller may honour the abort after this returns; stopping in the middle would
 * leave a directory that is neither the old nor the new version. A real failure
 * leaves the durable journal in place, so the next update resumes or the launch
 * gate keeps the game closed.
 */
export async function finishEndfieldCommit(
  gameDir: string,
  _signal?: AbortSignal,
  onProgress?: (completed: number, total: number) => void
): Promise<boolean> {
  const journal = await readJournal(gameDir)
  if (!journal) return false
  // A stale journal must never replay older files over a newer manual install.
  // Equal is a normal recovery (the version marker was already written).
  const liveVersion = await readEndfieldVersionAt(gameDir, journal.config)
  if (liveVersion && compareVersions(journal.version, liveVersion) < 0) {
    throw new Error('终末地更新提交记录的目标版本低于已安装版本，已阻止提交')
  }
  const stage = await endfieldStageDir(gameDir)
  const checkpoint = await endfieldPath(gameDir, CHECKPOINT)
  const hasStage = await stageTreeExists(stage)
  const initialCursor = await readCursor(checkpoint, journal)

  // A missing stage/cursor means a previous cleanup already removed the work
  // tree. Do not call endfieldPath under the missing stage root (that throws
  // ENOENT); fall through to the live verification below instead.
  if (hasStage) {
    let cursor = initialCursor
    while (cursor < journal.actions.length) {
      const action = journal.actions[cursor]
      const destination = await endfieldPath(gameDir, action.path)
      if (action.kind === 'install') {
        const source = await endfieldPath(stage, action.path)
        const staged = await lstatOrNull(source)
        if (staged) {
          if (!staged.isFile() || staged.isSymbolicLink() || staged.size !== action.size ||
              await hashFile(source, 'sha256') !== action.sha256) {
            throw new Error('已验证的更新暂存文件发生变化：' + action.path)
          }
          await fs.mkdir(dirname(destination), { recursive: true })
          await allowGameFileWrite(destination)
          await fs.rename(source, destination)
        } else if (!await verifyInstalled(destination, action.size, action.sha256)) {
          throw new Error('更新暂存文件丢失，目标文件也未完成：' + action.path)
        }
      } else {
        const installed = await lstatOrNull(destination)
        if (installed) {
          if (!installed.isFile() || installed.isSymbolicLink()) {
            throw new Error('更新删除目标不是普通文件：' + action.path)
          }
          await allowGameFileWrite(destination)
          await fs.unlink(destination)
        }
      }
      cursor++
      await writeFileAtomic(checkpoint, JSON.stringify({ id: journal.id, cursor }))
      onProgress?.(cursor, journal.actions.length)
    }
  }

  // Never infer success from the version text, the cursor or a completed
  // rename. Verify every live final file, the marker and every deletion record
  // before the journal is removed.
  await verifyLiveCommit(gameDir, journal)
  await cleanupJournal(gameDir, journal, checkpoint)
  return true
}

/** Context used by the update orchestration to build cleanup paths. */
export function endfieldCleanupPackagePath(gameDir: string, directory: string): string {
  return relative(gameDir, directory).replace(/\\/g, '/')
}
