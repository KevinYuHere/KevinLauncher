import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { compareVersions } from '@shared/version'
import { writeFileAtomic } from '../services/atomicFile'
import { requireDiskSpace, type SpaceNeed } from '../services/diskSpace'
import { md5File } from '../services/hash'
import { allowGameFileWrite } from '../services/writableGameFile'
import {
  ensureNteDirectory,
  ensureNteTargetFile,
  assertNoNteLinks,
  isUnderDirectory,
  nteCacheRelativePath,
  nteCachePath,
  nteTargetPath,
  normalizedPathKey,
  assertNteOfficialChannel,
  verifyNteCacheEntry,
  NTE_BACKUP_DIR,
  NTE_COMMIT_JOURNAL,
  NTE_SDK_DIR,
  NTE_WORK_DIR
} from './nteInstall'
import {
  decodeNteResListUnverified,
  encodeNteRemoteContent,
  encodeNteResList,
  isNteBranch,
  isNteMd5,
  isNteVersion,
  manifestFromNteXml,
  NTE_APP_ID,
  parseNteReleaseConfig,
  parseNteResList,
  type NteManifest,
  type NteTarget
} from './nteProtocol'
import {
  ensureXmlChild,
  parseXml,
  removeXmlChildren,
  serializeXml,
  setXmlAttribute,
  setXmlText,
  xmlChild,
  xmlText,
  type XmlElement
} from './nteXml'

export interface NteCommitAction {
  /** Normalised game-relative file path. */
  path: string
  size: number
  md5: string
  /** Cache-relative path, always `cache/<md5>.<size>`. */
  cache: string
}

export interface NteCommitJournal {
  schema: 1
  id: string
  root: string
  appId: typeof NTE_APP_ID
  branch: string
  version: string
  listHash: string
  releaseXml: string
  manifestXml: string
  actions: NteCommitAction[]
  cursor: number
  createdAt: number
}

export interface NteCommitProgress {
  done: number
  total: number
  message: string
}

export interface NteCommitFinishOptions {
  fresh: boolean
  onProgress?: (progress: NteCommitProgress) => void
  /**
   * Test seam / policy hook. Production uses `requireDiskSpace`; tests may
   * inject a fake volume without allocating the reported peak.
   */
  requireSpace?: (needs: readonly SpaceNeed[]) => Promise<void>
}

function fail(reason: string): never {
  throw new Error(reason)
}

const NTE_JOURNAL_ID_RE = /^[A-Za-z0-9-]{8,64}$/
const NTE_PUBLISH_DIR = `${NTE_WORK_DIR}/publish`

function journalPath(root: string): string {
  return join(root, ...NTE_COMMIT_JOURNAL.split('/'))
}

function findAuthorityField(node: XmlElement): string | null {
  for (const child of node.children) {
    if (/^(?:[a-z0-9_.-]*signature[a-z0-9_.-]*|sign(?:info|data|value)?|authorization(?:data)?|licensekey|activationcode)$/i
      .test(child.name)) {
      return child.name
    }
    const nested = findAuthorityField(child)
    if (nested) return nested
  }
  return null
}

/**
 * The official format we can reproduce carries no separate signature. If a
 * release starts advertising a signature/authorization field, do not invent or
 * substitute one: keep the old valid state and hand the update back to the
 * official launcher.
 */
function assertNoUnsupportedOfficialAuthority(xml: string, what: string): void {
  const root = parseXml(xml, 2 * 1024 * 1024)
  const field = findAuthorityField(root)
  if (field) {
    fail(`${what}包含签名/授权字段 ${field}；本工具不会伪造或替代官方签名，已停止写入。请改用官方启动器完成本次更新。`)
  }
}

function actionFromEntry(entry: { path: string; size: number; md5: string }): NteCommitAction {
  return {
    path: entry.path,
    size: entry.size,
    md5: entry.md5.toLowerCase(),
    cache: nteCacheRelativePath(entry.md5, entry.size)
  }
}

