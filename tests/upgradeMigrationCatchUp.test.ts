import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  isUpgradeMigrationJournal,
  normalizeUpgradeMigrationPolicy,
  type UpgradeMigrationJournal,
  type UpgradeMigrationTask
} from '@shared/upgradeMigration'

/**
 * 3.1.1 is a patch batch layered on the signed 3.1.0 introduction. It must use
 * that exact ledger as evidence instead of replaying discovery/appearance/depth,
 * while a genuine direct upgrade still receives the full introduction once.
 */

vi.setConfig({ testTimeout: 20000 })

const BETA = '3.1.1-beta.2'
const test = vi.hoisted(() => ({ data: '', resources: '', project: '', version: '3.1.1-beta.2' }))
const theme = vi.hoisted(() => ({
  applyReleaseMigrationTheme: vi.fn(async (_id: string, _click?: string, _page?: string) => undefined)
}))
const scan = vi.hoisted(() => vi.fn<typeof import('../src/main/services/installedGameScan').scanInstalledGames>())
const icons = vi.hoisted(() => ({
  repair: vi.fn<() => Promise<number>>(async () => 0)
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getPath: () => test.data,
    getVersion: () => test.version
  }
}))
vi.mock('../src/main/services/appVersion', () => ({
  currentAppVersion: () => test.version,
  loadedApplication: () => undefined
}))
vi.mock('../src/main/services/themeRegistry', () => theme)
vi.mock('../src/main/services/installedGameScan', () => ({ scanInstalledGames: scan }))
vi.mock('../src/main/services/discoveredGameIcons', () => ({
  repairLegacyDiscoveredGameIcons: icons.repair
}))

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)
const completedScan = {
  mode: 'quick' as const, candidates: [], warnings: [], scannedAt: '2026-12-06T00:00:00.000Z'
}

const require = createRequire(import.meta.url)
const { embedMigrationRecipe, selectMigrationRecipe } = require('../scripts/release-migration-recipes.cjs') as {
  embedMigrationRecipe(projectDir: string, resources: string, version: string): {
    kind: 'exact' | 'shared'
    source: string
    label: string
    policy: Record<string, unknown>
  } | null
  selectMigrationRecipe(projectDir: string, version: string): {
    kind: 'exact' | 'shared'
    source: string
    label: string
    policy: Record<string, unknown>
  } | null
}

const stableRecipe = JSON.parse(readFileSync(join(
  process.cwd(), 'resources/release-migrations/3.1.0.json'
), 'utf8'))

let root: string
let service: typeof import('../src/main/services/upgradeMigration')

async function write(path: string, value: unknown): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true })
  await fs.writeFile(path, JSON.stringify(value))
}

async function writeFile(path: string, value: string | Buffer = 'fixture'): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true })
  await fs.writeFile(path, value)
}

async function installRecipes(): Promise<void> {
  for (const name of [
    '3.1.0.json', '3.1.0-beta.4.json', '3.1.1-beta.2.json', '3.1.1.json', '3.1.2.json'
  ]) {
    await fs.mkdir(join(test.project, 'resources/release-migrations'), { recursive: true })
    await fs.copyFile(
      join(process.cwd(), 'resources/release-migrations', name),
      join(test.project, 'resources/release-migrations', name)
    )
  }
}

async function embed(version: string): Promise<void> {
  const selected = embedMigrationRecipe(test.project, test.resources, version)
  if (!selected) throw new Error(`no recipe for ${version}`)
}

async function loadService(): Promise<void> {
  vi.resetModules()
  service = await import('../src/main/services/upgradeMigration')
}

async function source(from: string, to = test.version): Promise<void> {
  await write(join(test.data, 'upgrade-source.json'), { schema: 1, from, to, source: 'install' })
}

async function config(): Promise<any> {
  return JSON.parse(await fs.readFile(join(test.data, 'config.json'), 'utf8'))
}

function wallpaper(id: string, file: string): unknown {
  return { id, name: file, file }
}

