import assert from 'node:assert/strict'
import { spawn, execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { access, copyFile, cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { basename, dirname, isAbsolute, join, parse, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isNewerVersion } from '../src/shared/version.ts'
import { shippedThemePacks } from './shipped-theme-packs.mjs'
import {
  isBetaVersion,
  isPositiveFileSize,
  parseBetaVerification,
  parseUpdateCompatibility,
  parseUpdateManifest,
  payloadAssetName
} from '../src/main/services/appUpdateManifest.ts'
import { downloadInstaller, downloadPayload, releasedAssets } from './verify-release.mjs'
import { LEGACY_HOST_BASELINE } from './host-fingerprint.mjs'
import { identifyFile, verifyLocalAssets } from './release-assets.mjs'
import { readReleaseVersion } from './release-source.mjs'
import {
  STABLE_FEATURE_INTRO_TITLES,
  STABLE_MIGRATION_VERSION,
  assertStableFeatureIntroPolicy,
  assertStableMigrationPolicy,
  readJson,
  runStableMigrationAcceptance
} from './verify-windows-migration.mjs'
import windowsExecutable from './windows-executable.js'
import { assertNoWallpaperHostInPayload, verifyWallpaperHost } from './verify-wallpaper-host.mjs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const windowsLayout = createRequire(import.meta.url)('../src/shared/windowsLayout.json')
const windowsProbe = fileURLToPath(new URL('./verify-setup-windows.ps1', import.meta.url))
const run = promisify(execFile)
const samePath = (actual, expected) => actual?.toLowerCase() === expected.toLowerCase()
const escapeRegExp = value => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const FRESH_HUD_DEFAULTS = Object.freeze({
  enabled: true,
  alwaysVisible: true,
  metrics: ['fps', 'gpu', 'cpu'],
  backgroundMode: 'gradient',
  borderWidth: 2,
  borderColor: '#A7AD48'
})
const FEATURE_INTRO_TEXT = '全新功能「KEVIN HUD」现已上线！请前往模块管理体验！'
const LEGACY_FEATURE_INTRO_VERSION = '3.0.0-beta.13'
// App-only patches may only be offered from one exact published predecessor.
// Every patch in the 3.1.x chain must keep the
// canonical 3.1.0 host fingerprint and the verified Electron 44.7.0 runtime
// instead of forcing a full installer; afterPack keeps the same host when only
// HUD helper sources move.
const STABLE_LIGHT_UPDATE_ELECTRON = '44.7.0'
const STABLE_LIGHT_UPDATE_BASELINE = '3.1.0'
const STABLE_LIGHT_UPDATES = Object.freeze({
  '3.1.1': Object.freeze({ fromVersion: '3.1.0', critical: false }),
  '3.1.2': Object.freeze({ fromVersion: '3.1.1', critical: true }),
  '3.1.3': Object.freeze({ fromVersion: '3.1.2', critical: true }),
  '3.1.4': Object.freeze({ fromVersion: '3.1.3', critical: true }),
  '3.1.5': Object.freeze({ fromVersion: '3.1.4', critical: true }),
  '3.1.6': Object.freeze({ fromVersion: '3.1.5', critical: true })
})
// The published 3.1.x host chain. The canonical release checkout hashes Windows
// text as CRLF (0885); the measured LF equivalent is the only alternate 3.1.2+
// may advertise. Both hashes are raw bytes, never normalized replacements.
const STABLE_LIGHT_UPDATE_HOST = LEGACY_HOST_BASELINE.fullSha256.crlf
const STABLE_LIGHT_UPDATE_LF_HOST = LEGACY_HOST_BASELINE.fullSha256.lf
const setupField = label => `[...document.querySelectorAll('.setup-field')].find(field =>
  field.querySelector('.setup-field-label')?.textContent.trim() === ${JSON.stringify(label)})`

/**
 * Shared shell, Electron runtime and installer-owned files live outside the
 * versioned `resources/app-<version>` directory. The app-only ZIP must never
 * carry them, otherwise a lightweight update would silently replace a host
 * that the running installation still depends on.
 */
function assertNoSharedHostInPayload(files, label) {
  const sharedTopLevel = new Set([
    'app', 'locales', 'resources', 'swiftshader',
    'kevinlauncher.exe', 'kevinlauncherruntime.exe',
    'kevinlaunchertrial.exe', 'kevinlaunchertrialruntime.exe',
    'electron.exe', 'elevate.exe', 'hpatchz.exe', 'icon.ico', 'icon.png',
    'app-version.txt', 'app-activation.json', 'install.json', 'loader.js',
    'ffmpeg.dll', 'libegl.dll', 'libglesv2.dll', 'd3dcompiler_47.dll',
    'dxcompiler.dll', 'dxil.dll', 'vk_swiftshader.dll', 'vulkan-1.dll',
    'icudtl.dat', 'resources.pak', 'chrome_100_percent.pak', 'chrome_200_percent.pak',
    'snapshot_blob.bin', 'v8_context_snapshot.bin', 'vk_swiftshader_icd.json',
    'license.electron.txt', 'licenses.chromium.html'
  ])
  // App-owned native helpers live under out/native and must stay allowed.
  const sharedAnywhere = new Set([
    'kevinlauncher.exe', 'kevinlauncherruntime.exe',
    'kevinlaunchertrial.exe', 'kevinlaunchertrialruntime.exe',
    'electron.exe', 'elevate.exe', 'hpatchz.exe', 'loader.js',
    'app-version.txt', 'app-activation.json', 'install.json',
    'ffmpeg.dll', 'libegl.dll', 'libglesv2.dll', 'd3dcompiler_47.dll',
    'dxcompiler.dll', 'dxil.dll', 'vk_swiftshader.dll', 'vulkan-1.dll',
    'icudtl.dat', 'resources.pak', 'chrome_100_percent.pak', 'chrome_200_percent.pak',
    'snapshot_blob.bin', 'v8_context_snapshot.bin', 'vk_swiftshader_icd.json',
    'license.electron.txt', 'licenses.chromium.html'
  ])
  const runtimeFile = /\.(?:exe|dll|pak|dat|bin)$/i
  for (const file of files) {
    const parts = String(file).split(/[\\/]/).filter(Boolean)
    const top = parts[0]?.toLowerCase()
    const name = parts.at(-1)?.toLowerCase()
    if (!top || !name) throw new Error(label + '包含空文件路径')
    if (sharedTopLevel.has(top) || sharedAnywhere.has(name) ||
        (parts.length === 1 && runtimeFile.test(top))) {
      throw new Error(label + '包含共享宿主或运行库文件：' + file)
    }
  }
}

/**
 * Compare only the descriptor fields that every published updater understands.
 * 3.1.0/3.1.1 predate the optional line-ending alternates, so their raw host
 * fingerprint and three exact protocols must still match the target; the newer
 * optional field may not be required from those published manifests.
 */
function assertSameRawCompatibility(actual, expected, message) {
  for (const field of ['shellProtocol', 'installProtocol', 'dataSchema', 'hostSha256']) {
    assert.equal(actual?.[field], expected?.[field], message + '：' + field)
  }
}

/**
 * 3.1.2 and later keep the canonical raw host as their primary fingerprint and
 * must also advertise the measured LF equivalent. Published 3.1.0/3.1.1
 * updaters cannot read the optional field, so those comparisons stay on the
 * raw fields.
 */
function assertLightUpdateHostAlternates(compatibility, version, canonicalHostSha256, lfHostSha256) {
  // The published 3.1.0/3.1.1 updaters predate the optional newline alternate.
  // Every later stable light update is built by afterPack, which must keep the
  // published canonical primary and advertise the measured LF equivalent.
  if (version === '3.1.0' || version === '3.1.1') return
  assert.equal(compatibility.hostSha256, canonicalHostSha256,
    version + ' 更新清单必须保留规范宿主原始指纹')
  assert.ok(Array.isArray(compatibility.hostSha256Alternates),
    version + ' 更新清单必须声明已知的宿主行尾等价指纹')
  assert.ok(compatibility.hostSha256Alternates.includes(lfHostSha256),
    version + ' 更新清单必须覆盖已实测的 LF 宿主指纹 ' + lfHostSha256)
}

/**
 * The actual lightweight-update gate: the parsed candidate and the published
 * source manifest must agree on Electron, protocols and the raw host
 * fingerprint, and the installed bytes of both versions must confirm it.
 */
function assertLightUpdateCompatibility({ candidate, source, installedSource, installedTarget, electron }) {
  assert.ok(candidate.compatibility, candidate.version + ' 更新清单必须声明兼容信息')
  assert.ok(source.compatibility, '已发布 v' + source.version + ' 更新清单必须声明兼容信息')
  assert.ok(installedSource, '已安装 v' + source.version + ' 必须提供兼容信息')
  assert.ok(installedTarget, '已安装 ' + candidate.version + ' 必须提供兼容信息')
  assert.equal(candidate.electron, electron, candidate.version + ' 更新清单必须使用 Electron ' + electron)
  assert.equal(source.electron, electron, '已发布 v' + source.version + ' 更新清单必须使用 Electron ' + electron)
  assert.equal(candidate.electron, source.electron,
    candidate.version + ' 与 v' + source.version + ' 的 Electron 版本必须一致')
  assertSameRawCompatibility(candidate.compatibility, source.compatibility,
    candidate.version + ' 的原始宿主指纹与协议必须与已发布 v' + source.version + ' 完全一致')
  assert.deepEqual(installedSource, source.compatibility,
    '已安装 v' + source.version + ' 资源的兼容信息必须与公开清单一致')
  assert.deepEqual(installedTarget, candidate.compatibility,
    '已安装 ' + candidate.version + ' 资源的兼容信息必须与候选清单一致')
  assertSameRawCompatibility(installedSource, installedTarget,
    '轻量更新前后宿主协议与原始兼容指纹必须保持不变')
}

/**
 * The exact one-time batch carried by an app-only patch: inherit the 3.1.0
 * introduction recipe and append the game-icon repair. It must match the
 * versioned file packaged in `upgrade-migration.json`, not a verifier-only
 * approximation.
 */
function expectedLightUpdateMigration(version) {
  return {
    schema: 3,
    version,
    baseline: '3.1.0',
    operations: ['repair-game-icons']
  }
}

function assertLightUpdateMigration(recipe, version, label) {
  assert.deepEqual(recipe, expectedLightUpdateMigration(version),
    label + '必须内嵌继承 3.1.0 基线并追加游戏图标修复的精确升级配方')
}

/** A critical patch must carry its own exact-version release policy marker. */
function assertLightUpdatePolicy(files, version, label, critical) {
  if (!critical) return
  assert.ok(files['theme-policy.json'], label + '缺少版本化发布策略')
  const policy = JSON.parse(files['theme-policy.json'].toString('utf8'))
  assert.equal(policy.version, version, label + '的发布策略必须属于 ' + version)
  assert.equal(policy.critical, true, label + '的发布策略必须标记 critical=true')
  if (version === '3.1.6') assert.equal(policy.intro?.action, 'annualReport', label + '缺少年度游戏报告邀请')
}

if (process.platform !== 'win32' || process.env.GITHUB_ACTIONS !== 'true' ||
    process.env.RUNNER_ENVIRONMENT !== 'github-hosted' || !process.env.RUNNER_TEMP) {
  throw new Error('正式安装和覆盖升级验证需要一次性的 GitHub 托管 Windows 运行器')
}
const live = process.argv.includes('--live-beta-channel')
let liveBetaVersion = null
let liveFromVersion = null
if (live) {
  const args = process.argv.slice(2)
  const target = args[1]
  const from = args.length === 4 && args[2] === '--from-version' ? args[3] : args.length === 2 ? '2.0.5' : null
  if (args[0] !== '--live-beta-channel' || !isBetaVersion(target) ||
      !(from === '2.0.5' || isBetaVersion(from)) || !isNewerVersion(target, from)) {
    throw new Error('实时 Beta 通道验证用法：node scripts/verify-windows-release.mjs ' +
      '--live-beta-channel <目标 Beta> [--from-version <2.0.5 或已发布 Beta>]')
  }
  liveBetaVersion = target
  liveFromVersion = from
}
// v2.0.5 is the legacy installer/app pair. A published Beta source is already
// a modern production installation and must run without verifier-only switches.
const legacyLiveSource = live && liveFromVersion === '2.0.5'
const dir = live
  ? await mkdtemp(join(process.env.RUNNER_TEMP, 'kl-live-beta-verification-'))
  : resolve(process.argv[2])
const beta = !live && process.argv[3] === '--beta-from-worktree'
const scenario = live ? 'live-beta' : beta ? process.argv[5] : 'release'
if (!live && (!['fresh', 'legacy-tray', 'release'].includes(scenario) || (beta && scenario === 'release'))) {
  throw new Error('Beta 安装验证须在独立运行器请选择 fresh 或 legacy-tray')
}
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', windowsHide: true }).trim()
const betaRecord = beta ? JSON.parse(await readFile(join(dir, 'beta-verification.json'), 'utf8')) : null
if (beta && !isBetaVersion(betaRecord.version)) throw new Error('预期本地 Beta 版本')
const liveBeta = live
  ? await loadPublishedBeta(liveBetaVersion, dir, legacyLiveSource ? {} : { expectedElectron: null })
  : null
const liveSourceDir = live && !legacyLiveSource ? join(dir, 'published-source') : null
if (liveSourceDir) await mkdir(liveSourceDir, { recursive: true })
const liveSourceBeta = liveSourceDir
  ? await loadPublishedBeta(liveFromVersion, liveSourceDir, { expectedElectron: null, withPayload: false })
  : null
const source = live ? {
  version: liveBeta.manifest.version,
  electron: liveBeta.manifest.electron,
  sha: process.env.GITHUB_SHA ?? null,
  tree: null
} : beta || process.argv[3] === '--from-worktree' ? {
  ...(beta ? { version: betaRecord.version, electron: createRequire(import.meta.url)('../package.json').devDependencies.electron }
    : readReleaseVersion()), sha: git('rev-parse', 'HEAD'), tree: git('rev-parse', 'HEAD^{tree}')
} : JSON.parse(await readFile(process.argv[3], 'utf8'))
const installer = live ? null : join(dir, 'KevinLauncher-Installer-' + source.version + '.exe')
const assets = live ? liveBeta.assets
  : beta ? await verifyBetaInstaller() : await verifyLocalAssets(dir, source.version, source.electron)
const root = beta || live ? await betaFixtureRoot() : await mkdtemp(join(process.env.RUNNER_TEMP, 'kl-release-check-'))
const children = new Set()
let startupSequence = 0
let activity
let liveInstalled
const sandboxData = name => join(root, beta && name === 'fresh' ? '中文 数据位置' : name, 'KevinLauncherData')
const sandboxInstall = name => join(root, beta && name === 'fresh' ? '中文 安装位置' : name, 'KevinLauncher')

async function windows(action, ...args) {
  const shell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const { stdout } = await run(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', windowsProbe, '-Action', action, ...args], { windowsHide: true, timeout: 26000 })
  return stdout.trim() ? JSON.parse(stdout.trim()) : null
}

async function githubJson(path) {
  const token = process.env.GH_TOKEN
  let lastError
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch('https://api.github.com/repos/KevinYuHere/KevinLauncher' + path, {
        headers: {
          accept: 'application/vnd.github+json',
          'user-agent': 'KevinLauncher',
          ...(token ? { authorization: 'Bearer ' + token } : {})
        },
        signal: AbortSignal.timeout(30_000)
      })
      if (!response.ok) throw new Error('GitHub API ' + path + ' 返回 HTTP ' + response.status)
      return await response.json()
    } catch (error) {
      lastError = error
      if (attempt < 3) await delay(500 * attempt)
    }
  }
  throw lastError
}

async function fetchReleaseAsset(asset, description) {
  const token = process.env.GH_TOKEN
  const headers = { accept: 'application/octet-stream', 'user-agent': 'KevinLauncher' }
  if (token && new URL(asset.url).hostname === 'api.github.com') headers.authorization = 'Bearer ' + token
  let lastError
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(asset.url, { headers, signal: AbortSignal.timeout(90_000) })
      if (!response.ok) throw new Error('HTTP ' + response.status)
      return Buffer.from(await response.arrayBuffer())
    } catch (error) {
      lastError = error
      if (attempt < 3) await delay(250 * 2 ** (attempt - 1))
    }
  }
  throw new Error(description + '下载失败：' + lastError.message, { cause: lastError })
}

