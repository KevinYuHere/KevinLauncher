import type { AppUpdateCompatibility } from '@shared/types'

/** Optional delta that may only be applied to one exact installed version. */
export interface UpdateManifestDelta {
  fromVersion: string
  name: string
  size: number
  sha256: string
}

/** Release metadata needed to choose and verify the upgrade artifact. */
export interface UpdateManifest {
  version: string
  electron: string
  appSize: number
  payloadSize: number
  payloadSha256: string
  installerSize: number
  installerUnpackedSize?: number
  installerName: string | null
  installerSha256: string | null
  notes?: string
  compatibility?: AppUpdateCompatibility
  critical: boolean
  /** Smaller transfer for exactly `fromVersion`; the full payload stays the fallback. */
  delta?: UpdateManifestDelta
}

/** Metadata published next to a verified, installer-only Beta release. */
export interface BetaVerification {
  version: string
  installer: string
  size: number
  sha256: string
}

/** Versions become installation directory names as well as release tags. */
export const SAFE_VERSION = /^\d+(?:\.\d+)*(?:-[0-9A-Za-z.-]+)?$/
export const STABLE_VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/
/** Canonical public Beta tag (`x.y.z-beta.N`, no leading zeroes). */
export const BETA_VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)-beta\.[1-9]\d*$/

export function isBetaVersion(value: unknown): value is string {
  return typeof value === 'string' && BETA_VERSION.test(value)
}

export function payloadAssetName(version: string): string {
  return `KevinLauncher-${version}-app.zip`
}

export function installerAssetName(version: string): string {
  return `KevinLauncher-Installer-${version}.exe`
}

/** Canonical name of the delta whose only valid baseline is `fromVersion`. */
export function deltaAssetName(fromVersion: string, toVersion: string): string {
  return `KevinLauncher-${fromVersion}-to-${toVersion}-delta.json.gz`
}

export function isPositiveFileSize(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

export function isSha256(value: unknown): value is string {
  return typeof value === 'string' && /^[\da-f]{64}$/i.test(value)
}

export function matchesUpdateTransfer(
  status: number, headers: Pick<Headers, 'get'>, bytes: number,
  range?: { start: number; end: number; size: number }
): boolean {
  const location = range ? `bytes ${range.start}-${range.end - 1}/${range.size}` : null
  const length = headers.get('content-length')
  return status === (range ? 206 : 200) && headers.get('content-range') === location &&
    (length === null || Number(length) === bytes)
}

export function isRuntimeVersion(value: unknown): value is string {
  return typeof value === 'string' && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(value)
}

function parseHostSha256Alternates(value: unknown, primary: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 2) throw new Error('更新兼容信息无效')
  const alternates: string[] = []
  for (const item of value) {
    if (!isSha256(item)) throw new Error('更新兼容信息无效')
    const hash = item.toLowerCase()
    if (hash === primary || alternates.includes(hash)) throw new Error('更新兼容信息无效')
    alternates.push(hash)
  }
  return alternates
}

export function parseUpdateCompatibility(value: unknown): AppUpdateCompatibility | undefined {
  if (value == null) return undefined
  const { shellProtocol, installProtocol, dataSchema, hostSha256, hostSha256Alternates } =
    value as Partial<AppUpdateCompatibility>
  if (!isPositiveFileSize(shellProtocol) || !isPositiveFileSize(installProtocol) ||
      !isPositiveFileSize(dataSchema) || !isSha256(hostSha256)) throw new Error('更新兼容信息无效')
  const primary = hostSha256.toLowerCase()
  const alternates = parseHostSha256Alternates(hostSha256Alternates, primary)
  return {
    shellProtocol, installProtocol, dataSchema, hostSha256: primary,
    ...(alternates.length ? { hostSha256Alternates: alternates } : {})
  }
}

/** A target may name the installed raw host fingerprint as a verified variant. */
export function isHotUpdateCompatible(
  current: AppUpdateCompatibility | undefined,
  target: AppUpdateCompatibility | undefined
): boolean {
  if (!current || !target || current.shellProtocol < 2 ||
      typeof current.hostSha256 !== 'string' || typeof target.hostSha256 !== 'string' ||
      !isSha256(current.hostSha256) || !isSha256(target.hostSha256) ||
      current.shellProtocol !== target.shellProtocol ||
      current.installProtocol !== target.installProtocol || current.dataSchema !== target.dataSchema) {
    return false
  }
  const currentHost = current.hostSha256.toLowerCase()
  const targetHost = target.hostSha256.toLowerCase()
  if (currentHost === targetHost) return true
  return Array.isArray(target.hostSha256Alternates) &&
    target.hostSha256Alternates.some(hash => isSha256(hash) && hash.toLowerCase() === currentHost)
}

/** Sorted lowercase variants; malformed cached data is treated as empty. */
function hostAlternates(compatibility: AppUpdateCompatibility): string[] {
  if (!Array.isArray(compatibility.hostSha256Alternates)) return []
  return [...new Set(compatibility.hostSha256Alternates
    .filter(hash => isSha256(hash))
    .map(hash => hash.toLowerCase()))].sort()
}