function defaultConfig(wallpapers: unknown[] = []): unknown {
  return {
    version: 14,
    launcher: { themeAreas: { cards: 'starsnow' }, legacyClickWork: 'mitia' },
    apps: [{
      id: 'app-1',
      name: '测试应用',
      wallpapers,
      kevinHud: { enabled: false, metrics: ['fps'] },
      glass: { material: 'mica', blur: 22 },
      themeColor: '#123456',
      launchWork: 'official.classics',
      themeWorkParams: { 'lin.first-snow/transition.launch/direction': 'up' }
    }]
  }
}

/** Safe local fixture: only addon ids matter, never a real install path. */
function addonConfig(...addons: Array<'identityv' | 'petitplanet'>): unknown {
  const config = defaultConfig([wallpaper('w-image', 'image.png')]) as {
    apps: Array<Record<string, unknown>>
  }
  const base = config.apps[0]
  config.apps = [
    base,
    ...addons.map((addonId, index) => ({
      ...base,
      id: `fake-game-${index + 1}`,
      name: `测试游戏 ${index + 1}`,
      addonId,
      wallpapers: []
    }))
  ]
  return config
}

function pendingTask(): UpgradeMigrationTask {
  return {
    id: 'resume-task',
    appId: 'app-1',
    appName: '测试应用',
    wallpaperId: 'w-image',
    wallpaperName: '图片',
    file: 'image.png',
    kind: 'image',
    local: false,
    outcome: 'pending',
    attempts: 0,
    error: null,
    completedAt: null
  }
}

function stableJournal(phase: 'running' | 'complete', tasks: UpgradeMigrationTask[] = []): UpgradeMigrationJournal {
  return {
    schema: 1,
    target: '3.1.0',
    from: '3.0.0',
    source: 'install',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-05T00:00:00.000Z',
    phase,
    appearanceDone: true,
    fatalError: null,
    policy: stableRecipe,
    tasks,
    operations: [
      { id: 'discover-games', phase: 'done', attempts: 1, message: '', reviewed: true },
      { id: 'appearance', phase: 'done', attempts: 1, message: '' },
      {
        id: 'wallpapers',
        phase: phase === 'complete' ? 'done' : 'running',
        attempts: 1,
        message: '',
        initialized: true
      }
    ]
  }
}

function journalPath(version: string): string {
  return join(test.data, `upgrade-migration-${version}.json`)
}

async function completeWallpapers(): Promise<void> {
  for (let guard = 0; guard < 20; guard++) {
    const task = await service.upgradeMigrationNext()
    if (!task) return
    await service.upgradeMigrationComplete(task.id, [PNG, PNG, PNG], false)
  }
  throw new Error('wallpaper queue did not settle')
}

async function waitForComplete(): Promise<void> {
  await vi.waitFor(async () => {
    expect((await service.upgradeMigrationStatus()).phase).toBe('complete')
  })
}

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'kl-migration-catchup-'))
  test.data = join(root, 'data')
  test.resources = join(root, 'install/resources')
  test.project = join(root, 'project')
  test.version = BETA
  Object.defineProperty(process, 'resourcesPath', { configurable: true, value: test.resources })
  theme.applyReleaseMigrationTheme.mockClear()
  scan.mockReset()
  scan.mockResolvedValue(completedScan)
  icons.repair.mockReset()
  icons.repair.mockResolvedValue(0)
  await fs.mkdir(join(test.data, 'bg'), { recursive: true })
  await fs.mkdir(test.resources, { recursive: true })
  await writeFile(join(test.data, 'bg/image.png'))
  await installRecipes()
})

afterEach(async () => {
  vi.restoreAllMocks()
  Reflect.deleteProperty(process, 'resourcesPath')
  await fs.rm(root, { recursive: true, force: true })
})

