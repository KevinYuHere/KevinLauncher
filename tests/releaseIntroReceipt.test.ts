import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

/**
 * The 3.1.0 introduction is carried by the completed stable migration's durable
 * receipt (`upgrade-source.json`) until the renderer has actually shown it.
 * These tests pin the receipt/introduction order independently of the renderer:
 * migration completion must not consume the receipt, a restart before display
 * must offer the same exact target again, and display must consume it once.
 */

vi.setConfig({ testTimeout: 20000 })

const test = vi.hoisted(() => ({ data: '', resources: '', version: '3.1.0' }))
const theme = vi.hoisted(() => ({
  applyReleaseMigrationTheme: vi.fn(async (_id: string, _click?: string) => undefined)
}))
const scan = vi.hoisted(() => vi.fn(async () => ({
  mode: 'quick' as const,
  candidates: [],
  warnings: [],
  scannedAt: '2026-12-03T00:00:00.000Z'
})))

vi.mock('electron', () => ({
  app: { isPackaged: true, getPath: () => test.data, getVersion: () => test.version }
}))
vi.mock('../src/main/services/appVersion', () => ({
  currentAppVersion: () => test.version,
  loadedApplication: () => undefined
}))
vi.mock('../src/main/services/themeRegistry', () => theme)
vi.mock('../src/main/services/installedGameScan', () => ({ scanInstalledGames: scan }))

const recipe = JSON.parse(readFileSync('resources/release-migrations/3.1.0.json', 'utf8'))
const policy = JSON.parse(readFileSync('resources/release-policies/3.1.0.json', 'utf8'))
let root: string
let receipt: string
let policyFile: string

async function write(path: string, value: unknown): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true })
  await fs.writeFile(path, JSON.stringify(value, null, 2))
}

async function loadPolicy(): Promise<typeof import('../src/main/services/themePolicy')> {
  vi.resetModules()
  return import('../src/main/services/themePolicy')
}

async function loadMigration(): Promise<typeof import('../src/main/services/upgradeMigration')> {
  vi.resetModules()
  return import('../src/main/services/upgradeMigration')
}

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'kl-intro-receipt-'))
  test.data = join(root, 'data')
  test.resources = join(root, 'resources')
  receipt = join(test.data, 'upgrade-source.json')
  policyFile = join(test.resources, 'app-3.1.0/theme-policy.json')
  Object.defineProperty(process, 'resourcesPath', { configurable: true, value: test.resources })
  await write(join(test.resources, 'app-3.1.0/upgrade-migration.json'), recipe)
  await write(policyFile, policy)
  await write(receipt, { schema: 1, from: '2.0.5', to: '3.1.0', source: 'install' })
  await write(join(test.data, 'config.json'), {
    version: 14,
    launcher: { themeAreas: {}, themeLocks: {} },
    apps: [{
      id: 'app-1',
      name: '测试应用',
      glass: { material: 'mica' },
      kevinHud: { enabled: false }
    }]
  })
})

describe('annual report invitation', () => {
  const current = '3.1.6'
  const versions = ['3.1.6-beta.2','3.1.6-beta.3','3.1.6-beta.4','3.1.6-beta.5','3.1.6-beta.6',current]
  it.each([true,false].flatMap(upgraded => versions.map(version => ({upgraded,version}))))(
    'offers the report once on $version with upgrade proof $upgraded', async ({upgraded,version}) => {
    const invitation = JSON.parse(readFileSync('resources/release-policies/'+version+'.json','utf8'))
    test.version = version
    try {
      await write(join(test.resources, 'app-'+version, 'theme-policy.json'), invitation)
      if (upgraded) await write(receipt, {schema:1, from:'3.1.5', to:version, source:'install'})
      else await fs.unlink(receipt)
      const policy = await loadPolicy()
      expect((await policy.applyUpgradeFeaturesOnReady()).intro).toMatchObject({action:'annualReport', buttonLabel:'现在打开'})
      expect((await policy.applyUpgradeFeaturesOnReady()).intro).toBeTruthy()
      expect(await policy.completeUpgradeIntro()).toBe(true)
      expect((await (await loadPolicy()).applyUpgradeFeaturesOnReady()).intro).toBeNull()

      // A revised build carries the same invitation for users who missed it.
      if (version === current) return
      test.version = current
      const revised = JSON.parse(readFileSync('resources/release-policies/'+test.version+'.json','utf8'))
      await write(join(test.resources, 'app-'+test.version, 'theme-policy.json'), revised)
      if (upgraded) await write(receipt, {schema:1, from:version, to:test.version, source:'install'})
      expect((await (await loadPolicy()).applyUpgradeFeaturesOnReady()).intro).toBeNull()
    } finally {
      test.version = '3.1.0'
    }
  })
})

afterEach(async () => {
  Reflect.deleteProperty(process, 'resourcesPath')
  await fs.rm(root, { recursive: true, force: true })
})

