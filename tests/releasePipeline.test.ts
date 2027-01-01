import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { assertCiRun, assertLocalReleaseBlockers, isMainRecoveryEvent, isReleaseSourceEvent } from '../scripts/release-source.mjs'
import { betaPackageMetadata, copyBetaBuildInputs, moveArtifact } from '../scripts/package-test.mjs'
import { shippedThemePacks } from '../scripts/shipped-theme-packs.mjs'
import { assertNoWallpaperHostInPayload, copyWallpaperHost } from '../scripts/verify-wallpaper-host.mjs'
import { ensureWallpaperModelAssets } from '../scripts/prepare-wallpaper-models.mjs'
import wallpaperAssets from '../src/shared/wallpaperModelAssets.json'
import { seedTrial } from '../scripts/seed-trial.mjs'
import { downloadPayload, verifyRemotePayload } from '../scripts/verify-release.mjs'
import { assetNames, mayBuildBatch, missingDraftAssets, verifyLocalAssets } from '../scripts/release-assets.mjs'

const temps: string[] = []
async function temp(): Promise<string> {
  const path = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'kl-release-tests-')))
  temps.push(path)
  return path
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map(path => fs.rm(path, { recursive: true, force: true })))
})

test('checks the official artwork carried by each immutable build', () => {
  const earlier = ['official.classics', 'official.kevinhud', 'creators.signal-deck']
  for (const version of ['3.1.6','3.1.7-beta.5','3.1.7-beta.10']) expect(shippedThemePacks(version)).toEqual(earlier)
  for (const version of ['3.1.7-beta.11','3.1.7','3.2.0-beta.1'])
    expect(shippedThemePacks(version)).toEqual([...earlier, 'official.qinglan'])
})

test('Beta changes only the version in separate package and lock manifests', () => {
  const version = '3.0.0'
  const manifest = { name: 'kevin-launcher', version, dependencies: { electron: '44.11.6' } }
  const lock = {
    version,
    packages: {
      '': { name: manifest.name, version, dependencies: manifest.dependencies },
      'node_modules/electron': { version: '44.11.6' }
    }
  }
  const [beta, betaLock] = betaPackageMetadata(manifest, lock, undefined)
  expect(beta).toEqual({ ...manifest, version: '3.0.1-beta.1' })
  expect(betaLock).toEqual({
    ...lock,
    version: beta.version,
    packages: { ...lock.packages, '': { ...lock.packages[''], version: beta.version } }
  })
  expect(manifest.version).toBe(version)
  expect(lock.packages[''].version).toBe(version)
  expect(betaPackageMetadata(manifest, lock, '3.0.0-beta.1')[0].version).toBe('3.0.0-beta.1')
  expect(betaPackageMetadata(manifest, lock, '3.0.1-beta.12')[0].version).toBe('3.0.1-beta.12')
  expect(betaPackageMetadata(manifest, lock, '3.1.0-beta.1')[0].version).toBe('3.1.0-beta.1')
  expect(betaPackageMetadata(manifest, lock, '4.0.0-beta.1')[0].version).toBe('4.0.0-beta.1')
  for (const older of ['2.9.9-beta.1', '2.0.5-beta.1']) {
    expect(() => betaPackageMetadata(manifest, lock, older)).toThrow('主版本不能低于 3.0.0')
  }
  for (const malformed of ['3.0.0', '3.0.1', '3.0.0-beta.01', '3.0.0-rc.1']) {
    expect(() => betaPackageMetadata(manifest, lock, malformed)).toThrow('x.y.z-beta.n')
  }
  expect(() => betaPackageMetadata(manifest, { ...lock, version: '2.9.9' }, undefined)).toThrow('同一正式版本号')
})