function validateJournal(root: string, value: unknown): NteCommitJournal {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('NTE 更新提交日志无效')
  const raw = value as Record<string, unknown>
  if (raw.schema !== 1 || typeof raw.id !== 'string' || !NTE_JOURNAL_ID_RE.test(raw.id) ||
      typeof raw.root !== 'string' || normalizedPathKey(raw.root) !== normalizedPathKey(root) ||
      raw.appId !== NTE_APP_ID || !isNteBranch(raw.branch) || !isNteVersion(raw.version) ||
      !isNteMd5(raw.listHash) || typeof raw.releaseXml !== 'string' || typeof raw.manifestXml !== 'string' ||
      !Array.isArray(raw.actions) || raw.actions.length > 1_000_000 ||
      !Number.isSafeInteger(raw.cursor) || (raw.cursor as number) < 0 ||
      (raw.cursor as number) > raw.actions.length ||
      !Number.isSafeInteger(raw.createdAt)) {
    fail('NTE 更新提交日志无效，已阻止写入')
  }
  let release
  try {
    release = parseNteReleaseConfig(raw.releaseXml)
  } catch {
    fail('NTE 更新提交日志中的版本配置无效，已阻止写入')
  }
  try {
    // A tampered/future journal must not be replayed up to the point where the
    // official state writer notices an unsupported signature field: by then the
    // game files would already be replaced.
    assertNoUnsupportedOfficialAuthority(raw.releaseXml, 'NTE 更新提交日志中的版本配置')
  } catch {
    fail('NTE 更新提交日志包含不支持的签名/授权字段，已阻止写入')
  }
  if (release.version !== raw.version || release.listHash !== raw.listHash.toLowerCase() ||
      !isNteMd5(release.diffHash)) {
    fail('NTE 更新提交日志中的版本身份不符，已阻止写入')
  }
  let manifest: NteManifest
  try {
    manifest = manifestFromNteXml(raw.manifestXml, raw.version, raw.listHash)
  } catch {
    fail('NTE 更新提交日志中的资源清单无效，已阻止写入')
  }
  const actions: NteCommitAction[] = []
  const seen = new Set<string>()
  for (const item of raw.actions) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail('NTE 更新提交日志动作无效')
    const action = item as Record<string, unknown>
    if (typeof action.path !== 'string' || typeof action.md5 !== 'string' ||
        !Number.isSafeInteger(action.size) || (action.size as number) < 0 ||
        typeof action.cache !== 'string') {
      fail('NTE 更新提交日志动作无效')
    }
    const md5 = action.md5.toLowerCase()
    const size = action.size as number
    if (!isNteMd5(md5) || action.cache !== nteCacheRelativePath(md5, size)) {
      fail('NTE 更新提交日志缓存身份无效')
    }
    const target = manifest.byPath.get(action.path.toLowerCase())
    if (!target || target.path !== action.path || target.md5 !== md5 || target.size !== size) {
      fail('NTE 更新提交日志动作与资源清单不符')
    }
    const key = action.path.toLowerCase()
    if (seen.has(key)) fail('NTE 更新提交日志包含重复文件')
    seen.add(key)
    actions.push({ path: action.path, size, md5, cache: action.cache })
  }
  return {
    schema: 1,
    id: raw.id,
    root,
    appId: NTE_APP_ID,
    branch: raw.branch,
    version: raw.version,
    listHash: raw.listHash.toLowerCase(),
    releaseXml: raw.releaseXml,
    manifestXml: raw.manifestXml,
    actions,
    cursor: raw.cursor as number,
    createdAt: raw.createdAt as number
  }
}

export async function readNteCommitJournal(root: string): Promise<NteCommitJournal | null> {
  // Resolve the record through the same reparse-point guard as the writer: a
  // junction at `.kl-nte` or a linked commit.json must fail closed, never be
  // followed as if no transaction were pending.
  await assertNoNteLinks(root, NTE_COMMIT_JOURNAL)
  const path = journalPath(root)
  let raw: string
  try {
    const stat = await fs.lstat(path)
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 64 * 1024 * 1024) {
      fail('NTE 更新提交日志不是普通文件，已阻止写入')
    }
    raw = await fs.readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    fail('NTE 更新提交日志无法解析，已阻止写入')
  }
  return validateJournal(root, parsed)
}

/** True when a readable journal still requires completion; corruption throws. */
export async function nteRecoveryPending(root: string): Promise<boolean> {
  return (await readNteCommitJournal(root)) !== null
}

