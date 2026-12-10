/**
 * Official NTE (国服, appId 1289) launcher metadata reader.
 *
 * Fixed public source used to understand the file formats only:
 *   https://github.com/maxinglo/Hi3Helper.Plugin.NTE
 *   commit 79863eeb2daa04d7558c54e2e6dc9a733102217e
 *   MIT License, Copyright (c) 2025 Collapse Launcher
 *
 * No upstream source code is copied into this project. The implementation is
 * independent; it performs strict validation and never writes game data here.
 * The real metadata endpoints and the launcher's active branch are read at run
 * time (never hardcoded). Unknown or unauthenticated formats abort before any
 * game write.
 */
import { createCipheriv, createDecipheriv } from 'node:crypto'
import { inflateRawSync, inflateSync, deflateSync } from 'node:zlib'
import { compareVersions } from '@shared/version'
import { md5Bytes } from '../services/hash'
import {
  parseXml,
  xmlAttribute,
  xmlChild,
  xmlChildren,
  xmlText,
  type XmlElement
} from './nteXml'

export const NTE_APP_ID = '1289'
export const NTE_BRANCH_RE = /^[A-Za-z0-9_.-]{1,64}$/
export const NTE_VERSION_RE = /^\d+(?:\.\d+){0,3}$/
export const NTE_MD5_RE = /^[a-f0-9]{32}$/i
export const NTE_VERSION_INI_URL = 'https://yhcdn1.wmupd.com/hd/publish_ob/launcher/Version.ini'
export const NTE_HOME_URL = 'https://yh.wanmei.com/'

const MAX_METADATA_BYTES = 16 * 1024 * 1024
const MAX_MANIFEST_XML_BYTES = 32 * 1024 * 1024
const MAX_ZIP_ENTRIES = 64
const MAX_ZIP_TOTAL_BYTES = 64 * 1024 * 1024
const MAX_ZIP_ENTRY_BYTES = 64 * 1024 * 1024
const MAX_FILES = 200_000
const MAX_TOTAL_BYTES = 8 * 1024 ** 4
const PATCHER_XML_MAGIC = Buffer.from('PatcherXML0\0', 'binary')
const PATCHER_XML_IV = Buffer.from('PatcherSDK000000', 'binary')
const REMOTE_KEY = Buffer.from('20991231@patcher', 'binary')
const REMOTE_IV = Buffer.from('2099123123590000', 'binary')

export interface NteBlock {
  index: number
  start: number
  size: number
  md5: string
}

export type NteFileSource =
  | { kind: 'resource'; blocks: NteBlock[] }
  | { kind: 'pak'; pakMd5: string; pakSize: number; offset: number }

export interface NteFileEntry {
  path: string
  size: number
  md5: string
  source: NteFileSource
}

/** Content identity of one complete game file or patch resource. */
export interface NteContentIdentity {
  md5: string
  size: number
}

/**
 * One authenticated lastdiff edge: applying `patch` (an HDiff payload) to
 * `oldFile` yields `newFile`. `patch` is a direct content resource, not a game
 * file. Its synthetic path is diagnostics-only; download it from the official
 * Res endpoint by md5/size and verify its signed block map.
 */
export interface NtePatchRecord {
  oldFile: NteContentIdentity
  newFile: NteContentIdentity
  patch: NteFileEntry
}

export interface NteManifest {
  version: string
  tag: string | null
  files: NteFileEntry[]
  byPath: Map<string, NteFileEntry>
  totalBytes: number
}

export interface NteRelease {
  appId: typeof NTE_APP_ID
  branch: string
  version: string
  resSize: number
  listHash: string
  diffHash: string
  releaseXml: string
  resourceRoots: string[]
  preDownload: { branch: string; version: string } | null
}

export interface NteTarget {
  branch: string
  version: string
  listHash: string
  diffHash: string
  releaseXml: string
  /** Authenticated decoded ResList.xml, retained for the atomic local-state commit. */
  manifestXml: string
  resourceRoots: string[]
  manifest: NteManifest
  /**
   * Authenticated lastdiff edges for this target. Optional for compatibility
   * with existing fixtures/callers; fetchNteTarget always sets it.
   */
  patches?: readonly NtePatchRecord[]
}

export interface NteFetchOptions {
  signal?: AbortSignal
  timeoutMs?: number
  maxBytes?: number
}

export type NteFetcher = (url: string, options?: NteFetchOptions) => Promise<Buffer>

function fail(reason: string): never {
  throw new Error(reason)
}

export function isNteBranch(value: unknown): value is string {
  return typeof value === 'string' && NTE_BRANCH_RE.test(value) && value !== '.' && value !== '..'
}

export function isNteVersion(value: unknown): value is string {
  return typeof value === 'string' && NTE_VERSION_RE.test(value)
}

export function isNteMd5(value: unknown): value is string {
  return typeof value === 'string' && NTE_MD5_RE.test(value)
}