// These staging tests recursively copy real fixture trees. A hosted Windows
// runner can legitimately exceed the 5 s default while the full suite is
// competing for I/O, so give only these two tests a bounded allowance.
test('Beta stages a source archive without Git and leaves out local-only configuration', async () => {
  const root = await temp()
  const source = join(root, 'staged')
  const models = 'resources/wallpaper-models/'
  const inputs = ['.github/workflows', 'scripts', 'src', models + 'licenses', models + 'stale', 'shell/out', 'tests', 'theme-sdk']
  for (const input of inputs) await fs.mkdir(join(root, input), { recursive: true })
  const files = [
    '.github/workflows/release.yml',
    '.github/workflows/publish-beta.yml',
    'electron-builder.yml', 'electron.vite.config.ts', 'vitest.config.ts',
    'theme-policy.json', 'tsconfig.test.json', 'shell/out/main.js', 'theme-sdk/official.classics.kltheme',
    ...Object.keys(wallpaperAssets).map(name => models + name),
    ...['Apache-2.0.txt', 'NOTICE.md', 'ONNX-Runtime-MIT.txt', 'ONNX-Runtime-ThirdPartyNotices.txt'].map(name => models + 'licenses/' + name)
  ]
  const oldResources = ['subject.onnx', 'fill-gpu.onnx', 'fill-cpu.onnx.old.part', 'ort.old.mjs', 'stale/fill-gpu.onnx', 'licenses/stale.txt']
  const omitted = ['.github/workflows/ci.yml', 'src/.env.local', 'scripts/verify.ps1', 'tests/integration.log', 'notes.md', ...oldResources.map(name => models + name)]
  for (const file of [...files, ...omitted]) await fs.writeFile(join(root, file), file)
  await copyBetaBuildInputs(root, source)
  for (const file of files) expect(await fs.readFile(join(source, file), 'utf8')).toBe(file)
  for (const file of omitted) await expect(fs.access(join(source, file))).rejects.toMatchObject({ code: 'ENOENT' })
  const host = join(root, 'packaged', 'resources')
  await copyWallpaperHost(root, host)
  for (const file of files.filter(file => file.startsWith(models))) {
    expect(await fs.readFile(join(host, 'wallpaper-models', file.slice(models.length)), 'utf8')).toBe(file)
  }
  for (const file of oldResources) {
    await expect(fs.access(join(host, 'wallpaper-models', file))).rejects.toMatchObject({ code: 'ENOENT' })
  }
}, 30_000)

test('Beta staging includes only the shipped packs and no retired Frostcrown archive', async () => {
  const root = await temp()
  for (const dir of ['.github/workflows', 'scripts', 'src', 'resources', 'shell', 'tests'])
    await fs.mkdir(join(root, dir), { recursive: true })
  for (const file of ['electron-builder.yml', 'electron.vite.config.ts', 'vitest.config.ts',
    '.github/workflows/release.yml', '.github/workflows/publish-beta.yml'])
    await fs.writeFile(join(root, file), file)
  await fs.cp(join(process.cwd(), 'theme-sdk'), join(root, 'theme-sdk'), { recursive: true })
  const source = join(root, 'staged')
  await copyBetaBuildInputs(root, source)
  const names = await fs.readdir(join(source, 'theme-sdk'))
  for (const id of ['official.classics', 'official.kevinhud', 'creators.signal-deck', 'official.qinglan'])
    expect(names).toContain(id + '.kltheme')
  expect(names).not.toContain('official.frostcrown.kltheme')
  expect(names).not.toContain('official.frostcrown')
}, 30_000)

test('Beta artifacts fall back to copying when the source staging directory is on another volume', async () => {
  const base = await temp()
  const source = join(base, 'source')
  await fs.mkdir(join(source, 'win-unpacked'), { recursive: true })
  await fs.writeFile(join(source, 'installer.exe'), 'installer')
  await fs.writeFile(join(source, 'win-unpacked', 'app.exe'), 'app')
  const crossVolume = async (): Promise<void> => {
    const error = new Error('cross-device link') as NodeJS.ErrnoException
    error.code = 'EXDEV'
    throw error
  }
  await moveArtifact(join(source, 'installer.exe'), join(base, 'installer.exe'), crossVolume)
  await moveArtifact(join(source, 'win-unpacked'), join(base, 'win-unpacked'), crossVolume)
  expect(await fs.readFile(join(base, 'installer.exe'), 'utf8')).toBe('installer')
  expect(await fs.readFile(join(base, 'win-unpacked', 'app.exe'), 'utf8')).toBe('app')
  await expect(fs.access(join(source, 'installer.exe'))).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(fs.access(join(source, 'win-unpacked'))).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(moveArtifact(join(base, 'installer.exe'), join(base, 'blocked.exe'), async () => {
    const error = new Error('denied') as NodeJS.ErrnoException
    error.code = 'EACCES'
    throw error
  })).rejects.toMatchObject({ code: 'EACCES' })
  expect(await fs.readFile(join(base, 'installer.exe'), 'utf8')).toBe('installer')
})

