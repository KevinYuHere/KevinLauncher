import { promises as fs } from 'node:fs'
import type { Stats } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import type { UpdateStatus } from '@shared/types'
import { openJsonStore } from '../services/jsonStore'
import { writeFileAtomic } from '../services/atomicFile'
import { md5File } from '../services/hash'
import { realDirectoryPath, isFileSystemRoot } from '../services/directoryPath'
import { ProcessTree, canonicalExecutable, type ProcInfo } from '../services/processTree'
import {
  NTE_APP_ID,
  NTE_MD5_RE,
  decodeNteResListUnverified,
  isNteBranch,
  isNteMd5,
  isNteVersion,
  normalizeNteRelativePath,
  parseNteResList,
  type NteFileEntry,
  type NteManifest
} from './nteProtocol'
import { parseXml, xmlChild, xmlText } from './nteXml'

export const NTE_GAME_EXE = 'Client/WindowsNoEditor/HT/Binaries/Win64/HTGame.exe'
export const NTE_LAUNCHER_EXE = 'NTELauncher.exe'
export const NTE_SDK_DIR = 'NTELauncher/UserData/Patcher/PatcherSDK'
export const NTE_WORK_DIR = '.kl-nte'
export const NTE_CACHE_DIR = `${NTE_WORK_DIR}/cache`
export const NTE_COMMIT_JOURNAL = `${NTE_WORK_DIR}/commit.json`
export const NTE_BACKUP_DIR = `${NTE_WORK_DIR}/backup`
/**
 * Launcher-owned channel file. The 2026-12-02 owner-supplied installation
 * observation records Bilibili as `publish_ob_B`/`serialNumber2`; the official
 * CN source publishes `publish_ob`. Only these non-secret channel tokens are
 * read, never account values or credentials.
 */
export const NTE_CONFIG_INI = 'NTELauncher/Config/Config.ini'

export type NteChannel = 'official' | 'bilibili' | 'overseas' | 'unknown'

export interface NteChannelIdentity {
  channel: NteChannel
  /** Short non-secret description used in diagnostics. */
  evidence: string
}

export interface NteInstall {
  root: string
  version: string
  configPath: string
  configXml: string
  gameExe: string
  launcherExe: string
  hasLauncher: boolean
  /** Verified launcher channel; official CN installations are publish_ob. */
  channel: NteChannel
}

export interface NteLocalManifest {
  manifest: NteManifest
  xml: string
  /**
   * Last write time of the official ResList.xml that supplied this record.
   * Used only as provenance: a live file written after it is hashed instead of
   * being reused on the strength of an older same-size/same-MD5 record.
   */
  mtimeMs?: number
}

export interface NtePredownloadRecord {
  version: string
  branch: string
  listHash: string
  totalBytes: number
  count: number
  completedAt: string
}

export interface NteState {
  schema: 1
  directory: string
  predownload: NtePredownloadRecord | null
}

export interface NteStateLoad {
  state: NteState
  writable: boolean
}

export interface NtePlan {
  changed: NteFileEntry[]
  unchanged: number
  changedBytes: number
  localManifestMissing: boolean
  /** Live same-size files whose bytes were read to decide reuse. */
  hashedFiles: number
}

export interface NtePlanOptions {
  /**
   * Explicit integrity check: hash every same-size live file even when the
   * installed manifest record agrees. Normal update/pre-download leaves this
   * false and hashes only ambiguous or provably newer candidates.
   */
  verify?: boolean
  /**
   * Aggregate checking progress over target files, not per-file byte ratios.
   * Values only increase while the plan runs, so a caller can keep one phase
   * bar monotonic until it explicitly starts downloading.
   */
  onProgress?: (done: number, total: number) => void
}

function fail(reason: string): never {
  throw new Error(reason)
}

export function normalizedPathKey(path: string): string {
  return path.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
}