describe('stable 3.1.0 upgrade receipt and one-time introduction', () => {
  it('keeps the receipt through durable completion and delivers the exact target once', async () => {
    const migration = await loadMigration()
    const started = await migration.prepareUpgradeMigration()
    expect(started.target).toBe('3.1.0')
    for (let guard = 0; guard < 10 && (await migration.upgradeMigrationStatus()).active; guard++) {
      await migration.upgradeMigrationAdvance()
    }
    await vi.waitFor(async () => {
      expect(await migration.upgradeMigrationStatus()).toMatchObject({
        active: false, phase: 'complete', target: '3.1.0'
      })
    })
    // Completion is durable progress, not display: the proof must remain.
    await expect(fs.access(receipt)).resolves.toBeUndefined()
    await expect(fs.access(policyFile)).resolves.toBeUndefined()

    let themePolicy = await loadPolicy()
    const first = await themePolicy.applyUpgradeFeaturesOnReady()
    expect(first.intro).toMatchObject({ title: policy.intro.title })
    // Still undisplayed: another startup must offer the same exact target.
    await expect(fs.access(receipt)).resolves.toBeUndefined()
    themePolicy = await loadPolicy()
    expect((await themePolicy.applyUpgradeFeaturesOnReady()).intro)
      .toMatchObject({ title: policy.intro.title })

    expect(await themePolicy.completeUpgradeIntro()).toBe(true)
    await expect(fs.access(receipt)).rejects.toMatchObject({ code: 'ENOENT' })
    const config = JSON.parse(await fs.readFile(join(test.data, 'config.json'), 'utf8'))
    expect(config.launcher.featureIntroApplied).toEqual(['3.1.0'])

    // The restart after display neither repeats it nor reopens the target.
    themePolicy = await loadPolicy()
    expect(await themePolicy.applyUpgradeFeaturesOnReady()).toEqual({ changed: false, intro: null })
    const migrationAgain = await loadMigration()
    expect(await migrationAgain.prepareUpgradeMigration()).toMatchObject({
      active: false, phase: 'complete'
    })
  })

  it('rejects an unreadable policy instead of silently latching no introduction', async () => {
    // A directory at the policy path makes the read fail without deleting the
    // user's proof; the renderer must be able to retry.
    await fs.rm(policyFile, { force: true })
    await fs.mkdir(policyFile, { recursive: true })

    let themePolicy = await loadPolicy()
    await expect(themePolicy.applyUpgradeFeaturesOnReady()).rejects.toThrow('无法读取一次性升级策略')
    await expect(fs.access(receipt)).resolves.toBeUndefined()
    const undisplayed = JSON.parse(await fs.readFile(join(test.data, 'config.json'), 'utf8'))
    expect(undisplayed.launcher?.featureIntroApplied).toBeUndefined()

    await fs.rm(policyFile, { recursive: true, force: true })
    await write(policyFile, policy)
    themePolicy = await loadPolicy()
    expect((await themePolicy.applyUpgradeFeaturesOnReady()).intro)
      .toMatchObject({ title: policy.intro.title })
    expect(await themePolicy.completeUpgradeIntro()).toBe(true)
    await expect(fs.access(receipt)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('guards completion natively and retires the receipt only after a successful write', () => {
    const media = readFileSync('src/main/ipc/media.ts', 'utf8')
    const fetchStart = media.indexOf("handleIpc('app:upgradeFeatures'")
    const completeStart = media.indexOf("handleIpc('app:completeUpgradeIntro'")
    expect(fetchStart).toBeGreaterThan(-1)
    expect(completeStart).toBeGreaterThan(fetchStart)
    // The fetch must not depend on native visibility, but completion must.
    expect(media.slice(fetchStart, completeStart)).not.toContain('mainWindowVisible')
    const guarding = media.slice(completeStart)
    expect(guarding).toContain('mainWindowVisible(e.sender)')
    // A failed/transient marker write keeps the exact-version token so a later
    // real foreground edge can retry; only a completed marker retires it.
    expect(guarding).toContain('deliveredIntroVersion !== currentAppVersion()')
    expect(guarding).toContain('if (marked) deliveredIntroVersion = null')

    const guardStart = media.indexOf('const mainWindowVisible')
    const guardEnd = media.indexOf("handleIpc('app:upgradeFeatures'", guardStart)
    expect(guardStart).toBeGreaterThan(-1)
    expect(guardEnd).toBeGreaterThan(guardStart)
    const guard = media.slice(guardStart, guardEnd)
    expect(guard).toContain('win.isVisible()')
    expect(guard).toContain('!win.isMinimized()')
    // Raw Electron visibility is primary; the observed drawable+focused
    // activity is the authoritative fallback when the hosted session's raw
    // window state lags the real presentation. It is false for tray/minimized.
    expect(guard).toContain('windowVisualActivity(win)')
    expect(guard.indexOf('windowVisualActivity(win)'))
      .toBeGreaterThan(guard.indexOf('win.isVisible()'))
  })
})
