import { basename } from 'node:path'
import { endfieldVersion, type EndfieldChannel } from './endfieldPaths'

/**
 * Endfield release API.
 *
 * Behaviour reference (publicly available, pinned):
 * - misaka10843/Hi3Helper.Plugin.Hypergryph @
 *   7ac7fdb52218a748628c17d986942f0ad09e57c1 (MIT):
 *   `EndfieldCnPresetConfig`, `EndfieldBiliPresetConfig`, `HgGameManager`,
 *   `HgApiStructs`, `HgGameInstaller.Install`.
 * - lTinchl/Xel-Launcher @ b8c30e6004a7a2ba7534dba5a9fd0a77c78165c8:
 *   channel identities and Endfield payload field usage.
 *
 * The constants below are the public launcher protocol values documented by
 * those projects. This file is an independent implementation and does not
 * reuse their code, assemblies, assets or test data.
 */
export const ENDFIELD_API_URL = 'https://launcher.hypergryph.com/api/proxy/batch_proxy'
export const ENDFIELD_APP_CODE = '6LL0KJuqHBVz33WK'
export const ENDFIELD_LAUNCHER_APP_CODE = 'abYeZZ16BPluCFyT'
export const ENDFIELD_SEQ = '5'

const REQUEST_TIMEOUT_MS = 20_000
const MAX_API_BYTES = 2 * 1024 * 1024
const MAX_PACKAGE_PARTS = 512
const md5Pattern = /^[a-f0-9]{32}$/i
const packageNamePattern = /\.zip(?:\.\d{3})?$/i

export interface EndfieldPackage {
  url: string
  name: string
  size: number
  md5: string
}

export interface EndfieldPatch {
  parts: EndfieldPackage[]
  /** WinZip AES password supplied by the API. */
  cdKey?: string
  manifestUrl?: string
  manifestMd5?: string
  manifestSize?: number
  /** Compressed bytes across all parts. */
  size: number
  /** Uncompressed/expanded size advertised by the API, when present. */
  expandedSize?: number
  version?: string
}

export interface EndfieldRelease {
  action: number
  version: string
  full: EndfieldPackage[]
  patch: EndfieldPatch | null
  prePatch: EndfieldPatch | null
}

export function endfieldChannelCodes(channel: EndfieldChannel): { channel: string; subChannel: string } {
  return channel === 'bilibili' ? { channel: '2', subChannel: '2' } : { channel: '1', subChannel: '1' }
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function requiredObject(value: unknown, label: string): Record<string, unknown> {
  const found = object(value)
  if (!found) throw new Error(`${label}无效`)
  return found
}

function parseSize(value: unknown, label: string, allowZero = false): number {
  let parsed: number
  if (typeof value === 'number') parsed = value
  else if (typeof value === 'string' && /^\d+$/.test(value.trim())) parsed = Number(value.trim())
  else throw new Error(`${label}无效`)
  if (!Number.isSafeInteger(parsed) || parsed < 0 || (!allowZero && parsed === 0)) {
    throw new Error(`${label}无效`)
  }
  return parsed
}

function parseMd5(value: unknown, label: string): string {
  if (typeof value !== 'string' || !md5Pattern.test(value)) throw new Error(`${label}无效`)
  return value.toLowerCase()
}

function parseUrl(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length > 4096) throw new Error(`${label}无效`)
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new Error(`${label}无效`)
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password) {
    throw new Error(`${label}无效`)
  }
  return value
}

function packageName(url: string): string {
  let name: string
  try {
    name = decodeURIComponent(basename(new URL(url).pathname))
  } catch {
    throw new Error('更新包文件名无效')
  }
  if (!name || name.length > 240 || /[\\/:*?"<>|]/.test(name) || !packageNamePattern.test(name)) {
    throw new Error('更新包文件名无效：' + name)
  }
  return name
}

function parsePackages(raw: unknown, label: string): EndfieldPackage[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_PACKAGE_PARTS) {
    throw new Error(`${label}缺少有效的分卷列表`)
  }
  const packages: EndfieldPackage[] = []
  const names = new Set<string>()
  for (const entry of raw) {
    const pack = requiredObject(entry, `${label}分卷`)
    const url = parseUrl(pack.url, `${label}分卷地址`)
    const name = packageName(url)
    const key = name.toLowerCase()
    if (names.has(key)) throw new Error(`${label}分卷文件名重复：${name}`)
    names.add(key)
    packages.push({
      url,
      name,
      size: parseSize(pack.package_size, `${label}分卷大小`),
      md5: parseMd5(pack.md5, `${label}分卷校验值`)
    })
  }
  return packages
}

function parseManifestInfo(raw: Record<string, unknown>, label: string): {
  manifestUrl?: string
  manifestMd5?: string
  manifestSize?: number
} {
  if (raw.v2_patch_info_url === undefined || raw.v2_patch_info_url === null || raw.v2_patch_info_url === '') {
    return {}
  }
  const manifestUrl = parseUrl(raw.v2_patch_info_url, `${label}清单地址`)
  const manifestMd5 = parseMd5(raw.v2_patch_info_md5, `${label}清单校验值`)
  const manifestSize = raw.v2_patch_info_size === undefined || raw.v2_patch_info_size === null
    ? undefined
    : parseSize(raw.v2_patch_info_size, `${label}清单大小`)
  return { manifestUrl, manifestMd5, manifestSize }
}

