import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  normalizeUpgradeMigrationPolicy,
  type ReleaseOperation,
  type ReleaseOperationId,
  type UpgradeMigrationJournal,
  type UpgradeMigrationPolicy
} from '@shared/upgradeMigration'

/**
 * 3.1.2 is the next patch batch after the public 3.1.1 release. It inherits the
 * exact signed 3.1.0 introduction (discovery confirmation, Data Hacker
 * appearance and video/image depth) plus the 3.1.1 icon repair, but must reuse
 * the actual prior ledger. A completed 3.1.1/3.1.1-beta.2 batch is not replayed;
 * an interrupted one is resumed; a Beta without any prior receipt still runs
 * work that was never proven done.
 */

vi.setConfig({ testTimeout: 20000 })

const BETA = '3.1.1-beta.2'
const STABLE_311 = '3.1.1'
const STABLE_312 = '3.1.2'
const test = vi.hoisted(() => ({ data: '', resources: '', project: '', version: '3.1.2' }))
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
const candidate = {
  game: 'genshin' as const,
  name: '原神',
  source: 'registry' as const,
  alreadyAdded: false,
  installDirectory: join(String.raw`D:\游戏`, '原神'),
  executablePath: join(String.raw`D:\游戏`, '原神', 'YuanShen.exe'),
  executableName: 'YuanShen.exe',
  marker: 'YuanShen_Data'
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

const stableRecipe = JSON.parse(readFileSync(
  join(process.cwd(), 'resources/release-migrations/3.1.0.json'), 'utf8'
))
const stable311Recipe = JSON.parse(readFileSync(
  join(process.cwd(), 'resources/release-migrations/3.1.1.json'), 'utf8'
))

function resolvedPatch(version: string): UpgradeMigrationPolicy {
  const policy = normalizeUpgradeMigrationPolicy({
    ...stable311Recipe,
    version,
    operations: ['discover-games', 'appearance', 'wallpapers', 'repair-game-icons'],
    appearance: stableRecipe.appearance,
    wallpapers: stableRecipe.wallpapers
  })
  if (!policy) throw new Error(`${version} resolved policy fixture is invalid`)
  return policy
}

const resolvedBeta = resolvedPatch(BETA)
const resolved311 = resolvedPatch(STABLE_311)
const resolved312Beta = resolvedPatch('3.1.2-beta.1')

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
  const directory = join(test.project, 'resources/release-migrations')
  await fs.mkdir(directory, { recursive: true })
  for (const name of ['3.1.0.json', '3.1.1-beta.2.json', '3.1.1.json', '3.1.2.json']) {
    await fs.copyFile(
      join(process.cwd(), 'resources/release-migrations', name),
      join(directory, name)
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

function journalPath(version: string): string {
  return join(test.data, `upgrade-migration-${version}.json`)
}

async function readJournal(version: string): Promise<UpgradeMigrationJournal> {
  return JSON.parse(await fs.readFile(journalPath(version), 'utf8'))
}

async function config(): Promise<any> {
  return JSON.parse(await fs.readFile(join(test.data, 'config.json'), 'utf8'))
}

function defaultConfig(): unknown {
  return {
    version: 14,
    launcher: { themeAreas: { cards: 'starsnow' }, legacyClickWork: 'mitia' },
    apps: [{
      id: 'app-1',
      name: '测试应用',
      wallpapers: [{ id: 'w-image', name: '图片', file: 'image.png' }],
      kevinHud: { enabled: false, metrics: ['fps'] },
      glass: { material: 'mica', blur: 22 },
      themeColor: '#123456',
      launchWork: 'official.classics',
      themeWorkParams: { 'lin.first-snow/transition.launch/direction': 'up' }
    }]
  }
}

function operations(ids: readonly ReleaseOperationId[]): ReleaseOperation[] {
  return ids.map(id => ({
    id,
    phase: 'done',
    attempts: 1,
    message: '',
    ...(id === 'discover-games' ? { reviewed: true } : {}),
    ...(id === 'wallpapers' ? { initialized: true } : {})
  }))
}

function completedJournal(
  target: string,
  from: string,
  policy: UpgradeMigrationPolicy,
  ids: readonly ReleaseOperationId[]
): UpgradeMigrationJournal {
  return {
    schema: 1,
    target,
    from,
    source: 'install',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-05T00:00:00.000Z',
    phase: 'complete',
    appearanceDone: true,
    fatalError: null,
    policy,
    tasks: [],
    operations: operations(ids)
  }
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
  root = await fs.mkdtemp(join(tmpdir(), 'kl-migration-312-'))
  test.data = join(root, 'data')
  test.resources = join(root, 'install/resources')
  test.project = join(root, 'project')
  test.version = STABLE_312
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

describe('3.1.2 build recipe and resolved runtime policy', () => {
  it('packages the exact dependency-only recipe and resolves the inherited 3.1.0 batch', async () => {
    const selected = selectMigrationRecipe(test.project, STABLE_312)
    expect(selected).toMatchObject({
      kind: 'exact',
      source: join(test.project, 'resources/release-migrations/3.1.2.json'),
      policy: {
        schema: 3,
        version: STABLE_312,
        baseline: '3.1.0',
        operations: ['repair-game-icons']
      }
    })
    expect(selected?.policy).not.toHaveProperty('appearance')
    expect(selected?.policy).not.toHaveProperty('wallpapers')
    // The stable exact file is not a shared fallback for its Betas.
    expect(selectMigrationRecipe(test.project, '3.1.2-beta.1')).toBeNull()

    await embed(STABLE_312)
    expect(JSON.parse(await fs.readFile(
      join(test.resources, 'app-3.1.2', 'upgrade-migration.json'), 'utf8'
    ))).toEqual(selected?.policy)

    await write(join(test.data, 'config.json'), defaultConfig())
    await source('3.0.0')
    await loadService()
    const state = await service.prepareUpgradeMigration(true)
    expect(state).toMatchObject({ active: true, target: STABLE_312, from: '3.0.0' })
    expect(state.operations?.map(op => op.id)).toEqual([
      'discover-games', 'appearance', 'wallpapers', 'repair-game-icons'
    ])
    const ledger = await readJournal(STABLE_312)
    expect(ledger.policy).toMatchObject({
      schema: 3,
      version: STABLE_312,
      baseline: '3.1.0',
      operations: ['discover-games', 'appearance', 'wallpapers', 'repair-game-icons'],
      appearance: {
        themeId: 'creators.signal-deck',
        clickWork: 'creators.signal-deck',
        launchWork: 'creators.signal-deck',
        hudSkin: 'creators.signal-deck',
        sceneAtmosphere: 'creators.signal-deck',
        pageTransitionDirection: 'right',
        launchTransitionDirection: 'down'
      },
      wallpapers: { video: 'single', image: 'smart' }
    })
    // initializeOnly only proves the inherited recipe; no work has started.
    expect(ledger.phase).toBe('running')
    expect(ledger.tasks).toEqual([])
  })

  it('rejects a 3.1.2 recipe without the baseline or the icon repair operation', async () => {
    const file = join(test.project, 'resources/release-migrations/3.1.2.json')
    await write(file, { schema: 3, version: STABLE_312, operations: ['repair-game-icons'] })
    expect(() => selectMigrationRecipe(test.project, STABLE_312))
      .toThrow(/必须依赖 3\.1\.0 基础批次/)
    await write(file, {
      schema: 3, version: STABLE_312, baseline: '3.1.0', operations: ['discover-games']
    })
    expect(() => selectMigrationRecipe(test.project, STABLE_312))
      .toThrow(/必须追加 3\.1\.0 之外的批次操作/)
    await write(file, {
      schema: 3, version: STABLE_312, baseline: STABLE_311,
      operations: ['discover-games', 'repair-game-icons']
    })
    expect(() => selectMigrationRecipe(test.project, STABLE_312))
      .toThrow(/不是内置 3\.1\.0 批次/)
  })
})

describe('completed prior batches under 3.1.2', () => {
  it('reuses a completed 3.1.0 baseline and only repairs icons once', async () => {
    await write(join(test.data, 'config.json'), defaultConfig())
    await write(journalPath('3.1.0'), completedJournal(
      '3.1.0', '3.0.0', stableRecipe,
      ['discover-games', 'appearance', 'wallpapers']
    ))
    await embed(STABLE_312)
    await source('3.1.0')
    await loadService()

    const state = await service.prepareUpgradeMigration()
    expect(state).toMatchObject({ active: false, phase: 'complete', target: STABLE_312, from: '3.1.0' })
    expect(state.operations?.map(op => [op.id, op.phase])).toEqual([
      ['discover-games', 'done'],
      ['appearance', 'done'],
      ['wallpapers', 'done'],
      ['repair-game-icons', 'done']
    ])
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).not.toHaveBeenCalled()
    expect(icons.repair).toHaveBeenCalledTimes(1)
    expect((await config()).apps[0]).toMatchObject({
      launchWork: 'official.classics',
      kevinHud: { enabled: false, metrics: ['fps'] }
    })
  })

  it('does not replay a completed public 3.1.1 ledger', async () => {
    await write(join(test.data, 'config.json'), defaultConfig())
    await write(journalPath(STABLE_311), completedJournal(
      STABLE_311, '3.1.0', resolved311,
      ['discover-games', 'appearance', 'wallpapers', 'repair-game-icons']
    ))
    await embed(STABLE_312)
    await source(STABLE_311)
    await loadService()

    const state = await service.prepareUpgradeMigration()
    expect(state).toMatchObject({ active: false, phase: 'complete', target: STABLE_312 })
    expect(state.operations?.every(op => op.phase === 'done')).toBe(true)
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).not.toHaveBeenCalled()
    expect(icons.repair).not.toHaveBeenCalled()
    expect((await config()).apps[0]).toMatchObject({
      launchWork: 'official.classics',
      kevinHud: { enabled: false, metrics: ['fps'] }
    })
  })

  it('does not replay a completed same-release 3.1.2-beta.1 ledger', async () => {
    await write(join(test.data, 'config.json'), defaultConfig())
    await write(journalPath('3.1.2-beta.1'), completedJournal(
      '3.1.2-beta.1', '3.1.0', resolved312Beta,
      ['discover-games', 'appearance', 'wallpapers', 'repair-game-icons']
    ))
    await embed(STABLE_312)
    await source('3.1.2-beta.1')
    await loadService()

    const state = await service.prepareUpgradeMigration()
    expect(state).toMatchObject({ active: false, phase: 'complete', target: STABLE_312 })
    expect(state.operations?.map(op => [op.id, op.phase])).toEqual([
      ['discover-games', 'done'],
      ['appearance', 'done'],
      ['wallpapers', 'done'],
      ['repair-game-icons', 'done']
    ])
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).not.toHaveBeenCalled()
    expect(icons.repair).not.toHaveBeenCalled()
  })

  it('does not revive a stale running 3.1.0 ledger behind a completed patch ledger', async () => {
    await write(join(test.data, 'config.json'), defaultConfig())
    const staleBaseline = completedJournal(
      '3.1.0', '3.0.0', stableRecipe,
      ['discover-games', 'appearance', 'wallpapers']
    )
    staleBaseline.phase = 'running'
    staleBaseline.appearanceDone = false
    staleBaseline.operations = [
      { id: 'discover-games', phase: 'done', attempts: 1, message: '', reviewed: true },
      { id: 'appearance', phase: 'pending', attempts: 0, message: '' },
      { id: 'wallpapers', phase: 'pending', attempts: 0, message: '' }
    ]
    await write(journalPath('3.1.0'), staleBaseline)
    await write(journalPath(BETA), completedJournal(
      BETA, '3.0.0', resolvedBeta,
      ['discover-games', 'appearance', 'wallpapers', 'repair-game-icons']
    ))
    await embed(STABLE_312)
    await source(BETA)
    await loadService()

    const state = await service.prepareUpgradeMigration()
    expect(state).toMatchObject({ active: false, phase: 'complete', target: STABLE_312 })
    expect(state.operations?.every(op => op.phase === 'done')).toBe(true)
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).not.toHaveBeenCalled()
    expect(icons.repair).not.toHaveBeenCalled()
    // History is evidence only; the exact baseline ledger stays untouched.
    expect((await readJournal('3.1.0')).phase).toBe('running')
  })

  it('does not replay a completed exact 3.1.1-beta.2 batch', async () => {
    await write(join(test.data, 'config.json'), defaultConfig())
    test.version = BETA
    await embed(BETA)
    await source('3.0.0', BETA)
    await loadService()
    expect(await service.prepareUpgradeMigration()).toMatchObject({ active: true, target: BETA })
    await completeWallpapers()
    await waitForComplete()
    expect(theme.applyReleaseMigrationTheme).toHaveBeenCalledTimes(1)
    expect(scan).toHaveBeenCalledTimes(1)
    expect(icons.repair).toHaveBeenCalledTimes(1)
    const afterBeta = await config()
    expect((await readJournal(BETA)).phase).toBe('complete')

    test.version = STABLE_312
    await embed(STABLE_312)
    await source(BETA)
    theme.applyReleaseMigrationTheme.mockClear()
    scan.mockClear()
    icons.repair.mockClear()
    await loadService()

    const state = await service.prepareUpgradeMigration()
    expect(state).toMatchObject({ active: false, phase: 'complete', target: STABLE_312, from: BETA })
    expect(state.operations?.map(op => [op.id, op.phase])).toEqual([
      ['discover-games', 'done'],
      ['appearance', 'done'],
      ['wallpapers', 'done'],
      ['repair-game-icons', 'done']
    ])
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).not.toHaveBeenCalled()
    expect(icons.repair).not.toHaveBeenCalled()
    expect(await config()).toEqual(afterBeta)
    expect(await readJournal(STABLE_312)).toMatchObject({
      target: STABLE_312, from: BETA, phase: 'complete'
    })
  })
})