export function isUnderDirectory(root: string, candidate: string): boolean {
  const base = normalizedPathKey(root)
  const value = normalizedPathKey(candidate)
  return value === base || value.startsWith(base + '\\')
}

export function nteWorkPath(root: string): string {
  return join(root, ...NTE_WORK_DIR.split('/'))
}

export function nteCachePath(root: string, md5: string, size: number): string {
  if (!isNteMd5(md5) || !Number.isSafeInteger(size) || size < 0) fail('缓存文件身份无效')
  return join(root, ...NTE_CACHE_DIR.split('/'), `${md5.toLowerCase()}.${size}`)
}

export function nteCacheRelativePath(md5: string, size: number): string {
  if (!isNteMd5(md5) || !Number.isSafeInteger(size) || size < 0) fail('缓存文件身份无效')
  return `${NTE_CACHE_DIR}/${md5.toLowerCase()}.${size}`
}

export function nteTargetPath(root: string, relative: string): string {
  return join(root, ...normalizeNteRelativePath(relative, '游戏文件').split('/'))
}

async function lstatOrNull(path: string): Promise<Stats | null> {
  try {
    return await fs.lstat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/**
 * Decode the launcher INI without guessing arbitrary text. The channel tokens
 * are ASCII, so a NUL pattern is enough to accept BOM-less UTF-16LE files.
 */
function decodeNteIni(data: Buffer): string {
  if (data.length >= 2 && data[0] === 0xff && data[1] === 0xfe) {
    if (data.length % 2 !== 0) fail('NTE 启动器渠道配置编码无效')
    return data.subarray(2).toString('utf16le')
  }
  if (data.length >= 2 && data[0] === 0xfe && data[1] === 0xff) {
    const swapped = Buffer.from(data.subarray(2))
    if (swapped.length % 2 !== 0) fail('NTE 启动器渠道配置编码无效')
    swapped.swap16()
    return swapped.toString('utf16le')
  }
  let text = data
  if (text.length >= 3 && text[0] === 0xef && text[1] === 0xbb && text[2] === 0xbf) {
    text = text.subarray(3)
  }
  if (text.length >= 4 && text.length % 2 === 0) {
    const sample = Math.min(text.length, 512)
    let zeros = 0
    for (let index = 1; index < sample; index += 2) if (text[index] === 0) zeros++
    if (zeros >= Math.max(4, Math.floor(sample / 8))) return text.toString('utf16le')
  }
  return text.toString('utf8')
}

/**
 * Identify the installed launcher channel from key/value evidence only. The
 * official CN source publishes `publish_ob`; Bilibili installs carry
 * `publish_ob_B`/`serialNumber2` and overseas installs use other launcher
 * trees or `publish_PC`. An unrecognized file is never assumed to be official.
 */
export function parseNteChannelConfig(text: string): NteChannelIdentity {
  const sections: string[] = []
  const keys: string[] = []
  const values: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith(';') || line.startsWith('#')) continue
    if (/^\[[^\]]*\]$/.test(line)) {
      sections.push(line.toLowerCase())
      continue
    }
    const separator = line.indexOf('=')
    if (separator <= 0) continue
    const key = line.slice(0, separator).trim().toLowerCase()
    let value = line.slice(separator + 1).trim()
    if (value.length >= 2 &&
        ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1)
    }
    keys.push(key)
    values.push(value.toLowerCase())
  }
  const all = sections.join('\n') + '\n' + keys.join('\n') + '\n' + values.join('\n')
  if (/(?:^|[^a-z0-9_])publish_ob[_-]?b(?:[^a-z0-9_]|$)/i.test(all) ||
      /serialnumber2(?:[^a-z0-9]|$)/i.test(all)) {
    return { channel: 'bilibili', evidence: 'publish_ob_B/serialNumber2' }
  }
  if (/(?:^|[^a-z0-9_])publish_(?:pc|ob[_-](?:global|tw|overseas))(?:[^a-z0-9_]|$)/i.test(all) ||
      /nteglobal|ntetw|ntecdn|perfectworld\.com|iwplay/i.test(all)) {
    return { channel: 'overseas', evidence: 'overseas launcher configuration' }
  }
  if (values.some((value) => /(?:^|[^a-z0-9_])publish_ob(?:[^a-z0-9_]|$)/.test(value)) ||
      sections.some((section) => section.replace(/^\[|\]$/g, '').trim() === 'publish_ob') ||
      keys.some((key) => key.startsWith('serialnumber') && !key.includes('2'))) {
    return { channel: 'official', evidence: 'publish_ob' }
  }
  return {
    channel: 'unknown',
    evidence: keys.length > 0 ? 'no official CN channel marker' : 'empty or unsupported Config.ini'
  }
}