function parsePatch(raw: unknown, fallbackVersion: string, requireVersion: boolean): EndfieldPatch | null {
  if (raw === undefined || raw === null) return null
  const patch = object(raw)
  if (!patch) throw new Error('增量更新清单无效')
  if (!Array.isArray(patch.patches) || patch.patches.length === 0) return null
  const label = requireVersion ? '预下载' : '增量更新'
  const parts = parsePackages(patch.patches, label)
  const advertised = patch.package_size === undefined ? undefined : parseSize(patch.package_size, `${label}总大小`)
  const sum = parts.reduce((total, part) => total + part.size, 0)
  if (advertised !== undefined && advertised !== sum) throw new Error(`${label}分卷大小与总大小不一致`)
  const versionValue = patch.version ?? fallbackVersion
  const version = endfieldVersion(versionValue)
  if (requireVersion && (typeof patch.version !== 'string' || !patch.version.trim())) {
    throw new Error('预下载版本号缺失')
  }
  if (!requireVersion && fallbackVersion && version !== fallbackVersion) {
    throw new Error(`${label}版本与最新版本不一致`)
  }
  let cdKey: string | undefined
  if (patch.cd_key !== undefined && patch.cd_key !== null && patch.cd_key !== '') {
    if (typeof patch.cd_key !== 'string' || patch.cd_key.length > 256 || /[\u0000-\u001f]/.test(patch.cd_key)) {
      throw new Error(`${label}解密口令无效`)
    }
    cdKey = patch.cd_key
  }
  const manifest = parseManifestInfo(patch, label)
  return {
    parts,
    cdKey,
    ...manifest,
    size: sum,
    expandedSize: patch.total_size === undefined ? undefined : parseSize(patch.total_size, `${label}解压大小`),
    version
  }
}

export function parseEndfieldRelease(raw: unknown, fallbackVersion = ''): EndfieldRelease {
  const response = requiredObject(raw, '版本接口响应')
  const proxy = Array.isArray(response.proxy_rsps) ? response.proxy_rsps : []
  const latest = proxy
    .map((entry) => object(entry))
    .find((entry) => entry?.kind === 'get_latest_game')?.get_latest_game_rsp
  const game = requiredObject(latest, '版本接口未返回 get_latest_game')
  const action = game.action
  if (typeof action !== 'number' || !Number.isSafeInteger(action) || action < 0) {
    throw new Error('版本接口动作无效')
  }
  let version = ''
  if (game.version !== undefined && game.version !== null && game.version !== '') {
    version = endfieldVersion(game.version)
  } else if (action === 1) {
    throw new Error('版本接口未返回最新版本')
  } else {
    version = fallbackVersion
  }
  const pkg = game.pkg === undefined || game.pkg === null ? null : requiredObject(game.pkg, '完整安装包')
  const packs = pkg?.packs === undefined || pkg.packs === null ? [] : pkg.packs
  const full = Array.isArray(packs) && packs.length > 0 ? parsePackages(packs, '完整安装包') : []
  const patch = parsePatch(game.patch, version, false)
  let prePatch: EndfieldPatch | null = null
  if (game.pre_patch !== undefined && game.pre_patch !== null) {
    prePatch = parsePatch(game.pre_patch, version, true)
  }
  return { action, version, full, patch, prePatch }
}

export async function readEndfieldLimitedResponse(response: Response, limit: number): Promise<Buffer> {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > limit) throw new Error('版本接口响应过大')
  if (!response.body) return Buffer.alloc(0)
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue
    total += value.byteLength
    if (total > limit) {
      await reader.cancel().catch(() => undefined)
      throw new Error('版本接口响应过大')
    }
    chunks.push(Buffer.from(value))
  }
  return Buffer.concat(chunks)
}

export async function getEndfieldRelease(
  channel: EndfieldChannel,
  localVersion: string,
  signal?: AbortSignal
): Promise<EndfieldRelease> {
  const codes = endfieldChannelCodes(channel)
  const body = {
    seq: ENDFIELD_SEQ,
    proxy_reqs: [{
      kind: 'get_latest_game',
      get_latest_game_req: {
        appcode: ENDFIELD_APP_CODE,
        launcher_appcode: ENDFIELD_LAUNCHER_APP_CODE,
        channel: codes.channel,
        sub_channel: codes.subChannel,
        version: localVersion
      }
    }]
  }
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  let response: Response
  try {
    response = await fetch(ENDFIELD_API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: combined
    })
  } catch (error) {
    if (signal?.aborted) throw signal.reason ?? error
    throw new Error('终末地版本查询失败：' + (error instanceof Error ? error.message : String(error)))
  }
  if (!response.ok) throw new Error(`终末地版本查询失败：HTTP ${response.status}`)
  const bytes = await readEndfieldLimitedResponse(response, MAX_API_BYTES)
  let parsed: unknown
  try {
    parsed = JSON.parse(bytes.toString('utf8'))
  } catch {
    throw new Error('终末地版本接口返回了无效的 JSON')
  }
  return parseEndfieldRelease(parsed, localVersion)
}