test('a cold build uses the frozen repository subject model and catches damaged or missing source', async () => {
  const root = await temp()
  const models = join(root, 'resources', 'wallpaper-models')
  const shared = join(root, 'src', 'shared')
  const name = 'subject-int8.onnx'
  const subject = join(models, name)
  const spec = wallpaperAssets[name]
  expect(spec.source).toBe('repository')
  await fs.mkdir(models, { recursive: true })
  await fs.mkdir(shared, { recursive: true })
  await fs.writeFile(join(shared, 'wallpaperModelAssets.json'), JSON.stringify({ [name]: spec }))
  const prepare = () => ensureWallpaperModelAssets(root, { download: true })
  await expect(prepare()).rejects.toThrow('仓库内置模型')
  await fs.copyFile(new URL('../resources/wallpaper-models/' + name, import.meta.url), subject)
  await prepare()
  const handle = await fs.open(subject, 'r+')
  try {
    const first = Buffer.alloc(1)
    await handle.read(first, 0, 1, 0)
    first[0] ^= 0xff
    await handle.write(first, 0, 1, 0)
  } finally { await handle.close() }
  await expect(prepare()).rejects.toThrow('仓库内置模型')
})

test('rejects retired, cached and current host models anywhere in the versioned application', () => {
  for (const name of ['out/native/fill-gpu.onnx', 'Out/WALLPAPER-MODELS/cached.bin',
    'out/renderer/lama_512_fp16.onnx.old.part', 'out/ort.webgpu.min.mjs', 'out/renderer/assets/fill-cpu.onnx']) {
    expect(() => assertNoWallpaperHostInPayload([name])).toThrow('进入应用更新载荷')
  }
  expect(() => assertNoWallpaperHostInPayload(['out/main/index.js', 'out/renderer/cutoutWorker.js'])).not.toThrow()
})

test('historical Windows fixtures verify the published application payload before extraction', async () => {
  const dir = await temp()
  const content = 'published application archive fixture'
  const release = {
    payload: { url: 'https://example.test/asset' },
    manifest: { payloadSize: Buffer.byteLength(content), payloadSha256: createHash('sha256').update(content).digest('hex') }
  }
  const file = join(dir, 'legacy-app.zip')
  await downloadPayload(release, file, async () => new Response(content))
  expect(await fs.readFile(file, 'utf8')).toBe(content)
  for (const [index, invalid] of [content.slice(1), 'x' + content.slice(1)].entries()) {
    let requests = 0
    await expect(downloadPayload(release, join(dir, 'invalid-' + index), async () => {
      requests++
      return new Response(invalid)
    })).rejects.toThrow('历史正式应用载荷校验失败')
    expect(requests).toBe(1)
  }
})

test('historical Windows payloads retry temporary HTTP errors at most twice', async () => {
  const dir = await temp()
  const content = 'published archive'
  const release = {
    payload: { url: 'https://example.test/asset' },
    manifest: { payloadSize: Buffer.byteLength(content), payloadSha256: createHash('sha256').update(content).digest('hex') }
  }
  const file = join(dir, 'recovered.zip')
  let attempts = 0
  await downloadPayload(release, file, async () => {
    attempts++
    return attempts < 3 ? new Response('temporarily unavailable', { status: 503 }) : new Response(content)
  })
  expect(attempts).toBe(3)
  expect(await fs.readFile(file, 'utf8')).toBe(content)
  for (const [status, expected] of [[503, 3], [404, 1]]) {
    const missing = join(dir, 'missing-' + status + '.zip')
    attempts = 0
    await expect(downloadPayload(release, missing, async () => {
      attempts++
      return new Response('not available', { status })
    })).rejects.toThrow('HTTP ' + status)
    expect(attempts).toBe(expected)
    await expect(fs.access(missing)).rejects.toMatchObject({ code: 'ENOENT' })
  }
})

test('the official Windows build restores the locked Electron runtime before packaging', async () => {
  const script = await fs.readFile(new URL('../scripts/build-official-windows.ps1', import.meta.url), 'utf8')
  const install = script.indexOf('node node_modules/electron/install.js')
  const build = script.indexOf('node scripts/build-windows-installer.mjs')
  expect(install).toBeGreaterThan(-1)
  expect(build).toBeGreaterThan(install)
  expect(script).toContain("$env:RUNNER_ENVIRONMENT -ne 'github-hosted'")
})