async function readNteChannelIdentity(root: string, signal?: AbortSignal): Promise<NteChannelIdentity> {
  signal?.throwIfAborted()
  await assertNoNteLinks(root, NTE_CONFIG_INI)
  const path = join(root, ...NTE_CONFIG_INI.split('/'))
  let stat: Stats
  try {
    stat = await fs.lstat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { channel: 'unknown', evidence: 'NTELauncher/Config/Config.ini missing' }
    }
    throw error
  }
  if (stat.isSymbolicLink() || !stat.isFile()) fail('NTE 启动器渠道配置不是普通文件')
  if (stat.size <= 0 || stat.size > 1024 * 1024) fail('NTE 启动器渠道配置大小无效')
  signal?.throwIfAborted()
  return parseNteChannelConfig(decodeNteIni(await fs.readFile(path)))
}

function channelFailure(identity: NteChannelIdentity): string {
  if (identity.channel === 'bilibili') {
    return '检测到 NTE B 服安装（publish_ob_B / serialNumber2）。本更新器只支持国服官方渠道，不会写入任何游戏文件；请使用 B 服启动器更新。'
  }
  if (identity.channel === 'overseas') {
    return '检测到 NTE 国际服/港澳台服安装。本更新器只支持国服官方渠道（publish_ob），不会写入任何游戏文件；请使用对应官方启动器更新。'
  }
  return '无法确认 NTE 国服官方渠道（NTELauncher/Config/Config.ini 缺失或未包含 publish_ob）。为避免覆盖错误渠道，已停止写入；请先用官方启动器修复安装，或切换回国服后重试。'
}

/** Refuse any game write until the launcher channel is proven official CN. */
export async function assertNteOfficialChannel(root: string, signal?: AbortSignal): Promise<void> {
  const identity = await readNteChannelIdentity(root, signal)
  if (identity.channel !== 'official') fail(channelFailure(identity))
}

/** Reject symlinks/junctions anywhere on an existing path component. */
export async function assertNoNteLinks(root: string, relative: string): Promise<void> {
  const parts = normalizeNteRelativePath(relative, '路径').split('/')
  let current = root
  for (const part of parts) {
    current = join(current, part)
    const stat = await lstatOrNull(current)
    if (!stat) return
    if (stat.isSymbolicLink()) fail('游戏目录包含链接，已阻止更新写入：' + relative)
  }
}

/** Create directories one component at a time and prove the result stays under root. */
export async function ensureNteDirectory(root: string, relative: string): Promise<string> {
  const parts = relative ? normalizeNteRelativePath(relative, '目录').split('/') : []
  let current = root
  for (const part of parts) {
    current = join(current, part)
    const stat = await lstatOrNull(current)
    if (stat) {
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        fail('更新工作目录包含链接或非目录：' + relative)
      }
      continue
    }
    await fs.mkdir(current)
  }
  const real = await fs.realpath(current)
  if (!isUnderDirectory(root, real)) fail('更新工作目录越出游戏目录：' + relative)
  return current
}