describe('3.1.1/3.1.2 patch recipes', () => {
  it('packages exact beta.2 and signed 3.1.1/3.1.2 targets that depend on the real 3.1.0 recipe', () => {
    const beta = selectMigrationRecipe(test.project, BETA)
    expect(beta).toMatchObject({
      kind: 'exact',
      source: join(test.project, 'resources/release-migrations/3.1.1-beta.2.json'),
      policy: { schema: 3, version: BETA, baseline: '3.1.0', operations: ['repair-game-icons'] }
    })
    expect(beta?.policy).not.toHaveProperty('appearance')
    expect(beta?.policy).not.toHaveProperty('wallpapers')

    const signed = selectMigrationRecipe(test.project, '3.1.1')
    expect(signed).toMatchObject({
      kind: 'exact',
      source: join(test.project, 'resources/release-migrations/3.1.1.json'),
      policy: { schema: 3, version: '3.1.1', baseline: '3.1.0' }
    })

    const next = selectMigrationRecipe(test.project, '3.1.2')
    expect(next).toMatchObject({
      kind: 'exact',
      source: join(test.project, 'resources/release-migrations/3.1.2.json'),
      policy: { schema: 3, version: '3.1.2', baseline: '3.1.0', operations: ['repair-game-icons'] }
    })
    expect(next?.policy).not.toHaveProperty('appearance')
    expect(next?.policy).not.toHaveProperty('wallpapers')

    // Only named targets are packaged. A neighbouring Beta does not inherit the
    // patch recipe from its stable core.
    for (const version of ['3.1.1-beta.1', '3.1.1-beta.3', '3.1.2-beta.1']) {
      expect(selectMigrationRecipe(test.project, version), version).toBeNull()
    }

    expect(embedMigrationRecipe(test.project, test.resources, BETA)).toMatchObject({ kind: 'exact' })
    expect(JSON.parse(readFileSync(
      join(test.resources, `app-${BETA}`, 'upgrade-migration.json'), 'utf8'
    ))).toEqual(beta?.policy)
    expect(embedMigrationRecipe(test.project, test.resources, '3.1.2')).toMatchObject({ kind: 'exact' })
    expect(JSON.parse(readFileSync(
      join(test.resources, 'app-3.1.2', 'upgrade-migration.json'), 'utf8'
    ))).toEqual(next?.policy)
  })

  it('rejects a patch recipe without its signed baseline or the icon repair operation', async () => {
    const directory = join(test.project, 'resources/release-migrations')
    await write(join(directory, '3.1.1-beta.2.json'), {
      schema: 3, version: BETA, baseline: '3.1.0', operations: ['wallpapers']
    })
    expect(() => selectMigrationRecipe(test.project, BETA))
      .toThrow(/壁纸迁移策略无效/)
    await write(join(directory, '3.1.1-beta.2.json'), {
      schema: 3, version: BETA, baseline: '3.1.0', operations: ['appearance']
    })
    expect(() => selectMigrationRecipe(test.project, BETA))
      .toThrow(/外观主题标识无效/)
    await write(join(directory, '3.1.1-beta.2.json'), {
      schema: 3, version: BETA, baseline: '3.1.2', operations: ['repair-game-icons']
    })
    expect(() => selectMigrationRecipe(test.project, BETA))
      .toThrow(/依赖批次/)
    await fs.rm(join(directory, '3.1.0.json'))
    await write(join(directory, '3.1.1-beta.2.json'), {
      schema: 3, version: BETA, baseline: '3.1.0', operations: ['repair-game-icons']
    })
    expect(() => selectMigrationRecipe(test.project, BETA))
      .toThrow(/依赖的 3\.1\.0 策略不存在/)

    await fs.copyFile(
      join(process.cwd(), 'resources/release-migrations/3.1.0.json'),
      join(directory, '3.1.0.json')
    )
    await write(join(directory, '3.1.1-beta.2.json'), {
      schema: 3, version: BETA, operations: ['repair-game-icons']
    })
    expect(() => selectMigrationRecipe(test.project, BETA))
      .toThrow(/必须依赖 3\.1\.0 基础批次/)
  })
})

describe('dependency-only patch manifest', () => {
  it('names the baseline but is never trusted as a resolved journal policy', () => {
    const raw = JSON.parse(readFileSync(
      join(process.cwd(), 'resources/release-migrations/3.1.1-beta.2.json'), 'utf8'
    ))
    expect(normalizeUpgradeMigrationPolicy(raw)).toMatchObject({
      schema: 3,
      version: BETA,
      baseline: '3.1.0',
      operations: ['repair-game-icons'],
      appearance: null,
      wallpapers: null
    })
    expect(normalizeUpgradeMigrationPolicy({ ...raw, baseline: '3.1.0-beta.1' })).toBeNull()
    expect(normalizeUpgradeMigrationPolicy({ ...raw, schema: 2 })).toBeNull()

    const unresolved = {
      schema: 1,
      target: BETA,
      from: '3.1.0',
      source: 'install',
      createdAt: '2026-12-06T00:00:00.000Z',
      updatedAt: '2026-12-06T00:00:00.000Z',
      phase: 'complete',
      appearanceDone: true,
      fatalError: null,
      policy: raw,
      tasks: []
    }
    expect(isUpgradeMigrationJournal(unresolved)).toBe(false)
  })
})