function assertOfficialUrl(raw: string): URL {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    fail('官方更新地址无效')
  }
  if (url.protocol !== 'https:') fail('官方更新地址必须使用 HTTPS')
  if (url.username || url.password || url.hash) fail('官方更新地址包含无效内容')
  if (url.port && url.port !== '443') fail('官方更新地址端口无效')
  const host = url.hostname.toLowerCase()
  if (host !== 'wmupd.com' && !host.endsWith('.wmupd.com')) {
    fail('官方更新地址不属于允许的官方域名')
  }
  return url
}

function resolveOfficialUrl(base: string, relative: string): string {
  return assertOfficialUrl(new URL(relative, base).toString()).toString()
}

function joinOfficial(base: string, suffix: string): string {
  return assertOfficialUrl(base.replace(/\/+$/, '') + '/' + suffix.replace(/^\/+/, '')).toString()
}

function linkedAbort(signal: AbortSignal | undefined, timeoutMs: number): {
  signal: AbortSignal
  cleanup: () => void
  timedOut: () => boolean
} {
  const controller = new AbortController()
  let timedOut = false
  const onAbort = (): void => controller.abort(signal?.reason)
  if (signal) {
    if (signal.aborted) controller.abort(signal.reason)
    else signal.addEventListener('abort', onAbort, { once: true })
  }
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(new Error('官方更新服务器响应超时'))
  }, timeoutMs)
  timer.unref?.()
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    },
    timedOut: () => timedOut
  }
}

/** Fetch one official metadata resource with size, redirect and HTTPS checks. */
export const fetchNteBuffer: NteFetcher = async (url, options = {}) => {
  const target = assertOfficialUrl(url).toString()
  const maxBytes = options.maxBytes ?? MAX_METADATA_BYTES
  const timeout = linkedAbort(options.signal, options.timeoutMs ?? 20_000)
  try {
    const response = await fetch(target, {
      signal: timeout.signal,
      redirect: 'follow',
      headers: { Accept: '*/*', Referer: NTE_HOME_URL }
    })
    if (!response.ok) throw new Error(`官方更新服务器返回 HTTP ${response.status}`)
    assertOfficialUrl(response.url || target)
    const declared = response.headers.get('content-length')
    if (declared && /^\d+$/.test(declared) && Number(declared) > maxBytes) {
      await response.body?.cancel()
      fail('官方更新元数据超过允许大小')
    }
    if (!response.body) throw new Error('官方更新服务器没有返回内容')
    const reader = response.body.getReader()
    const chunks: Buffer[] = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      size += value.byteLength
      if (size > maxBytes) {
        await reader.cancel()
        fail('官方更新元数据超过允许大小')
      }
      chunks.push(Buffer.from(value))
    }
    return Buffer.concat(chunks, size)
  } catch (error) {
    if (options.signal?.aborted) throw options.signal.reason ?? new Error('已取消')
    if (timeout.timedOut()) throw new Error('官方更新服务器响应超时')
    throw error
  } finally {
    timeout.cleanup()
  }
}

/** Read `FileListURL` from the official Version.ini. */
export function parseNteVersionIni(text: string, baseUrl = NTE_VERSION_INI_URL): string {
  let fileList: string | null = null
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith(';') || line.startsWith('#')) continue
    const separator = line.indexOf('=')
    if (separator <= 0) continue
    if (line.slice(0, separator).trim().toLowerCase() !== 'filelisturl') continue
    const value = line.slice(separator + 1).trim()
    if (!value) fail('Version.ini 的 FileListURL 为空')
    fileList = resolveOfficialUrl(baseUrl, value)
  }
  if (!fileList) fail('Version.ini 缺少 FileListURL')
  return fileList
}

export interface NteManifestFile {
  path: string
  size: number
  md5: string
}

/** Parse AllFiles.xml and return the launcher files keyed by normalised path. */
export function parseNteAllFiles(xml: string, fileListUrl: string): {
  files: Map<string, NteManifestFile>
  baseUrl: string
} {
  const root = parseXml(xml, 8 * 1024 * 1024)
  if (root.name !== 'All_Files') fail('官方启动器文件清单格式未知')
  const files = new Map<string, NteManifestFile>()
  for (const node of root.children) {
    if (node.name !== 'File') continue
    const rawPath = xmlAttribute(node, 'Path')
    if (!rawPath) continue
    const path = '/' + rawPath.replace(/\\/g, '/').replace(/^\/+/, '')
    if (path.split('/').some((part) => part === '..' || part === '.')) {
      fail('官方启动器文件清单包含无效路径')
    }
    const md5 = xmlAttribute(node, 'Checksum')?.toLowerCase()
    const rawSize = xmlAttribute(node, 'Size')
    if (!isNteMd5(md5) || !rawSize || !/^\d+$/.test(rawSize)) continue
    const size = Number(rawSize)
    if (!Number.isSafeInteger(size) || size < 0) fail('官方启动器文件大小无效')
    const key = path.toLowerCase()
    if (files.has(key)) fail('官方启动器文件清单包含重复路径')
    files.set(key, { path, size, md5 })
  }
  if (files.size === 0) fail('官方启动器文件清单为空')
  const url = assertOfficialUrl(fileListUrl)
  const baseUrl = new URL('.', url).toString()
  return { files, baseUrl }
}