async function saveJournal(journal: NteCommitJournal): Promise<void> {
  await writeFileAtomic(journalPath(journal.root), JSON.stringify(journal))
}

/** Freeze and verify all changed cache inputs before replacing any live file. */
export async function createNteCommit(
  root: string,
  target: NteTarget,
  changed: readonly { path: string; size: number; md5: string }[],
  signal: AbortSignal,
  onVerify?: (done: number, total: number) => void,
  verifyHashes = true
): Promise<NteCommitJournal> {
  signal.throwIfAborted()
  await assertNteOfficialChannel(root, signal)
  assertNoUnsupportedOfficialAuthority(target.releaseXml, '官方版本配置')
  const listHash = target.listHash.toLowerCase()
  const diffHash = target.diffHash.toLowerCase()
  const release = parseNteReleaseConfig(target.releaseXml)
  if (release.version !== target.version || release.listHash !== listHash ||
      release.diffHash !== diffHash) {
    fail('官方版本配置与更新目标不一致')
  }
  const authenticated = manifestFromNteXml(target.manifestXml, target.version, listHash)
  if (authenticated.byPath.size !== target.manifest.byPath.size) {
    fail('更新目标资源清单与已校验清单不符')
  }
  for (const [key, entry] of authenticated.byPath) {
    const other = target.manifest.byPath.get(key)
    if (!other || other.path !== entry.path || other.md5 !== entry.md5 || other.size !== entry.size) {
      fail('更新目标资源清单与已校验清单不符')
    }
  }
  await ensureNteDirectory(root, NTE_WORK_DIR)
  const actions = changed.map(actionFromEntry)
  const total = actions.length
  const checkedCache = new Set<string>()
  const checkedPath = new Set<string>()
  let done = 0
  for (const action of actions) {
    signal.throwIfAborted()
    const pathKey = action.path.toLowerCase()
    if (checkedPath.has(pathKey)) fail('更新动作包含重复文件：' + action.path)
    const manifestEntry = authenticated.byPath.get(pathKey)
    if (!manifestEntry || manifestEntry.path !== action.path ||
        manifestEntry.size !== action.size || manifestEntry.md5 !== action.md5) {
      fail('更新动作与官方资源清单不符：' + action.path)
    }
    checkedPath.add(pathKey)
    // One (MD5,size) source can back many target paths. Hash it once, then let
    // every target reuse the same source.
    const cacheKey = `${action.md5}.${action.size}`
    if (!checkedCache.has(cacheKey)) {
      if (verifyHashes) {
        const verified = await verifyNteCacheEntry(root, manifestEntry, signal)
        if (verified.state !== 'verified') fail('更新缓存文件校验失败：' + action.path)
      } else {
        const cache = nteCachePath(root, action.md5, action.size)
        const stat = await fs.lstat(cache)
        if (stat.isSymbolicLink() || !stat.isFile() || stat.size !== action.size) {
          fail('更新缓存文件校验失败：' + action.path)
        }
      }
      checkedCache.add(cacheKey)
    }
    done++
    onVerify?.(done, total)
  }
  const journal: NteCommitJournal = {
    schema: 1,
    id: randomUUID(),
    root,
    appId: NTE_APP_ID,
    branch: target.branch,
    version: target.version,
    listHash,
    releaseXml: target.releaseXml,
    manifestXml: target.manifestXml,
    actions,
    cursor: 0,
    createdAt: Date.now()
  }
  await saveJournal(journal)
  return journal
}

