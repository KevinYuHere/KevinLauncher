import { compareVersions } from '@shared/version'
import type { IdentityVInstallerRef } from '@shared/types'

/**
 * Identity V's Windows companion is distributed as `idv-login` by KKeygen.
 * The former owner (Alexander-Porter) renamed the repository; GitHub keeps the
 * same repository id, so the checks below are pinned to the id and to the
 * canonical URLs instead of to a release version.
 *
 * Fixed references used while implementing this format (2026-12-01):
 * - repository (id 670927696): https://github.com/KKeygen/idv-login
 * - public release list:
 *   https://api.github.com/repositories/670927696/releases?per_page=100
 * - stable release format, e.g. v6.3.4-stable:
 *   https://github.com/KKeygen/idv-login/releases/tag/v6.3.4-stable
 *   Windows asset `idv-login-v6.3.4-stable.exe`, size 62878457,
 *   digest sha256:86a17a801e0f564e088028db835316f0ec5b0e9090136291634a90d0c61ef183
 * - beta release format, e.g. v6.3.3-beta:
 *   https://github.com/KKeygen/idv-login/releases/tag/v6.3.3-beta
 *   Windows asset `idv-login-v6.3.3-beta.exe`, size 62819224,
 *   digest sha256:e37f3dc788170252671cd9855ffb0af22940a04d4bab7fe86a507c7cfcba65f8
 *   (the upstream beta is published with `prerelease: false`; the `-beta`
 *   suffix is the stage marker, while a GitHub `prerelease` entry is valid too)
 * - Inno script (install paths / no uninstall registry key):
 *   https://github.com/KKeygen/idv-login/blob/v6.3.4-stable/inno/idv-login.iss
 * - build workflow (writes `VERSION="<tag>"` into src/buildinfo.py):
 *   https://github.com/KKeygen/idv-login/blob/v6.3.4-stable/.github/workflows/build-stable.yaml
 *
 * Only public metadata is consumed here. No Starward or upstream code/data is
 * copied into the launcher.
 */

export const IDENTITY_V_REPOSITORY_ID = 670927696
export const IDENTITY_V_REPOSITORY = 'KKeygen/idv-login'
export const IDENTITY_V_RELEASES_URL =
  `https://api.github.com/repositories/${IDENTITY_V_REPOSITORY_ID}/releases?per_page=100`
const RELEASE_API_PREFIX = `https://api.github.com/repos/${IDENTITY_V_REPOSITORY}/releases/`
const RELEASE_HTML_PREFIX = `https://github.com/${IDENTITY_V_REPOSITORY}/releases/tag/`
const RELEASE_DOWNLOAD_PREFIX = `https://github.com/${IDENTITY_V_REPOSITORY}/releases/download/`

/**
 * Upstream tags are `v6.3.4-stable`, `v6.3.3-beta`, or a historical four-part
 * core such as `v5.8.3.1-stable`. Keep the core in one named group so the stage
 * is never read from a repeated capture group's position.
 */
const VERSION_CORE_SOURCE = '(?:0|[1-9][0-9]*)(?:\\.(?:0|[1-9][0-9]*)){1,3}'
const VERSION_STAGE_SOURCE = '(?:stable|beta)'
const VERSION_TAG = new RegExp(
  `^v?(?<core>${VERSION_CORE_SOURCE})(?:-(?<stage>${VERSION_STAGE_SOURCE}))?$`,
  'i'
)
const SHA256_DIGEST = /^sha256:([0-9a-f]{64})$/i
const ASSET_NAME_PART = /^[0-9A-Za-z._-]+$/

/**
 * Hosts GitHub may redirect a release asset to. The first URL is checked to be
 * the exact canonical GitHub release URL; redirects are then restricted to
 * these GitHub-controlled hosts.
 */
const ASSET_REDIRECT_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com'
])

export interface IdentityVVersion {
  /** Display form without a leading `v`, e.g. `6.3.4-stable`. */
  text: string
  /** Numeric core, e.g. `6.3.4`. */
  core: string
  /** `null` for a tag without a stage suffix (treated as stable). */
  stage: 'stable' | 'beta' | null
  /** Sort key: stable has no pre-release suffix, beta keeps `-beta`. */
  key: string
}

export interface IdentityVInstallerAsset {
  name: string
  size: number
  /** Lower-case hex SHA-256 (without the `sha256:` prefix). */
  sha256: string
  /** Exact canonical `github.com/.../releases/download/...` URL. */
  url: string
}

export interface IdentityVRelease {
  id: number
  tag: string
  version: IdentityVVersion
  asset: IdentityVInstallerAsset
  publishedAt: string | null
}

/** Validate a release/installed version independently of any network input. */
export function parseIdentityVVersion(value: unknown): IdentityVVersion | null {
  if (typeof value !== 'string') return null
  const match = VERSION_TAG.exec(value.trim())
  const core = match?.groups?.core
  if (!match || !core) return null
  const stageText = match.groups?.stage?.toLowerCase()
  const stage = stageText === 'beta' ? 'beta' : stageText === 'stable' ? 'stable' : null
  const text = stage ? `${core}-${stage}` : core
  return { text, core, stage, key: stage === 'beta' ? `${core}-beta` : core }
}