function assertAssetDigest(asset, sha256, description) {
  if (asset.digest) {
    assert.equal(String(asset.digest).toLowerCase(), 'sha256:' + sha256, description + '与 GitHub 摘要不一致')
  }
}

/**
 * Reads the already published Beta release. The old public 2.0.5 client only
 * consumes the conventional manifest, so the old channel check requires the
 * exact Electron 44.7.0 runtime and the full application ZIP. A published
 * modern Beta source passes `expectedElectron: null`; its target must instead
 * match the source installation's runtime before a delta can be applied.
 */
async function loadPublishedBeta(
  version,
  targetDir,
  { expectedElectron = '44.7.0', withPayload = true } = {}
) {
  assert(isBetaVersion(version), '公开发布的 Beta 版本无效')
  const release = await githubJson('/releases/tags/v' + version)
  assert.equal(release.tag_name, 'v' + version, '公开发布的 Beta 标签不匹配')
  assert.equal(release.prerelease, true, '目标必须是 GitHub 预发布')
  assert.equal(release.draft, false, '目标不能是草稿')
  const published = Array.isArray(release.assets) ? release.assets : []
  const pick = name => {
    const asset = published.find(item => item.name === name && item.state === 'uploaded')
    assert.ok(asset, '公开 Beta 缺少资产 ' + name)
    assert.ok(isPositiveFileSize(asset.size), '公开 Beta 资产大小无效：' + name)
    return asset
  }
  const manifestAsset = pick('update-manifest.json')
  const payloadAsset = pick(payloadAssetName(version))
  const verificationAsset = pick('beta-verification.json')

  const manifestBytes = await fetchReleaseAsset(manifestAsset, 'Beta 更新清单')
  assert.equal(manifestBytes.length, manifestAsset.size, 'Beta 更新清单大小与 GitHub 资产不一致')
  const manifestFile = join(targetDir, 'update-manifest.json')
  await writeFile(manifestFile, manifestBytes)
  const manifestHash = await identifyFile(manifestFile)
  assertAssetDigest(manifestAsset, manifestHash.sha256, 'Beta 更新清单')
  const manifestText = manifestBytes.toString('utf8')
  const manifest = parseUpdateManifest(manifestText, version)
  const raw = JSON.parse(manifestText)
  assert.equal(manifest.version, version)
  if (expectedElectron !== null) {
    assert.equal(manifest.electron, expectedElectron, '公开 Beta 清单必须声明 Electron ' + expectedElectron)
    assert.equal(raw.electron, expectedElectron)
  }
  assert.equal(manifest.critical, false, '公开 Beta 不能是重要更新')

  const verificationBytes = await fetchReleaseAsset(verificationAsset, 'Beta 验证清单')
  assert.equal(verificationBytes.length, verificationAsset.size, 'Beta 验证清单大小与 GitHub 资产不一致')
  const verification = parseBetaVerification(verificationBytes.toString('utf8'), version)
  assert.equal(manifest.installerName, verification.installer, '更新清单与验证清单的安装包名称不一致')
  assert.equal(manifest.installerSize, verification.size, '更新清单与验证清单的安装包大小不一致')
  assert.equal(manifest.installerSha256, verification.sha256, '更新清单与验证清单的安装包校验值不一致')
  assert.equal(payloadAsset.size, manifest.payloadSize, '应用 ZIP 大小与更新清单不一致')
  assertAssetDigest(payloadAsset, manifest.payloadSha256, 'Beta 应用包')
  const installerAsset = published.find(item => item.name === manifest.installerName && item.state === 'uploaded')
  assert.ok(installerAsset, '公开 Beta 缺少清单声明的安装程序')
  assert.equal(installerAsset.size, manifest.installerSize, '安装程序大小与更新清单不一致')
  assertAssetDigest(installerAsset, manifest.installerSha256, 'Beta 安装程序')
  const deltaAsset = manifest.delta ? pick(manifest.delta.name) : null
  if (deltaAsset) {
    assert.equal(deltaAsset.size, manifest.delta.size, '差量更新包大小与更新清单不一致')
    assertAssetDigest(deltaAsset, manifest.delta.sha256, 'Beta 差量更新包')
  }

  let payloadFile = null
  let payloadHash = null
  if (withPayload) {
    payloadFile = join(targetDir, payloadAssetName(version))
    await downloadPayload({
      payload: { url: payloadAsset.url, size: payloadAsset.size },
      manifest
    }, payloadFile)
    payloadHash = await identifyFile(payloadFile)
    assert.equal(payloadHash.size, manifest.payloadSize)
    assert.equal(payloadHash.sha256, manifest.payloadSha256)
  }
  console.log('Verified public Beta ' + version + ' metadata (manifest Electron ' + manifest.electron + ')')
  console.log('  update-manifest.json ' + manifestHash.size + ' bytes · ' + manifestHash.sha256)
  if (payloadHash) {
    console.log('  ' + payloadAsset.name + ' ' + payloadHash.size + ' bytes · ' + payloadHash.sha256)
  }
  if (deltaAsset) console.log('  ' + deltaAsset.name + ' ' + deltaAsset.size + ' bytes · ' + manifest.delta.sha256)
  return {
    release: {
      id: release.id,
      tag: release.tag_name,
      url: release.html_url,
      publishedAt: release.published_at,
      prerelease: release.prerelease
    },
    manifest,
    manifestFile,
    manifestSha256: manifestHash.sha256,
    payloadFile,
    payloadSha256: payloadHash?.sha256 ?? manifest.payloadSha256,
    payloadSize: manifest.payloadSize,
    payloadAsset: payloadAsset.name,
    installerAsset: installerAsset.name,
    installerUrl: installerAsset.url,
    deltaAsset: deltaAsset ? { name: deltaAsset.name, url: deltaAsset.url, size: deltaAsset.size } : null,
    assets: {
      'update-manifest.json': manifestHash,
      [payloadAssetName(version)]: payloadHash ?? { size: manifest.payloadSize, sha256: manifest.payloadSha256 },
      ...(deltaAsset ? { [deltaAsset.name]: { size: deltaAsset.size, sha256: manifest.delta.sha256 } } : {})
    }
  }
}

async function verifyBetaInstaller() {
  const actual = await identifyFile(installer)
  assert.equal(betaRecord.installer, basename(installer))
  assert.equal(betaRecord.size, actual.size)
  assert.equal(betaRecord.sha256, actual.sha256)
  windowsExecutable.assertExecutionLevel(installer, 'requireAdministrator')
  windowsExecutable.assertExecutionLevel(join(dir, 'win-unpacked', windowsLayout.entry), 'requireAdministrator')
  windowsExecutable.assertExecutionLevel(join(dir, 'win-unpacked', windowsLayout.runtime), 'asInvoker')
  return { [basename(installer)]: actual }
}

async function betaFixtureRoot() {
  const system = parse(process.env.LOCALAPPDATA).root
  for (const volume of (await windows('volumes')).filter(candidate => !samePath(candidate, system))) {
    try {
      return await realpath(await mkdtemp(join(volume, 'kl-beta-check-')))
    } catch (error) {
      if (!['EACCES', 'EPERM', 'EROFS'].includes(error.code)) throw error
      console.log(`Cannot create the verifier fixture on ${volume}: ${error.code}`)
    }
  }
  return realpath(await mkdtemp(join(process.env.RUNNER_TEMP, 'kl-beta-check-')))
}

/** A raced deadline must not keep this verifier alive after the real work ends. */
function deadline(milliseconds, message) {
  return delay(milliseconds, undefined, { ref: false }).then(() => { throw new Error(message) })
}

async function until(operation, description, timeout = 120_000, failed) {
  const end = Date.now() + timeout
  let lastError
  while (Date.now() < end) {
    const failure = failed?.()
    if (failure) throw failure
    try {
      const found = await operation()
      if (found) return found
    } catch (error) {
      lastError = error
    }
    await delay(300)
  }
  throw new Error('验证超时：' + description, { cause: lastError })
}

async function connectPage(port, description, options = {}) {
  const { timeout = 120_000, excludeTargetId, failed } = options
  const target = await until(async () => {
    const response = await fetch('http://127.0.0.1:' + port + '/json/list', {
      signal: AbortSignal.timeout(1500)
    })
    return (await response.json()).find(item => item.type === 'page' && /^file:/.test(item.url) &&
      item.id !== excludeTargetId)
  }, description, timeout, failed)
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await Promise.race([
    once(socket, 'open'),
    once(socket, 'error').then(() => { throw new Error('无法连接 Electron 页面') }),
    deadline(5000, 'Electron 页面连接超时')
  ])
  let id = 0
  const events = []
  socket.addEventListener('message', message => {
    let data
    try {
      data = JSON.parse(message.data)
    } catch {
      return
    }
    if (data.method === 'Runtime.bindingCalled' && typeof data.params?.payload === 'string') {
      let value
      try {
        value = JSON.parse(data.params.payload)
      } catch {
        value = data.params.payload
      }
      events.push({ name: data.params.name, value })
    }
  })
  const command = (method, params, commandTimeout = 150_000) => new Promise((resolveRun, reject) => {
    const expected = ++id
    const finish = () => {
      clearTimeout(timer)
      socket.removeEventListener('message', receive)
      socket.removeEventListener('close', closed)
    }
    const closed = () => {
      finish()
      reject(new Error('Electron 页面已经关闭'))
    }
    const receive = message => {
      const data = JSON.parse(message.data)
      if (data.id !== expected) return
      finish()
      if (data.error || data.result.exceptionDetails) {
        reject(new Error(data.error?.message ?? data.result.exceptionDetails.exception?.description ??
          data.result.exceptionDetails.text))
      } else {
        resolveRun(data.result)
      }
    }
    const timer = setTimeout(() => {
      finish()
      reject(new Error('Electron 页面调用超时：' + method))
    }, commandTimeout)
    socket.addEventListener('message', receive)
    socket.addEventListener('close', closed)
    socket.send(JSON.stringify({ id: expected, method, params }))
  })
  const run = async (expression, runTimeout) => (await command('Runtime.evaluate', {
    expression, returnByValue: true, awaitPromise: true
  }, runTimeout)).result.value
  await until(() => run('Boolean(window.api)'), '应用 IPC 就绪')
  return { target, socket, command, run, events }
}

/** The real one-time dialog, visible in the attached renderer. */
function visibleFeatureIntro(ui) {
  return ui.run(`(() => {
    const title = document.querySelector('#feature-intro-title')
    const dialog = title?.closest('[role="dialog"]')
    if (!title || !dialog) return null
    const rect = dialog.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0 || !dialog.checkVisibility({ visibilityProperty: true })) return null
    return {
      title: title.textContent.trim(),
      notes: (dialog.querySelector('.update-notes')?.textContent ?? '').trim()
    }
  })()`)
}