describe('completed and incomplete 3.1.0 ledgers', () => {
  it('does not replay the stable batch after a completed ledger and only repairs legacy icons', async () => {
    await write(journalPath('3.1.0'), stableJournal('complete'))
    await write(join(test.data, 'config.json'), defaultConfig())
    await embed(BETA)
    await source('3.1.0')
    await loadService()

    const state = await service.prepareUpgradeMigration()
    expect(state).toMatchObject({ active: false, phase: 'complete', target: BETA, from: '3.1.0' })
    expect(state.operations?.map(op => [op.id, op.phase])).toEqual([
      ['discover-games', 'done'],
      ['appearance', 'done'],
      ['wallpapers', 'done'],
      ['repair-game-icons', 'done']
    ])
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).not.toHaveBeenCalled()
    expect(icons.repair).toHaveBeenCalledTimes(1)

    const after = await config()
    expect(after.launcher).toMatchObject({ themeAreas: { cards: 'starsnow' }, legacyClickWork: 'mitia' })
    expect(after.apps[0]).toMatchObject({
      launchWork: 'official.classics',
      glass: { material: 'mica', blur: 22 },
      themeColor: '#123456'
    })
    const ledger = JSON.parse(await fs.readFile(journalPath(BETA), 'utf8'))
    expect(ledger).toMatchObject({
      target: BETA, from: '3.1.0', phase: 'complete', appearanceDone: true
    })

    // A same-version restart is a completed receipt: no second repair.
    await loadService()
    expect(await service.prepareUpgradeMigration()).toMatchObject({
      active: false, phase: 'complete', target: BETA
    })
    expect(icons.repair).toHaveBeenCalledTimes(1)
  })

  it('resumes the exact 3.1.0 ledger when the receipt source is 3.1.0 and then repairs icons', async () => {
    await writeFile(join(test.data, 'bg', 'image.png'))
    await write(journalPath('3.1.0'), stableJournal('running', [pendingTask()]))
    await write(join(test.data, 'config.json'), defaultConfig([wallpaper('w-image', 'image.png')]))
    await embed(BETA)
    await source('3.1.0')
    await loadService()

    const started = await service.prepareUpgradeMigration()
    expect(started).toMatchObject({ active: true, target: '3.1.0', from: '3.0.0', pending: 1 })
    expect(started.operations?.map(op => [op.id, op.phase])).toEqual([
      ['discover-games', 'done'],
      ['appearance', 'done'],
      ['wallpapers', 'running']
    ])
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).not.toHaveBeenCalled()
    expect(icons.repair).not.toHaveBeenCalled()

    await completeWallpapers()
    await waitForComplete()
    expect(icons.repair).toHaveBeenCalledTimes(1)
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).not.toHaveBeenCalled()

    const resumed = JSON.parse(await fs.readFile(journalPath('3.1.0'), 'utf8'))
    expect(resumed).toMatchObject({ target: '3.1.0', phase: 'complete' })
    const patch = JSON.parse(await fs.readFile(journalPath(BETA), 'utf8'))
    expect(patch).toMatchObject({ target: BETA, from: '3.1.0', phase: 'complete' })
    expect(patch.operations.map((op: { id: string; phase: string }) => [op.id, op.phase])).toEqual([
      ['discover-games', 'done'],
      ['appearance', 'done'],
      ['wallpapers', 'done'],
      ['repair-game-icons', 'done']
    ])
    expect((await config()).apps[0].wallpapers[0].depth.settings.mode).toBe('smart')
  })
})