export function findPatcherConfigPath(files: Map<string, NteManifestFile>): NteManifestFile {
  const suffix = `/${NTE_APP_ID}/patcherconfig/patcherconfig.json`
  const matches = [...files.values()].filter((file) => file.path.toLowerCase().endsWith(suffix))
  if (matches.length !== 1) fail('官方启动器清单中没有唯一的 1289 PatcherConfig')
  return matches[0]
}

export function patcherConfigArchiveUrl(baseUrl: string, file: NteManifestFile): string {
  const resolved = assertOfficialUrl(resolveOfficialUrl(baseUrl, file.path.replace(/^\/+/, '')))
  resolved.pathname += '.zip'
  return assertOfficialUrl(resolved.toString()).toString()
}

export interface NtePatcherConfig {
  branch: string
  appId: typeof NTE_APP_ID
  resourceRoots: string[]
}

/** Parse PatcherConfig.json and validate the active branch/resource endpoints. */
export function parseNtePatcherConfig(json: string, expectedMd5: string): NtePatcherConfig {
  if (md5Bytes(Buffer.from(json, 'utf8')) !== expectedMd5.toLowerCase()) {
    fail('PatcherConfig 校验失败')
  }
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    fail('PatcherConfig 不是有效 JSON')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('PatcherConfig 结构无效')
  const record = value as Record<string, unknown>
  if (record.appId !== NTE_APP_ID) fail('PatcherConfig 不属于国服 appId 1289')
  if (!isNteBranch(record.branchName)) fail('PatcherConfig 缺少有效活动分支')
  if (!Array.isArray(record.gameResUrl) || record.gameResUrl.length === 0 || record.gameResUrl.length > 8) {
    fail('PatcherConfig 缺少游戏资源地址')
  }
  const roots: string[] = []
  for (const item of record.gameResUrl) {
    if (typeof item !== 'string') fail('PatcherConfig 资源地址无效')
    const url = assertOfficialUrl(item)
    if (url.search) fail('PatcherConfig 资源地址不能带查询参数')
    const root = url.toString().replace(/\/+$/, '')
    if (!roots.includes(root)) roots.push(root)
  }
  if (roots.length === 0) fail('PatcherConfig 没有有效资源地址')
  return { branch: record.branchName, appId: NTE_APP_ID, resourceRoots: roots }
}

export interface NteReleaseConfig {
  version: string
  resSize: number
  listHash: string
  diffHash: string
  preDownload: { branch: string; version: string } | null
}

/** Parse the official release config.xml, including pre-release advertisement. */
export function parseNteReleaseConfig(xml: string): NteReleaseConfig {
  const root = parseXml(xml, 2 * 1024 * 1024)
  if (root.name !== 'config') fail('官方版本配置格式未知')
  const version = xmlText(xmlChild(root, 'ResVersion'))
  if (!isNteVersion(version)) fail('官方版本配置缺少有效 ResVersion')
  const rawSize = xmlText(xmlChild(root, 'ResSize'))
  if (!/^\d+$/.test(rawSize)) fail('官方版本配置缺少有效 ResSize')
  const resSize = Number(rawSize)
  if (!Number.isSafeInteger(resSize) || resSize <= 0) fail('官方版本配置的 ResSize 无效')
  const extra = xmlChild(root, 'Extra')
  const listHash = xmlText(xmlChild(extra, 'listHash')).toLowerCase()
  const diffHash = xmlText(xmlChild(extra, 'diffHash')).toLowerCase()
  if (!isNteMd5(listHash)) fail('官方版本配置缺少 listHash')
  if (!isNteMd5(diffHash)) fail('官方版本配置缺少 diffHash')

  let preDownload: { branch: string; version: string } | null = null
  const status = xmlText(xmlChild(root, 'PreReleaseStatus')).toLowerCase()
  if (status === 'start') {
    const branch = xmlText(xmlChild(root, 'PreReleaseBranch'))
    const preVersion = xmlText(xmlChild(root, 'PreReleaseVersion'))
    if (isNteBranch(branch) && isNteVersion(preVersion) && compareVersions(preVersion, version) > 0) {
      preDownload = { branch, version: preVersion }
    }
  }
  return { version, resSize, listHash, diffHash, preDownload }
}

export interface NteDiscovery {
  release: NteRelease
  /** The version the discovery ultimately selected (main release or pre-release). */
  target: NteTarget
}

async function readOfficialText(
  fetcher: NteFetcher,
  url: string,
  signal: AbortSignal,
  maxBytes = MAX_METADATA_BYTES
): Promise<string> {
  return (await fetcher(url, { signal, timeoutMs: 20_000, maxBytes })).toString('utf8')
}

/**
 * Follow Version.ini → AllFiles.xml → 1289 PatcherConfig.json → the active
 * branch's config.xml. No branch or game version is hardcoded.
 */