async function featureIntroApplied(data, version) {
  let config
  try {
    config = JSON.parse(await readFile(join(data, 'config.json'), 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
  return Array.isArray(config.launcher?.featureIntroApplied) &&
    config.launcher.featureIntroApplied.includes(version)
}

/**
 * Read-only, redacted state for a timed-out introduction wait.
 *
 * The popup is delivered only after the renderer's normal bootstrap asks for it,
 * so a bare "not visible" timeout cannot tell a selector/DOM problem from a
 * visibility, receipt, migration or renderer gate. This snapshot reports
 * presence and marker status only: no config values, dialog text, app names or
 * paths. It never calls consume/complete and never changes app state.
 */
async function featureIntroWaitDiagnostics(ui, data, version, label) {
  const page = await ui.run(`(() => {
    const visible = element => {
      if (!element) return false
      const rect = element.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0 && element.checkVisibility({ visibilityProperty: true })
    }
    const title = document.querySelector('#feature-intro-title')
    const dialog = title?.closest('[role="dialog"]')
    const dialogs = [...document.querySelectorAll('[role="dialog"]')].slice(0, 6).map(element => ({
      role: element.getAttribute('role'),
      visible: visible(element),
      featureTitle: !!element.querySelector('#feature-intro-title'),
      updateNotes: !!element.querySelector('.update-notes')
    }))
    return {
      documentVisibility: document.visibilityState,
      documentHidden: document.hidden,
      documentFocused: document.hasFocus(),
      rootChildren: document.querySelector('#root')?.childElementCount ?? 0,
      upgradeWorkspace: !!document.querySelector('.upgrade-loading'),
      taskWorkspace: !!document.querySelector('.task-workspace'),
      welcomeDiscovery: !!document.querySelector('.welcome-discovery'),
      modalMasks: document.querySelectorAll('.modal-mask').length,
      featureTitle: !!title,
      featureDialog: !!dialog,
      featureDialogVisible: visible(dialog),
      updateNotes: !!document.querySelector('.update-notes'),
      visualPaused: document.documentElement.hasAttribute('data-visual-paused'),
      dialogs
    }
  })()`, 5000).catch(error => ({ error: String(error?.message ?? error).slice(0, 300) }))
  // Only pure reads: no status call that could prepare a migration/discovery.
  const bridge = await ui.run(`(async () => {
    const read = async operation => {
      try {
        return await operation()
      } catch (error) {
        return { error: String(error?.message ?? error).slice(0, 200) }
      }
    }
    const [version, activity] = await Promise.all([
      read(() => window.api.appVersion()),
      read(() => window.api.windowActivity())
    ])
    return { version, windowForeground: activity }
  })()`, 8000).catch(error => ({ error: String(error?.message ?? error).slice(0, 300) }))

  // Presence/status only; config contents, copy and candidate names stay out.
  const state = { receipt: { present: false }, marker: { present: false }, journal: { present: false } }
  try {
    const receipt = JSON.parse(await readFile(join(data, 'upgrade-source.json'), 'utf8'))
    state.receipt = {
      present: true,
      schema: receipt?.schema ?? null,
      from: typeof receipt?.from === 'string' ? receipt.from : null,
      to: typeof receipt?.to === 'string' ? receipt.to : null,
      source: typeof receipt?.source === 'string' ? receipt.source : null,
      targetsRunningVersion: receipt?.to === version
    }
  } catch (error) {
    state.receipt = { present: error.code !== 'ENOENT', unreadable: error.code !== 'ENOENT' }
  }
  try {
    const config = JSON.parse(await readFile(join(data, 'config.json'), 'utf8'))
    const introHistory = config?.launcher?.featureIntroApplied
    const themeHistory = config?.launcher?.themePolicyApplied
    state.marker = {
      present: true,
      introRecordedForVersion: Array.isArray(introHistory) && introHistory.includes(version),
      introMarkerCount: Array.isArray(introHistory) ? introHistory.length : null,
      themePolicyRecordedForVersion: Array.isArray(themeHistory) && themeHistory.includes(version)
    }
  } catch (error) {
    state.marker = { present: error.code !== 'ENOENT', unreadable: error.code !== 'ENOENT' }
  }
  try {
    const journal = JSON.parse(await readFile(join(data, `upgrade-migration-${version}.json`), 'utf8'))
    state.journal = {
      present: true,
      target: journal?.target ?? null,
      phase: journal?.phase ?? null,
      tasks: Array.isArray(journal?.tasks) ? journal.tasks.length : null,
      operations: Array.isArray(journal?.operations)
        ? journal.operations.map(operation => operation && typeof operation === 'object'
          ? { id: operation.id ?? null, phase: operation.phase ?? null }
          : null)
        : null
    }
  } catch (error) {
    state.journal = { present: error.code !== 'ENOENT', unreadable: error.code !== 'ENOENT' }
  }
  try {
    const log = await readFile(join(data, 'launcher.log'), 'utf8')
    state.policyLog = log.split(/\r?\n/)
      .filter(line => line.includes('themePolicy:') || line.includes('recorded introduction'))
      .slice(-10)
      .map(line => line
        .replace(/^\[[^\]]*\]\s*/, '')
        .split(data).join('<data>')
        .replace(/[A-Za-z]:\\[^\s"']+/g, '<path>')
        .slice(0, 300))
  } catch (error) {
    state.policyLog = { error: error.code ?? String(error?.message ?? error).slice(0, 200) }
  }

  console.error(label + ' 功能介绍等待超时诊断（只读，已脱敏）\n' + JSON.stringify({
    version, page, bridge, ...state
  }, null, 2))
}

async function assertNoFeatureIntro(ui, label, quiet = 4000) {
  await until(async () => (await ui.run('(document.querySelector("#root")?.childElementCount ?? 0) > 0')) === true,
    label + '界面完成渲染', 30_000)
  const end = Date.now() + quiet
  while (Date.now() < end) {
    const intro = await visibleFeatureIntro(ui)
    assert.equal(intro, null, label + '不应出现功能介绍：' + JSON.stringify(intro))
    await delay(250)
  }
}

async function installedFeatureIntro(target, version) {
  const file = join(target, 'resources', 'app-' + version, 'theme-policy.json')
  let raw
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
  const policy = JSON.parse(raw)
  if (!policy || policy.version !== version || !policy.intro || typeof policy.intro !== 'object' ||
      Array.isArray(policy.intro)) return null
  return policy.intro
}

/**
 * Normalise and validate the bundled release introduction. The copy is owned by
 * the installed policy; beta.13 keeps its exact historical acceptance text.
 */
function expectedFeatureIntro(expected, version, label) {
  assert.ok(expected && typeof expected === 'object' && !Array.isArray(expected),
    label + '内置功能介绍策略无效')
  assert.equal(typeof expected.title, 'string', label + '内置功能介绍缺少标题')
  const title = expected.title.trim()
  assert.ok(title, label + '内置功能介绍标题为空')
  const body = typeof expected.body === 'string' ? expected.body.trim() : ''
  const features = Array.isArray(expected.features)
    ? expected.features
      .filter(line => typeof line === 'string' && line.trim())
      .map(line => line.trim())
    : []
  assert.ok(body || features.length > 0, label + '内置功能介绍没有可显示文案')
  if (version === STABLE_MIGRATION_VERSION) assertStableFeatureIntroPolicy(expected, version)
  if (version === LEGACY_FEATURE_INTRO_VERSION) {
    assert.equal(body, FEATURE_INTRO_TEXT, label + '内置功能介绍文案必须为验收文案')
  }
  return { title, body, features }
}

/** The real dialog must render every line of the bundled policy, in order. */
function assertVisibleFeatureIntro(visible, expected, version, label) {
  assert.equal(visible.title, expected.title, label + '功能介绍标题应与内置策略一致')
  const notes = String(visible.notes ?? '')
  let cursor = 0
  for (const line of [expected.body, ...expected.features].filter(Boolean)) {
    const at = notes.indexOf(line, cursor)
    assert.ok(at >= cursor, label + '功能介绍未按内置策略显示「' + line + '」：' + notes)
    cursor = at + line.length
  }
  if (version === LEGACY_FEATURE_INTRO_VERSION) {
    assert.ok(notes.includes(FEATURE_INTRO_TEXT), label + '功能介绍文案应原样可见：' + notes)
  }
  if (version === STABLE_MIGRATION_VERSION) {
    let titleCursor = 0
    for (const title of STABLE_FEATURE_INTRO_TITLES) {
      const at = notes.indexOf(title, titleCursor)
      assert.ok(at >= titleCursor, label + '功能介绍未按顺序显示「' + title + '」：' + notes)
      titleCursor = at + title.length
    }
  }
}

/** Run one introduction wait, reporting the same read-only state on any timeout. */
async function withFeatureIntroDiagnostics(wait, ui, data, version, label) {
  try {
    return await wait()
  } catch (error) {
    try {
      await featureIntroWaitDiagnostics(ui, data, version, label)
    } catch (diagnosticError) {
      console.error(label + ' 功能介绍诊断失败：' + (diagnosticError?.message ?? diagnosticError))
    }
    throw error
  }
}

/** Capture the visible dialog and wait for its durable one-time marker. */
async function captureFeatureIntro(ui, data, version, expected, label) {
  const policy = expectedFeatureIntro(expected, version, label)
  const intro = await withFeatureIntroDiagnostics(
    () => until(() => visibleFeatureIntro(ui), label + '功能介绍可见', 120_000),
    ui, data, version, label)
  assertVisibleFeatureIntro(intro, policy, version, label)
  console.log(label + ' showed the real one-time introduction: ' + JSON.stringify(intro))
  await withFeatureIntroDiagnostics(
    () => until(() => featureIntroApplied(data, version), label + '功能介绍应用记录持久化', 30_000),
    ui, data, version, label)
  return intro
}

/** The restart after delivery must not show it again and must keep the marker. */
async function assertFeatureIntroConsumed(ui, data, version, label) {
  await assertNoFeatureIntro(ui, label + '后的重新启动')
  assert.equal(await featureIntroApplied(data, version), true,
    label + '后的重新启动应保留功能介绍应用记录')
}

/**
 * The introduction must be visibly rendered once, recorded, and gone after a
 * real restart. `restart` launches the installed entry for the current host.
 */
async function verifyFeatureIntroOnce(ui, restart, data, version, expected, label) {
  const intro = await captureFeatureIntro(ui, data, version, expected, label)
  await ui.close()
  const restarted = await restart()
  try {
    assert.equal(await restarted.run('window.api.appVersion()'), version)
    await assertFeatureIntroConsumed(restarted, data, version, label)
  } finally {
    await restarted.close()
  }
  return intro
}

async function launch(file, ...args) {
  return launchWithEnv({}, file, ...args)
}

async function launchWithEnv(extraEnv, file, ...args) {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  await new Promise((resolveClose, reject) => server.close(error => error ? reject(error) : resolveClose()))
  const env = { ...process.env, ...extraEnv }
  delete env.GH_TOKEN
  delete env.GITHUB_TOKEN
  delete env.ELECTRON_RUN_AS_NODE
  delete env.PORTABLE_EXECUTABLE_DIR
  delete env.PORTABLE_EXECUTABLE_FILE
  const startupLog = join(root, `chromium-startup-${++startupSequence}.log`)
  const child = spawn(file, [...args, '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=' + port, '--enable-logging=file', '--log-file=' + startupLog], {
      env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe']
    })
  let stderr = ''
  child.stderr.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-8192) })
  children.add(child)
  await once(child, 'spawn')
  const exited = once(child, 'exit')
  let page
  try {
    page = await connectPage(port, basename(file) + ' Electron 页面就绪', {
      failed: () => {
        if (child.exitCode === null) return null
        const hex = (child.exitCode >>> 0).toString(16).padStart(8, '0')
        return new Error(basename(file) + ' 提前退出，代码 0x' + hex + (stderr.trim() ? '\n' + stderr.trim() : ''))
      }
    })
  } catch (error) {
    const diagnostics = (await readFile(startupLog, 'utf8').catch(() => '')).trim().slice(-8_192)
    if (diagnostics) console.error(basename(file) + ' Chromium 启动日志\n' + diagnostics)
    throw error
  }
  const waitForExit = async (timeout = 15_000) => {
    page.socket.close()
    const [code] = await Promise.race([exited, deadline(timeout, 'Windows 进程无法正常退出')])
    assert.equal(code, 0)
    children.delete(child)
  }
  const waitForRelaunchExit = async (timeout = 240_000) => {
    const [code] = await Promise.race([exited, deadline(timeout, '更新后的旧实例未在时限内退出')])
    assert.equal(code, 0)
    page.socket.close()
    children.delete(child)
  }
  return {
    ...page,
    port,
    pid: child.pid,
    waitForExit,
    waitForRelaunchExit,
    attachRelaunched: (timeout = 120_000) => connectPage(port, '更新后的 Electron 页面就绪', {
      timeout, excludeTargetId: page.target.id
    }),
    close: async () => {
      await page.run('void window.api.windowClose()', 5000).catch(() => {})
      await waitForExit()
    }
  }
}

// The published v2.0.5 installer and installed launcher use Electron 44.7.0.
// On the headless hosted runner their GPU process repeatedly crashes
// (error_code=18) before setup IPC becomes reachable. These switches apply only
// to the exact programs whose bytes were already checked against the published
// v2.0.5 manifest: the live channel path and the stable overlay path. New
// candidate launches keep their strict sandbox checks. v2.0.5 calls bare
// app.relaunch(), which preserves argv, so the debug port and these switches
// survive the update restart.
const LIVE_LEGACY_CHROMIUM_FLAGS = Object.freeze(['--no-sandbox', '--disable-gpu'])
// Stable acceptance also launches the hash-verified public v2.0.5 installer and
// installed launcher. On the headless hosted runner that exact Electron 44.7.0
// build needs the same compatibility switches as the live channel path.
let verifiedLegacyInstaller = null
let verifiedLegacyEntry = null
function launchVerifiedLegacy(env, file, ...args) {
  const legacy = (verifiedLegacyInstaller && samePath(file, verifiedLegacyInstaller)) ||
    (verifiedLegacyEntry && samePath(file, verifiedLegacyEntry))
  return launchWithEnv(env, file, ...args, ...(legacy ? LIVE_LEGACY_CHROMIUM_FLAGS : []))
}
function launchLiveLegacy(file, ...args) {
  return launchLiveLegacyWithEnv({}, file, ...args)
}

/**
 * v2.0.5 seedDataDir compares the source and destination data directories and
 * rejects unknown Electron cache files when they differ. Its native
 * KEVIN_LAUNCHER_DATA_DIR override takes priority over the registry, so point
 * only the exact hash-verified legacy installer process at the sandbox data
 * directory. That makes the source == target path apply. Candidate installers,
 * installed launchers and their restarts never receive this override and keep
 * resolving their data directory from HKCU.
 */
function verifiedLegacyInstallerEnv(file, data) {
  return verifiedLegacyInstaller && samePath(file, verifiedLegacyInstaller)
    ? { KEVIN_LAUNCHER_DATA_DIR: data }
    : {}
}
function launchLiveLegacyWithEnv(extraEnv, file, ...args) {
  assert(live, '旧版 Chromium 参数仅用于实时 Beta 验证')
  const verifiedInstaller = join(dir, 'KevinLauncher-Installer-2.0.5.exe')
  const verifiedLauncher = liveInstalled && join(liveInstalled, windowsLayout.entry)
  assert(samePath(file, verifiedInstaller) || (verifiedLauncher && samePath(file, verifiedLauncher)),
    '旧版 Chromium 参数只能用于已校验的 v2.0.5 安装程序或已安装启动器')
  return launchWithEnv(extraEnv, file, ...args, ...LIVE_LEGACY_CHROMIUM_FLAGS)
}

function relaunchedUi(page, target) {
  return {
    ...page,
    close: async () => {
      await page.run('void window.api.windowClose()', 5000).catch(() => {})
      await until(async () => !(await windows('processes', '-Target', target)).processes.length,
        '更新后的启动器退出', 30_000)
    }
  }
}

async function stopExactTargetProcesses(target) {
  const allowed = [join(target, windowsLayout.entry), join(target, windowsLayout.runtime)]
  const observed = (await windows('processes', '-Target', target)).processes
  if (!observed.length) return []
  for (const process of observed) {
    assert(allowed.some(path => samePath(process.path, path)), '拒绝结束安装目录以外的进程：' + process.path)
  }
  const ids = [...new Set(observed.map(process => process.id))]
  try {
    execFileSync('taskkill.exe', ids.flatMap(id => ['/PID', String(id), '/T', '/F']), {
      windowsHide: true, stdio: 'ignore'
    })
  } catch (error) {
    if ((await windows('processes', '-Target', target)).processes.length) throw error
  }
  await until(async () => !(await windows('processes', '-Target', target)).processes.length,
    '隔离的测试启动器退出', 30_000)
  return ids
}

async function relaunchLiveInstalled(ui, target, restart = launchLiveLegacy) {
  const entry = join(target, windowsLayout.entry)
  const runtime = join(target, windowsLayout.runtime)
  const previousIds = new Set((await windows('processes', '-Target', target)).processes.map(process => process.id))
  await ui.waitForRelaunchExit()
  const findMain = async () => {
    const { processes } = await windows('processes', '-Target', target)
    return processes.find(process => samePath(process.path, runtime) && process.window) ??
      processes.find(process => samePath(process.path, runtime)) ??
      processes.find(process => samePath(process.path, entry))
  }
  try {
    const page = await ui.attachRelaunched()
    const main = await until(findMain, '更新后的主进程就绪', 30_000)
    assert(!previousIds.has(main.id), '更新后应启动新的启动器进程')
    console.log('Relaunched through the existing debug port as PID ' + main.id)
    return { ui: relaunchedUi(page, target), method: 'same-debug-port', mainPid: main.id, mainImage: basename(main.path) }
  } catch (error) {
    console.warn('更新后的实例没有复用旧调试端口，改为重新启动准确入口：' + error.message)
    if ((await windows('processes', '-Target', target)).processes.length) await stopExactTargetProcesses(target)
    const restarted = await restart(entry)
    const main = await until(findMain, '重新启动后的主进程就绪', 30_000)
    assert(!previousIds.has(main.id), '重新启动后应运行新的启动器进程')
    return { ui: restarted, method: 're-execed-exact-entry', mainPid: main.id, mainImage: basename(main.path) }
  }
}

/**
 * A modern Beta update relaunches the public entry without the verifier's
 * debug port. Observe the real automatic restart through its runtime window
 * and durable markers, close that window normally, then attach to a fresh
 * launch of the exact entry to prove the one-time introduction is gone.
 */
async function relaunchLiveModern(ui, target, version, data) {
  const entry = join(target, windowsLayout.entry)
  const runtime = join(target, windowsLayout.runtime)
  const resources = join(target, 'resources')
  await ui.waitForRelaunchExit()
  const intro = await installedFeatureIntro(target, version)
  const main = await until(async () => {
    const { processes } = await windows('processes', '-Target', target)
    const candidate = processes.find(process => samePath(process.path, runtime) &&
      (process.chromeVisible || process.window))
    if (!candidate) return null
    if ((await readFile(join(resources, 'app-version.txt'), 'utf8')).trim() !== version) return null
    if (JSON.parse(await readFile(join(resources, 'app-activation.json'), 'utf8')).healthy !== version) return null
    if (intro && !(await featureIntroApplied(data, version))) return null
    return candidate
  }, '更新后的真实主窗口、版本指针和激活记录就绪', 60_000)
  console.log('Observed the automatic modern Beta relaunch as PID ' + main.id +
    '; closing its real runtime window')
  await windows('close', '-Target', runtime, '-ProcessId', String(main.id))
  await until(async () => !(await windows('processes', '-Target', target)).processes.length,
    '更新后自动重启的实例正常退出', 30_000)
  const restarted = await launch(entry)
  try {
    assert.equal(await restarted.run('window.api.appVersion()'), version, '重新启动后必须运行目标 Beta')
    await assertNoFeatureIntro(restarted, '差量更新后的重新启动')
    if (intro) assert.equal(await featureIntroApplied(data, version), true,
      '重新启动后应保留功能介绍应用记录')
  } catch (error) {
    await restarted.close().catch(() => {})
    throw error
  }
  return {
    ui: restarted, intro, method: 'auto-relaunch-observed',
    mainPid: main.id, mainImage: basename(main.path)
  }
}

async function clickSetup(ui, expression, description) {
  const point = await until(() => ui.run(`(() => {
    const failure = document.querySelector('.setup-warn-block')?.textContent
    if (failure) throw new Error(failure)
    const button = ${expression}
    if (!button || button.disabled || !button.checkVisibility({ visibilityProperty: true })) return null
    button.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    const box = button.getBoundingClientRect()
    const point = { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    return button.contains(document.elementFromPoint(point.x, point.y)) ? point : null
  })()`), description, 10_000)
  for (const type of ['mousePressed', 'mouseReleased']) {
    await ui.command('Input.dispatchMouseEvent', { ...point, type, button: 'left', clickCount: 1 })
  }
}

async function setupPath(ui, label, expected) {
  await until(async () => samePath(await ui.run(`(${setupField(label)})?.querySelector('input')?.value`), expected),
    label + ' 显示 ' + expected, 10_000)
}

async function pickSetupPath(ui, label, previous, selected) {
  await clickSetup(ui, `(${setupField(label)})?.querySelector('button')`, label + '可浏览')
  const picked = await windows('choose-folder', '-ProcessId', String(ui.pid), '-Target', dirname(selected))
  assert.equal(typeof picked, 'boolean')
  if (!picked) {
    await setupPath(ui, label, previous)
    await ui.run(`(() => {
      const input = (${setupField(label)})?.querySelector('input')
      if (!input || input.disabled || input.readOnly) throw new Error('Setup path is not editable')
      input.focus()
      input.select()
    })()`)
    await ui.command('Input.insertText', { text: selected })
  }
  await setupPath(ui, label, selected)
  return picked ? 'native-selection' : 'typed-after-native-cancel'
}

async function clickPrimary(ui, text) {
  return clickSetup(ui, `[...document.querySelectorAll('.setup-actions button.primary')].find(button =>
    button.textContent.trim() === ${JSON.stringify(text)})`, text + '可点击')
}

async function installThroughSetup(ui, info, target, data) {
  await mkdir(dirname(target), { recursive: true })
  await setupPath(ui, '安装位置', info.prefillDir)
  await setupPath(ui, '用户数据目录', info.dataDir)
  const programMethod = await pickSetupPath(ui, '安装位置', info.prefillDir, target)
  const dataMethod = await pickSetupPath(ui, '用户数据目录', info.dataDir, data)
  await confirmSetupInstall(ui, target, data)
  return { programMethod, dataMethod }
}

async function trackSetupLog(data) {
  const file = join(data, 'launcher.log')
  const read = () => readFile(file, 'utf8').catch(() => '')
  let position = (await read()).length
  return async () => {
    const contents = await read()
    const appended = contents.slice(contents.length >= position ? position : 0)
    position = contents.length
    const status = appended.split(/\r?\n/).filter(line => /\b(?:install:|setup:|shutdown:)/.test(line))
    if (status.length) console.log(status.join('\n'))
  }
}

async function confirmSetupInstall(ui, target, data, requireForeground = false) {
  await clickPrimary(ui, '下一步')
  const locations = await ui.run(`[...document.querySelectorAll('.setup-list em')].map(element => element.textContent)`)
  assert(locations.some(path => samePath(path, target)), '确认页显示选中的程序目录')
  assert(locations.some(path => samePath(path, data)), '确认页显示选中的数据目录')
  const reportProgress = requireForeground ? await trackSetupLog(data) : null
  if (requireForeground) {
    await ui.command('Page.bringToFront', {})
    const active = await until(async () => {
      const state = await windows('activate-installer', '-ProcessId', String(ui.pid))
      return state.foreground ? state : null
    }, '实际覆盖安装器处于 Windows 前台', 10_000)
    console.log('Actual installer in the Windows foreground: ' + JSON.stringify(active))
  }
  await clickPrimary(ui, '开始安装')
  const finished = await until(async () => {
    await reportProgress?.()
    const state = await ui.run(`({
      failure: document.querySelector('.setup-warn-block')?.textContent,
      complete: document.querySelector('.setup-title-lg')?.textContent === '安装完成'
    })`)
    return state.failure || state.complete ? state : null
  }, 'Beta 安装完成')
  assert(!finished.failure, finished.failure)
  assert(samePath(await ui.run(`document.querySelector('.setup-panel .setup-sub b')?.textContent`), target))
}

async function install(file, name, version, previousVersion) {
  const target = sandboxInstall(name)
  const data = sandboxData(name)
  await mkdir(data, { recursive: true })
  const ui = live && name === 'live-beta'
    ? await launchLiveLegacyWithEnv({ KEVIN_LAUNCHER_DATA_DIR: data }, file)
    : await launchVerifiedLegacy(verifiedLegacyInstallerEnv(file, data), file)
  let info
  try {
    info = await ui.run('window.api.installerInfo()')
  } catch (error) {
    console.error('installer:info failed for ' + file + ' (verified legacy installer: ' +
      Boolean(verifiedLegacyInstaller && samePath(file, verifiedLegacyInstaller)) + ', TEMP=' +
      process.env.TEMP + ', TMP=' + process.env.TMP + ')')
    throw error
  }
  let selections
  assert.equal(info.version, version)
  if (previousVersion) {
    const inspection = await ui.run('window.api.installerInspect(' + JSON.stringify(target) + ')')
    assert.equal(inspection.version, previousVersion)
  }
  if (beta && name === 'fresh') {
    selections = await installThroughSetup(ui, info, target, data)
  } else if (beta && previousVersion) {
    await setupPath(ui, '安装位置', target)
    await setupPath(ui, '用户数据目录', data)
    await confirmSetupInstall(ui, target, data, true)
  } else {
    const call = 'window.api.installerRun(' + JSON.stringify(target) + ',' + JSON.stringify(data) + ')'
    assert.equal(await ui.run(call), true)
  }
  await ui.close()
  assert.equal((await readFile(join(target, 'resources', 'app-version.txt'), 'utf8')).trim(), version)
  return { target, selections }
}

async function diagnoseUnpackedSetup() {
  const source = join(dir, 'win-unpacked')
  for (const level of ['requireAdministrator', 'asInvoker']) {
    console.log('Diagnostic installed-image setup launch with ' + level)
    try {
      const image = join(root, 'diagnostic-' + level)
      await cp(source, image, { recursive: true, force: false, errorOnExist: true })
      const executable = join(image, windowsLayout.runtime)
      if (level === 'requireAdministrator') windowsExecutable.prepareWindowsExecutable(executable, undefined, level)
      windowsExecutable.assertExecutionLevel(executable, level)
      const ui = await launch(executable, '--install')
      const info = await ui.run('window.api.installerInfo()')
      await ui.close()
      console.log('Diagnostic ' + level + ' reached setup IPC for ' + info.version)
    } catch (error) {
      console.error('Diagnostic ' + level + ' failed: ' + error.message)
    }
  }
}

async function checkProfile(data, fixture, history) {
  const config = JSON.parse(await readFile(join(data, 'config.json'), 'utf8'))
  assert.ok(config.apps.some(app => app.id === fixture.id && app.name === fixture.name))
  assert.deepEqual(JSON.parse(await readFile(join(data, 'playtime.json'), 'utf8')), history)
}

// Only the annual invitation is eligible without an upgrade receipt.
async function verifyFreshIntro(ui, data, version, intro, restarted) {
  if (!intro) return
  if (intro.action === 'annualReport') {
    if (restarted) await assertFeatureIntroConsumed(ui, data, version, '全新安装')
    else await captureFeatureIntro(ui, data, version, intro, '全新安装首次启动')
    return
  }
  await assertNoFeatureIntro(ui, restarted ? '全新安装重新启动' : '全新安装首次启动')
  assert.equal(await featureIntroApplied(data, version), false, '全新安装不应记录仅升级时显示的介绍')
}

async function seedProfile(target, data, version, { freshIntro } = {}) {
  const entry = join(target, windowsLayout.entry)
  const ui = live && legacyLiveSource ? await launchLiveLegacy(entry) : await launchVerifiedLegacy({}, entry)
  assert.equal(await ui.run('window.api.appVersion()'), version)
  assert.deepEqual(await ui.run('window.api.listApps()'), [])
  const fixture = await ui.run('window.api.addApp({ name: "Windows 验收夹具", launchMethods: [] })')
  assert.equal(typeof fixture.id, 'string')
  await verifyFreshIntro(ui, data, version, freshIntro, false)
  await ui.close()
  const end = new Date()
  const history = { version: 1, sessions: [{
    appId: fixture.id, startUtc: new Date(end.getTime() - 60_000).toISOString(),
    endUtc: end.toISOString(), durationSec: 60
  }] }
  await writeFile(join(data, 'playtime.json'), JSON.stringify(history))
  await checkProfile(data, fixture, history)
  return { fixture, history }
}

async function unrelatedLauncherWindow() {
  const outside = join(root, '另一个同名进程', windowsLayout.entry)
  await mkdir(dirname(outside), { recursive: true })
  const csc = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  const fixture = fileURLToPath(new URL('../tests/fixtures/windows-entry-close.cs', import.meta.url))
  execFileSync(csc, ['/nologo', '/target:exe', '/out:' + outside, fixture], { windowsHide: true, stdio: 'inherit' })
  let messages = ''
  const child = spawn(outside, [], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
  children.add(child)
  child.stdout.setEncoding('utf8').on('data', chunk => { messages += chunk })
  await once(child, 'spawn')
  const exited = once(child, 'exit')
  await until(() => /^ready:\d+\r?\n/.test(messages), '不同目录的同名 Windows 窗口就绪', 10_000)
  return async () => {
    assert.equal(child.exitCode, null, '覆盖安装不能关闭不同目录的同名进程')
    assert.match(messages, /^ready:\d+\r?\n$/, '覆盖安装不能给不同目录的同名窗口发退出通知')
    child.kill() // Owned test subprocess only.
    await exited
    children.delete(child)
  }
}

async function activityProcess(action) {
  return windows(action, '-FixtureRoot', root, '-Target', activity.file, '-ProcessId', String(activity.pid))
}

async function placeLegacyInTray(ui, installed, data) {
  const preferences = await ui.run('window.api.setLauncherBehavior({ closeAction: "tray", autoStart: "tray", afterLaunch: "none" })')
  assert.equal(preferences.closeAction, 'tray')
  assert.equal(preferences.autoStart, 'tray')
  const file = join(root, 'playtime-fixture.exe')
  await copyFile(join(process.env.SystemRoot, 'System32', 'PING.EXE'), file)
  const fixture = await ui.run('window.api.addApp(' + JSON.stringify({ name: 'Windows 覆盖验收运行会话',
    launchMethods: [{ targetPath: file, arguments: '-n 45 127.0.0.1', workingDirectory: root }] }) + ')')
  const launched = await ui.run('window.api.launchApp(' + JSON.stringify(fixture.id) + ')')
  assert.equal(launched.ok, true, launched.error)
  assert(Number.isSafeInteger(launched.pid) && launched.pid > 0, '预期运行验收进程的真实 PID')
  activity = { file, pid: launched.pid, appId: fixture.id }
  await until(async () => (await ui.run('window.api.listRunning()')).some(
    app => app.appId === fixture.id && app.pids.includes(launched.pid)), '旧模式已记录运行中的应用')
  assert.equal(await activityProcess('activity-process'), true)
  await ui.run('window.api.windowClose()', 5000)
  let observed
  const tray = await until(async () => {
    const visibility = await ui.run('document.visibilityState', 5000)
    const { processes } = await windows('processes', '-Target', installed)
    observed = { visibility, processes }
    return visibility === 'hidden' && processes.find(process => process.tray && process.chromeHidden &&
      !process.chromeVisible && !process.renderer)
  }, '旧版关闭窗口后保持在实际 Windows 托盘中', 15_000).catch(error => {
    throw new Error(error.message + '\nLegacy window observation: ' + JSON.stringify(observed), { cause: error })
  })
  console.log('Legacy launcher hidden in its Windows tray: ' + JSON.stringify({ pid: tray.id, image: tray.path, activityPid: launched.pid }))
  assert.equal(await activityProcess('activity-process'), true)
  const persisted = JSON.parse(await readFile(join(data, 'playtime.json'), 'utf8'))
  assert(!persisted.sessions.some(session => session.appId === activity.appId), '旧版退出前活动会话应尚未保存')
  await delay(1200)
  return unrelatedLauncherWindow()
}

async function expectedOverlayHistory(data, previous) {
  if (!activity) return previous
  assert.equal(await activityProcess('activity-process'), true, '覆盖安装应让运行中的应用继续运行')
  const after = JSON.parse(await readFile(join(data, 'playtime.json'), 'utf8'))
  assert.equal(after.version, previous.version)
  assert.deepEqual(after.sessions.slice(0, previous.sessions.length), previous.sessions)
  const added = after.sessions.slice(previous.sessions.length)
  assert.equal(added.length, 1, '托盘旧实例退出时应保存正在运行的会话')
  assert.equal(added[0].appId, activity.appId)
  assert(added[0].durationSec >= 1, '退出时刷新的会话应有实际使用时长')
  return after
}

/**
 * Seed one real video wallpaper through the published v2.0.5 bridge. A video
 * is settled by the main process (single depth) and never enters the renderer
 * ONNX queue, so the upgrade acceptance stays fast and deterministic while
 * still exercising the real migration writer.
 */
async function seedMigrationWallpaper(ui, appId, data) {
  const source = join(root, 'migration-video.webm')
  await copyFile(fileURLToPath(new URL('../tests/fixtures/single-depth.webm', import.meta.url)), source)
  const entry = await ui.run('window.api.wallpaperAdd(' +
    JSON.stringify(appId) + ',' + JSON.stringify(source) + ')')
  const wallpaper = entry.wallpapers.at(-1)
  assert.equal(typeof wallpaper?.id, 'string')
  assert.match(wallpaper.file, /\.webm$/i)
  const stored = await identifyFile(join(data, 'bg', wallpaper.file))
  return {
    appId,
    wallpaperId: wallpaper.id,
    file: wallpaper.file,
    name: wallpaper.name,
    sha256: stored.sha256
  }
}

/**
 * A user colour/material must survive the one-time appearance task. The public
 * v2.0.5 client only exposes manual colours once auto-theme is off, and leaving
 * it on lets a video wallpaper decode over the user's selection.
 */
async function preserveFixtureAppearance(ui, appId, data) {
  const autoTheme = await ui.run('window.api.setAutoTheme(' +
    JSON.stringify(appId) + ',false)')
  assert.equal(autoTheme.autoTheme, false)
  const themed = await ui.run('window.api.setThemeColor(' +
    JSON.stringify(appId) + ',"#17468C")')
  assert.equal(themed.themeColor, '#17468C')
  const glass = await ui.run('window.api.setGlass(' +
    JSON.stringify(appId) + ',{material:"mica"})')
  assert.equal(glass.glass.material, 'mica')
  const config = JSON.parse(await readFile(join(data, 'config.json'), 'utf8'))
  const stored = config.apps.find(app => app.id === appId)
  assert.equal(stored?.autoTheme, false, '旧配置必须已经关闭自动主题色')
  assert.equal(stored?.themeColor, '#17468C', '旧配置必须已经保存用户主题色')
  assert.equal(stored?.glass?.material, 'mica', '旧配置必须已经保存用户材质')
  return { [appId]: { themeColor: '#17468C', glassMaterial: 'mica' } }
}

/**
 * A fake verified Genshin layout under an isolated ProgramFiles view. The app
 * is launched with these environment overrides only; no runner path or registry
 * is changed. This guarantees the manual discovery-review checkpoint exists so
 * the verifier can prove resume-at-picker and no automatic import.
 */
async function migrationDiscoveryFixture() {
  const programFiles = join(root, 'isolated-program-files')
  const install = join(programFiles, 'Genshin Impact')
  await mkdir(join(install, 'YuanShen_Data'), { recursive: true })
  await copyFile(join(process.env.SystemRoot, 'System32', 'PING.EXE'),
    join(install, 'YuanShen.exe'))
  return {
    programFiles,
    install,
    env: {
      ProgramFiles: programFiles,
      'ProgramFiles(x86)': programFiles,
      ProgramW6432: programFiles
    }
  }
}

async function migrationPolicy(target, version) {
  return readJson(join(target, 'resources', `app-${version}`, 'upgrade-migration.json'))
}

// The fresh Beta profile is seeded through the installed addApp path without a
// per-app HUD. Reading the restarted app's first HUD entry proves the shared
// product default reached the real profile instead of only this verifier.
function freshHudSettings(app) {
  assert.ok(app?.kevinHud, '全新安装返回的首个应用应带有 HUD 设置')
  const hud = Object.fromEntries(Object.keys(FRESH_HUD_DEFAULTS).map(key => [key, app.kevinHud[key]]))
  assert.deepEqual(hud, FRESH_HUD_DEFAULTS, '实际安装应用返回的 HUD 设置应与产品默认值一致')
  return { app: app.name, ...hud }
}

async function startInstalled(target, version, fixture, {
  savedSession, data, intro, migration, freshIntro
} = {}) {
  windowsExecutable.assertExecutionLevel(join(target, windowsLayout.entry), 'requireAdministrator')
  windowsExecutable.assertExecutionLevel(join(target, windowsLayout.runtime), 'asInvoker')
  const entry = join(target, windowsLayout.entry)
  let ui = migration?.env ? await launchWithEnv(migration.env, entry) : await launch(entry)
  assert.equal(await ui.run('window.api.appVersion()'), version)
  assert.ok((await ui.run('navigator.userAgent')).includes('Electron/' + source.electron))
  const apps = await ui.run('window.api.listApps()')
  assert.ok(apps.some(app => app.id === fixture.id && app.name === fixture.name))
  if (beta && scenario === 'fresh') {
    assert.equal(apps[0].id, fixture.id, '全新安装返回的首个应用应为验收夹具')
    console.log('Fresh installed first app HUD settings: ' + JSON.stringify(freshHudSettings(apps[0])))
  }
  const totals = await ui.run('window.api.playTimeTotals()')
  assert.equal(totals[fixture.id], 60)
  if (savedSession) assert.equal(totals[savedSession.appId], savedSession.durationSec)
  await until(async () => {
    const health = JSON.parse(await readFile(join(target, 'resources', 'app-activation.json'), 'utf8'))
    return health.healthy === version
  }, '渲染器报告启动健康')
  if (scenario === 'legacy-tray') {
    const preserved = await ui.run('window.api.getLauncherSettings()')
    assert.equal(preserved.closeAction, 'tray', '覆盖安装应保留关闭到托盘的设置')
    // Only change this disposable profile after verifying the retained preference.
    const cleanup = await ui.run('window.api.setLauncherBehavior({ closeAction: "close" })')
    assert.equal(cleanup.closeAction, 'close')
  }
  let migrationProof = null
  let featureIntro = null
  if (migration) {
    assert.ok(data, '升级验收缺少隔离数据目录')
    const result = await runStableMigrationAcceptance(ui, {
      version,
      dataDir: data,
      restart: () => launchWithEnv(migration.env ?? {}, entry),
      ...migration,
      receiptConsumed: true,
      ...(intro ? {
        featureIntro: {
          capture: current => captureFeatureIntro(current, data, version, intro, '覆盖安装后的启动'),
          restarted: current => assertFeatureIntroConsumed(current, data, version, '覆盖安装后的启动')
        }
      } : {})
    })
    ui = result.ui
    migrationProof = result.proof
    featureIntro = migrationProof.featureIntro ?? null
  }
  if (intro && !migration) {
    return {
      featureIntro: await verifyFeatureIntroOnce(
        ui, () => launch(join(target, windowsLayout.entry)), data, version, intro, '覆盖安装后的启动'
      ),
      migration: migrationProof
    }
  }
  await verifyFreshIntro(ui, data, version, freshIntro, true)
  await ui.close()
  return { featureIntro, migration: migrationProof }
}

async function verifyBetaIntegration(target, data, selections) {
  const entry = join(target, windowsLayout.entry)
  const runtime = join(target, windowsLayout.runtime)
  for (const executable of [windowsLayout.entry, windowsLayout.runtime]) {
    assert.deepEqual(await identifyFile(join(target, executable)), await identifyFile(join(dir, 'win-unpacked', executable)))
  }
  const { uninstall, program, data: registeredData, task } = await windows('integration')
  assert.equal(uninstall.name, 'KevinLauncher')
  assert.equal(uninstall.version, source.version)
  assert(samePath(uninstall.path, target) && samePath(program, target))
  assert(samePath(registeredData, data))
  assert.equal(uninstall.command, `"${entry}" --uninstall`)
  assert(samePath(task?.target?.replace(/^"|"$/g, ''), entry), '开机计划任务应启动所选程序目录的公开入口')
  assert.match(task.level, /^Highest/i)
  const links = await windows('links')
  assert.equal(links?.length, 2)
  for (const link of links) {
    assert(link.target && link.workingDirectory, 'Shortcut missing a launch path: ' + JSON.stringify(link))
    assert(samePath(await realpath(link.target), entry), 'Wrong shortcut target: ' + JSON.stringify(link))
    assert(samePath(await realpath(link.workingDirectory), target), 'Wrong shortcut working directory: ' + JSON.stringify(link))
    assert.equal(link.arguments, '')
  }
  const launchedFrom = []
  for (const link of links) launchedFrom.push(await launchBetaShortcut(link.path, target, entry, runtime))
  const [launched] = launchedFrom
  await assert.rejects(access(join(process.env.LOCALAPPDATA, 'Programs', 'KevinLauncher')), { code: 'ENOENT' })
  return {
    nativeFolderDialogs: 2, ...selections, program: target, data,
    differentSystemVolume: !samePath(parse(target).root, parse(process.env.LOCALAPPDATA).root),
    defaultProgramUntouched: true, shortcutsLaunched: launchedFrom.length, productionRegistration: true,
    startupTask: task.level, runnerIntegrityRid: launched.runnerIntegrityRid,
    entryIntegrityRid: launched.started.integrityRid, runtimeIntegrityRid: launched.main.integrityRid,
    rendererIntegrityRids: launched.renderers.map(renderer => renderer.integrityRid), rendererSandboxed: true,
    uacPromptObserved: false
  }
}

async function launchBetaShortcut(shortcut, target, entry, runtime) {
  await windows('launch', '-Target', shortcut)
  const launched = await until(async () => {
    const { processes, runnerIntegrityRid } = await windows('processes', '-Target', target)
    const started = processes.find(process => samePath(process.path, entry))
    const main = processes.find(process => process.parentId === started?.id && process.window && samePath(process.path, runtime))
    const renderers = processes.filter(process => process.parentId === main?.id && process.renderer)
    if (!started || !main || renderers.length === 0) return null
    return { started, main, renderers, runnerIntegrityRid }
  }, '从 Windows 快捷方式启动所选位置的 Beta')
  assert(launched.started.elevated && launched.main.elevated)
  assert(launched.renderers.every(renderer => !renderer.noSandbox && renderer.restricted && renderer.integrityRid <= 0x1000))
  await windows('close', '-Target', runtime, '-ProcessId', String(launched.main.id))
  await until(async () => !(await windows('processes', '-Target', target)).processes.length, '快捷方式启动的实例退出')
  return launched
}

async function verifyUninstall(target, data) {
  const executable = join(target, windowsLayout.entry)
  const ownFile = join(target, '用户自放记录.txt')
  assert(samePath((await windows('integration')).uninstall?.path, target), '鲜装后的卸载入口应存在')
  await writeFile(ownFile, 'preserve')
  const profileFiles = ['config.json', 'playtime.json']
  const beforeData = await Promise.all(profileFiles.map(file => readFile(join(data, file))))
  const logFile = join(data, 'launcher.log')
  const before = await readFile(logFile, 'utf8')
  const ui = await launch(executable, '--uninstall')
  const info = await ui.run('window.api.uninstallerInfo()')
  assert.equal(info.installDir.toLowerCase(), target.toLowerCase())
  assert.equal(info.dataDir.toLowerCase(), data.toLowerCase())
  await ui.run('window.api.uninstallerRun(true)').catch(error => {
    if (error.message !== 'Electron 页面已经关闭') throw error
  })
  await ui.waitForExit()
  const launcherLog = await readFile(logFile, 'utf8')
  const handoff = launcherLog.startsWith(before) ? launcherLog.slice(before.length) : launcherLog
  assert.ok(handoff.includes('setup: received launcher close request'), '托盘模式下的运行实例应收到正常退出请求')
  const marker = 'uninstall: handed off to helper. Result: '
  const line = handoff.split(/\r?\n/).find(item => item.includes(marker))
  assert.ok(line, '卸载进程退出前没有记录辅助程序交接\n' + handoff.trim().slice(-8192))
  const report = line.slice(line.indexOf(marker) + marker.length)
  assert.ok(isAbsolute(report) && /^kevin-uninstall-[\da-f-]{36}\.result\.txt$/i.test(basename(report)), report)
  const result = await until(async () => {
    const diagnostic = (await readFile(report, 'utf8')).replace(/^\uFEFF/, '').trim()
    return /^(?:complete$|failed:|cleanup pending:)/.test(diagnostic) ? diagnostic : null
  }, '卸载辅助程序完成，诊断文件 ' + report).catch(async error => {
    const diagnostic = (await readFile(report, 'utf8').catch(reportError => reportError.message)).trim().slice(-8192)
    throw new Error(error.message + '\n' + handoff.trim().slice(-8192) + '\n' + diagnostic, { cause: error })
  })
  assert.equal(result, 'complete')
  for (const name of [windowsLayout.entry, windowsLayout.runtime, 'install.json']) {
    await assert.rejects(access(join(target, name)), { code: 'ENOENT' })
  }
  assert.equal(await readFile(ownFile, 'utf8'), 'preserve')
  assert.deepEqual(await Promise.all(profileFiles.map(file => readFile(join(data, file)))), beforeData)
  const removed = await windows('integration')
  assert.equal(removed.uninstall, null, '卸载应清理原有 Windows 注册入口')
  if (beta) {
    assert.equal(removed.program, null, '卸载应清理指向已卸载程序的注册项')
    assert.equal(removed.task, null, '卸载应清理指向已卸载程序的开机任务')
    assert.equal(await windows('links'), null, '卸载应清理指向已卸载目录的快捷方式')
  }
}

async function readFileTree(base, profile = '') {
  const entries = await readdir(join(base, profile), { withFileTypes: true })
  const indexed = {}
  for (const entry of entries) {
    const file = join(profile, entry.name)
    if (entry.isDirectory()) Object.assign(indexed, await readFileTree(base, file))
    else if (entry.isFile()) indexed[file] = await readFile(join(base, file))
    else throw new Error('发现异常更新包文件：' + file)
  }
  return indexed
}

function assertThemePayloadScope(files, label, version) {
  const names = Object.keys(files)
  const baseNames = names.map(name => basename(name))
  for (let index = 0; index < names.length; index += 1) {
    assert.ok(!/^official\.frostcrown(?:-.*)?\.kltheme$/.test(baseNames[index]),
      label + '包含已退役主题包：' + names[index])
  }
  for (const id of shippedThemePacks(version))
    assert.ok(baseNames.some(base => base.startsWith(id + '-') && base.endsWith('.kltheme')),
      label + '缺少随包主题：' + id)
}

/** Read both installed compatibility descriptors so a partial install cannot pass. */
async function installedCompatibility(resources, version, label) {
  const root = parseUpdateCompatibility(JSON.parse(
    await readFile(join(resources, 'release-compatibility.json'), 'utf8')
  ))
  const app = parseUpdateCompatibility(JSON.parse(
    await readFile(join(resources, 'app-' + version, 'release-compatibility.json'), 'utf8')
  ))
  assert.ok(root, label + ' 安装后的宿主缺少兼容信息')
  assert.ok(app, label + ' 安装后的应用缺少兼容信息')
  assert.deepEqual(app, root, label + ' 安装后的应用与宿主兼容信息不一致')
  return root
}

/**
 * The candidate ZIP is the only thing a lightweight update downloads. Verify
 * its exact size/hash, prove it contains only app files (no Electron runtime,
 * shell host or locked wallpaper model) and that its own compatibility file
 * matches the manifest the updater would consume.
 */
async function verifyLightUpdatePayload(version, manifest, label) {
  const archive = join(dir, payloadAssetName(version))
  const payload = await identifyFile(archive)
  assert.equal(payload.size, manifest.payloadSize, label + '大小与更新清单不一致')
  assert.equal(payload.sha256, manifest.payloadSha256, label + 'SHA-256 与更新清单不一致')
  assert.ok(payload.size < manifest.installerSize, label + '不应接近完整安装程序大小')
  const target = join(root, 'light-update-payload-' + version)
  await rm(target, { recursive: true, force: true })
  await mkdir(target, { recursive: true })
  execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', archive, '-C', target], {
    windowsHide: true, stdio: 'inherit'
  })
  const files = await readFileTree(target)
  const names = Object.keys(files)
  assert.ok(files['package.json'], label + '缺少 package.json')
  assert.equal(JSON.parse(files['package.json'].toString('utf8')).version, version, label + '版本不符')
  assertThemePayloadScope(files, label, version)
  assertNoSharedHostInPayload(names, label)
  assertNoWallpaperHostInPayload(names)
  const unpackedSize = Object.values(files).reduce((sum, file) => sum + file.length, 0)
  assert.equal(unpackedSize, manifest.appSize, label + '解压后的文件总大小与更新清单不一致')
  assert.ok(files['release-compatibility.json'], label + '缺少兼容信息')
  assert.deepEqual(
    parseUpdateCompatibility(JSON.parse(files['release-compatibility.json'].toString('utf8'))),
    manifest.compatibility,
    label + '内的兼容信息与更新清单不一致'
  )
  assert.ok(files['upgrade-migration.json'], label + '缺少升级迁移配方')
  assertLightUpdateMigration(
    JSON.parse(files['upgrade-migration.json'].toString('utf8')), version, label
  )
  assertLightUpdatePolicy(files, version, label, STABLE_LIGHT_UPDATES[version]?.critical === true)
  return { files, names, size: payload.size, sha256: payload.sha256 }
}