describe('direct and returning profiles', () => {
  it('runs the full 3.1.0 introduction once for a genuine pre-3.1.0 upgrade, then repairs icons', async () => {
    await writeFile(join(test.data, 'bg', 'image.png'))
    await write(join(test.data, 'config.json'), defaultConfig([wallpaper('w-image', 'image.png')]))
    await embed(BETA)
    await source('3.0.0')
    await loadService()

    const started = await service.prepareUpgradeMigration()
    expect(started).toMatchObject({ active: true, target: BETA, from: '3.0.0', operation: 'wallpapers' })
    expect(started.operations?.map(op => [op.id, op.phase])).toEqual([
      ['discover-games', 'done'],
      ['appearance', 'done'],
      ['wallpapers', 'running'],
      ['repair-game-icons', 'pending']
    ])
    expect(theme.applyReleaseMigrationTheme).toHaveBeenCalledTimes(1)
    expect(theme.applyReleaseMigrationTheme).toHaveBeenCalledWith(
      'creators.signal-deck', 'creators.signal-deck', 'right'
    )
    expect(scan).toHaveBeenCalledTimes(1)
    expect(icons.repair).not.toHaveBeenCalled()

    await completeWallpapers()
    await waitForComplete()
    expect(icons.repair).toHaveBeenCalledTimes(1)
    expect(theme.applyReleaseMigrationTheme).toHaveBeenCalledTimes(1)
    expect(scan).toHaveBeenCalledTimes(1)

    const after = await config()
    expect(after.launcher).toMatchObject({ sceneAtmosphere: 'creators.signal-deck', themeAreas: {} })
    expect(after.apps[0]).toMatchObject({ launchWork: 'creators.signal-deck' })
    expect(after.apps[0].wallpapers[0].depth.settings.mode).toBe('smart')
    expect(after.apps[0].themeWorkParams).toMatchObject({
      'lin.first-snow/transition.launch/direction': 'up',
      'creators.signal-deck/transition.launch/direction': 'down'
    })
  })

  it('keeps discovery for an existing 3.1.x profile with no entries and does not reset preferences', async () => {
    await write(join(test.data, 'config.json'), {
      version: 14,
      launcher: { themeAreas: { cards: 'starsnow' }, legacyClickWork: 'mitia' },
      apps: []
    })
    await embed(BETA)
    await source('3.1.0')
    await loadService()

    // initializeOnly exposes the inherited decision before any scan runs.
    const prepared = await service.prepareUpgradeMigration(true)
    expect(prepared).toMatchObject({ active: true, target: BETA })
    expect(prepared.operations?.map(op => [op.id, op.phase])).toEqual([
      ['discover-games', 'pending'],
      ['appearance', 'done'],
      ['wallpapers', 'done'],
      ['repair-game-icons', 'pending']
    ])
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()

    await service.upgradeMigrationAdvance()
    await service.upgradeMigrationAdvance()
    await waitForComplete()
    expect(scan).toHaveBeenCalledTimes(1)
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(icons.repair).toHaveBeenCalledTimes(1)

    const after = await config()
    expect(after.apps).toEqual([])
    expect(after.launcher).toMatchObject({ themeAreas: { cards: 'starsnow' }, legacyClickWork: 'mitia' })
  })

  it('runs one-time discovery for an existing 3.1.x profile with only unrelated entries', async () => {
    await write(join(test.data, 'config.json'), addonConfig())
    await embed(BETA)
    await source('3.1.0')
    await loadService()

    const state = await service.prepareUpgradeMigration()
    expect(state).toMatchObject({ active: false, phase: 'complete', target: BETA })
    expect(state.operations?.map(op => [op.id, op.phase])).toEqual([
      ['discover-games', 'done'],
      ['appearance', 'done'],
      ['wallpapers', 'done'],
      ['repair-game-icons', 'done']
    ])
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).toHaveBeenCalledTimes(1)
    expect(icons.repair).toHaveBeenCalledTimes(1)
    expect((await config()).launcher).toMatchObject({
      themeAreas: { cards: 'starsnow' }, legacyClickWork: 'mitia'
    })
    // Appearance and wallpaper migration stay covered for the returning build.
    expect((await config()).apps[0].wallpapers[0].depth).toBeUndefined()
  })

  it('keeps one-time discovery when only one introduced game is present', async () => {
    await write(join(test.data, 'config.json'), addonConfig('identityv'))
    await embed(BETA)
    await source('3.1.0')
    await loadService()

    expect(await service.prepareUpgradeMigration()).toMatchObject({
      active: false, phase: 'complete', target: BETA
    })
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).toHaveBeenCalledTimes(1)
    // The inherited one-time scan sees the already-imported game so it stays filtered.
    expect(scan.mock.calls[0][0]).toMatchObject({
      mode: 'quick',
      existingApps: expect.arrayContaining([
        expect.objectContaining({ id: 'fake-game-1', addonId: 'identityv' })
      ])
    })
    expect(icons.repair).toHaveBeenCalledTimes(1)
    expect((await config()).apps.map(app => app.addonId)).toEqual([undefined, 'identityv'])
  })

  it('skips one-time discovery only when both introduced games are present', async () => {
    await write(join(test.data, 'config.json'), addonConfig('identityv', 'petitplanet'))
    await embed(BETA)
    await source('3.1.0')
    await loadService()

    expect(await service.prepareUpgradeMigration()).toMatchObject({
      active: false, phase: 'complete', target: BETA
    })
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).not.toHaveBeenCalled()
    expect(icons.repair).toHaveBeenCalledTimes(1)
    expect((await config()).apps.map(app => app.addonId)).toEqual([
      undefined, 'identityv', 'petitplanet'
    ])
  })

  it('does not repeat discovery or icon repair when the signed 3.1.1 build follows a completed beta.2 batch', async () => {
    await write(join(test.data, 'config.json'), addonConfig())
    await embed(BETA)
    await source('3.1.0')
    await loadService()
    expect(await service.prepareUpgradeMigration()).toMatchObject({ phase: 'complete', target: BETA })
    expect(scan).toHaveBeenCalledTimes(1)
    expect(icons.repair).toHaveBeenCalledTimes(1)

    test.version = '3.1.1'
    await embed('3.1.1')
    await source(BETA, '3.1.1')
    await loadService()
    const signed = await service.prepareUpgradeMigration()
    expect(signed).toMatchObject({ active: false, phase: 'complete', target: '3.1.1' })
    expect(signed.operations?.map(op => [op.id, op.phase])).toEqual([
      ['discover-games', 'done'],
      ['appearance', 'done'],
      ['wallpapers', 'done'],
      ['repair-game-icons', 'done']
    ])
    expect(icons.repair).toHaveBeenCalledTimes(1)
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).toHaveBeenCalledTimes(1)
  })

  it('never fabricates an upgrade batch on a fresh install', async () => {
    await write(join(test.data, 'config.json'), defaultConfig())
    await embed(BETA)
    await loadService()

    expect(await service.prepareUpgradeMigration()).toMatchObject({
      active: false, phase: 'inactive', target: null
    })
    expect(icons.repair).not.toHaveBeenCalled()
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).not.toHaveBeenCalled()
    const files = await fs.readdir(test.data)
    expect(files.some(name => name.startsWith('upgrade-migration'))).toBe(false)
  })
})

describe('resolved journal policy', () => {
  it('stores the inherited baseline definitions so a resumed patch journal is self-describing', async () => {
    await writeFile(join(test.data, 'bg', 'image.png'))
    await write(join(test.data, 'config.json'), defaultConfig([wallpaper('w-image', 'image.png')]))
    await embed(BETA)
    await source('3.0.0')
    await loadService()
    await service.prepareUpgradeMigration()

    const ledger = JSON.parse(await fs.readFile(journalPath(BETA), 'utf8'))
    expect(ledger.policy).toMatchObject({
      schema: 3,
      version: BETA,
      baseline: '3.1.0',
      operations: ['discover-games', 'appearance', 'wallpapers', 'repair-game-icons'],
      appearance: {
        themeId: 'creators.signal-deck',
        sceneAtmosphere: 'creators.signal-deck',
        pageTransitionDirection: 'right',
        launchTransitionDirection: 'down'
      },
      wallpapers: { video: 'single', image: 'smart' }
    })
    expect(ledger.tasks[0].local).toBe(false)
    expect(ledger.tasks[0].outcome).toBe('pending')
  })
})