describe('interrupted prior batches and missing receipts', () => {
  it('resumes an interrupted 3.1.1-beta.2 ledger under 3.1.2 without replay', async () => {
    await write(join(test.data, 'config.json'), defaultConfig())
    test.version = BETA
    await embed(BETA)
    await source('3.0.0', BETA)
    await loadService()
    const started = await service.prepareUpgradeMigration()
    expect(started).toMatchObject({ active: true, target: BETA, operation: 'wallpapers' })
    expect(theme.applyReleaseMigrationTheme).toHaveBeenCalledTimes(1)
    expect(scan).toHaveBeenCalledTimes(1)
    const interrupted = await readJournal(BETA)
    expect(interrupted.operations?.map(op => [op.id, op.phase])).toEqual([
      ['discover-games', 'done'],
      ['appearance', 'done'],
      ['wallpapers', 'running'],
      ['repair-game-icons', 'pending']
    ])
    expect(interrupted.tasks).toMatchObject([
      { wallpaperId: 'w-image', outcome: 'pending', attempts: 0 }
    ])

    test.version = STABLE_312
    await embed(STABLE_312)
    await source(BETA)
    theme.applyReleaseMigrationTheme.mockClear()
    scan.mockClear()
    icons.repair.mockClear()
    await loadService()

    const resumed = await service.prepareUpgradeMigration()
    // The unfinished prior batch is continued first, exactly as the existing
    // same-release mechanism does; 3.1.2 then receives a completed receipt.
    expect(resumed).toMatchObject({ active: true, target: BETA, from: '3.0.0' })
    expect(resumed.operations?.map(op => [op.id, op.phase])).toEqual([
      ['discover-games', 'done'],
      ['appearance', 'done'],
      ['wallpapers', 'running'],
      ['repair-game-icons', 'pending']
    ])
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).not.toHaveBeenCalled()
    expect(icons.repair).not.toHaveBeenCalled()

    await completeWallpapers()
    await waitForComplete()
    expect(icons.repair).toHaveBeenCalledTimes(1)
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).not.toHaveBeenCalled()
    expect(await readJournal(STABLE_312)).toMatchObject({
      target: STABLE_312, from: BETA, phase: 'complete'
    })
    expect((await readJournal(STABLE_312)).operations?.map(op => [op.id, op.phase])).toEqual([
      ['discover-games', 'done'],
      ['appearance', 'done'],
      ['wallpapers', 'done'],
      ['repair-game-icons', 'done']
    ])
  })

  it('runs owed 3.1.0 work for a direct beta.2 upgrade with no prior receipt', async () => {
    const initial = defaultConfig() as any
    initial.apps[0].wallpapers.push({ id: 'w-video', name: '视频', file: 'video.webm' })
    await writeFile(join(test.data, 'bg/video.webm'), 'video-fixture')
    await write(join(test.data, 'config.json'), initial)
    scan.mockResolvedValue({ ...completedScan, candidates: [candidate] })
    await embed(STABLE_312)
    await source(BETA)
    await loadService()

    const started = await service.prepareUpgradeMigration()
    expect(started).toMatchObject({ active: true, target: STABLE_312, from: BETA, operation: 'discover-games' })
    expect(started.operations?.[0]).toMatchObject({
      id: 'discover-games', phase: 'running', reviewed: false
    })
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).toHaveBeenCalledTimes(1)

    const reviewed = await service.upgradeMigrationAction('discover-games', 'reviewed')
    expect(reviewed.operations?.map(op => [op.id, op.phase])).toEqual([
      ['discover-games', 'done'],
      ['appearance', 'done'],
      ['wallpapers', 'running'],
      ['repair-game-icons', 'pending']
    ])
    expect(theme.applyReleaseMigrationTheme).toHaveBeenCalledWith(
      'creators.signal-deck', 'creators.signal-deck', 'right'
    )
    expect(icons.repair).not.toHaveBeenCalled()

    await completeWallpapers()
    await waitForComplete()
    expect(icons.repair).toHaveBeenCalledTimes(1)
    const after = await config()
    expect(after.launcher).toMatchObject({ sceneAtmosphere: 'creators.signal-deck', themeAreas: {} })
    expect(after.apps[0]).toMatchObject({
      launchWork: 'creators.signal-deck',
      launchEffect: 'none',
      kevinHud: { enabled: false, skin: 'creators.signal-deck' }
    })
    expect(after.apps[0].themeWorkParams).toMatchObject({
      'lin.first-snow/transition.launch/direction': 'up',
      'creators.signal-deck/transition.launch/direction': 'down'
    })
    expect(after.apps[0].wallpapers.find((item: { id: string }) => item.id === 'w-image')
      .depth.settings.mode).toBe('smart')
    expect(after.apps[0].wallpapers.find((item: { id: string }) => item.id === 'w-video')
      .depth.settings.mode).toBe('single')
  })
})