async function comparePayload(installed) {
  const host = JSON.parse(await readFile(join(installed,'resources','release-compatibility.json'),'utf8'))
  if (host.installProtocol >= 3) await verifyWallpaperHost(join(installed,'resources'))
  const target = beta ? join(dir, 'win-unpacked', 'resources', 'app-' + source.version) : join(root, 'payload')
  if (!beta) {
    await mkdir(target)
    execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'),
      ['-xf', join(dir, 'KevinLauncher-' + source.version + '-app.zip'), '-C', target], {
        windowsHide: true, stdio: 'inherit'
      })
  }
  const packed = await readFileTree(target)
  assertThemePayloadScope(packed, '应用载荷', source.version)
  assert.deepEqual(packed, await readFileTree(join(installed, 'resources', 'app-' + source.version)))
  if (!beta) {
    const manifest = JSON.parse(await readFile(join(dir, 'update-manifest.json'), 'utf8'))
    assert.equal(Object.values(packed).reduce((sum, file) => sum + file.length, 0), manifest.appSize)
  }
}

async function compareLivePayload(installed) {
  const target = join(root, 'public-beta-payload')
  await mkdir(target)
  execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'),
    ['-xf', liveBeta.payloadFile, '-C', target], { windowsHide: true, stdio: 'inherit' })
  const expected = await readFileTree(target)
  assertThemePayloadScope(expected, '公开 Beta 应用载荷', liveBeta.manifest.version)
  const actual = await readFileTree(join(installed, 'resources', 'app-' + liveBeta.manifest.version))
  assert.deepEqual(actual, expected, '安装后的应用目录必须与公开应用 ZIP 完全一致')
  assert.equal(Object.values(expected).reduce((sum, file) => sum + file.length, 0), liveBeta.manifest.appSize)
  console.log('Installed app directory matches the public Beta application ZIP byte for byte')
}