export async function discoverNteRelease(
  signal: AbortSignal,
  fetcher: NteFetcher = fetchNteBuffer
): Promise<NteRelease> {
  signal.throwIfAborted()
  const versionIni = await readOfficialText(fetcher, NTE_VERSION_INI_URL, signal, 256 * 1024)
  const fileListUrl = parseNteVersionIni(versionIni)
  const allFilesXml = await readOfficialText(fetcher, fileListUrl, signal)
  const allFiles = parseNteAllFiles(allFilesXml, fileListUrl)
  const patcherFile = findPatcherConfigPath(allFiles.files)
  const patcherZipUrl = patcherConfigArchiveUrl(allFiles.baseUrl, patcherFile)
  const zipBytes = await fetcher(patcherZipUrl, { signal, timeoutMs: 20_000, maxBytes: MAX_METADATA_BYTES })
  const zipEntries = readZipEntries(zipBytes)
  const patcherEntry = [...zipEntries.entries()].find(([name]) =>
    name.toLowerCase() === 'patcherconfig.json'
  )
  if (!patcherEntry) fail('PatcherConfig 压缩包缺少配置')
  if (patcherEntry[1].length !== patcherFile.size) fail('PatcherConfig 大小与启动器清单不符')
  const patcher = parseNtePatcherConfig(patcherEntry[1].toString('utf8'), patcherFile.md5)

  let releaseXml: string | null = null
  let lastError: unknown = null
  const roots: string[] = []
  for (const root of patcher.resourceRoots) {
    signal.throwIfAborted()
    try {
      const xml = await readOfficialText(
        fetcher,
        joinOfficial(root, `${patcher.branch}/Version/Windows/config.xml`),
        signal,
        2 * 1024 * 1024
      )
      releaseXml = xml
      roots.push(root)
      for (const other of patcher.resourceRoots) if (other !== root && !roots.includes(other)) roots.push(other)
      break
    } catch (error) {
      if (signal.aborted) throw signal.reason ?? error
      lastError = error
    }
  }
  if (!releaseXml) throw new Error('无法读取官方版本配置：' + String((lastError as Error)?.message ?? lastError))
  const parsed = parseNteReleaseConfig(releaseXml)
  return {
    appId: NTE_APP_ID,
    branch: patcher.branch,
    version: parsed.version,
    resSize: parsed.resSize,
    listHash: parsed.listHash,
    diffHash: parsed.diffHash,
    releaseXml,
    resourceRoots: roots,
    preDownload: parsed.preDownload
  }
}

/** Read and validate the release config of the advertised pre-download branch. */
export async function discoverNtePreRelease(
  release: NteRelease,
  signal: AbortSignal,
  fetcher: NteFetcher = fetchNteBuffer
): Promise<NteRelease | null> {
  const advertised = release.preDownload
  if (!advertised) return null
  let lastError: unknown = null
  for (const root of release.resourceRoots) {
    signal.throwIfAborted()
    try {
      const xml = await readOfficialText(
        fetcher,
        joinOfficial(root, `${advertised.branch}/Version/Windows/config.xml`),
        signal,
        2 * 1024 * 1024
      )
      const parsed = parseNteReleaseConfig(xml)
      if (parsed.version !== advertised.version) {
        throw new Error('预下载版本配置与官方公告不一致')
      }
      if (compareVersions(parsed.version, release.version) <= 0) {
        throw new Error('预下载版本不比正式版本新')
      }
      return {
        ...release,
        branch: advertised.branch,
        version: parsed.version,
        resSize: parsed.resSize,
        listHash: parsed.listHash,
        diffHash: parsed.diffHash,
        releaseXml: xml,
        preDownload: null
      }
    } catch (error) {
      if (signal.aborted) throw signal.reason ?? error
      lastError = error
    }
  }
  throw new Error('无法读取预下载版本配置：' + String((lastError as Error)?.message ?? lastError))
}

/* ------------------------------------------------------------------ *
 * Minimal ZIP reader (stored/deflated entries, central directory only) *
 * ------------------------------------------------------------------ */

function crc32Table(): Uint32Array {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let value = n
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    table[n] = value >>> 0
  }
  return table
}
const CRC_TABLE = crc32Table()

export function crc32(bytes: Buffer): number {
  let value = 0xffffffff
  for (const byte of bytes) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8)
  return (value ^ 0xffffffff) >>> 0
}

function zipFailure(reason: string): never {
  fail('官方 ZIP 压缩包无效：' + reason)
}

