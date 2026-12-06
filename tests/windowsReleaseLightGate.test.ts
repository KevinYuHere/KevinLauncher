import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { expect, test } from 'vitest'

const verifierUrl = new URL('../scripts/verify-windows-release.mjs', import.meta.url)
const readVerifier = async () =>
  (await readFile(verifierUrl, 'utf8')).replace(/\r\n/g, '\n')

/**
 * The verifier only runs on a hosted Windows runner, so its pure gates are
 * loaded from the real source instead of importing the module. This keeps the
 * tests on the exact production code without introducing a test-only entry
 * point or environment switch into the verifier. Windows checkouts may
 * materialize the verifier with CRLF, so normalize once per load before the
 * exact LF assertions and function extraction below inspect it.
 */
function extractFunction(source: string, name: string): string {
  const start = source.indexOf('function ' + name + '(')
  expect(start, name + ' should exist').toBeGreaterThan(-1)
  const end = source.indexOf('\n}\n', start)
  expect(end, name + ' should be complete').toBeGreaterThan(start)
  return source.slice(start, end + 3)
}

function loadCheck(
  source: string,
  name: string,
  dependencies: Record<string, unknown> = {}
): (...args: unknown[]) => void {
  const names = Object.keys(dependencies)
  const factory = new Function(...names, `return (${extractFunction(source, name)})`)
  return factory(...names.map(key => dependencies[key])) as (...args: unknown[]) => void
}

test('3.1.1 acceptance pins published v3.1.0 while preserving 3.1.0 and fresh handling', async () => {
  const source = await readVerifier()
  expect(source).toContain("const STABLE_LIGHT_UPDATE_VERSION = '3.1.1'")
  expect(source).toContain("const STABLE_LIGHT_UPDATE_FROM_VERSION = '3.1.0'")
  expect(source).toContain("const STABLE_LIGHT_UPDATE_ELECTRON = '44.7.0'")
  expect(source).toContain('const stableLightUpdate = !beta && source.version === STABLE_LIGHT_UPDATE_VERSION')
  expect(source).toContain("? 'v' + STABLE_LIGHT_UPDATE_FROM_VERSION")
  expect(source).toContain("'3.1.1 轻量更新验证固定使用已发布 v3.1.0 来源'")
  expect(source).toContain('const stable310Migration = !beta && source.version === STABLE_MIGRATION_VERSION')
  expect(source).toContain("process.argv[4] ?? (stable310Migration ? 'v2.0.5' : 'latest')")

  const betaIntegration = source.indexOf(
    "const betaIntegration = scenario === 'fresh' ? await verifyFreshBeta() : null"
  )
  const fresh = source.indexOf('if (!beta) {', betaIntegration)
  const overlay = source.indexOf(
    "const overlay = scenario === 'fresh' ? null : await verifyPublishedOverlay()", fresh
  )
  expect(betaIntegration).toBeGreaterThan(-1)
  expect(fresh).toBeGreaterThan(betaIntegration)
  expect(overlay).toBeGreaterThan(fresh)
  const freshBlock = source.slice(fresh, overlay)
  expect(freshBlock).toContain("await install(installer, 'fresh', source.version)")
  expect(freshBlock).toContain('await uninstallFresh(fresh, freshData, freshFixture, freshHistory)')
  expect(freshBlock).not.toContain('verifyPublishedOverlay')
})

test('3.1.1 gate reads the parsed candidate and compares published with installed resources', async () => {
  const source = await readVerifier()
  expect(source).toContain('parseUpdateManifest(await readFile(join(dir, \'update-manifest.json\'), \'utf8\'), source.version)')
  expect(source).toContain('assertLightUpdateCompatibility({')
  expect(source).toContain('candidate: candidateManifest')
  expect(source).toContain('source: previousInstaller.manifest')
  expect(source).toContain('installedSource: sourceLightCompatibility')
  expect(source).toContain('installedTarget: installedTargetCompatibility')
  expect(source).toContain('electron: STABLE_LIGHT_UPDATE_ELECTRON')
  expect(source).toContain('installedCompatibility(\n      sourceResources, previous.manifest.version')
  expect(source).toContain('installedCompatibility(\n      targetResources, source.version')
  expect(source).toContain('await verifyWallpaperHost(sourceResources)')
  expect(source).toContain('await verifyWallpaperHost(targetResources)')
  expect(source).toContain('assert.equal(targetModels, sourceLightModels')
  expect(source).toContain('await verifyLightUpdatePayload(source.version, candidateManifest')
  expect(source).toContain('assertNoSharedHostInPayload(names')
  expect(source).toContain('assertNoWallpaperHostInPayload(names)')
  expect(source).toContain('assert.deepEqual(lightPayload.files')
  expect(source).toContain('payloadSize: lightPayload.size')
  expect(source).toContain('modelsSha256: createHash(\'sha256\').update(targetModels).digest(\'hex\')')
  expect(source).toContain('lightUpdate: overlay.lightUpdate')
})