async function uninstallFresh(target, data, fixture, history) {
  const running = await launch(join(target, windowsLayout.entry))
  const tray = await running.run('window.api.setLauncherBehavior({ closeAction: "tray" })')
  assert.equal(tray.closeAction, 'tray')
  await verifyUninstall(target, data)
  await running.waitForExit()
  await checkProfile(data, fixture, history)
}

async function verifyFreshBeta() {
  console.log('Checking a fresh Beta on its own disposable Windows runner')
  const { target, selections } = await install(installer, 'fresh', source.version)
  const data = sandboxData('fresh')
  console.log('Installed the selected Beta paths: ' + JSON.stringify({ ...selections, program: target, data }))
  const freshIntro = await installedFeatureIntro(target, source.version)
  const { fixture, history } = await seedProfile(target, data, source.version, { freshIntro })
  await startInstalled(target, source.version, fixture, { data, freshIntro })
  await comparePayload(target)
  const integration = await verifyBetaIntegration(target, data, selections)
  console.log('Installed Windows Beta integration: ' + JSON.stringify(integration))
  await uninstallFresh(target, data, fixture, history)
  const proof = {
    ...integration, installedPayloadMatched: true, uninstalledWithDataPreserved: true,
    ...(freshIntro?.action === 'annualReport' ? { featureIntroOnce: true }
      : freshIntro ? { featureIntroAbsentOnFreshInstall: true } : {})
  }
  console.log('Fresh Windows Beta verification: ' + JSON.stringify(proof))
  return proof
}