/** Read a small official ZIP archive without extracting it to disk. */
export function readZipEntries(data: Buffer): Map<string, Buffer> {
  if (data.length < 22 || data.length > MAX_ZIP_TOTAL_BYTES * 2) zipFailure('大小无效')
  let eocd = -1
  const start = Math.max(0, data.length - 65_557)
  for (let i = data.length - 22; i >= start; i--) {
    if (data.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) zipFailure('找不到中央目录')
  const disk = data.readUInt16LE(eocd + 4)
  const centralDisk = data.readUInt16LE(eocd + 6)
  const countOnDisk = data.readUInt16LE(eocd + 8)
  const count = data.readUInt16LE(eocd + 10)
  const centralSize = data.readUInt32LE(eocd + 12)
  const centralOffset = data.readUInt32LE(eocd + 16)
  if (disk !== 0 || centralDisk !== 0 || countOnDisk !== count) zipFailure('不支持分卷压缩包')
  if (count === 0 || count > MAX_ZIP_ENTRIES) zipFailure('条目数量无效')
  if (centralOffset + centralSize > data.length || eocd > centralOffset + centralSize) {
    zipFailure('中央目录越界')
  }
  const entries = new Map<string, Buffer>()
  let total = 0
  let cursor = centralOffset
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > data.length || data.readUInt32LE(cursor) !== 0x02014b50) zipFailure('中央目录条目损坏')
    const flags = data.readUInt16LE(cursor + 8)
    const method = data.readUInt16LE(cursor + 10)
    const crc = data.readUInt32LE(cursor + 16)
    const compressedSize = data.readUInt32LE(cursor + 20)
    const size = data.readUInt32LE(cursor + 24)
    const nameLength = data.readUInt16LE(cursor + 28)
    const extraLength = data.readUInt16LE(cursor + 30)
    const commentLength = data.readUInt16LE(cursor + 32)
    const localOffset = data.readUInt32LE(cursor + 42)
    const nameStart = cursor + 46
    const nameEnd = nameStart + nameLength
    if (nameEnd + extraLength + commentLength > data.length) zipFailure('条目名称越界')
    const name = data.subarray(nameStart, nameEnd).toString(flags & 0x800 ? 'utf8' : 'latin1')
    if (!name || name.includes('\0') || /(^|\/)(?:\.\.?)(?:\/|$)/.test(name.replace(/\\/g, '/')) ||
        name.startsWith('/') || /^[A-Za-z]:/.test(name)) {
      zipFailure('条目路径无效')
    }
    if (flags & 0x1) zipFailure('不支持加密条目')
    if (method !== 0 && method !== 8) zipFailure('不支持的压缩算法')
    if (size > MAX_ZIP_ENTRY_BYTES || compressedSize > MAX_ZIP_ENTRY_BYTES) zipFailure('条目过大')
    if (localOffset + 30 > data.length || data.readUInt32LE(localOffset) !== 0x04034b50) {
      zipFailure('本地文件头损坏')
    }
    const localNameLength = data.readUInt16LE(localOffset + 26)
    const localExtraLength = data.readUInt16LE(localOffset + 28)
    const payloadStart = localOffset + 30 + localNameLength + localExtraLength
    const payloadEnd = payloadStart + compressedSize
    if (payloadEnd > data.length) zipFailure('条目数据越界')
    const compressed = data.subarray(payloadStart, payloadEnd)
    let payload: Buffer
    if (method === 0) {
      if (compressedSize !== size) zipFailure('存储条目长度不一致')
      payload = Buffer.from(compressed)
    } else {
      try {
        payload = inflateRawSync(compressed, { maxOutputLength: Math.max(1, size) })
      } catch {
        zipFailure('解压失败')
      }
    }
    if (payload.length !== size || crc32(payload) !== crc) zipFailure('条目校验失败')
    total += payload.length
    if (total > MAX_ZIP_TOTAL_BYTES) zipFailure('解压后总大小过大')
    const key = name.replace(/\\/g, '/').toLowerCase()
    if (entries.has(key)) zipFailure('条目重复')
    entries.set(key, payload)
    cursor = nameEnd + extraLength + commentLength
  }
  if (entries.size !== count) zipFailure('条目数量不一致')
  return entries
}

/* ------------------------------------------------------------------ *
 * ResList / PatchList decoding and parsing                             *
 * ------------------------------------------------------------------ */

function patcherKey(appId: string): Buffer {
  const key = Buffer.from((appId + '@Patcher').padEnd(16, '0'), 'ascii')
  if (key.length !== 16) fail('不支持的 Patcher appId')
  return key
}

function decodeEncryptedPayload(data: Buffer, appId: string): Buffer {
  if (data.length < 16 || data.length > MAX_MANIFEST_XML_BYTES) fail('官方资源清单大小无效')
  if (!data.subarray(0, PATCHER_XML_MAGIC.length).equals(PATCHER_XML_MAGIC)) {
    // Legacy plaintext XML is accepted only when it really is XML.
    const head = data.subarray(0, Math.min(data.length, 256)).toString('utf8').replace(/^\ufeff/, '').trimStart()
    if (head.startsWith('<')) return data
    fail('官方资源清单格式未知')
  }
  const plainSize = data.readUInt32LE(PATCHER_XML_MAGIC.length)
  if (plainSize <= 0 || plainSize > MAX_MANIFEST_XML_BYTES) fail('官方资源清单解压大小无效')
  const ciphertext = data.subarray(16)
  if (ciphertext.length === 0 || ciphertext.length % 16 !== 0) fail('官方资源清单密文长度无效')
  let compressed: Buffer
  try {
    const decipher = createDecipheriv('aes-128-cbc', patcherKey(appId), PATCHER_XML_IV)
    compressed = Buffer.concat([decipher.update(ciphertext), decipher.final()])
  } catch {
    fail('官方资源清单解密失败')
  }
  let xml: Buffer
  try {
    xml = inflateSync(compressed, { maxOutputLength: plainSize })
  } catch {
    try {
      xml = inflateRawSync(compressed, { maxOutputLength: plainSize })
    } catch {
      fail('官方资源清单解压失败')
    }
  }
  if (xml.length !== plainSize) fail('官方资源清单解压大小不符')
  return xml
}