test('light update compatibility rejects any runtime, protocol or fingerprint drift', async () => {
  const check = loadCheck(await readVerifier(), 'assertLightUpdateCompatibility', { assert })
  const compatibility = {
    shellProtocol: 2,
    installProtocol: 3,
    dataSchema: 1,
    hostSha256: 'a'.repeat(64)
  }
  const manifest = { electron: '44.7.0', compatibility }
  const valid = {
    candidate: manifest,
    source: manifest,
    installedSource: compatibility,
    installedTarget: compatibility,
    electron: '44.7.0'
  }
  expect(() => check(valid)).not.toThrow()

  for (const changed of [
    { ...compatibility, shellProtocol: 3 },
    { ...compatibility, installProtocol: 4 },
    { ...compatibility, dataSchema: 2 },
    { ...compatibility, hostSha256: 'b'.repeat(64) }
  ]) {
    expect(() => check({
      ...valid,
      candidate: { ...manifest, compatibility: changed }
    })).toThrow()
    expect(() => check({
      ...valid,
      source: { ...manifest, compatibility: changed }
    })).toThrow()
    expect(() => check({
      ...valid,
      installedSource: changed
    })).toThrow()
    expect(() => check({
      ...valid,
      installedTarget: changed
    })).toThrow()
  }

  expect(() => check({ ...valid, candidate: { ...manifest, electron: '44.11.6' } })).toThrow()
  expect(() => check({ ...valid, source: { ...manifest, electron: '44.11.6' } })).toThrow()
  expect(() => check({ ...valid, electron: '44.11.6' })).toThrow()
  expect(() => check({ ...valid, candidate: { electron: '44.7.0' } })).toThrow()
  expect(() => check({ ...valid, source: { electron: '44.7.0' } })).toThrow()
  expect(() => check({ ...valid, installedSource: null })).toThrow()
  expect(() => check({ ...valid, installedTarget: undefined })).toThrow()
})

test('app-only ZIP check rejects shared shell/runtime files but allows app native helpers', async () => {
  const check = loadCheck(await readVerifier(), 'assertNoSharedHostInPayload')
  expect(() => check([
    'package.json',
    'release-compatibility.json',
    'theme-policy.json',
    'upgrade-migration.json',
    'out/main/index.js',
    'out/renderer/index.html',
    'out/main/chunks/official.classics-abc.kltheme',
    'out/native/KevinArchive.exe',
    'out/native/KevinHud.exe',
    'out/native/KevinHudLens.exe'
  ], '3.1.1 应用包')).not.toThrow()

  for (const file of [
    'KevinLauncher.exe',
    'KevinLauncherRuntime.exe',
    'electron.exe',
    'app/loader.js',
    'app/out/main/index.js',
    'resources/app-3.1.1/out/main/index.js',
    'locales/zh-CN.pak',
    'resources.pak',
    'chrome_100_percent.pak',
    'icudtl.dat',
    'ffmpeg.dll',
    'dxcompiler.dll',
    'dxil.dll',
    'vulkan-1.dll',
    'elevate.exe',
    'hpatchz.exe',
    'icon.ico',
    'app-version.txt',
    'out/host/KevinLauncherRuntime.exe',
    'out/host/dxcompiler.dll',
    'out/host/vk_swiftshader_icd.json',
    'top-level.bin'
  ]) {
    expect(() => check([file], '3.1.1 应用包'), file).toThrow('共享宿主或运行库文件')
  }
  expect(() => check([''], '3.1.1 应用包')).toThrow('空文件路径')
})