async function verifyPublishedOverlay() {
  // A stable 3.1.0 candidate must prove the exact old public client it replaces.
  // 3.1.1 and 3.1.2 instead pin one already published predecessor so a
  // lightweight update cannot be accepted against an older or newer source.
  const stable310Migration = !beta && source.version === STABLE_MIGRATION_VERSION
  const lightUpdateSpec = !beta ? STABLE_LIGHT_UPDATES[source.version] ?? null : null
  const stableLightUpdate = lightUpdateSpec !== null
  const candidateManifest = stable310Migration || stableLightUpdate
    ? parseUpdateManifest(await readFile(join(dir, 'update-manifest.json'), 'utf8'), source.version)
    : null
  if (stable310Migration) {
    assert.equal(candidateManifest.critical, true, '3.1.0 正式更新清单必须标记 critical=true')
    console.log('Verified the 3.1.0 update manifest is a critical release')
  }
  if (stableLightUpdate) {
    assert.equal(candidateManifest.critical, lightUpdateSpec.critical,
      source.version + ' 正式更新清单必须标记 critical=' + lightUpdateSpec.critical)
    assert.ok(process.argv[4] === undefined || process.argv[4] === 'v' + lightUpdateSpec.fromVersion,
      source.version + ' 轻量更新验证固定使用已发布 v' + lightUpdateSpec.fromVersion + ' 来源')
  }
  const previousTag = stableLightUpdate
    ? 'v' + lightUpdateSpec.fromVersion
    : process.argv[4] ?? (stable310Migration ? 'v2.0.5' : 'latest')
  const previousInstaller = await releasedAssets(previousTag)
  const previous = beta ? await releasedAssets('v2.0.5') : previousInstaller
  assert.ok(isNewerVersion(source.version, previous.manifest.version), '候选版本必须高于已发布正式版本')
  let lightPayload = null
  let lightUpdate = null
  let sourceLightCompatibility = null
  let sourceLightModels = null
  if (stableLightUpdate) {
    assert.equal(previousTag, 'v' + lightUpdateSpec.fromVersion,
      source.version + ' 轻量更新必须固定以 v' + lightUpdateSpec.fromVersion + ' 为来源')
    assert.equal(previousInstaller.manifest.version, lightUpdateSpec.fromVersion,
      source.version + ' 轻量更新只能从已发布 v' + lightUpdateSpec.fromVersion + ' 升级')
    assert.equal(candidateManifest.electron, STABLE_LIGHT_UPDATE_ELECTRON,
      source.version + ' 更新清单必须使用 Electron ' + STABLE_LIGHT_UPDATE_ELECTRON)
    assert.equal(previousInstaller.manifest.electron, STABLE_LIGHT_UPDATE_ELECTRON,
      '已发布 v' + lightUpdateSpec.fromVersion + ' 清单必须使用 Electron ' + STABLE_LIGHT_UPDATE_ELECTRON)
    assert.ok(candidateManifest.compatibility, source.version + ' 更新清单必须声明兼容信息')
    assertLightUpdateHostAlternates(candidateManifest.compatibility, source.version,
      STABLE_LIGHT_UPDATE_HOST, STABLE_LIGHT_UPDATE_LF_HOST)
    assert.ok(previousInstaller.manifest.compatibility,
      '已发布 v' + lightUpdateSpec.fromVersion + ' 更新清单必须声明兼容信息')
    assertSameRawCompatibility(candidateManifest.compatibility, previousInstaller.manifest.compatibility,
      source.version + ' 的原始宿主指纹与协议必须与已发布 v' + lightUpdateSpec.fromVersion + ' 完全一致')
    // The predecessor may itself be a patch. Proving the original 3.1.0
    // manifest and runtime still match avoids installing a third full package.
    if (lightUpdateSpec.fromVersion !== STABLE_LIGHT_UPDATE_BASELINE) {
      const canonical = await releasedAssets('v' + STABLE_LIGHT_UPDATE_BASELINE)
      assert.equal(canonical.manifest.version, STABLE_LIGHT_UPDATE_BASELINE,
        '规范共享宿主的已发布版本必须是 ' + STABLE_LIGHT_UPDATE_BASELINE)
      assert.equal(canonical.manifest.electron, STABLE_LIGHT_UPDATE_ELECTRON,
        '已发布 v' + STABLE_LIGHT_UPDATE_BASELINE + ' 清单必须使用 Electron ' + STABLE_LIGHT_UPDATE_ELECTRON)
      assertSameRawCompatibility(canonical.manifest.compatibility,
        previousInstaller.manifest.compatibility,
        '已发布 v' + lightUpdateSpec.fromVersion + ' 必须沿用 v' + STABLE_LIGHT_UPDATE_BASELINE + ' 的规范宿主指纹和协议')
      assertSameRawCompatibility(canonical.manifest.compatibility,
        candidateManifest.compatibility,
        source.version + ' 必须沿用 v' + STABLE_LIGHT_UPDATE_BASELINE + ' 的规范宿主指纹和协议')
      console.log('Verified published v' + lightUpdateSpec.fromVersion + ' still shares the v' +
        STABLE_LIGHT_UPDATE_BASELINE + ' host and Electron ' + STABLE_LIGHT_UPDATE_ELECTRON)
    }
    lightPayload = await verifyLightUpdatePayload(source.version, candidateManifest,
      source.version + ' 应用更新包')
    console.log('Verified ' + source.version + ' lightweight manifest and app-only ZIP against published v' +
      lightUpdateSpec.fromVersion + ': ' +
      JSON.stringify({
        electron: candidateManifest.electron,
        critical: candidateManifest.critical,
        compatibility: candidateManifest.compatibility,
        payloadSize: lightPayload.size,
        appSize: candidateManifest.appSize,
        files: lightPayload.names.length
      }))
  }
  const previousFile = join(root, previousInstaller.manifest.installerName)
  await downloadInstaller(previousInstaller, previousFile)
  if (!beta && previous.manifest.version === '2.0.5' && previousInstaller.manifest.version === '2.0.5') {
    verifiedLegacyInstaller = previousFile
  }
  const upgradeData = sandboxData('upgrade')
  if (stableLightUpdate) {
    // The modern installer seeds a newly selected empty data directory from the
    // runner's currently registered DataDir. The fresh acceptance above owns
    // and preserves that earlier profile, so start this overlay with a valid
    // empty current profile; the installer keeps it instead of importing the
    // previous fixture, and seedProfile below fills it as usual.
    const migrations = await readFile(new URL('../src/main/services/appMigrations.ts', import.meta.url), 'utf8')
    const configVersion = Number(migrations.match(/^export const CURRENT_VERSION = (\d+)$/m)?.[1])
    assert.ok(Number.isSafeInteger(configVersion) && configVersion >= 1,
      '无法从 appMigrations 读取当前配置版本')
    await mkdir(upgradeData, { recursive: true })
    await writeFile(join(upgradeData, 'config.json'),
      JSON.stringify({ version: configVersion, apps: [], linkedLaunches: [] }) + '\n', { flag: 'wx' })
    console.log('Seeded the ' + source.version + ' light-update source profile in ' + upgradeData)
  }
  const { target: existing } = await install(previousFile, 'upgrade', previousInstaller.manifest.version)
  if (stableLightUpdate) {
    const sourceResources = join(existing, 'resources')
    sourceLightCompatibility = await installedCompatibility(
      sourceResources, previous.manifest.version, '已安装 v' + previous.manifest.version)
    assert.deepEqual(sourceLightCompatibility, previousInstaller.manifest.compatibility,
      '已安装 v' + previous.manifest.version + ' 资源的兼容信息必须与公开清单一致')
    assertSameRawCompatibility(sourceLightCompatibility, candidateManifest.compatibility,
      source.version + ' 的原始宿主指纹与协议必须与已安装 v' + previous.manifest.version + ' 一致')
    sourceLightModels = await verifyWallpaperHost(sourceResources)
    console.log('Verified installed v' + previous.manifest.version +
      ' compatibility and locked wallpaper models for the ' + source.version + ' gate')
  }
  if (!beta && previous.manifest.version === '2.0.5') {
    verifiedLegacyEntry = join(existing, windowsLayout.entry)
  }
  if (beta) {
    await loadPublishedLegacyPayload(existing, previousInstaller, previous)
    // Keep the disposable tray fixture on v2.0.5 while the installer opens.
    // A live critical update can otherwise relaunch it before the overlay.
    // Only its automatic check is cached. The candidate rejects other versions' caches.
    await writeFile(join(upgradeData, 'update-check.json'), JSON.stringify({
      forVersion: previous.manifest.version,
      channels: { stable: { auto: Date.now(), info: null } }
    }), { flag: 'wx' })
  }
  const oldEntry = join(existing, windowsLayout.entry)
  const data = upgradeData
  const { fixture, history } = await seedProfile(existing, data, previous.manifest.version)
  const previousUi = await launchVerifiedLegacy({}, oldEntry)
  assert.equal(await previousUi.run('window.api.appVersion()'), previous.manifest.version)
  const previousUserAgent = await previousUi.run('navigator.userAgent')
  if (beta) assert.ok(previousUserAgent.includes('Electron/' + previous.manifest.electron))
  if (stableLightUpdate) {
    assert.match(previousUserAgent,
      new RegExp('Electron/' + escapeRegExp(STABLE_LIGHT_UPDATE_ELECTRON) + '(?:[^\\d]|$)'),
      '实际安装的 v' + previous.manifest.version + ' 运行库必须是 Electron ' +
        STABLE_LIGHT_UPDATE_ELECTRON + '，才能沿用同一宿主做轻量更新')
  }
  assert.ok((await previousUi.run('window.api.listApps()')).some(app => app.id === fixture.id))
  assert.equal((await previousUi.run('window.api.playTimeTotals()'))[fixture.id], 60)
  // Turn auto-theme off before seeding the video so no decode can race the
  // user's colour, then let the wallpaper exercise the real migration writer.
  const preservedAppearance = stable310Migration ? await preserveFixtureAppearance(previousUi, fixture.id, data) : {}
  const migrationWallpaper = stable310Migration ? await seedMigrationWallpaper(previousUi, fixture.id, data) : null
  const checkUnrelated = beta ? await placeLegacyInTray(previousUi, existing, data) : null
  console.log('Verified and started the published application v' + previous.manifest.version +
    ' on the installed v' + previousInstaller.manifest.version + ' host')
  const { target: covering } = await install(installer, 'upgrade', source.version, previous.manifest.version).catch(async error => {
    const launcherLog = (await readFile(join(sandboxData('upgrade'), 'launcher.log'), 'utf8').catch(() => ''))
      .split(/\r?\n/).filter(line => /\b(?:install:|app:|shutdown:)/.test(line)).slice(-25).join('\n')
    if (launcherLog) console.error('Installation and previous launcher log\n' + launcherLog)
    if (/提前退出|Electron 页面就绪/.test(error.message)) await diagnoseUnpackedSetup()
    throw error
  })
  await previousUi.waitForExit()
  verifiedLegacyInstaller = null
  verifiedLegacyEntry = null
  assert.equal(existing, covering)
  if (stableLightUpdate) {
    assert.ok(lightPayload, source.version + ' 轻量更新检查缺少应用 ZIP')
    assert.ok(sourceLightCompatibility && sourceLightModels,
      '缺少已安装 v' + previous.manifest.version + ' 的轻量更新基线')
    const targetResources = join(covering, 'resources')
    const installedTargetCompatibility = await installedCompatibility(
      targetResources, source.version, '已安装 ' + source.version)
    assert.deepEqual(installedTargetCompatibility, candidateManifest.compatibility,
      '已安装 ' + source.version + ' 资源的兼容信息必须与候选清单一致')
    const targetModels = await verifyWallpaperHost(targetResources)
    assert.equal(targetModels, sourceLightModels, '源与目标锁定的壁纸模型清单必须完全一致')
    assert.deepEqual(lightPayload.files,
      await readFileTree(join(targetResources, 'app-' + source.version)),
      source.version + ' 安装后的应用目录必须与公开应用 ZIP 完全一致')
    assertLightUpdateCompatibility({
      candidate: candidateManifest,
      source: previousInstaller.manifest,
      installedSource: sourceLightCompatibility,
      installedTarget: installedTargetCompatibility,
      electron: STABLE_LIGHT_UPDATE_ELECTRON
    })
    lightUpdate = {
      fromVersion: previous.manifest.version,
      electron: candidateManifest.electron,
      critical: candidateManifest.critical,
      compatibility: candidateManifest.compatibility,
      migration: expectedLightUpdateMigration(source.version),
      payloadSize: lightPayload.size,
      payloadSha256: lightPayload.sha256,
      appSize: candidateManifest.appSize,
      appFiles: lightPayload.names.length,
      modelsFiles: JSON.parse(targetModels).length,
      modelsSha256: createHash('sha256').update(targetModels).digest('hex'),
      sourceInstallerSha256: previousInstaller.manifest.installerSha256
    }
    console.log('Verified ' + source.version +
      ' lightweight source/target compatibility, app-only payload and locked models: ' +
      JSON.stringify(lightUpdate))
  }
  const updatedHistory = await expectedOverlayHistory(data, history)
  if (beta) console.log('Legacy launcher exited normally and saved its running session')
  await checkUnrelated?.()
  await checkProfile(data, fixture, updatedHistory)
  await checkProfile(join(data, 'update-backup'), fixture, updatedHistory)
  if (activity) {
    await activityProcess('stop-activity-process')
    activity = undefined
  }
  const intro = await installedFeatureIntro(covering, source.version)
  if (stable310Migration) {
    assert.ok(intro, '3.1.0 安装包必须内嵌一次性功能介绍')
    assertStableFeatureIntroPolicy(intro, source.version)
  }
  const upgradePolicy = stable310Migration ? await migrationPolicy(covering, source.version) : null
  if (upgradePolicy) assertStableMigrationPolicy(upgradePolicy, source.version)
  const discoveryFixture = stable310Migration ? await migrationDiscoveryFixture() : null
  const installed = await startInstalled(covering, source.version, fixture, {
    savedSession: beta ? updatedHistory.sessions.at(-1) : undefined,
    data,
    intro,
    migration: stable310Migration ? {
      fromVersion: previous.manifest.version,
      policy: upgradePolicy,
      env: discoveryFixture.env,
      wallpaper: migrationWallpaper,
      preserved: preservedAppearance
    } : undefined
  })
  const featureIntroOnce = Boolean(installed.featureIntro)
  if (installed.migration) {
    console.log('Verified the stable 3.1.0 one-time upgrade: ' + JSON.stringify(installed.migration))
  }
  console.log('Verified overwrite upgrade, startup, saved history and previous profile backup' +
    (featureIntroOnce ? ', plus the real one-time feature introduction' : ''))
  return {
    previousVersion: previous.manifest.version, previousInstallerSha256: previousInstaller.manifest.installerSha256,
    ...(beta ? { previousInstallerVersion: previousInstaller.manifest.version,
      previousPayloadSha256: previous.manifest.payloadSha256 } : {}),
    ...(lightUpdate ? { lightUpdate } : {}),
    ...(featureIntroOnce ? { featureIntroOnce: true } : {}),
    ...(installed.migration ? { migration: installed.migration } : {}),
    fixture, history
  }
}

async function loadPublishedLegacyPayload(installation, runtimeRelease, applicationRelease) {
  const { electron, version, payloadSha256 } = applicationRelease.manifest
  assert.equal(electron, runtimeRelease.manifest.electron, '旧应用和运行库必须来自同一 Electron 版本')
  assert.ok(isNewerVersion(version, runtimeRelease.manifest.version), '旧应用载荷必须比夹具运行库壳更新')
  const archive = join(root, 'legacy-app-' + version + '.zip')
  await downloadPayload(applicationRelease, archive)
  const resources = join(installation, 'resources')
  const destination = join(resources, 'app-' + version)
  await mkdir(destination)
  execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', archive, '-C', destination], {
    windowsHide: true, stdio: 'inherit'
  })
  assert.equal(JSON.parse(await readFile(join(destination, 'package.json'), 'utf8')).version, version)
  await access(join(destination, 'out', 'main', 'index.js'))
  await writeFile(join(resources, 'app-version.txt'), version + '\n')
  console.log('Verified and loaded the published application payload v' + version + ' (SHA-256 ' + payloadSha256 +
    ') on the installed v' + runtimeRelease.manifest.version + ' Electron ' + electron + ' runtime')
}