/** Validate and prepare the destination file, refusing links and non-files. */
export async function ensureNteTargetFile(root: string, relative: string): Promise<string> {
  const normalized = normalizeNteRelativePath(relative, '游戏文件')
  const parts = normalized.split('/')
  if (parts.length > 1) await ensureNteDirectory(root, parts.slice(0, -1).join('/'))
  const target = join(root, ...parts)
  if (!isUnderDirectory(root, target)) fail('游戏文件路径越出游戏目录')
  const stat = await lstatOrNull(target)
  if (stat && (stat.isSymbolicLink() || !stat.isFile())) fail('游戏文件被链接或不是普通文件：' + relative)
  return target
}

export async function readNteInstall(directory: string, signal?: AbortSignal): Promise<NteInstall> {
  signal?.throwIfAborted()
  if (!isAbsolute(directory)) fail('游戏目录必须是绝对路径')
  const root = await realDirectoryPath(resolve(directory))
  if (isFileSystemRoot(root)) fail('不能更新磁盘根目录')
  const rootStat = await fs.stat(root)
  if (!rootStat.isDirectory()) fail('游戏目录不是目录')
  const gameExe = join(root, ...NTE_GAME_EXE.split('/'))
  await assertNoNteLinks(root, NTE_GAME_EXE)
  const gameStat = await lstatOrNull(gameExe)
  if (!gameStat || !gameStat.isFile() || gameStat.isSymbolicLink()) {
    fail('无法识别 NTE 客户端：缺少 Client/WindowsNoEditor/HT/Binaries/Win64/HTGame.exe')
  }
  const launcherExe = join(root, NTE_LAUNCHER_EXE)
  await assertNoNteLinks(root, NTE_LAUNCHER_EXE)
  const launcherStat = await lstatOrNull(launcherExe)
  if (launcherStat && (launcherStat.isSymbolicLink() || !launcherStat.isFile())) {
    fail('游戏根目录的 NTELauncher.exe 不是普通文件')
  }
  for (const marker of ['NTEGlobalGame.exe', 'NTETWGame.exe', 'NTEGlobalLauncher.exe', 'NTETWLauncher.exe']) {
    if (await lstatOrNull(join(root, marker))) {
      fail(channelFailure({ channel: 'overseas', evidence: marker }))
    }
  }

  // HTGame.exe plus a ResVersion is not enough: the same layout is used by
  // Bilibili and possibly overseas channels. Known non-CN channels are rejected
  // here; an unrecognized channel stays readable but cannot be written.
  const channel = await readNteChannelIdentity(root, signal)
  if (channel.channel === 'bilibili' || channel.channel === 'overseas') fail(channelFailure(channel))

  const configRelative = `${NTE_SDK_DIR}/config.xml`
  await assertNoNteLinks(root, configRelative)
  const configPath = join(root, ...configRelative.split('/'))
  let configStat
  try {
    configStat = await fs.lstat(configPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      fail('无法识别已安装版本：缺少 NTELauncher/UserData/Patcher/PatcherSDK/config.xml')
    }
    throw error
  }
  if (!configStat.isFile() || configStat.isSymbolicLink() || configStat.size > 2 * 1024 * 1024) {
    fail('官方 PatcherSDK config.xml 无效')
  }
  const configXml = await fs.readFile(configPath, 'utf8')
  let configRoot
  try {
    configRoot = parseXml(configXml, 2 * 1024 * 1024)
  } catch {
    fail('官方 PatcherSDK config.xml 无法解析')
  }
  if (configRoot.name !== 'config') fail('官方 PatcherSDK config.xml 根节点未知')
  const version = xmlText(xmlChild(configRoot, 'ResVersion'))
  if (!isNteVersion(version)) fail('官方 PatcherSDK config.xml 缺少有效 ResVersion')
  signal?.throwIfAborted()
  return {
    root,
    version,
    configPath,
    configXml,
    gameExe,
    launcherExe,
    hasLauncher: launcherStat !== null,
    channel: channel.channel
  }
}