async function lstatOrNull(path: string): Promise<Awaited<ReturnType<typeof fs.lstat>> | null> {
  try {
    return await fs.lstat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/** A published target is only skipped when its actual bytes are verified. */
async function targetMatches(path: string, size: number, md5: string, signal: AbortSignal): Promise<boolean> {
  const stat = await lstatOrNull(path)
  if (!stat || stat.isSymbolicLink() || !stat.isFile() || stat.size !== size) return false
  return (await md5File(path, signal)).toLowerCase() === md5
}

/**
 * Remove one cache source per shared identity only after every target has been
 * published and verified. A source needed by another target is never consumed
 * by the first rename/copy.
 */
async function removeNteCacheSources(root: string, actions: readonly NteCommitAction[]): Promise<void> {
  const seen = new Set<string>()
  for (const action of actions) {
    const key = `${action.md5}.${action.size}`
    if (seen.has(key)) continue
    seen.add(key)
    const cache = nteCachePath(root, action.md5, action.size)
    await fs.rm(cache, { force: true }).catch(() => undefined)
    await fs.rm(cache + '.verified', { force: true }).catch(() => undefined)
  }
}

/**
 * Prove the old official state can be read and extended before publishing any
 * game file. A corrupt BaseVersion record or an unsupported signature field
 * must stop the transaction while the old state is still fully intact.
 */
async function assertOfficialStatePreflight(journal: NteCommitJournal, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  const configRelative = `${NTE_SDK_DIR}/config.xml`
  const resListRelative = `${NTE_SDK_DIR}/ResList.xml`
  await assertNoNteLinks(journal.root, configRelative)
  await assertNoNteLinks(journal.root, resListRelative)
  const configPath = join(journal.root, ...configRelative.split('/'))
  const configStat = await lstatOrNull(configPath)
  if (!configStat || configStat.isSymbolicLink() || !configStat.isFile()) {
    fail('官方 PatcherSDK config.xml 不是普通文件')
  }
  if (configStat.size <= 0 || configStat.size > 2 * 1024 * 1024) fail('官方 PatcherSDK config.xml 大小无效')
  const localConfigXml = (await fs.readFile(configPath)).toString('utf8')
  assertNoUnsupportedOfficialAuthority(localConfigXml, '本地官方 config.xml')
  // Reject a stale/inconsistent journal before publishing its files. The same
  // downgrade/branch rules are enforced again when the official state is
  // written, but by then the live files would already have been replaced.
  const localConfig = parseXml(localConfigXml, 2 * 1024 * 1024)
  if (localConfig.name !== 'config') fail('官方 PatcherSDK config.xml 根节点未知')
  const installedVersion = xmlText(xmlChild(localConfig, 'ResVersion'))
  if (!isNteVersion(installedVersion)) fail('官方 PatcherSDK config.xml 缺少有效 ResVersion')
  if (compareVersions(journal.version, installedVersion) < 0) {
    fail('不允许降级到更旧的 NTE 版本')
  }
  const installedBranch = xmlChild(localConfig, 'LocalBranch')
  if (installedBranch && xmlText(installedBranch) !== journal.branch &&
      compareVersions(journal.version, installedVersion) <= 0) {
    fail('没有更新的版本时不能切换 NTE 更新分支')
  }

  const resListPath = join(journal.root, ...resListRelative.split('/'))
  const resListStat = await lstatOrNull(resListPath)
  if (!resListStat) return
  if (resListStat.isSymbolicLink() || !resListStat.isFile()) fail('官方本地 ResList.xml 不是普通文件')
  if (resListStat.size <= 0 || resListStat.size > 32 * 1024 * 1024) fail('官方本地 ResList.xml 大小无效')
  let decoded: Buffer
  try {
    decoded = decodeNteResListUnverified(await fs.readFile(resListPath), NTE_APP_ID)
  } catch (error) {
    fail('官方本地 ResList.xml 解码失败，已停止写入以保留已安装选项：' + String((error as Error).message))
  }
  try {
    const old = parseXml(decoded.toString('utf8'), 32 * 1024 * 1024)
    if (old.name !== 'ResList') fail('官方本地 ResList.xml 根节点未知，已停止写入以保留已安装选项')
  } catch (error) {
    if ((error as Error).message.includes('已停止写入')) throw error
    fail('官方本地 ResList.xml 无法解析，已停止写入以保留已安装选项：' + String((error as Error).message))
  }
  signal.throwIfAborted()
}

interface NtePublishStep {
  index: number
  action: NteCommitAction
  source: string
  destination: string
  /** The live target already holds the official bytes and needs no copy. */
  copy: boolean
  /** Size of the live target before this step, or 0 when it is missing. */
  oldSize: number
}

/**
 * Plan the remaining publish steps against the live tree. This both verifies
 * already-published recovery targets and measures the actual peak needed on
 * the game volume:
 *
 * - a live target that already matches costs nothing;
 * - a copied target needs its full size for the temporary file, while the old
 *   target still occupies space;
 * - after the rename only growth over an older target is permanent.
 *
 * Cache removal happens after the journal is gone, so cache bytes are not
 * counted as available during the transaction. Shrinking targets also earn no
 * credit: conservatively ignoring it can only make the check stricter.
 */
export function ntePublishSpacePeak(
  steps: readonly Pick<NtePublishStep, 'copy' | 'action' | 'oldSize'>[]
): number {
  let permanent = 0
  let peak = 0
  for (const step of steps) {
    if (!step.copy) continue
    const size = step.action.size
    peak = Math.max(peak, permanent + size)
    permanent += Math.max(0, size - step.oldSize)
  }
  return Math.max(peak, permanent)
}

async function planNtePublishSteps(
  root: string,
  journal: NteCommitJournal,
  signal: AbortSignal
): Promise<NtePublishStep[]> {
  const steps: NtePublishStep[] = []
  for (let index = journal.cursor; index < journal.actions.length; index++) {
    signal.throwIfAborted()
    const action = journal.actions[index]
    await assertNoNteLinks(root, action.cache)
    await assertNoNteLinks(root, action.path)
    const destination = nteTargetPath(root, action.path)
    const stat = await lstatOrNull(destination)
    if (stat && (stat.isSymbolicLink() || !stat.isFile())) {
      fail('游戏文件被链接或不是普通文件：' + action.path)
    }
    // Recovery: a crash after publish but before the cursor checkpoint is
    // accepted only when the live file itself matches the official bytes.
    const matches = stat !== null && stat.size === action.size &&
      (await md5File(destination, signal)).toLowerCase() === action.md5
    if (!matches) {
      const source = nteCachePath(root, action.md5, action.size)
      const sourceStat = await lstatOrNull(source)
      if (!sourceStat) {
        fail('更新暂存文件缺失且目标文件未完成：' + action.path)
      }
      if (sourceStat.isSymbolicLink() || !sourceStat.isFile() || sourceStat.size !== action.size) {
        fail('更新暂存文件发生变化：' + action.path)
      }
    }
    steps.push({
      index,
      action,
      source: nteCachePath(root, action.md5, action.size),
      destination,
      copy: !matches,
      oldSize: stat ? Number(stat.size) : 0
    })
  }
  return steps
}

/**
 * Apply verified cache inputs. Each destination is published independently
 * through a verified temporary file, so two targets sharing one (MD5,size)
 * cache both receive the bytes. A crash leaves the journal and cache sources
 * for the next run.
 */
export async function finishNteCommit(
  journal: NteCommitJournal,
  signal: AbortSignal,
  options: NteCommitFinishOptions = { fresh: true }
): Promise<void> {
  const root = journal.root
  signal.throwIfAborted()
  // Re-validate even an in-memory journal: only authenticated target paths and
  // cache identities may reach the publish loop.
  journal = validateJournal(root, journal)
  await assertNteOfficialChannel(root, signal)
  await assertOfficialStatePreflight(journal, signal)
  const publishRelative = `${NTE_PUBLISH_DIR}/${journal.id}`
  const publishDir = join(root, ...publishRelative.split('/'))
  const requireSpace = options.requireSpace ?? requireDiskSpace

  try {
    // Measure and verify before creating the publish directory or changing a
    // game file. This runs for a full cache and for every resume; the download
    // phase's own space estimate is not a substitute for the publish peak.
    const steps = await planNtePublishSteps(root, journal, signal)
    const peak = ntePublishSpacePeak(steps)
    // Invoke the check on every formal commit and resume, even when the
    // remaining peak is zero. `requireDiskSpace` handles the zero case itself.
    await requireSpace([{ path: publishDir, bytes: peak }])

    await ensureNteDirectory(root, publishRelative)
    await fs.rm(publishDir, { recursive: true, force: true })
    await ensureNteDirectory(root, publishRelative)

    for (const step of steps) {
      signal.throwIfAborted()
      const { action, index } = step
      // Recheck every component immediately before the write. A link planted
      // between planning and publishing must never redirect the commit.
      const destination = await ensureNteTargetFile(root, action.path)
      if (normalizedPathKey(destination) !== normalizedPathKey(step.destination)) {
        fail('更新目标路径发生变化：' + action.path)
      }

      if (!step.copy) {
        // The preflight hashed the live target. Re-confirm it did not change
        // while the remaining plan was being inspected.
        if (!await targetMatches(destination, action.size, action.md5, signal)) {
          fail('更新目标文件在提交前发生变化：' + action.path)
        }
      } else {
        const temporary = join(publishDir, `${index}-${randomUUID()}.tmp`)
        try {
          await fs.copyFile(step.source, temporary)
          const copied = await fs.lstat(temporary)
          if (!copied.isFile() || copied.size !== action.size ||
              (await md5File(temporary, signal)).toLowerCase() !== action.md5) {
            fail('更新暂存文件校验失败：' + action.path)
          }
          signal.throwIfAborted()
          await allowGameFileWrite(destination)
          await fs.rename(temporary, destination)
          const published = await fs.lstat(destination)
          if (!published.isFile() || published.size !== action.size) {
            fail('更新文件发布后校验失败：' + action.path)
          }
        } finally {
          await fs.rm(temporary, { force: true }).catch(() => undefined)
        }
      }

      journal.cursor = index + 1
      await saveJournal(journal)
      options.onProgress?.({
        done: journal.cursor,
        total: journal.actions.length,
        message: '正在应用更新…'
      })
    }
    signal.throwIfAborted()
    await writeNteOfficialState(journal, signal)
    await fs.rm(journalPath(root), { force: true })
    // All targets are now verified; the content-addressed sources are no longer
    // needed for recovery. Cleanup is best effort and never turns success into
    // failure.
    await removeNteCacheSources(root, journal.actions)
    options.onProgress?.({
      done: journal.actions.length,
      total: journal.actions.length,
      message: '更新完成'
    })
  } finally {
    // Cleanup also runs when planning/space checks failed before the publish
    // directory was validated. Never let a planted link redirect this removal.
    try {
      await assertNoNteLinks(root, publishRelative)
      await fs.rm(publishDir, { recursive: true, force: true })
    } catch {
      /* leave an unexpected/linked work path untouched */
    }
  }
}

function cloneElement(element: XmlElement): XmlElement {
  return {
    name: element.name,
    attributes: element.attributes.map(([name, value]) => [name, value]),
    children: element.children.map(cloneElement),
    text: element.text
  }
}

async function buildLocalManifestXml(journal: NteCommitJournal, manifest: NteManifest): Promise<string> {
  const targetRoot = parseXml(journal.manifestXml, 32 * 1024 * 1024)
  if (targetRoot.name !== 'ResList') fail('官方资源清单根节点未知')
  const root: XmlElement = {
    name: 'ResList',
    attributes: targetRoot.attributes.map(([name, value]) => [name, value]),
    children: [],
    text: ''
  }
  setXmlAttribute(root, 'version', journal.version)
  for (const entry of [...manifest.files].sort((left, right) => left.path.localeCompare(right.path))) {
    const path = await ensureNteTargetFile(journal.root, entry.path)
    const stat = await fs.lstat(path)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== entry.size) {
      fail('已安装游戏文件与资源清单不符：' + entry.path)
    }
    const node: XmlElement = { name: 'Res', attributes: [], children: [], text: '' }
    setXmlAttribute(node, 'filename', entry.path)
    setXmlAttribute(node, 'filesize', String(entry.size))
    setXmlAttribute(node, 'md5', entry.md5)
    setXmlAttribute(node, 'timestamp', String(Math.floor(stat.mtimeMs / 1000)))
    root.children.push(node)
  }

  // The official SDK's optional BaseVersion sections are owned by the game and
  // are never downloaded or deleted here. Legacy ResList.xml files use the
  // PatcherXML0 envelope, so read them through the existing public decoder.
  // A present-but-unreadable record must stop the rewrite: silently dropping
  // BaseVersion would unregister the user's installed optional content.
  const oldRelative = `${NTE_SDK_DIR}/ResList.xml`
  await assertNoNteLinks(journal.root, oldRelative)
  const oldPath = join(journal.root, ...oldRelative.split('/'))
  const oldStat = await lstatOrNull(oldPath)
  if (oldStat) {
    if (oldStat.isSymbolicLink() || !oldStat.isFile()) fail('官方本地 ResList.xml 被链接或不是普通文件')
    if (oldStat.size <= 0 || oldStat.size > 32 * 1024 * 1024) fail('官方本地 ResList.xml 大小无效')
    const encoded = await fs.readFile(oldPath)
    let decoded: Buffer
    try {
      decoded = decodeNteResListUnverified(encoded, NTE_APP_ID)
    } catch (error) {
      fail('官方本地 ResList.xml 解码失败，已停止写入以保留已安装选项：' + String((error as Error).message))
    }
    let old: XmlElement
    try {
      old = parseXml(decoded.toString('utf8'), 32 * 1024 * 1024)
    } catch (error) {
      fail('官方本地 ResList.xml 无法解析，已停止写入以保留已安装选项：' + String((error as Error).message))
    }
    if (old.name !== 'ResList') fail('官方本地 ResList.xml 根节点未知，已停止写入以保留已安装选项')
    for (const child of old.children) {
      if (child.name === 'BaseVersion') root.children.push(cloneElement(child))
    }
  }
  return serializeXml(root)
}

/**
 * Write the official PatcherSDK config.xml. `count` is the number of verified
 * files from the authenticated target ResList: its direct `Res` nodes plus
 * `Package/Pak/Entry` files, excluding optional `BaseVersion` sections. The
 * official config.xml only records that number in `ResCount`; unlike a ResList
 * it has no per-file `Res` nodes of its own.
 */
async function buildOfficialConfigXml(journal: NteCommitJournal, localXml: string, count: number): Promise<string> {
  if (!Number.isSafeInteger(count) || count < 0 || count > 1_000_000) fail('官方 ResCount 无效')
  const local = parseXml(localXml, 4 * 1024 * 1024)
  const release = parseNteReleaseConfig(journal.releaseXml)
  if (local.name !== 'config') fail('官方 PatcherSDK config.xml 根节点未知')
  if (release.version !== journal.version || release.listHash !== journal.listHash) {
    fail('官方版本配置与更新目标不一致')
  }
  const installed = xmlText(xmlChild(local, 'ResVersion'))
  if (!isNteVersion(installed)) fail('本地 config.xml 缺少有效 ResVersion')
  if (compareVersions(journal.version, installed) < 0) fail('不允许降级到更旧的 NTE 版本')
  const branchNode = xmlChild(local, 'LocalBranch')
  if (branchNode && xmlText(branchNode) !== journal.branch && compareVersions(journal.version, installed) <= 0) {
    fail('没有更新的版本时不能切换 NTE 更新分支')
  }
  const localBranch = branchNode ?? ensureXmlChild(local, 'LocalBranch')
  setXmlText(localBranch, journal.branch)
  setXmlText(ensureXmlChild(local, 'ResVersion'), journal.version)
  setXmlText(ensureXmlChild(local, 'ResSize'), String(release.resSize))
  setXmlText(ensureXmlChild(local, 'ResCount'), String(count))
  const releaseRoot = parseXml(journal.releaseXml, 2 * 1024 * 1024)
  const preBranch = xmlText(xmlChild(releaseRoot, 'PreReleaseBranch'))
  const preVersion = xmlText(xmlChild(releaseRoot, 'PreReleaseVersion'))
  removeXmlChildren(local, 'PreReleaseBranch')
  removeXmlChildren(local, 'PreReleaseVersion')
  if (isNteBranch(preBranch) && isNteVersion(preVersion)) {
    setXmlText(ensureXmlChild(local, 'PreReleaseBranch'), preBranch)
    setXmlText(ensureXmlChild(local, 'PreReleaseVersion'), preVersion)
  }
  const extra = ensureXmlChild(local, 'Extra')
  setXmlText(ensureXmlChild(extra, 'listHash'), release.listHash)
  setXmlText(ensureXmlChild(extra, 'diffHash'), release.diffHash)
  setXmlText(ensureXmlChild(local, 'RemoteContent'), encodeNteRemoteContent(journal.releaseXml))
  return serializeXml(local)
}

/** Write the official SDK version/resource state last. */
async function writeNteOfficialState(journal: NteCommitJournal, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  await assertNteOfficialChannel(journal.root, signal)
  assertNoUnsupportedOfficialAuthority(journal.releaseXml, '官方版本配置')
  const manifest = manifestFromNteXml(journal.manifestXml, journal.version, journal.listHash)
  const configRelative = `${NTE_SDK_DIR}/config.xml`
  const resListRelative = `${NTE_SDK_DIR}/ResList.xml`
  await assertNoNteLinks(journal.root, configRelative)
  await assertNoNteLinks(journal.root, resListRelative)
  const configPath = join(journal.root, ...configRelative.split('/'))
  const resListPath = join(journal.root, ...resListRelative.split('/'))
  const configStat = await lstatOrNull(configPath)
  if (!configStat || configStat.isSymbolicLink() || !configStat.isFile()) {
    fail('官方 PatcherSDK config.xml 不是普通文件')
  }
  if (configStat.size <= 0 || configStat.size > 2 * 1024 * 1024) fail('官方 PatcherSDK config.xml 大小无效')
  const oldConfigBytes = await fs.readFile(configPath)
  const localConfig = oldConfigBytes.toString('utf8')
  assertNoUnsupportedOfficialAuthority(localConfig, '本地官方 config.xml')
  const localManifest = await buildLocalManifestXml(journal, manifest)
  const encodedManifest = encodeNteResList(localManifest, NTE_APP_ID)
  // config.xml records the verified file count only; it has no Res nodes. The
  // authenticated target ResList already provides the official count (direct
  // Res plus Package/Pak/Entry, excluding optional BaseVersion).
  const nextConfig = await buildOfficialConfigXml(journal, localConfig, manifest.files.length)

  const oldManifestStat = await lstatOrNull(resListPath)
  let oldManifestBytes: Buffer | null = null
  if (oldManifestStat) {
    if (oldManifestStat.isSymbolicLink() || !oldManifestStat.isFile()) {
      fail('官方本地 ResList.xml 不是普通文件')
    }
    if (oldManifestStat.size <= 0 || oldManifestStat.size > 32 * 1024 * 1024) {
      fail('官方本地 ResList.xml 大小无效')
    }
    oldManifestBytes = await fs.readFile(resListPath)
  }

  const backupRelative = `${NTE_BACKUP_DIR}/${Date.now()}-${journal.id.slice(0, 8)}`
  const backupRoot = await ensureNteDirectory(journal.root, backupRelative)
  if (!isUnderDirectory(journal.root, backupRoot)) fail('NTE 状态备份目录越出游戏目录')
  await fs.copyFile(configPath, join(backupRoot, 'config.xml'))
  if (oldManifestBytes) await fs.copyFile(resListPath, join(backupRoot, 'ResList.xml'))

  let manifestWritten = false
  let configWritten = false
  try {
    signal.throwIfAborted()
    await allowGameFileWrite(resListPath)
    await writeFileAtomic(resListPath, encodedManifest)
    manifestWritten = true
    signal.throwIfAborted()
    await allowGameFileWrite(configPath)
    await writeFileAtomic(configPath, nextConfig)
    configWritten = true

    const check = parseXml((await fs.readFile(configPath)).toString('utf8'), 2 * 1024 * 1024)
    if (xmlText(xmlChild(check, 'ResVersion')) !== journal.version ||
        xmlText(xmlChild(check, 'ResCount')) !== String(manifest.files.length)) {
      fail('官方版本状态写入后校验失败')
    }
    const checkManifest = parseNteResList(
      decodeNteResListUnverified(await fs.readFile(resListPath), NTE_APP_ID).toString('utf8'),
      journal.version
    )
    if (checkManifest.files.length !== manifest.files.length) {
      fail('官方资源状态写入后校验失败')
    }
  } catch (error) {
    // Keep the old official state valid when the two-file commit cannot be
    // completed. The journal stays so a later attempt can resume.
    try {
      if (configWritten) {
        await allowGameFileWrite(configPath)
        await writeFileAtomic(configPath, oldConfigBytes)
      }
      if (manifestWritten) {
        if (oldManifestBytes) {
          await allowGameFileWrite(resListPath)
          await writeFileAtomic(resListPath, oldManifestBytes)
        } else {
          await fs.rm(resListPath, { force: true })
        }
      }
    } catch (rollbackError) {
      fail('官方状态写入失败，恢复旧状态也失败：' +
        String((error as Error).message) + '；' + String((rollbackError as Error).message) +
        '；旧状态备份：' + backupRoot)
    }
    throw error
  }
}