/** Decode ResList.bin/lastdiff.bin and require the authenticated XML hash. */
export function decodeNteResList(data: Buffer, appId: string, expectedMd5: string): Buffer {
  const xml = decodeNteResListUnverified(data, appId)
  if (!isNteMd5(expectedMd5) || md5Bytes(xml) !== expectedMd5.toLowerCase()) {
    fail('官方资源清单校验失败')
  }
  return xml
}

/** Decode a locally stored list; callers must validate its identity/version. */
export function decodeNteResListUnverified(data: Buffer, appId: string): Buffer {
  return decodeEncryptedPayload(data, appId)
}

export function encodeNteResList(xml: string, appId: string): Buffer {
  const plain = Buffer.from(xml, 'utf8')
  if (plain.length === 0 || plain.length > MAX_MANIFEST_XML_BYTES) fail('本地资源清单过大')
  const compressed = deflateSync(plain)
  const cipher = createCipheriv('aes-128-cbc', patcherKey(appId), PATCHER_XML_IV)
  const encrypted = Buffer.concat([cipher.update(compressed), cipher.final()])
  const result = Buffer.alloc(16 + encrypted.length)
  PATCHER_XML_MAGIC.copy(result, 0)
  result.writeUInt32LE(plain.length, 12)
  encrypted.copy(result, 16)
  return result
}

/** Encode the official `RemoteContent` field (zlib + AES-128-CBC + base64). */
export function encodeNteRemoteContent(xml: string): string {
  const compressed = deflateSync(Buffer.from(xml, 'utf8'))
  const cipher = createCipheriv('aes-128-cbc', REMOTE_KEY, REMOTE_IV)
  return Buffer.concat([cipher.update(compressed), cipher.final()]).toString('base64')
}

export function normalizeNteRelativePath(raw: string, what = '资源'): string {
  const value = raw.replace(/\\/g, '/').trim()
  if (!value || value.startsWith('/') || /^[A-Za-z]:/.test(value) || value.includes('\0')) {
    fail(`${what}路径无效`)
  }
  const parts = value.split('/')
  if (parts.length > 64) fail(`${what}路径层级过深`)
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || /[<>:"|?*]/.test(part) ||
        /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(part)) {
      fail(`${what}路径无效`)
    }
  }
  if (value.length > 240) fail(`${what}路径过长`)
  return parts.join('/')
}

function parseSafeLong(value: string | undefined, what: string): number {
  if (!value || !/^\d+$/.test(value)) fail(`${what}数值无效`)
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number < 0) fail(`${what}数值无效`)
  return number
}

function parseBlocks(node: XmlElement, totalSize: number): NteBlock[] {
  const blocks: NteBlock[] = []
  let expectedStart = 0
  for (const child of node.children) {
    if (child.name !== 'Block') fail('资源清单包含未知节点')
    if (child.children.length > 0) fail('资源块包含未知节点')
    const index = parseSafeLong(xmlAttribute(child, 'index'), '资源块索引')
    const start = parseSafeLong(xmlAttribute(child, 'start'), '资源块起点')
    const size = parseSafeLong(xmlAttribute(child, 'size'), '资源块大小')
    const md5 = xmlAttribute(child, 'md5')?.toLowerCase()
    if (index !== blocks.length || start !== expectedStart || size <= 0 ||
        size > totalSize - expectedStart || !isNteMd5(md5)) {
      fail('资源清单中的资源块无效')
    }
    blocks.push({ index, start, size, md5 })
    expectedStart += size
  }
  if (blocks.length > 0 && expectedStart !== totalSize) fail('资源块没有覆盖整个文件')
  return blocks
}

function addManifestFile(
  files: NteFileEntry[],
  seen: Set<string>,
  entry: NteFileEntry
): number {
  if (files.length >= MAX_FILES) fail('官方资源清单文件过多')
  const key = entry.path.toLowerCase()
  if (seen.has(key)) fail('官方资源清单包含重复文件路径')
  seen.add(key)
  files.push(entry)
  return entry.size
}

