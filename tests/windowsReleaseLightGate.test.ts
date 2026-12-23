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

test('3.1.2 acceptance pins published v3.1.1 and retains 3.1.1/3.1.0 handling', async () => {
  const source = await readVerifier()
  expect(source).toContain("const STABLE_LIGHT_UPDATE_ELECTRON = '44.7.0'")
  expect(source).toContain("const STABLE_LIGHT_UPDATE_BASELINE = '3.1.0'")
  expect(source).toContain("'3.1.1': Object.freeze({ fromVersion: '3.1.0', critical: false })")
  expect(source).toContain("'3.1.2': Object.freeze({ fromVersion: '3.1.1', critical: true })")
  expect(source).toContain(
    'const lightUpdateSpec = !beta ? STABLE_LIGHT_UPDATES[source.version] ?? null : null'
  )
  expect(source).toContain('assert.equal(candidateManifest.critical, lightUpdateSpec.critical')
  expect(source).toContain("? 'v' + lightUpdateSpec.fromVersion")
  expect(source).toContain("'v' + lightUpdateSpec.fromVersion")
  expect(source).toContain('轻量更新验证固定使用已发布 v')
  expect(source).toContain("assert.ok(process.argv[4] === undefined")
  expect(source).toContain("const stable310Migration = !beta && source.version === STABLE_MIGRATION_VERSION")
  expect(source).toContain("process.argv[4] ?? (stable310Migration ? 'v2.0.5' : 'latest')")
  expect(source).toContain("assert.equal(candidateManifest.critical, true, '3.1.0 正式更新清单必须标记 critical=true')")

  // The established empty profile fixture must be reused, not duplicated, for
  // every app-only patch so a previously registered DataDir cannot bleed in.
  expect(source).toContain(
    "if (stableLightUpdate) {\n" +
    '    // The modern installer seeds a newly selected empty data directory from the'
  )
  expect(source).toContain(
    "JSON.stringify({ version: configVersion, apps: [], linkedLaunches: [] }) + '\\n', { flag: 'wx' })"
  )
  expect(source.match(/await mkdir\(upgradeData, \{ recursive: true \}\)/g)).toHaveLength(1)
  expect(source.match(/async function verifyLightUpdatePayload\(/g)).toHaveLength(1)
  expect(source.match(/await verifyLightUpdatePayload\(/g)).toHaveLength(1)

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

test('3.1.x stable acceptance pins each published predecessor and its critical policy', async () => {
  const source = await readVerifier()
  // The historical patches stay listed, and the new critical patch is pinned
  // to exactly one published predecessor on the same verified host pair.
  expect(source).toContain("const STABLE_LIGHT_UPDATE_ELECTRON = '44.7.0'")
  expect(source).toContain("const STABLE_LIGHT_UPDATE_BASELINE = '3.1.0'")
  expect(source).toContain("'3.1.1': Object.freeze({ fromVersion: '3.1.0', critical: false })")
  expect(source).toContain("'3.1.2': Object.freeze({ fromVersion: '3.1.1', critical: true })")
  expect(source).toContain("'3.1.3': Object.freeze({ fromVersion: '3.1.2', critical: true })")
  expect(source).toContain("'3.1.4': Object.freeze({ fromVersion: '3.1.3', critical: true })")
  expect(source).toContain("'3.1.5': Object.freeze({ fromVersion: '3.1.4', critical: true })")
  expect(source).toContain("'3.1.6': Object.freeze({ fromVersion: '3.1.5', critical: true })")
  expect(source).toContain(
    'const lightUpdateSpec = !beta ? STABLE_LIGHT_UPDATES[source.version] ?? null : null'
  )
  expect(source).toContain("? 'v' + lightUpdateSpec.fromVersion")
  expect(source).toContain("assert.equal(candidateManifest.critical, lightUpdateSpec.critical")
  expect(source).toContain("assert.equal(previousInstaller.manifest.version, lightUpdateSpec.fromVersion")
  expect(source).toContain('assertLightUpdateHostAlternates(candidateManifest.compatibility, source.version')
  expect(source).toContain('assertLightUpdateCompatibility({')
  expect(source).toContain(
    'assertLightUpdatePolicy(files, version, label, STABLE_LIGHT_UPDATES[version]?.critical === true)'
  )

  const expected = loadCheck(source, 'expectedLightUpdateMigration')
  const checkMigration = loadCheck(source, 'assertLightUpdateMigration', {
    assert,
    expectedLightUpdateMigration: expected
  })
  const checkPolicy = loadCheck(source, 'assertLightUpdatePolicy', { assert })
  const recipe = {
    schema: 3,
    version: '3.1.3',
    baseline: '3.1.0',
    operations: ['repair-game-icons']
  }

  expect(expected('3.1.3')).toEqual(recipe)
  expect(() => checkMigration(recipe, '3.1.3', '3.1.3 应用包')).not.toThrow()
  for (const changed of [
    { ...recipe, schema: 2 },
    { ...recipe, version: '3.1.2' },
    { ...recipe, baseline: '3.1.1' },
    { ...recipe, operations: [] },
    { ...recipe, operations: ['repair-game-icons', 'appearance'] }
  ]) {
    expect(() => checkMigration(changed, '3.1.3', '3.1.3 应用包')).toThrow()
  }

  const files = (policy: unknown) => ({
    'theme-policy.json': Buffer.from(JSON.stringify(policy))
  })
  for (const candidate of ['3.1.5', '3.1.6']) {
    const readCandidate = async (directory: string) => JSON.parse(await readFile(
      new URL(`../resources/${directory}/${candidate}.json`, import.meta.url), 'utf8'
    ))
    checkMigration(await readCandidate('release-migrations'), candidate, candidate + ' 应用包')
    checkPolicy(files(await readCandidate('release-policies')), candidate, candidate + ' 应用包', true)
  }
  expect(() => checkPolicy(
    files({ version: '3.1.6', critical: true }), '3.1.6', '3.1.6 应用包', true
  )).toThrow('年度游戏报告邀请')
  expect(() => checkPolicy(
    files({ version: '3.1.3', critical: true }), '3.1.3', '3.1.3 应用包', true
  )).not.toThrow()
  for (const invalid of [
    files({ version: '3.1.2', critical: true }),
    files({ version: '3.1.3', critical: false }),
    {}
  ]) {
    expect(() => checkPolicy(invalid, '3.1.3', '3.1.3 应用包', true)).toThrow()
  }
  // The retained 3.1.1 path is non-critical and needs no release policy marker.
  expect(() => checkPolicy({}, '3.1.1', '3.1.1 应用包', false)).not.toThrow()
})

test('fresh Windows acceptance checks the annual invitation once and excludes upgrade-only introductions', async () => {
  const source = await readVerifier()
  const calls: string[] = []
  const verify = new Function('assert', 'captureFeatureIntro', 'assertFeatureIntroConsumed', 'assertNoFeatureIntro',
    'featureIntroApplied', 'return (async ' + extractFunction(source, 'verifyFreshIntro') + ')')(
    assert, () => calls.push('shown'), () => calls.push('consumed'), () => calls.push('absent'), () => false
  )
  for (const intro of [null, { title: 'upgrade' }, { action: 'annualReport' }]) {
    for (const restarted of [false, true]) await verify({}, 'data', '3.1.6', intro, restarted)
  }
  expect(calls).toEqual(['absent', 'absent', 'shown', 'consumed'])
  expect(source).toContain('await verifyFreshIntro(ui, data, version, freshIntro, false)')
  expect(source).toContain('await verifyFreshIntro(ui, data, version, freshIntro, true)')
})

test('3.1.2 gate reads the parsed candidate and compares published with installed resources', async () => {
  const source = await readVerifier()
  expect(source).toContain('parseUpdateManifest(await readFile(join(dir, \'update-manifest.json\'), \'utf8\'), source.version)')
  expect(source).toContain('assertLightUpdateCompatibility({')
  expect(source).toContain('candidate: candidateManifest')
  expect(source).toContain('source: previousInstaller.manifest')
  expect(source).toContain('installedSource: sourceLightCompatibility')
  expect(source).toContain('installedTarget: installedTargetCompatibility')
  expect(source).toContain('electron: STABLE_LIGHT_UPDATE_ELECTRON')
  expect(source).toContain(
    'const STABLE_LIGHT_UPDATE_HOST = LEGACY_HOST_BASELINE.fullSha256.crlf'
  )
  expect(source).toContain(
    'const STABLE_LIGHT_UPDATE_LF_HOST = LEGACY_HOST_BASELINE.fullSha256.lf'
  )
  expect(source).toContain('assertLightUpdateHostAlternates(candidateManifest.compatibility, source.version')
  expect(source).toContain(
    'assertSameRawCompatibility(candidate.compatibility, source.compatibility'
  )
  expect(source).toContain(
    'assertSameRawCompatibility(installedSource, installedTarget'
  )
  expect(source).toContain(
    'assertSameRawCompatibility(candidateManifest.compatibility, previousInstaller.manifest.compatibility'
  )
  expect(source).toContain(
    'assertSameRawCompatibility(canonical.manifest.compatibility,'
  )
  expect(source).toContain(
    'assertSameRawCompatibility(sourceLightCompatibility, candidateManifest.compatibility'
  )
  expect(source).toContain('assert.deepEqual(installedSource, source.compatibility')
  expect(source).toContain('assert.deepEqual(installedTarget, candidate.compatibility')
  expect(source).toContain('installedCompatibility(\n      sourceResources, previous.manifest.version')
  expect(source).toContain('installedCompatibility(\n      targetResources, source.version')
  expect(source).toContain('await verifyWallpaperHost(sourceResources)')
  expect(source).toContain('await verifyWallpaperHost(targetResources)')
  expect(source).toContain('assert.equal(targetModels, sourceLightModels')

  // The original 3.1.0 host is proved from its published manifest only; the
  // verifier must not install a third full package for the 3.1.2 lineage.
  const canonicalAt = source.indexOf(
    "const canonical = await releasedAssets('v' + STABLE_LIGHT_UPDATE_BASELINE)"
  )
  expect(canonicalAt).toBeGreaterThan(-1)
  const canonicalBlock = source.slice(
    canonicalAt, source.indexOf('lightPayload = await verifyLightUpdatePayload', canonicalAt)
  )
  expect(canonicalBlock).toContain('canonical.manifest.compatibility')
  expect(canonicalBlock).toContain('assert.equal(canonical.manifest.electron, STABLE_LIGHT_UPDATE_ELECTRON')
  expect(canonicalBlock).not.toContain('downloadInstaller')
  expect(canonicalBlock).not.toContain('await install(')

  // The app-only ZIP must carry the exact inherited recipe and the critical
  // policy rather than a second release-specific gate.
  expect(source).toContain('await verifyLightUpdatePayload(source.version, candidateManifest')
  expect(source).toContain("assert.ok(files['upgrade-migration.json']")
  expect(source).toContain('assertLightUpdateMigration(')
  expect(source).toContain('assertLightUpdatePolicy(files, version, label')
  expect(source).toContain('assertNoSharedHostInPayload(names')
  expect(source).toContain('assertNoWallpaperHostInPayload(names)')
  expect(source).toContain('assert.deepEqual(lightPayload.files')
  expect(source).toContain('payloadSize: lightPayload.size')
  expect(source).toContain('critical: candidateManifest.critical')
  expect(source).toContain('migration: expectedLightUpdateMigration(source.version)')
  expect(source).toContain('modelsSha256: createHash(\'sha256\').update(targetModels).digest(\'hex\')')
  expect(source).toContain('lightUpdate: overlay.lightUpdate')
})

test('light update compatibility accepts ancient descriptors and new host alternates', async () => {
  const source = await readVerifier()
  const checkRaw = loadCheck(source, 'assertSameRawCompatibility', { assert })
  const check = loadCheck(source, 'assertLightUpdateCompatibility', {
    assert,
    assertSameRawCompatibility: checkRaw
  })
  const measuredLfHost = 'e2d0108ee1061218c65a2a9eb7c8fad855c915e5194ba64a475c6b9c13ff9cb2'
  const ancient = {
    shellProtocol: 2,
    installProtocol: 3,
    dataSchema: 1,
    hostSha256: 'a'.repeat(64)
  }
  const fresh = { ...ancient, hostSha256Alternates: [measuredLfHost] }
  const ancientManifest = { version: '3.1.1', electron: '44.7.0', compatibility: ancient }
  const freshManifest = { version: '3.1.2', electron: '44.7.0', compatibility: fresh }
  const valid = {
    candidate: freshManifest,
    source: ancientManifest,
    installedSource: ancient,
    installedTarget: fresh,
    electron: '44.7.0'
  }
  expect(() => check(valid)).not.toThrow()

  // The 3.1.1 acceptance path still runs from a published 3.1.0 manifest that
  // predates the optional field.
  expect(() => check({
    ...valid,
    candidate: ancientManifest,
    source: { ...ancientManifest, version: '3.1.0' },
    installedTarget: ancient
  })).not.toThrow()

  for (const changed of [
    { ...fresh, shellProtocol: 3 },
    { ...fresh, installProtocol: 4 },
    { ...fresh, dataSchema: 2 },
    { ...fresh, hostSha256: 'b'.repeat(64) }
  ]) {
    expect(() => check({
      ...valid,
      candidate: { ...freshManifest, compatibility: changed }
    })).toThrow()
    expect(() => check({
      ...valid,
      source: { ...ancientManifest, compatibility: changed }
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

  // Same-build comparisons remain exact even for the optional field.
  expect(() => check({ ...valid, installedTarget: ancient })).toThrow()
  expect(() => check({ ...valid, installedSource: fresh })).toThrow()
  expect(() => check({
    ...valid,
    installedTarget: { ...fresh, hostSha256Alternates: [] }
  })).toThrow()

  expect(() => check({ ...valid, candidate: { ...freshManifest, electron: '44.11.6' } })).toThrow()
  expect(() => check({
    ...valid,
    source: { ...ancientManifest, electron: '44.11.6' }
  })).toThrow()
  expect(() => check({ ...valid, electron: '44.11.6' })).toThrow()
  expect(() => check({ ...valid, candidate: { electron: '44.7.0' } })).toThrow()
  expect(() => check({ ...valid, source: { version: '3.1.1', electron: '44.7.0' } })).toThrow()
  expect(() => check({ ...valid, installedSource: null })).toThrow()
  expect(() => check({ ...valid, installedTarget: undefined })).toThrow()
})

test('predecessor comparison keeps raw host and protocols exact but ignores alternates', async () => {
  const check = loadCheck(await readVerifier(), 'assertSameRawCompatibility', { assert })
  const ancient = {
    shellProtocol: 2,
    installProtocol: 3,
    dataSchema: 1,
    hostSha256: 'a'.repeat(64)
  }
  const fresh = { ...ancient, hostSha256Alternates: ['b'.repeat(64)] }
  expect(() => check(fresh, ancient, '兼容信息')).not.toThrow()
  expect(() => check(ancient, fresh, '兼容信息')).not.toThrow()

  for (const changed of [
    { ...fresh, shellProtocol: 3 },
    { ...fresh, installProtocol: 4 },
    { ...fresh, dataSchema: 2 },
    { ...fresh, hostSha256: 'c'.repeat(64) }
  ]) {
    expect(() => check(changed, fresh, '兼容信息')).toThrow()
    expect(() => check(fresh, changed, '兼容信息')).toThrow()
  }
})

test('3.1.2+ host metadata retains the canonical primary and covers the measured LF host', async () => {
  const check = loadCheck(await readVerifier(), 'assertLightUpdateHostAlternates', { assert })
  const canonical = '088525b4932ea477358567032534dd4316301e3bd1953dc64c57733d78d795c4'
  const measuredLf = 'e2d0108ee1061218c65a2a9eb7c8fad855c915e5194ba64a475c6b9c13ff9cb2'
  const ancient = {
    shellProtocol: 2,
    installProtocol: 3,
    dataSchema: 1,
    hostSha256: canonical
  }
  const fresh = { ...ancient, hostSha256Alternates: [measuredLf] }

  // Published 3.1.0/3.1.1 descriptors legitimately omit the optional field.
  expect(() => check(ancient, '3.1.0', canonical, measuredLf)).not.toThrow()
  expect(() => check(ancient, '3.1.1', canonical, measuredLf)).not.toThrow()
  expect(() => check(fresh, '3.1.2', canonical, measuredLf)).not.toThrow()
  // Later app-only patches keep the same host chain and must carry it too.
  expect(() => check(fresh, '3.1.3', canonical, measuredLf)).not.toThrow()

  for (const version of ['3.1.2', '3.1.3', '3.1.4', '3.1.5', '3.1.6']) {
    expect(() => check(ancient, version, canonical, measuredLf)).toThrow()
    expect(() => check({ ...fresh, hostSha256Alternates: [] }, version, canonical, measuredLf)).toThrow()
    expect(() => check({ ...fresh, hostSha256Alternates: ['b'.repeat(64)] },
      version, canonical, measuredLf)).toThrow()
    expect(() => check({ ...fresh, hostSha256: 'b'.repeat(64) },
      version, canonical, measuredLf)).toThrow()
  }
})

test('3.1.2 package carries the exact inherited migration recipe and critical policy', async () => {
  const source = await readVerifier()
  const expected = loadCheck(source, 'expectedLightUpdateMigration')
  const checkMigration = loadCheck(source, 'assertLightUpdateMigration', {
    assert,
    expectedLightUpdateMigration: expected
  })
  const checkPolicy = loadCheck(source, 'assertLightUpdatePolicy', { assert })
  const recipe = {
    schema: 3,
    version: '3.1.2',
    baseline: '3.1.0',
    operations: ['repair-game-icons']
  }

  expect(expected('3.1.2')).toEqual(recipe)
  expect(() => checkMigration(recipe, '3.1.2', '3.1.2 应用包')).not.toThrow()
  for (const changed of [
    { ...recipe, schema: 2 },
    { ...recipe, version: '3.1.1' },
    { ...recipe, baseline: '3.1.1' },
    { ...recipe, operations: [] },
    { ...recipe, operations: ['repair-game-icons', 'appearance'] }
  ]) {
    expect(() => checkMigration(changed, '3.1.2', '3.1.2 应用包')).toThrow()
  }

  const files = (policy: unknown) => ({
    'theme-policy.json': Buffer.from(JSON.stringify(policy))
  })
  expect(() => checkPolicy(
    files({ version: '3.1.2', critical: true }), '3.1.2', '3.1.2 应用包', true
  )).not.toThrow()
  expect(() => checkPolicy({}, '3.1.2', '3.1.2 应用包', false)).not.toThrow()
  expect(() => checkPolicy({}, '3.1.2', '3.1.2 应用包', true)).toThrow()
  expect(() => checkPolicy(
    files({ version: '3.1.1', critical: true }), '3.1.2', '3.1.2 应用包', true
  )).toThrow()
  expect(() => checkPolicy(
    files({ version: '3.1.2', critical: false }), '3.1.2', '3.1.2 应用包', true
  )).toThrow()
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
  ], '3.1.2 应用包')).not.toThrow()

  for (const file of [
    'KevinLauncher.exe',
    'KevinLauncherRuntime.exe',
    'electron.exe',
    'app/loader.js',
    'app/out/main/index.js',
    'resources/app-3.1.2/out/main/index.js',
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
    expect(() => check([file], '3.1.2 应用包'), file).toThrow('共享宿主或运行库文件')
  }
  expect(() => check([''], '3.1.2 应用包')).toThrow('空文件路径')
})