/** Published modern Beta -> next Beta through the real public updater/delta. */
async function verifyLiveModernChannel(fromVersion) {
  const sourceBeta = liveSourceBeta
  assert(sourceBeta, '缺少已发布来源 Beta 的元数据')
  assert.equal(sourceBeta.manifest.version, fromVersion)
  assert.equal(sourceBeta.release.prerelease, true, '来源 Beta 必须是 GitHub 预发布')
  assert.equal(liveBeta.manifest.electron, sourceBeta.manifest.electron,
    '目标 Beta 必须沿用来源运行库，才能验证应用差量')
  assert.ok(liveBeta.manifest.delta, '公开目标 Beta 清单必须声明从 ' + fromVersion + ' 的差量')
  assert.equal(liveBeta.manifest.delta.fromVersion, fromVersion, '目标清单差量来源必须是 ' + fromVersion)
  assert.ok(liveBeta.deltaAsset, '公开目标 Beta 缺少差量资产')
  assert.ok(liveBeta.manifest.delta.size < liveBeta.manifest.payloadSize, '差量包必须小于完整应用包')

  const deltaBytes = await fetchReleaseAsset(liveBeta.deltaAsset, 'Beta 差量更新包')
  assert.equal(deltaBytes.length, liveBeta.manifest.delta.size, '公开差量包大小与清单不一致')
  const deltaFile = join(dir, liveBeta.manifest.delta.name)
  await writeFile(deltaFile, deltaBytes)
  const deltaHash = await identifyFile(deltaFile)
  assert.equal(deltaHash.sha256, liveBeta.manifest.delta.sha256, '公开差量包 SHA-256 与清单不一致')
  console.log('Verified public delta ' + deltaHash.size + ' bytes · ' + deltaHash.sha256)

  const installerFile = join(dir, sourceBeta.manifest.installerName)
  await downloadInstaller({ manifest: sourceBeta.manifest, installer: { url: sourceBeta.installerUrl } }, installerFile)
  const installerHash = await identifyFile(installerFile)
  assert.equal(installerHash.size, sourceBeta.manifest.installerSize)
  assert.equal(installerHash.sha256, sourceBeta.manifest.installerSha256)
  windowsExecutable.assertExecutionLevel(installerFile, 'requireAdministrator')
  console.log('Verified published ' + fromVersion + ' installer ' + installerHash.size + ' bytes · ' + installerHash.sha256)

  const { target } = await install(installerFile, 'live-beta-modern', fromVersion)
  liveInstalled = target
  assert.equal((await readFile(join(target, 'resources', 'app-version.txt'), 'utf8')).trim(), fromVersion)
  windowsExecutable.assertExecutionLevel(join(target, windowsLayout.entry), 'requireAdministrator')
  windowsExecutable.assertExecutionLevel(join(target, windowsLayout.runtime), 'asInvoker')
  const data = sandboxData('live-beta-modern')
  const { fixture, history } = await seedProfile(target, data, fromVersion)
  const logFile = join(data, 'launcher.log')
  const logBeforeLength = (await readFile(logFile, 'utf8').catch(() => '')).length

  const ui = await launch(join(target, windowsLayout.entry))
  assert.equal(await ui.run('window.api.appVersion()'), fromVersion)
  const electronPattern = escapeRegExp(sourceBeta.manifest.electron)
  assert.match(await ui.run('navigator.userAgent'), new RegExp('Electron/' + electronPattern + '(?:[^\\d]|$)'),
    '实际安装的来源 Beta 运行库必须与公开清单一致')
  const betaSettings = await ui.run('window.api.setLauncherBehavior({ updateChannel: "beta" })')
  assert.equal(betaSettings.updateChannel, 'beta', '公开设置入口必须能切换到测试通道')
  const betaStatus = await ui.run('window.api.appUpdateCheck()')
  assert.equal(betaStatus.error, undefined, 'Beta 检查不应失败：' + betaStatus.error)
  assert.equal(betaStatus.current, fromVersion)
  assert.equal(betaStatus.hasUpdate, true, '测试通道应提供公开目标 Beta')
  assert.ok(betaStatus.info, '测试通道应返回公开目标 Beta 信息')
  assert.equal(betaStatus.info.version, liveBeta.manifest.version, '必须提供目标 Beta 版本')
  assert.equal(betaStatus.info.electronVersion, sourceBeta.manifest.electron)
  assert.equal(betaStatus.info.payloadSize, liveBeta.manifest.payloadSize)
  assert.equal(betaStatus.info.payloadSha256, liveBeta.manifest.payloadSha256)
  assert.equal(betaStatus.info.installSize, liveBeta.manifest.appSize)
  assert.equal(betaStatus.info.delta.fromVersion, fromVersion)
  assert.equal(betaStatus.info.delta.name, liveBeta.manifest.delta.name)
  assert.equal(betaStatus.info.delta.size, liveBeta.manifest.delta.size)
  assert.equal(betaStatus.info.delta.sha256, liveBeta.manifest.delta.sha256)
  console.log('Beta channel offers ' + liveBeta.manifest.version + ' via the published ' +
    liveBeta.manifest.delta.size + '-byte delta')

  const entryPath = join(target, windowsLayout.entry)
  const runtimePath = join(target, windowsLayout.runtime)
  const entryBefore = await identifyFile(entryPath)
  const runtimeBefore = await identifyFile(runtimePath)
  await ui.command('Runtime.addBinding', { name: 'kevinLiveUpdateState' })
  await ui.run(`(() => {
    if (!window.api.onAppUpdateState) throw new Error('来源 Beta 缺少更新状态事件')
    window.api.onAppUpdateState(state => window.kevinLiveUpdateState(JSON.stringify(state)))
    return true
  })()`)
  await ui.run('void window.api.appUpdateStart()')
  const relaunched = await relaunchLiveModern(ui, target, liveBeta.manifest.version, data)
  assert.equal(await relaunched.ui.run('window.api.appVersion()'), liveBeta.manifest.version,
    '更新后必须运行目标 Beta')
  assert.match(await relaunched.ui.run('navigator.userAgent'), new RegExp('Electron/' + electronPattern + '(?:[^\\d]|$)'),
    '差量更新必须继续使用来源运行库')
  await until(async () => (await relaunched.ui.run('document.querySelector("#root")?.childElementCount ?? 0')) > 0,
    '更新后的真实界面完成渲染', 30_000)
  assert.equal((await readFile(join(target, 'resources', 'app-version.txt'), 'utf8')).trim(),
    liveBeta.manifest.version, '资源版本指针必须指向目标 Beta')
  assert.equal(JSON.parse(await readFile(join(target, 'resources', 'app-' + liveBeta.manifest.version,
    'package.json'), 'utf8')).version, liveBeta.manifest.version)
  await compareLivePayload(target)
  assert.deepEqual(await identifyFile(entryPath), entryBefore, '差量更新后公开入口 exe 必须保持不变')
  assert.deepEqual(await identifyFile(runtimePath), runtimeBefore, '差量更新后 Electron 运行库必须保持不变')

  assert.equal((await relaunched.ui.run('window.api.getLauncherSettings()')).updateChannel, 'beta',
    '更新后应保留测试通道选择')
  const apps = await relaunched.ui.run('window.api.listApps()')
  assert.ok(apps.some(app => app.id === fixture.id && app.name === fixture.name), '更新后应保留应用数据')
  assert.equal((await relaunched.ui.run('window.api.playTimeTotals()'))[fixture.id], 60,
    '更新后应保留使用时长')
  await checkProfile(data, fixture, history)
  const configAfter = JSON.parse(await readFile(join(data, 'config.json'), 'utf8'))
  assert.equal(configAfter.launcher.updateChannel, 'beta')
  assert.deepEqual(JSON.parse(await readFile(join(data, 'playtime.json'), 'utf8')), history)
  const backupConfig = JSON.parse(await readFile(join(data, 'update-backup', 'config.json'), 'utf8'))
  assert.ok(backupConfig.apps.some(app => app.id === fixture.id && app.name === fixture.name))
  console.log('Verified update backup snapshot and preserved source-Beta profile')

  const states = ui.events.filter(event => event.name === 'kevinLiveUpdateState').map(event => event.value)
  const transferStates = states.filter(state => state && state.total > 0)
  const downloaded = Math.max(0, ...transferStates.map(state => Number(state.transferred) || 0))
  assert.equal(downloaded, liveBeta.manifest.delta.size, '实际下载总字节必须等于 manifest.delta.size')
  assert(transferStates.every(state => state.total === liveBeta.manifest.delta.size),
    '差量更新不得退回到完整应用包或安装程序')
  assert(states.some(state => state.phase === 'installing' || state.phase === 'done'),
    '来源 Beta 应进入应用差量安装阶段')

  const intro = relaunched.intro
  let featureIntro = null
  if (intro) {
    expectedFeatureIntro(intro, liveBeta.manifest.version, '差量更新后的启动')
    assert.equal(await featureIntroApplied(data, liveBeta.manifest.version), true,
      '功能介绍实际显示后才应记录目标版本')
    featureIntro = intro
  }
  await relaunched.ui.close()

  const appendedLog = (await readFile(logFile, 'utf8')).slice(logBeforeLength)
  const versionPattern = escapeRegExp(liveBeta.manifest.version)
  assert.match(appendedLog, new RegExp('appUpdate: (?:auto|manual) beta check → v' + versionPattern +
    ' available \\(current ' + escapeRegExp(fromVersion) + '\\)'), '来源 Beta 更新日志必须记录实际 Beta 检查结果')
  assert.match(appendedLog, new RegExp('backup: "update ' + versionPattern + '" ->'),
    '来源 Beta 更新日志必须记录实际更新快照')
  assert.ok(!appendedLog.includes('appUpdate: failed'), '来源 Beta 更新不得失败')
  assert.ok(!/appUpdate: delta .* (?:unavailable|could not be applied)/.test(appendedLog),
    '来源 Beta 必须实际应用公开差量，而不是退回完整包')
  assert.ok(!appendedLog.includes('appUpdate: opening '), '差量更新不得打开安装程序')
  if (intro) {
    assert.match(appendedLog, new RegExp('themePolicy: recorded introduction v' + versionPattern + ' after display'),
      '功能介绍显示后应记录实际策略日志')
  }
  console.log('Confirmed source-Beta updater log and exact delta transfer')

  return {
    mode: 'live-beta-delta',
    source: {
      version: fromVersion,
      electron: sourceBeta.manifest.electron,
      installerName: sourceBeta.manifest.installerName,
      installerSize: installerHash.size,
      installerSha256: installerHash.sha256
    },
    beta: {
      version: liveBeta.manifest.version,
      electron: liveBeta.manifest.electron,
      manifestSha256: liveBeta.manifestSha256,
      payloadName: liveBeta.payloadAsset,
      payloadSize: liveBeta.payloadSize,
      payloadSha256: liveBeta.payloadSha256,
      installerName: liveBeta.installerAsset,
      installerSize: liveBeta.manifest.installerSize,
      installerSha256: liveBeta.manifest.installerSha256,
      critical: liveBeta.manifest.critical,
      prerelease: liveBeta.release.prerelease
    },
    delta: {
      fromVersion: liveBeta.manifest.delta.fromVersion,
      name: liveBeta.manifest.delta.name,
      size: liveBeta.manifest.delta.size,
      sha256: liveBeta.manifest.delta.sha256
    },
    betaOfferExact: true,
    betaOfferNoncritical: true,
    publicManifestMatched: true,
    publicPayloadDownloaded: true,
    publicDeltaDownloaded: true,
    deltaBytes: downloaded,
    appPayloadRequested: false,
    installerNotRequested: true,
    relaunch: { method: relaunched.method, mainPid: relaunched.mainPid, mainImage: relaunched.mainImage },
    versionPointer: liveBeta.manifest.version,
    restartedVersion: liveBeta.manifest.version,
    runtimeElectron: sourceBeta.manifest.electron,
    rendererRendered: true,
    runtimeLayout: 'dedicated-runtime',
    entryBinaryUnchanged: true,
    runtimeBinaryUnchanged: true,
    dataPreserved: true,
    backupVerified: true,
    profile: { app: fixture.name, appId: fixture.id, updateChannel: 'beta' },
    transferTotals: [...new Set(transferStates.map(state => state.total))],
    uiStates: states.length,
    ...(featureIntro ? { featureIntroOnce: true } : {})
  }
}