/** Parse the authenticated ResList XML. BaseVersion optional content is preserved, never rewritten. */
export function parseNteResList(xml: string, expectedVersion: string): NteManifest {
  const root = parseXml(xml, MAX_MANIFEST_XML_BYTES)
  if (root.name !== 'ResList') fail('官方资源清单根节点未知')
  const version = xmlAttribute(root, 'version') ?? ''
  if (!isNteVersion(version) || version !== expectedVersion) fail('官方资源清单版本与目标版本不符')
  const tag = xmlAttribute(root, 'tag') ?? null
  const files: NteFileEntry[] = []
  const seen = new Set<string>()
  let totalBytes = 0
  for (const node of root.children) {
    if (node.name === 'Res') {
      const filePath = normalizeNteRelativePath(xmlAttribute(node, 'filename') ?? '', '资源')
      const size = parseSafeLong(xmlAttribute(node, 'filesize'), '资源大小')
      const md5 = xmlAttribute(node, 'md5')?.toLowerCase()
      if (!isNteMd5(md5)) fail('资源清单包含无效 MD5')
      const blocks = parseBlocks(node, size)
      totalBytes += addManifestFile(files, seen, {
        path: filePath,
        size,
        md5,
        source: { kind: 'resource', blocks }
      })
      continue
    }
    if (node.name === 'BaseVersion') {
      // Optional per-tag content owned by the official SDK. It is neither
      // downloaded nor deleted by this updater, so an existing installation's
      // complete optional content is preserved.
      continue
    }
    if (node.name !== 'Package') fail('资源清单包含未知顶层节点')
    for (const pak of xmlChildren(node, 'Pak')) {
      if (pak.children.length === 0) fail('资源清单包含空 Pak')
      const pakMd5 = xmlAttribute(pak, 'md5')?.toLowerCase()
      const pakSize = parseSafeLong(xmlAttribute(pak, 'filesize'), 'Pak 大小')
      if (!isNteMd5(pakMd5) || pakSize <= 0) fail('资源清单中的 Pak 无效')
      for (const child of pak.children) {
        if (child.name !== 'Entry') fail('资源清单包含未知 Pak 节点')
        const filePath = normalizeNteRelativePath(xmlAttribute(child, 'name') ?? '', 'Pak 条目')
        const size = parseSafeLong(xmlAttribute(child, 'size'), 'Pak 条目大小')
        const offset = parseSafeLong(xmlAttribute(child, 'offset'), 'Pak 条目偏移')
        const start = xmlAttribute(child, 'start')
        if (start !== undefined) parseSafeLong(start, 'Pak 条目起点')
        const md5 = xmlAttribute(child, 'md5')?.toLowerCase()
        if (!isNteMd5(md5) || offset + size > pakSize) fail('资源清单中的 Pak 条目无效')
        totalBytes += addManifestFile(files, seen, {
          path: filePath,
          size,
          md5,
          source: { kind: 'pak', pakMd5, pakSize, offset }
        })
      }
    }
  }
  if (files.length === 0) fail('官方资源清单没有任何文件')
  if (totalBytes > MAX_TOTAL_BYTES) fail('官方资源清单总大小异常')
  // A file path must never collide with a directory prefix of another file.
  for (const file of files) {
    const parts = file.path.toLowerCase().split('/')
    for (let index = 1; index < parts.length; index++) {
      if (seen.has(parts.slice(0, index).join('/'))) fail('官方资源清单中的文件与目录冲突')
    }
  }
  return {
    version,
    tag,
    files,
    byPath: new Map(files.map((file) => [file.path.toLowerCase(), file])),
    totalBytes
  }
}

const PATCH_RESOURCE_PATH_PREFIX = '__nte_patch__/'

function parsePatchIdentity(value: string | undefined, name: string): NteContentIdentity {
  if (!value) fail(`官方差分清单缺少 ${name}`)
  const separator = value.lastIndexOf('.')
  if (separator !== 32) fail('官方差分清单身份无效')
  const md5 = value.slice(0, separator).toLowerCase()
  const rawSize = value.slice(separator + 1)
  if (!isNteMd5(md5) || !/^\d+$/.test(rawSize)) fail('官方差分清单身份无效')
  const size = Number(rawSize)
  if (!Number.isSafeInteger(size) || size < 0 || size > MAX_TOTAL_BYTES) {
    fail('官方差分清单身份无效')
  }
  return { md5, size }
}

function parsePatchBlocks(node: XmlElement, patchSize: number): NteBlock[] {
  const blocks: NteBlock[] = []
  let covered = 0
  for (const block of node.children) {
    if (block.name !== 'Block' || block.children.length > 0) {
      fail('官方差分清单包含未知资源块')
    }
    const start = parseSafeLong(xmlAttribute(block, 'start'), '差分块起点')
    const size = parseSafeLong(xmlAttribute(block, 'size'), '差分块大小')
    const md5 = xmlAttribute(block, 'md5')?.toLowerCase()
    if (start !== covered || size <= 0 || size > patchSize - covered || !isNteMd5(md5)) {
      fail('官方差分清单的资源块无效')
    }
    blocks.push({ index: blocks.length, start, size, md5 })
    covered += size
  }
  if (blocks.length > 0 && covered !== patchSize) fail('官方差分清单资源块不完整')
  return blocks
}