describe('stable and fresh 3.1.2 profiles', () => {
  it('keeps stable 3.1.1 appearance choices when no prior ledger exists', async () => {
    await write(join(test.data, 'config.json'), defaultConfig())
    await embed(STABLE_312)
    await source(STABLE_311)
    await loadService()

    const state = await service.prepareUpgradeMigration()
    expect(state).toMatchObject({ active: false, phase: 'complete', target: STABLE_312, from: STABLE_311 })
    expect(state.operations?.map(op => [op.id, op.phase])).toEqual([
      ['discover-games', 'done'],
      ['appearance', 'done'],
      ['wallpapers', 'done'],
      ['repair-game-icons', 'done']
    ])
    // The stable path preserves the user's choices; only the one-time lookup
    // and the patch's icon repair run.
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).toHaveBeenCalledTimes(1)
    expect(icons.repair).toHaveBeenCalledTimes(1)
    expect(await config()).toMatchObject({
      launcher: { themeAreas: { cards: 'starsnow' }, legacyClickWork: 'mitia' },
      apps: [{
        launchWork: 'official.classics',
        kevinHud: { enabled: false, metrics: ['fps'] }
      }]
    })
    expect((await config()).apps[0].wallpapers[0].depth).toBeUndefined()
  })

  it('does not start a migration batch for a fresh 3.1.2 install', async () => {
    await write(join(test.data, 'config.json'), defaultConfig())
    await embed(STABLE_312)
    await loadService()

    expect(await service.prepareUpgradeMigration()).toMatchObject({
      active: false, phase: 'inactive', target: null
    })
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).not.toHaveBeenCalled()
    expect(icons.repair).not.toHaveBeenCalled()
    const files = await fs.readdir(test.data)
    expect(files.some(name => name.startsWith('upgrade-migration'))).toBe(false)
  })
})

describe('resume bookkeeping', () => {
  it('keeps a completed exact 3.1.2 ledger inert after restart', async () => {
    await write(join(test.data, 'config.json'), defaultConfig())
    await embed(STABLE_312)
    await source('3.0.0')
    await loadService()
    await service.prepareUpgradeMigration()
    const task = await service.upgradeMigrationNext()
    expect(task).toMatchObject({ wallpaperId: 'w-image' })
    const first = await service.upgradeMigrationComplete(task!.id, [PNG, PNG, PNG], false)
    expect(first.phase).toBe('complete')

    const ledger = await readJournal(STABLE_312)
    expect(ledger.tasks.map(item => [item.outcome, item.attempts])).toEqual([['done', 1]])
    await loadService()
    expect(await service.prepareUpgradeMigration()).toMatchObject({
      active: false, phase: 'complete', target: STABLE_312
    })
    expect(icons.repair).toHaveBeenCalledTimes(1)
  })
})