/**
 * Whether `candidate` is a newer release than `current`.
 *
 * Comparison is SemVer-like: a higher numeric core always wins, a stable
 * release outranks the beta with the same core, and an older stable line is
 * never considered newer than an installed beta. This is the single guard
 * against downgrades for both online and cached release metadata.
 */
export function isIdentityVNewerVersion(candidate: string, current: string): boolean {
  const next = parseIdentityVVersion(candidate)
  const installed = parseIdentityVVersion(current)
  return !!next && !!installed && compareVersions(next.key, installed.key) > 0
}

/**
 * Newest published Windows installer offered by a GitHub release list.
 *
 * Drafts are never eligible. Beta tags and GitHub pre-releases are eligible:
 * when a beta has a higher core it is the newer release, while a stable release
 * with the same core outranks its beta (compareVersions handles the pre-release
 * suffix). Nothing here ever lowers the version selected for an installed copy;
 * callers compare the result with the installed marker before offering it.
 */
export function selectIdentityVRelease(value: unknown): IdentityVRelease | null {
  if (!Array.isArray(value)) throw new Error('GitHub 发行列表格式无效')
  let best: IdentityVRelease | null = null
  for (const item of value) {
    const release = parseIdentityVRelease(item)
    if (!release) continue
    if (!best) {
      best = release
      continue
    }
    const order = compareVersions(release.version.key, best.version.key)
    if (order > 0) {
      best = release
    } else if (order === 0) {
      const left = release.publishedAt ? Date.parse(release.publishedAt) : 0
      const right = best.publishedAt ? Date.parse(best.publishedAt) : 0
      if (Number.isFinite(left) && left > (Number.isFinite(right) ? right : 0)) best = release
    }
  }
  return best
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function parseIdentityVRelease(value: unknown): IdentityVRelease | null {
  const raw = record(value)
  // Published releases may be beta-suffixed or regular; both are public.
  // Only a draft is hidden. `raw.prerelease` is intentionally not a filter.
  if (!raw || raw.draft === true) return null
  if (typeof raw.tag_name !== 'string') return null
  const tag = raw.tag_name.trim()
  const version = parseIdentityVVersion(tag)
  // `-mac` and other suffixes do not parse; beta is a valid stage.
  if (!version) return null
  const id = typeof raw.id === 'number' && Number.isSafeInteger(raw.id) && raw.id > 0 ? raw.id : null
  if (!id) return null
  if (raw.url !== `${RELEASE_API_PREFIX}${id}`) return null
  if (raw.html_url !== `${RELEASE_HTML_PREFIX}${encodeURIComponent(tag)}`) return null
  if (!Array.isArray(raw.assets)) return null

  const expectedName = `idv-login-${tag}.exe`
  const matches = raw.assets.filter((asset) => record(asset)?.name === expectedName)
  if (matches.length !== 1) return null
  const asset = parseIdentityVAsset(matches[0], tag, expectedName)
  if (!asset) return null

  const publishedAt = typeof raw.published_at === 'string' && Number.isFinite(Date.parse(raw.published_at))
    ? raw.published_at
    : null
  return { id, tag, version, asset, publishedAt }
}

function parseIdentityVAsset(value: unknown, tag: string, expectedName: string): IdentityVInstallerAsset | null {
  const raw = record(value)
  if (!raw || raw.name !== expectedName) return null
  if (raw.state !== undefined && raw.state !== 'uploaded') return null
  if (!ASSET_NAME_PART.test(expectedName) || expectedName.includes('..')) return null
  if (typeof raw.size !== 'number' || !Number.isSafeInteger(raw.size) || raw.size <= 0) return null
  if (typeof raw.digest !== 'string') return null
  const digest = SHA256_DIGEST.exec(raw.digest.trim())
  if (!digest) return null
  const url = expectedIdentityVAssetUrl(tag, expectedName)
  if (raw.browser_download_url !== url) return null
  return { name: expectedName, size: raw.size, sha256: digest[1].toLowerCase(), url }
}

function expectedIdentityVAssetUrl(tag: string, assetName: string): string {
  return `${RELEASE_DOWNLOAD_PREFIX}${encodeURIComponent(tag)}/${encodeURIComponent(assetName)}`
}

/** Exact canonical URL of the Windows installer for a release tag. */
export function identityVAssetUrl(tag: string, assetName: string): string {
  return expectedIdentityVAssetUrl(tag, assetName)
}

/** A cache filename that uniquely identifies release + asset + content. */
export function identityVInstallerFileName(
  release: { asset: Pick<IdentityVInstallerAsset, 'name' | 'size' | 'sha256'> }
): string {
  const base = release.asset.name.replace(/\.exe$/i, '')
  return `${base}.${release.asset.size}.${release.asset.sha256}.exe`
}

/** Safe reference to the exact installer; it contains no path or URL. */
export function identityVInstallerReference(
  release: Pick<IdentityVRelease, 'tag' | 'asset'>
): IdentityVInstallerRef {
  return {
    tag: release.tag,
    assetName: release.asset.name,
    size: release.asset.size,
    sha256: release.asset.sha256
  }
}

/**
 * Validate an untrusted installer reference. Extra fields (for example a path
 * or URL) are ignored, and the canonical asset name is rebuilt from the tag so
 * the renderer can never select a file outside the private cache. The service
 * accepts it only when the path was verified by a check or matches the trusted
 * local download record, then re-verifies size and SHA-256 before opening.
 */
export function parseIdentityVInstallerReference(value: unknown): IdentityVInstallerRef | null {
  const raw = record(value)
  if (!raw || typeof raw.tag !== 'string') return null
  const tag = raw.tag.trim()
  const version = parseIdentityVVersion(tag)
  if (!version) return null
  const assetName = `idv-login-${tag}.exe`
  if (raw.assetName !== assetName) return null
  if (!ASSET_NAME_PART.test(assetName) || assetName.includes('..')) return null
  if (typeof raw.size !== 'number' || !Number.isSafeInteger(raw.size) || raw.size <= 0) return null
  if (typeof raw.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(raw.sha256)) return null
  return { tag, assetName, size: raw.size, sha256: raw.sha256.toLowerCase() }
}

export interface IdentityVCacheRecord {
  schema: 1
  tag: string
  assetName: string
  size: number
  sha256: string
  url: string
  verifiedAt: string
}

export function identityVCacheRecord(release: IdentityVRelease, verifiedAt: string): IdentityVCacheRecord {
  return {
    schema: 1,
    tag: release.tag,
    assetName: release.asset.name,
    size: release.asset.size,
    sha256: release.asset.sha256,
    url: release.asset.url,
    verifiedAt
  }
}

/**
 * Rebuild a release from the local metadata file. This file lives in the
 * launcher's user data and is therefore treated as untrusted: every field is
 * checked again and the URL must still be the exact canonical asset URL.
 */
export function parseIdentityVCacheRecord(value: unknown): IdentityVRelease | null {
  const raw = record(value)
  if (!raw || raw.schema !== 1) return null
  if (typeof raw.tag !== 'string' || typeof raw.assetName !== 'string') return null
  const version = parseIdentityVVersion(raw.tag)
  if (!version) return null
  if (raw.assetName !== `idv-login-${raw.tag}.exe`) return null
  if (typeof raw.size !== 'number' || !Number.isSafeInteger(raw.size) || raw.size <= 0) return null
  if (typeof raw.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(raw.sha256)) return null
  if (typeof raw.url !== 'string') return null
  if (raw.url !== identityVAssetUrl(raw.tag, raw.assetName)) return null
  return {
    id: 0,
    tag: raw.tag,
    version,
    asset: { name: raw.assetName, size: raw.size, sha256: raw.sha256, url: raw.url },
    publishedAt: null
  }
}

/** Validate a redirect target before the downloader follows it. */
export function isAllowedIdentityVAssetRedirect(value: string | URL): boolean {
  try {
    const url = value instanceof URL ? value : new URL(value)
    return url.protocol === 'https:' &&
      url.username === '' && url.password === '' &&
      (url.port === '' || url.port === '443') &&
      ASSET_REDIRECT_HOSTS.has(url.hostname.toLowerCase())
  } catch {
    return false
  }
}

/** Parse the installed version marker from buildinfo.pyc/buildinfo.py bytes. */
export function parseInstalledIdentityVVersion(text: string): string | null {
  const tokenSource = `v?${VERSION_CORE_SOURCE}(?:-${VERSION_STAGE_SOURCE})?`
  // Compileall ships only the compiled module. Marshalled constants keep the
  // version string intact but not necessarily next to the attribute name.
  const assigned = new RegExp(
    `VERSION[\\s\\u0000]*=[\\s\\u0000]*["'](${tokenSource})["']`,
    'i'
  ).exec(text)
  if (assigned) {
    const version = parseIdentityVVersion(assigned[1])
    if (version) return version.text
  }
  // Marshalled strings end directly before the next value's type byte, which
  // is often an ASCII letter (for example `N` for None). A trailing `\b` would
  // therefore reject a perfectly valid version in a real .pyc.
  const bare = new RegExp(`v?${VERSION_CORE_SOURCE}-${VERSION_STAGE_SOURCE}`, 'gi')
  const found: IdentityVVersion[] = []
  for (const match of text.matchAll(bare)) {
    const version = parseIdentityVVersion(match[0])
    if (version) found.push(version)
  }
  if (found.length === 0) return null
  // A buildinfo module normally contains one version. If an installation was
  // assembled from more than one record, prefer the newest; stable outranks a
  // same-core beta through the shared SemVer comparison.
  found.sort((left, right) => compareVersions(right.key, left.key))
  return found[0].text
}