function addPatchRecord(records: NtePatchRecord[], node: XmlElement): void {
  const oldFile = parsePatchIdentity(xmlAttribute(node, 'oldfile'), 'oldfile')
  const newFile = parsePatchIdentity(xmlAttribute(node, 'newfile'), 'newfile')
  const identity = parsePatchIdentity(xmlAttribute(node, 'patch'), 'patch')
  records.push({
    oldFile,
    newFile,
    patch: {
      // Synthetic content-only name. The official diff list has no filename and
      // the download URL is derived from md5/size, so this must never be used
      // as a game path.
      path: `${PATCH_RESOURCE_PATH_PREFIX}${identity.md5}.${identity.size}`,
      size: identity.size,
      md5: identity.md5,
      source: { kind: 'resource', blocks: parsePatchBlocks(node, identity.size) }
    }
  })
}

/**
 * Parse the authenticated official lastdiff XML into typed patch edges.
 *
 * `expectedDiffHash` is mandatory: the raw XML is hashed before parsing, so a
 * corrupt or substituted diff list can never silently become "no patches".
 * A genuinely empty, hash-verified <PatchList/> is valid and returns [].
 * Callers must still require the archive to contain lastdiff.bin.
 */
export function parseNtePatchList(xml: string, expectedDiffHash: string): NtePatchRecord[] {
  if (!isNteMd5(expectedDiffHash) ||
      md5Bytes(Buffer.from(xml, 'utf8')) !== expectedDiffHash.toLowerCase()) {
    fail('官方差分清单校验失败')
  }
  const root = parseXml(xml, MAX_MANIFEST_XML_BYTES)
  if (root.name !== 'PatchList') fail('官方差分清单根节点未知')
  const records: NtePatchRecord[] = []
  for (const node of root.children) {
    if (node.name === 'Patch') {
      addPatchRecord(records, node)
      continue
    }
    if (node.name === 'Section') {
      // The official XPath accepts exactly /PatchList/Section/Patch. Deeper
      // sections and unknown siblings are rejected instead of ignored. Current
      // official lists also end with empty <Section resversion="..."/> markers;
      // those are not containers and add no edges.
      for (const child of node.children) {
        if (child.name !== 'Patch') fail('官方差分清单包含未知节点')
        addPatchRecord(records, child)
      }
      continue
    }
    fail('官方差分清单包含未知节点')
  }
  return records
}

export function manifestFromNteXml(xml: string, version: string, listHash: string): NteManifest {
  if (!isNteMd5(listHash) || md5Bytes(Buffer.from(xml, 'utf8')) !== listHash.toLowerCase()) {
    fail('官方资源清单校验失败')
  }
  return parseNteResList(xml, version)
}

/**
 * Download one version's ResList.bin.zip from the official CDNs and verify both
 * authenticated manifests before returning them.
 */
export async function fetchNteTarget(
  release: NteRelease,
  branch: string,
  version: string,
  listHash: string,
  diffHash: string,
  signal: AbortSignal,
  fetcher: NteFetcher = fetchNteBuffer
): Promise<NteTarget> {
  if (!isNteBranch(branch) || !isNteVersion(version)) fail('目标版本参数无效')
  let lastError: unknown = null
  for (const root of release.resourceRoots) {
    signal.throwIfAborted()
    const url = joinOfficial(
      root,
      `${branch}/Version/Windows/version/${version}/ResList.bin.zip`
    )
    try {
      const bytes = await fetcher(url, { signal, timeoutMs: 30_000, maxBytes: MAX_METADATA_BYTES })
      const entries = readZipEntries(bytes)
      const resList = [...entries.entries()].find(([name]) => name.endsWith('/reslist.bin') || name === 'reslist.bin')
      const diffList = [...entries.entries()].find(([name]) => name.endsWith('/lastdiff.bin') || name === 'lastdiff.bin')
      if (!resList) fail('ResList.bin.zip 缺少 ResList.bin')
      if (!diffList) fail('ResList.bin.zip 缺少 lastdiff.bin')
      const xml = decodeNteResList(resList[1], NTE_APP_ID, listHash)
      const diffXml = decodeNteResList(diffList[1], NTE_APP_ID, diffHash)
      const manifestXml = xml.toString('utf8')
      const diffText = diffXml.toString('utf8')
      const manifest = parseNteResList(manifestXml, version)
      const patches = parseNtePatchList(diffText, diffHash)
      return {
        branch,
        version,
        listHash: listHash.toLowerCase(),
        diffHash: diffHash.toLowerCase(),
        releaseXml: release.releaseXml,
        manifestXml,
        resourceRoots: release.resourceRoots,
        manifest,
        patches
      }
    } catch (error) {
      if (signal.aborted) throw signal.reason ?? error
      lastError = error
    }
  }
  throw new Error('无法获取官方资源清单：' + String((lastError as Error)?.message ?? lastError))
}

export function nteFileUrl(root: string, branch: string, entry: NteFileEntry): string {
  const source = entry.source
  if (source.kind === 'resource') {
    return joinOfficial(root, `${branch}/Res/${entry.md5[0]}/${entry.md5}.${entry.size}`)
  }
  return joinOfficial(root, `${branch}/Res/${source.pakMd5[0]}/${source.pakMd5}.${source.pakSize}`)
}