test('official Windows acceptance canonicalizes TEMP/TMP and scopes the legacy data override', async () => {
  const workflow = await fs.readFile(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  const start = workflow.indexOf('Verify the exact installer and payload on isolated Windows')
  const end = workflow.indexOf('Freeze the verified official batch', start)
  expect(start).toBeGreaterThan(-1)
  expect(end).toBeGreaterThan(start)
  const verify = workflow.slice(start, end)
  expect(verify).toContain("require('node:fs').realpathSync.native(require('node:os').tmpdir())")
  expect(verify).toContain('$env:TEMP = $env:TMP = $canonicalTemp')
  expect(verify).toContain('node scripts/verify-windows-release.mjs release release-source.json')

  const verifier = await fs.readFile(new URL('../scripts/verify-windows-release.mjs', import.meta.url), 'utf8')
  const helper = verifier.slice(verifier.indexOf('function verifiedLegacyInstallerEnv'),
    verifier.indexOf('function launchLiveLegacyWithEnv'))
  expect(helper).toContain('verifiedLegacyInstaller && samePath(file, verifiedLegacyInstaller)')
  expect(helper).toContain('KEVIN_LAUNCHER_DATA_DIR: data')
  expect(verifier).toContain('launchVerifiedLegacy(verifiedLegacyInstallerEnv(file, data), file)')
})

test('official Windows acceptance runs the genuine fresh install before the published overlay', async () => {
  const verifier = await fs.readFile(new URL('../scripts/verify-windows-release.mjs', import.meta.url), 'utf8')
  const betaIntegration = verifier.indexOf("const betaIntegration = scenario === 'fresh' ? await verifyFreshBeta() : null")
  const fresh = verifier.indexOf('if (!beta) {', betaIntegration)
  const overlay = verifier.indexOf("const overlay = scenario === 'fresh' ? null : await verifyPublishedOverlay()", fresh)
  expect(betaIntegration).toBeGreaterThan(-1)
  expect(fresh).toBeGreaterThan(betaIntegration)
  expect(overlay).toBeGreaterThan(fresh)

  const freshBlock = verifier.slice(fresh, overlay)
  expect(freshBlock).toContain("await install(installer, 'fresh', source.version)")
  expect(freshBlock).toContain('await seedProfile(fresh, freshData, source.version')
  expect(freshBlock).toContain('await uninstallFresh(fresh, freshData, freshFixture, freshHistory)')
  expect(freshBlock).not.toContain('verifyPublishedOverlay')
})

// jq is preinstalled on the Ubuntu runner that publishes Beta releases.
test.skipIf(!(process.platform === 'linux' && process.env.GITHUB_ACTIONS) &&
  spawnSync('jq', ['--version'], { windowsHide: true }).status !== 0)(
  'Beta publishing compares primary and alternate host fingerprints on both sides', async () => {
    const workflow = await fs.readFile(new URL('../.github/workflows/publish-beta.yml', import.meta.url), 'utf8')
    const filter = workflow.match(/compatibility_filter='([^']+)'/)?.[1]
    if (!filter) throw new Error('Missing Beta compatibility filter')
    const canonical = (input: object, manifest = false) => {
      const result = spawnSync('jq', ['-ceS', (manifest ? '.compatibility | ' : '') + filter], {
        input: JSON.stringify(manifest ? { compatibility: input } : input), encoding: 'utf8', windowsHide: true
      })
      if (result.status !== 0) throw new Error(result.stderr)
      return result.stdout.trim()
    }
    const base = { shellProtocol: 2, installProtocol: 3, dataSchema: 1, hostSha256: 'a'.repeat(64) }
    const alternate = 'b'.repeat(64)
    const target = { ...base, hostSha256Alternates: [alternate] }
    const expected = canonical(target, true)
    expect(canonical(base)).toBe(canonical(base, true))
    expect(canonical({ ...base, hostSha256Alternates: [alternate.toUpperCase()] })).toBe(expected)
    expect(canonical(base)).not.toBe(expected)
    expect(canonical({ ...target, installProtocol: 4 })).not.toBe(expected)
    expect(canonical({ ...target, hostSha256Alternates: ['c'.repeat(64)] })).not.toBe(expected)
    expect(canonical({ ...target, hostSha256: alternate, hostSha256Alternates: [base.hostSha256] })).not.toBe(expected)
    expect(() => canonical({ ...target, hostSha256Alternates: [base.hostSha256] })).toThrow(/Duplicate/)
    expect(() => canonical({ ...target, hostSha256Alternates: ['bad'] })).toThrow(/Invalid/)
  }
)