/**
 * Exact descriptor equality for a downloaded application ZIP.
 *
 * Unlike `isHotUpdateCompatible`, the primary fingerprint of one descriptor is
 * never replaced by the other side's optional variants: both descriptors must
 * name the same raw host bytes and the same known variants. This keeps the
 * verified payload's own `release-compatibility.json` strictly consistent with
 * the manifest that selected it.
 */
export function isExactUpdateCompatibility(
  current: AppUpdateCompatibility | undefined,
  target: AppUpdateCompatibility | undefined
): boolean {
  if (!current || !target ||
      current.shellProtocol !== target.shellProtocol ||
      current.installProtocol !== target.installProtocol ||
      current.dataSchema !== target.dataSchema ||
      typeof current.hostSha256 !== 'string' || typeof target.hostSha256 !== 'string' ||
      !isSha256(current.hostSha256) || !isSha256(target.hostSha256) ||
      current.hostSha256.toLowerCase() !== target.hostSha256.toLowerCase()) {
    return false
  }
  const currentAlternates = hostAlternates(current)
  const targetAlternates = hostAlternates(target)
  return currentAlternates.length === targetAlternates.length &&
    currentAlternates.every((hash, index) => hash === targetAlternates[index])
}

/**
 * Deltas are tied to one exact installed version. Anything else (ranges, a
 * noncanonical asset name, missing size/hash) would make us download an
 * unverifiable or inapplicable artifact, so the whole descriptor is rejected.
 */
function parseUpdateDelta(value: unknown, version: string): UpdateManifestDelta | undefined {
  if (value == null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('更新清单差量格式无效')
  const { fromVersion, name, size, sha256 } = value as Record<string, unknown>
  if (typeof fromVersion !== 'string' || !SAFE_VERSION.test(fromVersion) || fromVersion === version ||
      name !== deltaAssetName(fromVersion, version) || !isPositiveFileSize(size) || !isSha256(sha256)) {
    throw new Error('更新清单缺少有效的差量来源、名称、大小或校验值')
  }
  return { fromVersion, name, size, sha256: sha256.toLowerCase() }
}

export function parseUpdateManifest(raw: string, expectedVersion?: string): UpdateManifest {
  const data: unknown = JSON.parse(raw)
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('更新清单格式无效')
  const { version, electron, appSize, payloadSize, payloadSha256, installerSize, installerName,
    installerSha256, installerUnpackedSize, notes, critical, compatibility, delta } =
    data as Record<string, unknown>
  if (typeof version !== 'string' || !SAFE_VERSION.test(version) ||
      (expectedVersion !== undefined && version !== expectedVersion) ||
      !isRuntimeVersion(electron) || !isPositiveFileSize(appSize) ||
      !isPositiveFileSize(payloadSize) || !isSha256(payloadSha256)) {
    throw new Error('更新清单缺少匹配的版本、运行库或应用包校验信息')
  }
  const parsedDelta = parseUpdateDelta(delta, version)
  const optional = {
    notes: typeof notes === 'string' ? notes.trim() : undefined, critical: critical === true,
    compatibility: parseUpdateCompatibility(compatibility),
    ...(parsedDelta ? { delta: parsedDelta } : {})
  }
  if (installerSize == null || installerSize === 0) {
    if (installerName != null || installerSha256 != null) throw new Error('更新清单安装程序信息不完整')
    return {
      version, electron, appSize, payloadSize, payloadSha256: payloadSha256.toLowerCase(),
      installerSize: 0, installerName: null, installerSha256: null, ...optional
    }
  }
  if (!isPositiveFileSize(installerSize) || installerName !== installerAssetName(version) ||
      !isSha256(installerSha256) ||
      installerUnpackedSize !== undefined && !isPositiveFileSize(installerUnpackedSize)) {
    throw new Error('更新清单缺少匹配的安装程序校验信息')
  }
  return {
    version, electron, appSize, payloadSize, payloadSha256: payloadSha256.toLowerCase(),
    installerSize, installerUnpackedSize: installerUnpackedSize as number | undefined,
    installerName, installerSha256: installerSha256.toLowerCase(), ...optional
  }
}

/**
 * Parse the locally generated `beta-verification.json` that a verified Beta
 * publishes next to its installer. Beta releases are installer-only, so the
 * release-level permission checks are part of the metadata we accept.
 */
export function parseBetaVerification(raw: string, expectedVersion?: string): BetaVerification {
  const data: unknown = JSON.parse(raw)
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Beta 验证清单格式无效')
  const { version, installer, size, sha256, installerMode, entryMode, runtimeMode } =
    data as Record<string, unknown>
  if (typeof version !== 'string' || !isBetaVersion(version) ||
      (expectedVersion !== undefined && version !== expectedVersion) ||
      installer !== installerAssetName(version) ||
      !isPositiveFileSize(size) || !isSha256(sha256) ||
      installerMode !== 'requireAdministrator' || entryMode !== 'requireAdministrator' ||
      runtimeMode !== 'asInvoker') {
    throw new Error('Beta 验证清单缺少匹配的版本、安装包、大小、校验值或执行权限')
  }
  return { version, installer, size, sha256: sha256.toLowerCase() }
}