/** Read the official local installed manifest, if present and usable. */
export async function readLocalNteManifest(
  install: NteInstall,
  signal?: AbortSignal
): Promise<NteLocalManifest | null> {
  const relative = `${NTE_SDK_DIR}/ResList.xml`
  await assertNoNteLinks(install.root, relative)
  const path = join(install.root, ...relative.split('/'))
  let stat
  try {
    stat = await fs.lstat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  if (!stat.isFile() || stat.isSymbolicLink()) fail('官方本地 ResList.xml 被链接或不是普通文件')
  if (stat.size > 32 * 1024 * 1024) return null
  try {
    const encoded = await fs.readFile(path)
    const xml = decodeNteResListUnverified(encoded, NTE_APP_ID).toString('utf8')
    const manifest = parseNteResList(xml, install.version)
    return { manifest, xml, mtimeMs: stat.mtimeMs }
  } catch (error) {
    if (signal?.aborted) throw signal.reason ?? error
    return null
  }
}

export function nteStateFile(root: string): string {
  return join(root, ...NTE_WORK_DIR.split('/'), 'state.json')
}

export async function loadNteState(root: string): Promise<NteStateLoad> {
  const file = nteStateFile(root)
  const opened = await openJsonStore<unknown>(file, () => null, 'NTE update state')
  const empty: NteState = { schema: 1, directory: root, predownload: null }
  if (!opened.data || typeof opened.data !== 'object') return { state: empty, writable: opened.writable }
  const raw = opened.data as Record<string, unknown>
  if (raw.schema !== 1 || typeof raw.directory !== 'string' ||
      normalizedPathKey(raw.directory) !== normalizedPathKey(root)) {
    return { state: empty, writable: opened.writable }
  }
  let predownload: NtePredownloadRecord | null = null
  if (raw.predownload && typeof raw.predownload === 'object' && !Array.isArray(raw.predownload)) {
    const value = raw.predownload as Record<string, unknown>
    if (isNteVersion(value.version) && isNteBranch(value.branch) &&
        typeof value.listHash === 'string' && NTE_MD5_RE.test(value.listHash) &&
        Number.isSafeInteger(value.totalBytes) && (value.totalBytes as number) >= 0 &&
        Number.isSafeInteger(value.count) && (value.count as number) >= 0 &&
        typeof value.completedAt === 'string') {
      predownload = {
        version: value.version,
        branch: value.branch,
        listHash: value.listHash.toLowerCase(),
        totalBytes: value.totalBytes as number,
        count: value.count as number,
        completedAt: value.completedAt
      }
    }
  }
  return { state: { schema: 1, directory: root, predownload }, writable: opened.writable }
}

export async function saveNteState(state: NteState): Promise<void> {
  await ensureNteDirectory(state.directory, NTE_WORK_DIR)
  await writeFileAtomic(nteStateFile(state.directory), JSON.stringify(state))
}

export async function clearNtePredownload(root: string): Promise<void> {
  const loaded = await loadNteState(root)
  if (!loaded.writable) return
  await saveNteState({
    schema: 1,
    directory: root,
    predownload: null
  })
}

export interface NteCacheStatus {
  /**
   * True only after a full MD5 pass against the official manifest has been
   * recorded for the current file. A same-size placeholder is not complete.
   */
  complete: boolean
  /** Expected-size cache file exists; its bytes may still need hashing. */
  present?: boolean
  /** A verification marker matches the current file. */
  verified?: boolean
  /** Expected-size cache without a matching verification marker. */
  pendingVerification?: boolean
  partialBytes: number
}

interface NteCacheMarker {
  schema: 1
  md5: string
  size: number
  mtimeMs: number
  ctimeMs: number
  ino: string
}

async function writeNteCacheMarker(
  cache: string,
  entry: Pick<NteFileEntry, 'md5' | 'size'>,
  stat: Stats
): Promise<void> {
  await writeFileAtomic(cache + '.verified', JSON.stringify({
    schema: 1,
    md5: entry.md5.toLowerCase(),
    size: entry.size,
    mtimeMs: stat.mtimeMs,
    ctimeMs: stat.ctimeMs,
    ino: String(stat.ino)
  } satisfies NteCacheMarker))
}

async function nteCacheMarkerMatches(
  cache: string,
  entry: Pick<NteFileEntry, 'md5' | 'size'>,
  stat: Stats
): Promise<boolean> {
  const markerPath = cache + '.verified'
  const markerStat = await lstatOrNull(markerPath)
  if (!markerStat) return false
  if (markerStat.isSymbolicLink() || !markerStat.isFile() || markerStat.size > 4096) return false
  let value: unknown
  try {
    value = JSON.parse(await fs.readFile(markerPath, 'utf8'))
  } catch {
    return false
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const marker = value as Partial<NteCacheMarker>
  return marker.schema === 1 && marker.md5 === entry.md5.toLowerCase() &&
    marker.size === entry.size && marker.mtimeMs === stat.mtimeMs &&
    marker.ctimeMs === stat.ctimeMs && marker.ino === String(stat.ino)
}

/**
 * Cheap cache probe: no file is hashed here. `verified` only reflects a marker
 * written by the cancellable verification phase, so the UI can show
 * "pending verification" separately from a measured pass.
 */
export async function nteCacheStatus(
  root: string,
  entry: Pick<NteFileEntry, 'md5' | 'size'>
): Promise<NteCacheStatus> {
  const path = nteCachePath(root, entry.md5, entry.size)
  const stat = await lstatOrNull(path)
  if (stat && (stat.isSymbolicLink() || !stat.isFile())) fail('更新缓存被链接或不是普通文件')
  if (stat && stat.size === entry.size) {
    const verified = await nteCacheMarkerMatches(path, entry, stat)
    return {
      complete: verified,
      present: true,
      verified,
      pendingVerification: !verified,
      partialBytes: entry.size
    }
  }
  const partial = await lstatOrNull(path + '.part')
  if (partial && (partial.isSymbolicLink() || !partial.isFile())) fail('更新缓存分片被链接或不是普通文件')
  return {
    complete: false,
    present: false,
    verified: false,
    pendingVerification: false,
    partialBytes: partial && partial.size <= entry.size ? partial.size : 0
  }
}

export type NteCacheVerifyState = 'verified' | 'missing' | 'corrupt'

export interface NteCacheVerification {
  state: NteCacheVerifyState
  partialBytes: number
}

/**
 * Record a pass only for a caller that already hash-verified this exact cache
 * write (for example the downloader after its final MD5 check). It does not
 * hash; use `verifyNteCacheEntry` when the bytes are unproven.
 */
export async function markNteCacheVerified(
  root: string,
  entry: Pick<NteFileEntry, 'md5' | 'size'>,
  signal?: AbortSignal
): Promise<boolean> {
  const cache = nteCachePath(root, entry.md5, entry.size)
  const stat = await lstatOrNull(cache)
  if (!stat) return false
  if (stat.isSymbolicLink() || !stat.isFile()) fail('更新缓存被链接或不是普通文件')
  if (stat.size !== entry.size) return false
  signal?.throwIfAborted()
  await writeNteCacheMarker(cache, entry, stat)
  return true
}

/**
 * Hash one cache file against the official manifest, remove a corrupt one so a
 * later download can repair it, and record the pass with a marker. This is a
 * detailed task, never part of idle/home-page scans.
 */
export async function verifyNteCacheEntry(
  root: string,
  entry: Pick<NteFileEntry, 'md5' | 'size'>,
  signal: AbortSignal
): Promise<NteCacheVerification> {
  const cache = nteCachePath(root, entry.md5, entry.size)
  const marker = cache + '.verified'
  const stat = await lstatOrNull(cache)
  if (!stat) {
    const status = await nteCacheStatus(root, entry)
    return { state: 'missing', partialBytes: status.partialBytes }
  }
  if (stat.isSymbolicLink() || !stat.isFile()) fail('更新缓存被链接或不是普通文件')
  if (stat.size !== entry.size) {
    await fs.rm(cache, { force: true })
    await fs.rm(marker, { force: true })
    return { state: 'corrupt', partialBytes: 0 }
  }
  const digest = (await md5File(cache, signal)).toLowerCase()
  signal.throwIfAborted()
  if (digest !== entry.md5.toLowerCase()) {
    await fs.rm(cache, { force: true })
    await fs.rm(marker, { force: true })
    return { state: 'corrupt', partialBytes: 0 }
  }
  const after = await fs.lstat(cache)
  if (!after.isFile() || after.size !== entry.size || after.mtimeMs !== stat.mtimeMs ||
      after.ctimeMs !== stat.ctimeMs || String(after.ino) !== String(stat.ino)) {
    return { state: 'corrupt', partialBytes: 0 }
  }
  await writeNteCacheMarker(cache, entry, after)
  return { state: 'verified', partialBytes: entry.size }
}

/** Hash-verify every entry without a valid marker; stop at the first failure. */
export async function verifyNteCacheFiles(
  root: string,
  entries: readonly NteFileEntry[],
  signal: AbortSignal,
  onProgress?: (done: number, total: number) => void
): Promise<boolean> {
  let done = 0
  for (const entry of entries) {
    signal.throwIfAborted()
    const status = await nteCacheStatus(root, entry)
    if (!status.verified) {
      const result = await verifyNteCacheEntry(root, entry, signal)
      if (result.state !== 'verified') return false
    }
    done++
    onProgress?.(done, entries.length)
  }
  return true
}

/** Marker-only completion check; detailed callers use verifyNteCacheFiles. */
export async function nteCacheFilesComplete(
  root: string,
  entries: readonly NteFileEntry[],
  signal?: AbortSignal
): Promise<boolean> {
  for (const entry of entries) {
    signal?.throwIfAborted()
    if (!(await nteCacheStatus(root, entry)).verified) return false
  }
  return true
}

function localRecordMap(local: NteLocalManifest | null): Map<string, { size: number; md5: string }> {
  return new Map(
    (local?.manifest.files ?? []).map((file) => [
      file.path.toLowerCase(),
      { size: file.size, md5: file.md5.toLowerCase() }
    ])
  )
}

/**
 * Cheap estimate for update: metadata/size checks only, never hashes the whole
 * installation. A same-size file whose local manifest record differs is counted
 * as pending (conservative).
 */
export async function estimateNtePlan(
  root: string,
  target: NteManifest,
  local: NteLocalManifest | null,
  signal?: AbortSignal
): Promise<NtePlan> {
  const records = localRecordMap(local)
  const changed: NteFileEntry[] = []
  let unchanged = 0
  let changedBytes = 0
  for (const entry of target.files) {
    signal?.throwIfAborted()
    const known = records.get(entry.path.toLowerCase())
    const targetPath = nteTargetPath(root, entry.path)
    const stat = await lstatOrNull(targetPath)
    if (stat && (stat.isSymbolicLink() || !stat.isFile())) fail('游戏文件被链接或不是普通文件：' + entry.path)
    const same = stat !== null && stat.size === entry.size && known?.size === entry.size &&
      known.md5 === entry.md5.toLowerCase()
    if (same) unchanged++
    else {
      changed.push(entry)
      changedBytes += entry.size
    }
  }
  return {
    changed,
    unchanged,
    changedBytes,
    localManifestMissing: local === null,
    hashedFiles: 0
  }
}

/** Timestamp proving when the installed official manifest was recorded. */
function manifestProvenanceTime(local: NteLocalManifest | null): number | null {
  const value = local?.mtimeMs
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

/**
 * A live file written after the installed ResList.xml cannot be covered by that
 * record. The two-second slack tolerates coarse filesystem timestamp
 * granularity; ordinary installs write game files before their new ResList.xml,
 * so they keep the metadata-only fast path.
 */
function newerThanManifest(stat: Stats, manifestMtimeMs: number | null): boolean {
  return manifestMtimeMs !== null && stat.mtimeMs > manifestMtimeMs + 2000
}

/**
 * Plan an explicit update/pre-download. The normal path mirrors the official
 * patcher's metadata comparison: a live ordinary file is reused without reading
 * it when the installed manifest records the same path/size/MD5 and the live
 * size agrees. Same-size candidates the manifest cannot prove are hashed
 * selectively, so content already equal to the target is not downloaded twice.
 *
 * `verify` forces a full same-size pass for explicit integrity checks or when
 * the caller cannot supply a real version-matched manifest. Missing files and
 * wrong-size files always need a download and are never hashed here.
 */
export async function planNteTarget(
  root: string,
  target: NteManifest,
  local: NteLocalManifest | null,
  signal: AbortSignal,
  options: NtePlanOptions = {}
): Promise<NtePlan> {
  const records = localRecordMap(local)
  const provenance = manifestProvenanceTime(local)
  const changed: NteFileEntry[] = []
  let unchanged = 0
  let changedBytes = 0
  let hashedFiles = 0
  let done = 0
  const totalFiles = target.files.length
  for (const entry of target.files) {
    signal.throwIfAborted()
    const targetPath = nteTargetPath(root, entry.path)
    const stat = await lstatOrNull(targetPath)
    if (stat && (stat.isSymbolicLink() || !stat.isFile())) fail('游戏文件被链接或不是普通文件：' + entry.path)
    let reuse = false
    if (stat && stat.size === entry.size) {
      const known = records.get(entry.path.toLowerCase())
      const manifestProves = known?.size === entry.size && known.md5 === entry.md5.toLowerCase()
      // Without a real manifest timestamp the record has no provenance, so a
      // constructed/synthetic local object falls back to the strict hash path.
      const trusted = manifestProves && provenance !== null
      const hash = options.verify === true || !trusted || newerThanManifest(stat, provenance)
      if (hash) {
        hashedFiles++
        const digest = await md5File(targetPath, signal)
        signal.throwIfAborted()
        reuse = digest.toLowerCase() === entry.md5.toLowerCase()
      } else {
        reuse = true
      }
    }
    if (reuse) unchanged++
    else {
      changed.push(entry)
      changedBytes += entry.size
    }
    done++
    options.onProgress?.(done, totalFiles)
  }
  return {
    changed,
    unchanged,
    changedBytes,
    localManifestMissing: local === null,
    hashedFiles
  }
}

/**
 * Refuse to install while the official launcher or game is running. A failed
 * process query blocks the commit because the lock state is unknown.
 */
export async function assertNteGameClosed(
  root: string,
  signal: AbortSignal,
  snapshot: (signal?: AbortSignal) => Promise<ProcInfo[]> = ProcessTree.snapshot
): Promise<void> {
  let processes: ProcInfo[]
  try {
    processes = await snapshot(signal)
  } catch (error) {
    if (signal.aborted) throw signal.reason ?? error
    throw new Error('无法确认 NTE 游戏或官方启动器是否已关闭，已阻止写入')
  }
  signal.throwIfAborted()
  const rootKey = normalizedPathKey(root) + '\\'
  const names = new Set(['htgame.exe', 'ntelauncher.exe', 'ntegame.exe'])
  for (const process of processes) {
    if (names.has(process.name.toLowerCase())) {
      throw new Error('请先退出 NTE 游戏和官方启动器再更新')
    }
    if (process.executable) {
      const executable = canonicalExecutable(process.executable)
      if (executable.startsWith(rootKey)) {
        throw new Error('游戏目录中仍有进程运行，请先退出 NTE')
      }
    }
  }
}

export function nteProgress(status: Partial<UpdateStatus>): Partial<UpdateStatus> {
  return status
}