test('official release uses only the exact successful main push CI', () => {
  const head = '1234567890abcdef1234567890abcdef12345678'
  const previous = 'abcdef1234567890abcdef1234567890abcdef12'
  const ci = {
    head_sha: head, head_branch: 'main', event: 'push', conclusion: 'success', path: '.github/workflows/ci.yml'
  }
  expect(assertCiRun(ci, head, 'main')).toBe(true)
  expect(assertCiRun(ci, previous, 'main')).toBe(false)
  expect(assertCiRun({ ...ci, event: 'pull_request' }, head, 'main')).toBe(false)
  expect(assertCiRun({ ...ci, conclusion: 'failure' }, head, 'main')).toBe(false)
})

test('official release accepts tag creation, forced correction, or existing tag updates only', () => {
  const ref = 'refs/tags/v3.0.0'
  const tag = 'v3.0.0'
  const push = (event: Record<string, unknown> = {}) => ({
    ref, before: '0'.repeat(40), created: false, forced: false, deleted: false, ...event
  })
  expect(isReleaseSourceEvent('push', ref, tag, push({ created: true }))).toBe(true)
  expect(isReleaseSourceEvent('push', ref, tag, push({ forced: true }))).toBe(true)
  expect(isReleaseSourceEvent('push', ref, tag, push({ before: 'a'.repeat(40) }))).toBe(true)
  expect(isReleaseSourceEvent('push', ref, tag, push())).toBe(false)
  expect(isReleaseSourceEvent('push', ref, tag, push({ before: '0'.repeat(40) }))).toBe(false)
  expect(isReleaseSourceEvent('push', ref, tag, push({ deleted: true, before: 'a'.repeat(40) }))).toBe(false)
  expect(isReleaseSourceEvent('push', 'refs/heads/main', tag, push({ created: true }))).toBe(false)
  expect(isReleaseSourceEvent('push', ref, tag, push({ ref: 'refs/heads/main', created: true }))).toBe(false)
  expect(isReleaseSourceEvent('push', ref, tag, push({ ref: 'refs/tags/v3.0.1', created: true }))).toBe(false)
  expect(isReleaseSourceEvent('workflow_dispatch', ref, tag, push())).toBe(true)
  expect(isReleaseSourceEvent('workflow_dispatch', 'refs/heads/main', tag, push())).toBe(false)
})

test('frozen tag recovery is only an explicit main dispatch with the packaged tag and original run', () => {
  const tag = 'v3.1.0'
  const main = 'refs/heads/main'
  const tagRef = 'refs/tags/' + tag
  const recovery = {
    ref: main,
    inputs: { 'source-run-id': '47565936970', 'release-tag': tag }
  }
  expect(isMainRecoveryEvent('workflow_dispatch', main, tag, recovery)).toBe(true)
  expect(isMainRecoveryEvent('push', main, tag, recovery)).toBe(false)
  expect(isMainRecoveryEvent('workflow_dispatch', main, tag, { ref: main })).toBe(false)
  expect(isMainRecoveryEvent('workflow_dispatch', main, tag, {
    ref: main, inputs: { 'source-run-id': '47565936970' }
  })).toBe(false)
  expect(isMainRecoveryEvent('workflow_dispatch', main, tag, {
    ref: main, inputs: { 'source-run-id': '47565936970', 'release-tag': 'v3.1.1' }
  })).toBe(false)
  expect(isMainRecoveryEvent('workflow_dispatch', main, tag, {
    ref: main, inputs: { 'source-run-id': '47565936970', 'release-tag': '' }
  })).toBe(false)
  expect(isMainRecoveryEvent('workflow_dispatch', tagRef, tag, {
    ref: tagRef, inputs: { 'source-run-id': '47565936970', 'release-tag': tag }
  })).toBe(false)
  expect(isMainRecoveryEvent('workflow_dispatch', main, tag, {
    ref: 'refs/heads/release', inputs: { 'source-run-id': '47565936970', 'release-tag': tag }
  })).toBe(false)
  for (const runId of ['0', '01', 'not-a-run', '']) {
    expect(isMainRecoveryEvent('workflow_dispatch', main, tag, {
      ref: main, inputs: { 'source-run-id': runId, 'release-tag': tag }
    })).toBe(false)
  }
  expect(isReleaseSourceEvent('workflow_dispatch', tagRef, tag, { ref: tagRef })).toBe(true)
  expect(isReleaseSourceEvent('workflow_dispatch', main, tag, recovery)).toBe(false)
})