async function verifyLiveBetaChannel() {
  if (!legacyLiveSource) return verifyLiveModernChannel(liveFromVersion)
  console.log('Live Beta channel: published v2.0.5 -> ' + liveBeta.manifest.version)
  const stable = await releasedAssets('v2.0.5')
  assert.equal(stable.manifest.version, '2.0.5')
  assert.equal(stable.manifest.electron, '44.7.0', '公开 v2.0.5 清单必须使用 Electron 44.7.0')
  const previousFile = join(dir, 'KevinLauncher-Installer-2.0.5.exe')
  await downloadInstaller(stable, previousFile)
  const previousHash = await identifyFile(previousFile)
  assert.equal(previousHash.size, stable.manifest.installerSize)
  assert.equal(previousHash.sha256, stable.manifest.installerSha256)
  windowsExecutable.assertExecutionLevel(previousFile, 'requireAdministrator')
  console.log('Verified public v2.0.5 installer ' + previousHash.size + ' bytes · ' + previousHash.sha256)
  console.log('Temporary verifier-only Chromium switches for the published v2.0.5 installer and installed launcher: ' +
    LIVE_LEGACY_CHROMIUM_FLAGS.join(' ') + ' (no release binary is changed)')

  const { target } = await install(previousFile, 'live-beta', stable.manifest.version)
  liveInstalled = target
  assert.equal((await readFile(join(target, 'resources', 'app-version.txt'), 'utf8')).trim(), stable.manifest.version)
  const data = sandboxData('live-beta')
  const { fixture, history } = await seedProfile(target, data, stable.manifest.version)
  const ui = await launchLiveLegacy(join(target, windowsLayout.entry))
  assert.equal(await ui.run('window.api.appVersion()'), stable.manifest.version)
  assert.match(await ui.run('navigator.userAgent'), /Electron\/44\.7\.0(?:[^\d]|$)/,
    '实际安装的 v2.0.5 运行库必须是 Electron 44.7.0')
  assert.equal((await ui.run('window.api.getLauncherSettings()')).updateChannel, 'stable',
    '新安装必须从正式通道开始')
  // The old client schedules its first automatic check after four seconds.
  // Wait for that stable result before switching, otherwise its in-flight
  // response could overwrite the Beta offer.
  await until(async () => {
    const cache = JSON.parse(await readFile(join(data, 'update-check.json'), 'utf8').catch(() => '{}'))
    return cache.channels?.stable?.auto > 0 ? cache : null
  }, '正式通道启动检查完成', 45_000)
  const stableStatus = await ui.run('window.api.appUpdateCheck()')
  assert.equal(stableStatus.error, undefined, '正式通道检查不应失败：' + stableStatus.error)
  assert.equal(stableStatus.current, stable.manifest.version)
  assert.equal(stableStatus.hasUpdate, false, '正式通道不得提供 Beta 或更新')
  assert.equal(stableStatus.info, null)
  const stableCache = JSON.parse(await readFile(join(data, 'update-check.json'), 'utf8'))
  assert.equal(stableCache.forVersion, stable.manifest.version)
  assert(!JSON.stringify(stableCache).includes('-beta.'), '正式通道缓存不得包含 Beta')
  console.log('Stable channel starts without a Beta offer')

  const betaSettings = await ui.run('window.api.setLauncherBehavior({ updateChannel: "beta" })')
  assert.equal(betaSettings.updateChannel, 'beta', '旧版公开设置入口必须能切换到测试通道')
  assert.equal(JSON.parse(await readFile(join(data, 'config.json'), 'utf8')).launcher.updateChannel, 'beta')
  const betaStatus = await ui.run('window.api.appUpdateCheck()')
  assert.equal(betaStatus.error, undefined, 'Beta 检查不应失败：' + betaStatus.error)
  assert.equal(betaStatus.current, stable.manifest.version)
  assert.equal(betaStatus.hasUpdate, true, '测试通道应提供公开 Beta')
  assert.ok(betaStatus.info, '测试通道应返回公开 Beta 信息')
  assert.equal(betaStatus.info.version, liveBeta.manifest.version, '必须提供目标 Beta 版本')
  assert.equal(betaStatus.info.critical, false, '公开 Beta 不得是重要更新')
  assert.equal(betaStatus.info.electronVersion, '44.7.0', '旧客户端应看到 44.7.0 清单')
  assert.equal(betaStatus.info.payloadSize, liveBeta.manifest.payloadSize)
  assert.equal(betaStatus.info.payloadSha256, liveBeta.manifest.payloadSha256)
  assert.equal(betaStatus.info.installSize, liveBeta.manifest.appSize)
  assert.equal(betaStatus.info.installerName, liveBeta.manifest.installerName)
  assert.equal(betaStatus.info.installerSize, liveBeta.manifest.installerSize)
  assert.equal(betaStatus.info.installerSha256, liveBeta.manifest.installerSha256)
  assert.ok(betaStatus.info.payloadUrls.includes('https://github.com/KevinYuHere/KevinLauncher/releases/download/v' +
    liveBeta.manifest.version + '/' + payloadAssetName(liveBeta.manifest.version)))
  console.log('Beta channel offers ' + liveBeta.manifest.version + ' via a ' +
    betaStatus.info.payloadSize + '-byte application ZIP')

  const entryPath = join(target, windowsLayout.entry)
  const dedicatedRuntimePath = join(target, windowsLayout.runtime)
  // v2.0.5 predates the native shell and ships only KevinLauncher.exe, which
  // is itself the Electron runtime. Later shells add a dedicated runtime exe.
  const dedicatedRuntimeEntry = await lstat(dedicatedRuntimePath).catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  const dedicatedRuntime = dedicatedRuntimeEntry?.isFile() === true
  const runtimeAbsent = dedicatedRuntimeEntry === null
  const runtimePath = dedicatedRuntime ? dedicatedRuntimePath : entryPath
  const entryBefore = await identifyFile(entryPath)
  const runtimeBefore = dedicatedRuntime ? await identifyFile(runtimePath) : entryBefore
  const snapshot = {}
  for (const file of ['config.json', 'playtime.json']) snapshot[file] = await identifyFile(join(data, file))
  const logFile = join(data, 'launcher.log')
  const logBeforeLength = (await readFile(logFile, 'utf8').catch(() => '')).length

  await ui.command('Runtime.addBinding', { name: 'kevinLiveUpdateState' })
  await ui.run(`(() => {
    if (!window.api.onAppUpdateState) throw new Error('旧版缺少更新状态事件')
    window.api.onAppUpdateState(state => window.kevinLiveUpdateState(JSON.stringify(state)))
    return true
  })()`)
  await ui.run('void window.api.appUpdateStart()')
  const relaunched = await relaunchLiveInstalled(ui, target)
  assert.equal(await relaunched.ui.run('window.api.appVersion()'), liveBeta.manifest.version,
    '更新后必须运行目标 Beta')
  assert.match(await relaunched.ui.run('navigator.userAgent'), /Electron\/44\.7\.0(?:[^\d]|$)/,
    '轻量更新必须继续使用旧 Electron 44.7.0')
  await until(async () => (await relaunched.ui.run('document.querySelector("#root")?.childElementCount ?? 0')) > 0,
    '更新后的真实界面完成渲染', 30_000)
  const uiState = await relaunched.ui.run(`({
    title: document.title,
    children: document.querySelector('#root')?.childElementCount ?? 0,
    text: (document.body?.innerText ?? '').trim().slice(0, 200)
  })`)
  assert.equal(uiState.title, 'KevinLauncher')
  assert.ok(uiState.children > 0 && uiState.text.length > 0, '更新后的真实界面应有内容')
  assert.equal((await readFile(join(target, 'resources', 'app-version.txt'), 'utf8')).trim(),
    liveBeta.manifest.version, '资源版本指针必须指向目标 Beta')
  assert.equal(JSON.parse(await readFile(join(target, 'resources', 'app-' + liveBeta.manifest.version,
    'package.json'), 'utf8')).version, liveBeta.manifest.version)
  await compareLivePayload(target)

  assert.equal((await relaunched.ui.run('window.api.getLauncherSettings()')).updateChannel, 'beta',
    '更新后应保留测试通道选择')
  const apps = await relaunched.ui.run('window.api.listApps()')
  assert.ok(apps.some(app => app.id === fixture.id && app.name === fixture.name), '更新后应保留应用数据')
  assert.equal((await relaunched.ui.run('window.api.playTimeTotals()'))[fixture.id], 60,
    '更新后应保留使用时长')
  await checkProfile(data, fixture, history)
  const configAfter = JSON.parse(await readFile(join(data, 'config.json'), 'utf8'))
  assert(configAfter.apps.some(app => app.id === fixture.id && app.name === fixture.name))
  assert.equal(configAfter.launcher.updateChannel, 'beta')
  assert.deepEqual(JSON.parse(await readFile(join(data, 'playtime.json'), 'utf8')), history)
  const backupConfig = JSON.parse(await readFile(join(data, 'update-backup', 'config.json'), 'utf8'))
  assert(backupConfig.apps.some(app => app.id === fixture.id && app.name === fixture.name))
  assert.equal(backupConfig.launcher.updateChannel, 'beta')
  assert.deepEqual(JSON.parse(await readFile(join(data, 'update-backup', 'playtime.json'), 'utf8')), history)
  for (const file of Object.keys(snapshot)) {
    assert.deepEqual(await identifyFile(join(data, 'update-backup', file)), snapshot[file],
      '更新快照必须保留更新前的 ' + file)
  }
  console.log('Verified update backup snapshot and preserved profile')

  const appendedLog = (await readFile(logFile, 'utf8')).slice(logBeforeLength)
  const versionPattern = liveBeta.manifest.version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  assert.match(appendedLog, new RegExp('appUpdate: starting ' + versionPattern + ' \\(app payload,'),
    '旧版日志必须记录应用包更新')
  assert.match(appendedLog, new RegExp('appUpdate: version pointer -> ' + versionPattern),
    '旧版日志必须记录实际版本指针切换')
  assert.ok(!appendedLog.includes('appUpdate: opening '), '旧版不得打开安装程序')
  assert.match(appendedLog, new RegExp('backup: "update ' + versionPattern + '" ->'), '更新前应创建数据快照')
  const states = ui.events.filter(event => event.name === 'kevinLiveUpdateState').map(event => event.value)
  const transferStates = states.filter(state => state && state.total > 0)
  assert(transferStates.some(state => state.total === liveBeta.manifest.payloadSize && state.message.includes('更新')),
    '旧版更新进度应显示应用 ZIP 大小')
  assert(!transferStates.some(state => state.total === liveBeta.manifest.installerSize ||
    state.message.includes('安装程序')), '旧版更新不得请求安装程序')
  assert(states.some(state => state.phase === 'installing' || state.phase === 'done'),
    '旧版应进入应用包安装阶段')
  assert.deepEqual(await identifyFile(entryPath), entryBefore, '轻量更新后公开入口 exe 必须保持不变')
  if (dedicatedRuntime) {
    assert.deepEqual(await identifyFile(runtimePath), runtimeBefore, '轻量更新后 Electron 运行库必须保持不变')
  } else if (runtimeAbsent) {
    await assert.rejects(access(dedicatedRuntimePath), { code: 'ENOENT' },
      '初始没有独立运行库时，轻量更新不得新增 ' + windowsLayout.runtime)
  }
  console.log('Confirmed the old public updater requested the application ZIP and left ' +
    (dedicatedRuntime ? 'entry/runtime binaries' : 'the single entry binary (no separate runtime)') + ' unchanged')
  await relaunched.ui.close()

  return {
    mode: 'live-beta-channel',
    source: {
      version: stable.manifest.version,
      electron: stable.manifest.electron,
      installerName: stable.manifest.installerName,
      installerSize: previousHash.size,
      installerSha256: previousHash.sha256
    },
    stable: {
      version: stable.manifest.version,
      electron: stable.manifest.electron,
      installerName: stable.manifest.installerName,
      installerSize: previousHash.size,
      installerSha256: previousHash.sha256
    },
    beta: {
      version: liveBeta.manifest.version,
      electron: liveBeta.manifest.electron,
      manifestSha256: liveBeta.manifestSha256,
      payloadName: liveBeta.payloadAsset,
      payloadSize: liveBeta.payloadSize,
      payloadSha256: liveBeta.payloadSha256,
      installerName: liveBeta.installerAsset,
      installerSize: liveBeta.manifest.installerSize,
      installerSha256: liveBeta.manifest.installerSha256,
      critical: liveBeta.manifest.critical,
      prerelease: liveBeta.release.prerelease
    },
    stableChannelInitially: 'stable',
    betaNotOfferedBeforeSwitch: true,
    betaOfferExact: true,
    betaOfferNoncritical: true,
    publicManifestMatched: true,
    publicPayloadDownloaded: true,
    appPayloadRequested: true,
    installerNotRequested: true,
    relaunch: { method: relaunched.method, mainPid: relaunched.mainPid, mainImage: relaunched.mainImage },
    versionPointer: liveBeta.manifest.version,
    restartedVersion: liveBeta.manifest.version,
    runtimeElectron: '44.7.0',
    rendererRendered: true,
    runtimeLayout: dedicatedRuntime ? 'dedicated-runtime' : 'entry-only',
    entryBinaryUnchanged: true,
    runtimeBinaryUnchanged: true,
    dataPreserved: true,
    backupVerified: true,
    profile: { app: fixture.name, appId: fixture.id, updateChannel: 'beta' },
    transferTotals: [...new Set(transferStates.map(state => state.total))],
    uiStates: states.length
  }
}

try {
  if (live) {
    const proof = await verifyLiveBetaChannel()
    const verification = {
      runId: process.env.GITHUB_RUN_ID,
      verifierSha: source.sha,
      ...proof,
      assets
    }
    await writeFile(join(dir, 'windows-verification.json'), JSON.stringify(verification, null, 2) + '\n')
    console.log('Live Windows Beta channel verification: ' + JSON.stringify(verification))
    if (process.env.GITHUB_STEP_SUMMARY) {
      const deltaRun = proof.mode === 'live-beta-delta'
      const summary = [
        '### Published Beta channel verification',
        '',
        'Source: v' + proof.source.version + ' (Electron ' + proof.source.electron + ')',
        'Source installer SHA-256: ' + proof.source.installerSha256,
        'Published Beta: ' + proof.beta.version + ' (manifest Electron ' + proof.beta.electron + ')',
        'Beta manifest SHA-256: ' + proof.beta.manifestSha256,
        'Beta application ZIP SHA-256: ' + proof.beta.payloadSha256,
        ...(deltaRun
          ? ['The published Beta client downloaded exactly the ' + proof.delta.size + '-byte delta and applied it.',
            'Delta SHA-256: ' + proof.delta.sha256,
            'The app updater log recorded the actual Beta check, update backup and applied introduction.']
          : ['Stable channel started without a Beta offer; the old public Beta switch offered exactly the target version.',
            'The old client downloaded and applied the application ZIP; ' +
              (proof.runtimeLayout === 'dedicated-runtime'
                ? 'entry and runtime binaries stayed unchanged.'
                : 'the single entry binary stayed unchanged and no separate runtime was added.'),
            'Temporary verifier-only Chromium switches for the published v2.0.5 installer and launcher: ' +
              LIVE_LEGACY_CHROMIUM_FLAGS.join(' ') + ' (production and release launches are unchanged).']),
        ...(proof.featureIntroOnce
          ? ['The one-time .13 feature introduction was visible once, recorded, and absent after restart.']
          : []),
        'Restarted on Electron ' + proof.runtimeElectron +
          ' with the new version pointer, real renderer, profile and update backup intact.',
        '',
        ...Object.entries(assets).map(([file, asset]) => '- ' + file + ': ' + asset.sha256)
      ].join('\n') + '\n'
      const { appendFile } = await import('node:fs/promises')
      await appendFile(process.env.GITHUB_STEP_SUMMARY, summary)
    }
  } else {
    const betaIntegration = scenario === 'fresh' ? await verifyFreshBeta() : null
    if (!beta) {
      // The installer seeds a newly selected data directory from the currently
      // registered one. Run the genuine fresh acceptance before the published
      // overlay registers its legacy v2.0.5 data directory, otherwise that
      // fixture is seeded into the fresh sandbox and masks the fresh profile.
      const { target: fresh } = await install(installer, 'fresh', source.version)
      const freshData = sandboxData('fresh')
      const freshIntro = await installedFeatureIntro(fresh, source.version)
      const { fixture: freshFixture, history: freshHistory } =
        await seedProfile(fresh, freshData, source.version, { freshIntro })
      await startInstalled(fresh, source.version, freshFixture, { data: freshData, freshIntro })
      await comparePayload(fresh)
      console.log('Verified fresh install, startup and byte-for-byte app payload')
      await uninstallFresh(fresh, freshData, freshFixture, freshHistory)
    }
    // The old public v2.0.5 installer below receives
    // KEVIN_LAUNCHER_DATA_DIR=upgradeData only for its exact hash-verified bytes,
    // so seedDataDir compares equal source and target and never reads the
    // preserved fresh data directory left by the uninstall above.
    const overlay = scenario === 'fresh' ? null : await verifyPublishedOverlay()
    assert.deepEqual(beta ? await verifyBetaInstaller() : await verifyLocalAssets(dir, source.version, source.electron), assets)
    const verification = {
      sha: source.sha,
      tree: source.tree,
      runId: process.env.GITHUB_RUN_ID,
      version: source.version,
      electron: source.electron,
      launched: true,
      ...(overlay ? { previous: overlay.previousVersion, previousInstallerSha256: overlay.previousInstallerSha256,
        overwriteUpgrade: true, historyPreserved: true, backupVerified: true,
        ...(overlay.featureIntroOnce ? { featureIntroOnce: true } : {}) } : {}),
      ...(overlay?.lightUpdate ? { lightUpdate: overlay.lightUpdate } : {}),
      ...(overlay?.migration ? { migration: overlay.migration } : {}),
      ...(!beta || betaIntegration ? { freshInstall: true, payloadMatchesInstalled: true, uninstalled: true } : {}),
      entryMode: 'requireAdministrator',
      runtimeMode: 'asInvoker',
      ...(beta ? { scenario } : {}),
      ...(betaIntegration ? { betaIntegration } : {}),
      ...(scenario === 'legacy-tray' ? { legacyTrayOverlay: {
        previousInstallerVersion: overlay.previousInstallerVersion, previousPayloadSha256: overlay.previousPayloadSha256,
        hiddenBeforeUpgrade: true, foregroundInstaller: true, exitedNormally: true,
        simultaneousActivityFlushed: true, activeApplicationContinued: true, unrelatedSameNamedProcessPreserved: true
      } } : {}),
      assets
    }
    await writeFile(join(dir, 'windows-verification.json'), JSON.stringify(verification, null, 2) + '\n')
    if (beta) console.log('Windows Beta verification: ' + JSON.stringify(verification))
    if (process.env.GITHUB_STEP_SUMMARY) {
      const summary = [
        '### Windows installer verification',
        '',
        'Source: ' + source.sha + ' (tree ' + source.tree + ')',
        'Version: ' + source.version + ' / Electron ' + source.electron,
        ...(overlay ? ['Previous verified release: ' + overlay.previousVersion, 'Previous installer SHA-256: ' + overlay.previousInstallerSha256,
          'Verified overwrite upgrade, startup, backup and application history.'] : []),
        ...(overlay?.lightUpdate ? ['Verified ' + source.version + ' lightweight update from v' +
          overlay.lightUpdate.fromVersion + ': Electron ' + overlay.lightUpdate.electron +
          ', app-only ZIP ' + overlay.lightUpdate.payloadSize + ' bytes (' +
          overlay.lightUpdate.appFiles + ' files), no shared host/runtime/model files; ' +
          overlay.lightUpdate.modelsFiles + ' locked wallpaper model files match.'] : []),
        ...(overlay?.migration ? ['Verified the stable one-time discovery review (resumed after restart), migrated appearance, video wallpaper depth and completed ledger.'] : []),
        ...(overlay?.previousPayloadSha256 ? ['Legacy runtime installer version: ' + overlay.previousInstallerVersion,
          'Historical application payload SHA-256: ' + overlay.previousPayloadSha256] : []),
        ...(!beta || betaIntegration ? ['Verified fresh install, launch and managed uninstall.'] : []),
        ...(betaIntegration ? ['Beta production integration: ' + JSON.stringify(betaIntegration)] : []),
        '',
        ...Object.entries(assets).map(([file, asset]) => '- ' + file + ': ' + asset.sha256)
      ].join('\n') + '\n'
      const { appendFile } = await import('node:fs/promises')
      await appendFile(process.env.GITHUB_STEP_SUMMARY, summary)
    }
  }
} finally {
  if (activity) await activityProcess('stop-activity-process').catch(error => console.error(error.message))
  if (liveInstalled) {
    await stopExactTargetProcesses(liveInstalled).catch(error =>
      console.error('清理隔离的实时 Beta 测试进程失败：' + error.message))
  }
  for (const child of children) {
    if (child.exitCode === null) {
      try {
        execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
      } catch {
        child.kill()
      }
    }
  }
  await rm(root, { recursive: true, force: true, maxRetries: 3 }).catch(error => {
    console.error('清理临时验证目录失败：' + error.message)
    process.exitCode = 1
  })
}