test('frozen recovery uses the trusted main gate in a detached tag worktree', async () => {
  const workflow = await fs.readFile(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  expect(workflow).toContain("format('refs/tags/{0}', github.event.inputs['release-tag'])")
  expect(workflow).toContain('git worktree add --detach "$worktree" "$tag_ref"')
  expect(workflow).toContain('node "$GITHUB_WORKSPACE/scripts/release-source.mjs" gate "$GITHUB_WORKSPACE/release-source.json"')
  expect(workflow).toContain("if: github.event_name != 'workflow_dispatch' || github.event.inputs['release-tag'] == ''")
  expect(workflow).not.toMatch(/GITHUB_REF\s*[:=]/)
  expect(workflow).not.toMatch(/GITHUB_SHA\s*[:=]/)
})

test('publish downloads artifact IDs merged directly into the frozen release directory', async () => {
  const workflow = await fs.readFile(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  const start = workflow.indexOf('- uses: actions/download-artifact@v4')
  const end = workflow.indexOf('Publish verified bytes without replacing assets', start)
  expect(start).toBeGreaterThan(-1)
  expect(end).toBeGreaterThan(start)
  const download = workflow.slice(start, end)
  expect(download).toContain('artifact-ids: ${{ steps.batch.outputs.artifactId }}')
  expect(download).toContain('run-id: ${{ steps.batch.outputs.runId }}')
  expect(download).toContain('path: frozen-release')
  expect(download).toMatch(/^\s+merge-multiple: true$/m)
  expect(workflow).toContain('node scripts/release-batch.mjs publish release-source.json frozen-release')
})

test('release:prepare skips an absent local AGENTS.md but blocks on present checklist items', async () => {
  const root = await temp()
  const file = join(root, 'AGENTS.md')
  expect(assertLocalReleaseBlockers(file)).toBe(false)
  await fs.writeFile(file, '# Project rules\n\n## 13. 发版阻断项\n\n### 待修复\n\n- [ ] 未完成\n')
  expect(() => assertLocalReleaseBlockers(file)).toThrow('发版阻断项')
  await fs.writeFile(file, '# Project rules\n\n## 13. 发版阻断项\n\n### 待修复\n\n暂无。\n\n### 已修复\n\n- [x] 已完成\n')
  expect(assertLocalReleaseBlockers(file)).toBe(true)
  await fs.writeFile(file, '# Project rules\n')
  expect(() => assertLocalReleaseBlockers(file)).toThrow('发版阻断项')
})

test('only an unbuilt push can build and retries never replace conflicting or published assets', () => {
  expect(mayBuildBatch(null, false)).toBe(true)
  expect(mayBuildBatch({ expired: false }, false)).toBe(false)
  expect(() => mayBuildBatch(null, true)).toThrow('不能重新构建')
  expect(() => mayBuildBatch({ expired: true }, true)).toThrow('不能重新构建')
  const marker = '<!-- source=sha run=42 -->'
  const files = { 'installer.exe': { sha256: 'a'.repeat(64), size: 100 },
    'manifest.json': { sha256: 'b'.repeat(64), size: 50 } }
  const asset = { name: 'installer.exe', digest: 'sha256:' + 'a'.repeat(64), size: 100, state: 'uploaded' }
  const draft = { draft: true, prerelease: false, body: marker, assets: [asset] }
  expect(missingDraftAssets(draft, files, marker)).toEqual(['manifest.json'])
  expect(() => missingDraftAssets({ ...draft, draft: false }, files, marker)).toThrow('拒绝修改')
  expect(() => missingDraftAssets({ ...draft, body: 'different run' }, files, marker)).toThrow('批次不符')
  expect(() => missingDraftAssets({
    ...draft, assets: [{ ...asset, digest: 'sha256:' + 'd'.repeat(64) }]
  }, files, marker)).toThrow('远端资产冲突')
})

test('an incomplete trial data copy leaves the existing trial and source intact', async () => {
  const base = await temp()
  const source = join(base, 'source')
  const trial = join(base, 'trial')
  await fs.mkdir(join(source, 'icons'), { recursive: true })
  const sourceConfig = '{"apps":[{"id":"new"}]}'
  const previous = '{"apps":[{"id":"previous"}]}'
  await fs.writeFile(join(source, 'config.json'), sourceConfig)
  await fs.writeFile(join(source, 'icons', 'icon.png'), 'file')
  await fs.writeFile(join(source, 'auth.json'), 'not copied')
  await fs.mkdir(join(trial, 'data'), { recursive: true })
  await fs.writeFile(join(trial, 'data', 'config.json'), previous)
  await expect(seedTrial(source, trial, {
    replace: true,
    beforeFile: async file => { if (file?.endsWith('icon.png')) throw new Error('read failed') }
  })).rejects.toThrow('read failed')
  expect(await fs.readFile(join(trial, 'data', 'config.json'), 'utf8')).toBe(previous)
  expect(await fs.readFile(join(source, 'config.json'), 'utf8')).toBe(sourceConfig)
  expect(await fs.readdir(trial)).toEqual(['data'])
  await seedTrial(source, trial, { replace: true })
  expect(await fs.readFile(join(trial, 'data', 'config.json'), 'utf8')).toBe(sourceConfig)
  expect(await fs.stat(join(trial, 'data', 'auth.json')).catch(() => null)).toBeNull()
})

test.each([
  [{ iconFile: 'missing.png' }, 'icons/missing.png'],
  [{ wallpapers: [{ file: 'missing.png' }] }, 'bg/missing.png'],
  [{ backgroundFile: 'legacy.png' }, 'bg/legacy.png']
])('a missing trial media reference preserves the existing seeded profile', async (app, file) => {
  const base = await temp()
  const source = join(base, 'source')
  const trial = join(base, 'trial')
  await fs.mkdir(source)
  await fs.mkdir(join(trial, 'data'), { recursive: true })
  const prior = '{"apps":[]}'
  await fs.writeFile(join(trial, 'data', 'config.json'), prior)
  await fs.writeFile(join(source, 'config.json'), JSON.stringify({ apps: [app] }))

  await expect(seedTrial(source, trial, { replace: true })).rejects.toThrow('缺少引用的媒体：' + file)
  expect(await fs.readFile(join(trial, 'data', 'config.json'), 'utf8')).toBe(prior)
  expect(await fs.readdir(trial)).toEqual(['data'])
})

test('release validation checks both required hashes and cleans up failed range downloads', async () => {
  const dir = await temp()
  const bytes = Buffer.from('0'.repeat(1024 * 1024) + 'abcdefgh')
  const digest = (file: Uint8Array): string => createHash('sha256').update(file).digest('hex')
  const version = '2.0.6'
  const electron = '44.11.6'
  const [installer, payload, manifestFile] = assetNames(version)
  const installerFile = Buffer.from('installer bytes')
  const manifest = {
    version, electron, appSize: bytes.length + 100,
    payloadSize: bytes.length, payloadSha256: digest(bytes), installerName: installer,
    installerSize: installerFile.length, installerUnpackedSize: 4096,
    installerSha256: digest(installerFile), critical: false,
    compatibility: { shellProtocol: 2, installProtocol: 1, dataSchema: 1, hostSha256: 'a'.repeat(64) }
  }
  await fs.writeFile(join(dir, installer), installerFile)
  await fs.writeFile(join(dir, payload), bytes)
  await fs.writeFile(join(dir, manifestFile), JSON.stringify(manifest))
  await expect(verifyLocalAssets(dir, version, electron)).resolves.toMatchObject({
    [payload]: { size: bytes.length, sha256: manifest.payloadSha256 }
  })
  await fs.writeFile(join(dir, installer), 'unexpected')
  await expect(verifyLocalAssets(dir, version, electron)).rejects.toThrow('SHA-256')
  const workspace = await temp()
  const asset = { url: 'http://localhost/test.zip', size: bytes.length }
  const fetchRange = async (_url: string, { range }: Record<string, string> = {}) => {
    const [start, end] = range.slice('bytes='.length).split('-').map(Number)
    return new Response(new Uint8Array(bytes.subarray(start, end + 1)), {
      status: 206, headers: { 'content-range': 'bytes ' + start + '-' + end + '/' + bytes.length }
    })
  }
  await expect(verifyRemotePayload(asset, manifest, workspace, fetchRange)).resolves.toMatchObject({
    size: bytes.length, sha256: manifest.payloadSha256
  })
  await expect(verifyRemotePayload(asset, manifest, workspace, async () => new Response('bad')))
    .rejects.toThrow('Content-Range')
  expect(await fs.readdir(workspace)).toEqual([])
})
