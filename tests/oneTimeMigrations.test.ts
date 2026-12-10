import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DEFAULT_PARALLAX } from '@shared/parallax'
import type { OneTimeBatchDescriptor } from '@shared/oneTimeMigrations'

/**
 * Cross-version one-time batches.
 *
 * The introduction is owed to every build strictly newer than 3.0.0 and is
 * stored by stable batch/task identity, not by the running version. A clean
 * install with no upgrade receipt runs it once; later builds never replay it.
 * The historical icon repair is also admitted on first eligible use; its
 * handler is a no-op when no matching legacy entry exists.
 */

vi.setConfig({ testTimeout: 20000 })

const test = vi.hoisted(() => ({ data: '', version: '3.1.3' }))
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
const emptyScan = {
  mode: 'quick' as const,
  candidates: [],
  warnings: [],
  scannedAt: '2026-12-07T00:00:00.000Z'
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

const stableRecipe = JSON.parse(readFileSync(
  join(process.cwd(), 'resources/release-migrations/3.1.0.json'), 'utf8'
))
const beta4Recipe = JSON.parse(readFileSync(
  join(process.cwd(), 'resources/release-migrations/3.1.0-beta.4.json'), 'utf8'
))

let root: string
let service: typeof import('../src/main/services/upgradeMigration')

async function write(path: string, value: unknown): Promise<void> {
  await fs.mkdir(join(path, '..'), { recursive: true })
  await fs.writeFile(path, JSON.stringify(value, null, 2))
}

async function writeFile(path: string, value: string | Buffer = 'fixture'): Promise<void> {
  await fs.mkdir(join(path, '..'), { recursive: true })
  await fs.writeFile(path, value)
}

async function loadService(): Promise<void> {
  vi.resetModules()
  service = await import('../src/main/services/upgradeMigration')
}

function config(wallpapers: unknown[] = [{ id: 'w-image', name: '图片', file: 'image.png' }]): unknown {
  return {
    version: 14,
    launcher: { themeAreas: {}, themeLocks: {}, legacyClickWork: 'starsnow' },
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

async function source(from: string, to = test.version): Promise<void> {
  await write(join(test.data, 'upgrade-source.json'), { schema: 1, from, to, source: 'install' })
}

async function store(): Promise<any> {
  return JSON.parse(await fs.readFile(service.oneTimeStateFile(test.data), 'utf8'))
}

async function seedSettledBatches(): Promise<void> {
  const at = '2026-12-01T00:00:00.000Z'
  await write(service.oneTimeStateFile(test.data), {
    schema: 1,
    batches: {
      'introduction-3.1': {
        startedBy: '3.1.3',
        startedAt: at,
        completedBy: '3.1.3',
        completedAt: at,
        tasks: {
          'discover-games': {
            phase: 'done', attempts: 1, message: '', reviewed: true, completedAt: at
          },
          appearance: { phase: 'done', attempts: 1, message: '', completedAt: at },
          wallpapers: {
            phase: 'done', attempts: 1, message: '', initialized: true, completedAt: at
          }
        }
      },
      'icon-repair-3.1.1': {
        startedBy: '3.1.3',
        startedAt: at,
        completedBy: '3.1.3',
        completedAt: at,
        tasks: {
          'repair-game-icons': {
            phase: 'done', attempts: 1, message: '', completedAt: at
          }
        }
      }
    }
  })
}

async function seedCompletedIntroduction(): Promise<void> {
  const at = '2026-12-01T00:00:00.000Z'
  await write(service.oneTimeStateFile(test.data), {
    schema: 1,
    batches: {
      'introduction-3.1': {
        startedBy: '3.1.3',
        startedAt: at,
        completedBy: '3.1.3',
        completedAt: at,
        tasks: {
          'discover-games': {
            phase: 'done', attempts: 1, message: '', reviewed: true, completedAt: at
          },
          appearance: { phase: 'done', attempts: 1, message: '', completedAt: at },
          wallpapers: {
            phase: 'done', attempts: 1, message: '', initialized: true, completedAt: at
          }
        }
      }
    }
  })
}

async function completeWallpapers(): Promise<void> {
  for (let guard = 0; guard < 30; guard++) {
    const task = await service.upgradeMigrationNext()
    if (!task) return
    await service.upgradeMigrationComplete(task.id, [PNG, PNG, PNG], false)
  }
  throw new Error('wallpaper queue did not settle')
}

async function finishRun(): Promise<void> {
  await completeWallpapers()
  await vi.waitFor(async () => {
    expect((await service.upgradeMigrationStatus()).phase).toBe('complete')
  })
}

function operationPhases(state: Awaited<ReturnType<typeof service.prepareUpgradeMigration>>) {
  return state.operations?.map(op => [op.id, op.phase])
}

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'kl-once-migration-'))
  test.data = join(root, 'data')
  test.version = '3.1.3'
  Object.defineProperty(process, 'resourcesPath', {
    configurable: true,
    value: join(root, 'resources')
  })
  await fs.mkdir(join(test.data, 'bg'), { recursive: true })
  await writeFile(join(test.data, 'bg/image.png'))
  await write(join(test.data, 'config.json'), config())
  scan.mockReset()
  scan.mockResolvedValue(emptyScan)
  theme.applyReleaseMigrationTheme.mockReset()
  theme.applyReleaseMigrationTheme.mockResolvedValue(undefined)
  icons.repair.mockReset()
  icons.repair.mockResolvedValue(0)
  await loadService()
})

afterEach(async () => {
  vi.restoreAllMocks()
  Reflect.deleteProperty(process, 'resourcesPath')
  await fs.rm(root, { recursive: true, force: true })
})

describe('first eligible use', () => {
  it('runs the complete introduction on a clean install with no receipt', async () => {
    const started = await service.prepareUpgradeMigration(true)
    expect(started).toMatchObject({ active: true, target: '3.1.3', from: null })
    expect(started.operations?.map(op => op.id)).toEqual([
      'discover-games', 'appearance', 'wallpapers', 'repair-game-icons'
    ])
    // Startup admission and journaling only: the window can open while the
    // renderer owns visible progress. No scan or appearance work happens yet.
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).not.toHaveBeenCalled()

    const first = await service.upgradeMigrationAdvance()
    expect(first.operations?.[0]).toMatchObject({ id: 'discover-games', phase: 'done' })
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).toHaveBeenCalledTimes(1)
    expect(scan).toHaveBeenCalledWith(expect.objectContaining({ mode: 'quick' }))

    // The renderer advances one visible step at a time.
    await service.upgradeMigrationAdvance()
    const advanced = await service.upgradeMigrationAdvance()
    expect(operationPhases(advanced)).toEqual([
      ['discover-games', 'done'],
      ['appearance', 'done'],
      ['wallpapers', 'running'],
      // The icon repair batch follows the introduction batch; starting the
      // renderer-owned wallpaper queue does not block it.
      ['repair-game-icons', 'done']
    ])
    expect(theme.applyReleaseMigrationTheme).toHaveBeenCalledTimes(1)

    await finishRun()
    const saved = await store()
    expect(saved.batches['introduction-3.1']).toMatchObject({
      completedBy: '3.1.3',
      tasks: {
        'discover-games': { phase: 'done' },
        appearance: { phase: 'done' },
        wallpapers: { phase: 'done' }
      }
    })
    // A clean install has no historical entry to repair: the admissible task
    // calls the handler once and the handler itself is a no-op.
    expect(saved.batches['icon-repair-3.1.1']).toMatchObject({
      completedBy: '3.1.3',
      tasks: { 'repair-game-icons': { phase: 'done', attempts: 1 } }
    })
    expect(icons.repair).toHaveBeenCalledTimes(1)

    theme.applyReleaseMigrationTheme.mockClear()
    scan.mockClear()
    await loadService()
    expect(await service.prepareUpgradeMigration()).toMatchObject({
      active: false, phase: 'complete', target: '3.1.3'
    })
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).not.toHaveBeenCalled()
  })

  it('applies once across a version jump and later restarts', async () => {
    await finishRun()
    const before = await store()
    theme.applyReleaseMigrationTheme.mockClear()
    scan.mockClear()

    test.version = '3.2.0'
    await loadService()
    expect(await service.prepareUpgradeMigration()).toMatchObject({
      active: false, phase: 'inactive', target: null
    })
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).not.toHaveBeenCalled()
    expect(await store()).toEqual(before)
  })

  it('runs once when an upgrade lands in the eligible window', async () => {
    await source('3.0.0')
    const started = await service.prepareUpgradeMigration()
    expect(started).toMatchObject({ active: true, target: '3.1.3', from: '3.0.0' })

    await finishRun()
    const saved = await store()
    expect(saved.batches['introduction-3.1'].completedBy).toBe('3.1.3')
    // A direct 3.0 upgrade is also inside the icon repair first-use window.
    expect(saved.batches['icon-repair-3.1.1'].completedBy).toBe('3.1.3')

    // The next upgrade is a new receipt but every task is settled, so nothing
    // is replayed and the repair batch is not reopened.
    theme.applyReleaseMigrationTheme.mockClear()
    scan.mockClear()
    icons.repair.mockClear()
    test.version = '3.2.0'
    await source('3.1.3', '3.2.0')
    await loadService()
    const next = await service.prepareUpgradeMigration()
    expect(next).toMatchObject({ active: false, phase: 'inactive', target: null })
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).not.toHaveBeenCalled()
    expect(icons.repair).not.toHaveBeenCalled()
  })

  it('does not start on or before 3.0.0', async () => {
    test.version = '3.0.0'
    await loadService()
    expect(await service.prepareUpgradeMigration()).toMatchObject({
      active: false, phase: 'inactive', target: null
    })
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).not.toHaveBeenCalled()
    await expect(fs.access(service.oneTimeStateFile(test.data)))
      .rejects.toMatchObject({ code: 'ENOENT' })
  })
})

describe('per-task windows in one batch', () => {
  it('admits future tasks only when their own window starts', async () => {
    // The real introduction is already settled; this test is only about the
    // independent windows of the dynamically added batch below.
    await seedSettledBatches()
    const shared = await import('@shared/oneTimeMigrations')
    ;(shared.ONE_TIME_BATCHES as OneTimeBatchDescriptor[]).push({
      id: 'windowed-two-step',
      tasks: [
        {
          operation: 'discover-games',
          when: { kind: 'first-eligible-use', start: '3.1.0', end: '3.1.0' }
        },
        { operation: 'appearance', when: { kind: 'first-eligible-use', start: '3.2.0' } }
      ]
    })

    test.version = '3.1.0'
    const first = await service.prepareUpgradeMigration()
    expect(first.operations?.map(op => [op.id, op.phase])).toEqual([
      ['discover-games', 'done']
    ])
    let saved = await store()
    expect(saved.batches['windowed-two-step']).toMatchObject({
      completedAt: null,
      tasks: { 'discover-games': { phase: 'done' } }
    })
    expect(saved.batches['windowed-two-step'].tasks.appearance).toBeUndefined()
    expect(scan).toHaveBeenCalledTimes(1)

    // A later build enters only the second task's window. The first task stays
    // settled, the batch is not considered globally done early, and the new
    // task now activates.
    test.version = '3.2.0'
    const second = await service.prepareUpgradeMigration()
    expect(second.operations?.map(op => [op.id, op.phase])).toEqual([
      ['discover-games', 'done'],
      ['appearance', 'done']
    ])
    expect(theme.applyReleaseMigrationTheme).toHaveBeenCalledTimes(1)
    expect(scan).toHaveBeenCalledTimes(1)
    saved = await store()
    expect(saved.batches['windowed-two-step'].completedBy).toBe('3.2.0')
    expect(saved.batches['windowed-two-step'].tasks['discover-games'].attempts).toBe(1)
  })

  it('resumes a started task after its own upper bound has passed', async () => {
    await seedSettledBatches()
    const shared = await import('@shared/oneTimeMigrations')
    ;(shared.ONE_TIME_BATCHES as OneTimeBatchDescriptor[]).push({
      id: 'windowed-expired',
      tasks: [{
        operation: 'appearance',
        when: { kind: 'first-eligible-use', start: '3.1.0', end: '3.1.0' }
      }]
    })

    test.version = '3.1.0'
    theme.applyReleaseMigrationTheme.mockRejectedValueOnce(new Error('theme interrupted'))
    const failed = await service.prepareUpgradeMigration()
    expect(failed).toMatchObject({
      active: true,
      fatalError: expect.stringContaining('theme interrupted')
    })
    let saved = await store()
    expect(saved.batches['windowed-expired'].tasks.appearance).toMatchObject({
      phase: 'failed',
      attempts: 1,
      activatedAt: expect.any(String)
    })

    // Simulate the durable checkpoint of an interrupted pending item, then run
    // a build that is outside [3.1.0, 3.1.0]. The attempt count and activation
    // must survive instead of restarting from zero.
    saved.batches['windowed-expired'].tasks.appearance.phase = 'pending'
    saved.batches['windowed-expired'].tasks.appearance.message = ''
    saved.batches['windowed-expired'].tasks.appearance.completedAt = null
    delete saved.fatalError
    await write(service.oneTimeStateFile(test.data), saved)

    test.version = '3.2.0'
    const resumed = await service.prepareUpgradeMigration()
    expect(resumed).toMatchObject({ active: false, phase: 'complete' })
    expect(theme.applyReleaseMigrationTheme).toHaveBeenCalledTimes(2)
    saved = await store()
    expect(saved.batches['windowed-expired']).toMatchObject({
      completedBy: '3.2.0',
      tasks: { appearance: { phase: 'done', attempts: 2 } }
    })
  })
})

describe('interruption and durable identity', () => {
  it('keeps completed items and the appearance across a crash, then does not repeat', async () => {
    await write(join(test.data, 'config.json'), config([
      { id: 'w-one', name: '一', file: 'image.png' },
      { id: 'w-two', name: '二', file: 'image.png' }
    ]))
    await service.prepareUpgradeMigration()
    const handed = await service.upgradeMigrationNext()
    // The item was handed to the renderer but not completed before the crash.
    expect(handed?.attempts).toBe(1)
    await loadService()

    theme.applyReleaseMigrationTheme.mockClear()
    scan.mockClear()
    const resumed = await service.prepareUpgradeMigration()
    expect(resumed).toMatchObject({ active: true, target: '3.1.3', pending: 2, done: 0 })
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).not.toHaveBeenCalled()

    // The attempted count must survive so a crash loop is bounded.
    const retried = await service.upgradeMigrationNext()
    expect(retried?.attempts).toBe(2)
    await service.upgradeMigrationComplete(retried!.id, [PNG, PNG, PNG], false)
    await finishRun()
    const saved = await store()
    expect(saved.batches['introduction-3.1'].tasks.wallpapers.tasks
      .map((task: { outcome: string }) => task.outcome)).toEqual(['done', 'done'])
    expect(saved.lastRun.version).toBe('3.1.3')

    await loadService()
    expect(await service.prepareUpgradeMigration()).toMatchObject({
      active: false, phase: 'complete'
    })
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).not.toHaveBeenCalled()
  })
})

describe('legacy evidence', () => {
  it('treats a genuine completed introduction ledger as coverage without a receipt', async () => {
    await write(join(test.data, 'upgrade-migration-3.1.0.json'), {
      schema: 1,
      target: '3.1.0',
      from: '3.0.0',
      source: 'install',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-02T00:00:00.000Z',
      phase: 'complete',
      appearanceDone: true,
      fatalError: null,
      policy: stableRecipe,
      tasks: [],
      operations: [
        { id: 'discover-games', phase: 'done', attempts: 1, message: '', reviewed: true },
        { id: 'appearance', phase: 'done', attempts: 1, message: '' },
        { id: 'wallpapers', phase: 'done', attempts: 1, message: '', initialized: true }
      ]
    })
    await loadService()
    expect(await service.prepareUpgradeMigration()).toMatchObject({
      active: false, phase: 'complete'
    })
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).not.toHaveBeenCalled()
    // The introduction is already covered; only the first-use icon repair is
    // still admissible, and it runs once.
    expect(icons.repair).toHaveBeenCalledTimes(1)
    expect((await store()).batches['introduction-3.1'].completedAt).toBeTruthy()
    expect((await store()).batches['icon-repair-3.1.1'].completedAt).toBeTruthy()
  })

  it('completes only the missing appearance from a completed beta ledger', async () => {
    await write(join(test.data, 'upgrade-migration-3.1.0-beta.4.json'), {
      schema: 1,
      target: '3.1.0-beta.4',
      from: '3.1.0-beta.3',
      source: 'install',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-02T00:00:00.000Z',
      phase: 'complete',
      appearanceDone: false,
      fatalError: null,
      policy: beta4Recipe,
      tasks: [{
        id: 'beta-task',
        appId: 'app-1',
        appName: '测试应用',
        wallpaperId: 'w-image',
        wallpaperName: '图片',
        file: 'image.png',
        kind: 'image',
        local: true,
        outcome: 'done',
        attempts: 1,
        error: null,
        completedAt: '2026-12-02T00:00:00.000Z'
      }],
      operations: [
        { id: 'discover-games', phase: 'done', attempts: 1, message: '', reviewed: true },
        { id: 'wallpapers', phase: 'done', attempts: 1, message: '', initialized: true }
      ]
    })
    await loadService()
    const state = await service.prepareUpgradeMigration()
    expect(state).toMatchObject({ active: false, phase: 'complete', target: '3.1.3', from: null })
    expect(operationPhases(state)).toEqual([
      ['discover-games', 'done'],
      ['appearance', 'done'],
      ['wallpapers', 'done'],
      ['repair-game-icons', 'done']
    ])
    expect(theme.applyReleaseMigrationTheme).toHaveBeenCalledTimes(1)
    expect(scan).not.toHaveBeenCalled()
    // The beta ledger covered only the introduction; the first-use icon repair
    // is still admitted and runs once.
    expect(icons.repair).toHaveBeenCalledTimes(1)
  })

  it('preserves partial wallpaper work from a running beta ledger', async () => {
    await write(join(test.data, 'upgrade-migration-3.1.0-beta.4.json'), {
      schema: 1,
      target: '3.1.0-beta.4',
      from: '3.1.0-beta.3',
      source: 'install',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-02T00:00:00.000Z',
      phase: 'running',
      appearanceDone: false,
      fatalError: null,
      policy: beta4Recipe,
      tasks: [{
        id: 'pending-beta-task',
        appId: 'app-1',
        appName: '测试应用',
        wallpaperId: 'w-image',
        wallpaperName: '图片',
        file: 'image.png',
        kind: 'image',
        local: false,
        outcome: 'pending',
        attempts: 1,
        error: null,
        completedAt: null
      }],
      operations: [
        { id: 'discover-games', phase: 'done', attempts: 1, message: '', reviewed: true },
        { id: 'wallpapers', phase: 'running', attempts: 1, message: '', initialized: true }
      ]
    })
    await loadService()
    const state = await service.prepareUpgradeMigration()
    expect(state).toMatchObject({ active: true, target: '3.1.3', done: 0, pending: 1 })
    expect(theme.applyReleaseMigrationTheme).toHaveBeenCalledTimes(1)
    expect(scan).not.toHaveBeenCalled()

    const task = await service.upgradeMigrationNext()
    expect(task).toMatchObject({ wallpaperId: 'w-image', attempts: 2 })
    await service.upgradeMigrationComplete(task!.id, [PNG, PNG, PNG], false)
    await vi.waitFor(async () =>
      expect((await service.upgradeMigrationStatus()).phase).toBe('complete'))
  })

  it('does not infer completion from already-imported games alone', async () => {
    const initial = config([]) as any
    initial.apps.push(
      { ...initial.apps[0], id: 'game-1', name: '第五人格', addonId: 'identityv' },
      { ...initial.apps[0], id: 'game-2', name: '小小星球', addonId: 'petitplanet' }
    )
    await write(join(test.data, 'config.json'), initial)
    await loadService()
    const state = await service.prepareUpgradeMigration()
    // No completed ledger proves the batch; installed add-ons are not durable
    // completion evidence, so the real scan still ran and the batch settled.
    expect(state).toMatchObject({ active: false, phase: 'complete', target: '3.1.3' })
    expect(scan).toHaveBeenCalledTimes(1)
    await finishRun()
    expect((await store()).batches['introduction-3.1'].completedAt).toBeTruthy()
  })

  it('does not treat inherited rows of a patch ledger as introduction completion', async () => {
    const resolvedPatch = {
      schema: 3,
      version: '3.1.2',
      baseline: '3.1.0',
      appearance: stableRecipe.appearance,
      wallpapers: stableRecipe.wallpapers,
      operations: ['discover-games', 'appearance', 'wallpapers', 'repair-game-icons']
    }
    await write(join(test.data, 'upgrade-migration-3.1.2.json'), {
      schema: 1,
      target: '3.1.2',
      from: '3.1.0',
      source: 'install',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-02T00:00:00.000Z',
      phase: 'complete',
      appearanceDone: true,
      fatalError: null,
      policy: resolvedPatch,
      tasks: [],
      operations: [
        { id: 'discover-games', phase: 'done', attempts: 1, message: '', reviewed: true },
        { id: 'appearance', phase: 'done', attempts: 1, message: '' },
        { id: 'wallpapers', phase: 'done', attempts: 1, message: '', initialized: true },
        { id: 'repair-game-icons', phase: 'done', attempts: 1, message: '' }
      ]
    })
    await loadService()
    const state = await service.prepareUpgradeMigration()
    expect(state).toMatchObject({ active: true, target: '3.1.3' })
    // Only the still-owed introduction batch is exposed; the patch's own
    // completed repair is retained in the store and is not replayed.
    expect(operationPhases(state)).toEqual([
      ['discover-games', 'done'],
      ['appearance', 'done'],
      ['wallpapers', 'running']
    ])
    // The inherited rows did not prove the introduction, so its current tasks
    // ran; the patch's own repair was kept once.
    expect(theme.applyReleaseMigrationTheme).toHaveBeenCalledTimes(1)
    expect(scan).toHaveBeenCalledTimes(1)
    expect(icons.repair).not.toHaveBeenCalled()
    await finishRun()
    expect((await store()).batches['icon-repair-3.1.1'].completedAt).toBeTruthy()
  })

  it('preserves genuinely completed inherited work from a direct 3.0 patch ledger', async () => {
    const resolvedPatch = {
      schema: 3,
      version: '3.1.2',
      baseline: '3.1.0',
      appearance: stableRecipe.appearance,
      wallpapers: stableRecipe.wallpapers,
      operations: ['discover-games', 'appearance', 'wallpapers', 'repair-game-icons']
    }
    await write(join(test.data, 'upgrade-migration-3.1.2.json'), {
      schema: 1,
      target: '3.1.2',
      from: '3.0.0',
      source: 'install',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-02T00:00:00.000Z',
      phase: 'complete',
      appearanceDone: true,
      fatalError: null,
      policy: resolvedPatch,
      tasks: [{
        id: 'done-patch-task',
        appId: 'app-1',
        appName: '测试应用',
        wallpaperId: 'w-image',
        wallpaperName: '图片',
        file: 'image.png',
        kind: 'image',
        local: false,
        outcome: 'done',
        attempts: 1,
        error: null,
        completedAt: '2026-12-02T00:00:00.000Z'
      }],
      operations: [
        {
          id: 'discover-games',
          phase: 'done',
          attempts: 1,
          message: '快速查找完成，没有需要导入的游戏',
          result: emptyScan,
          reviewed: false
        },
        { id: 'appearance', phase: 'done', attempts: 1, message: '应用升级外观' },
        {
          id: 'wallpapers',
          phase: 'done',
          attempts: 1,
          message: '迁移壁纸',
          initialized: true
        },
        { id: 'repair-game-icons', phase: 'done', attempts: 1, message: '无需修复游戏图标或进程监控' }
      ]
    })
    await loadService()
    const state = await service.prepareUpgradeMigration()
    expect(state).toMatchObject({ active: false, phase: 'inactive' })
    // A direct 3.0 jump really ran every inherited row, so nothing is replayed.
    expect(scan).not.toHaveBeenCalled()
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(icons.repair).not.toHaveBeenCalled()
    const saved = await store()
    expect(saved.batches['introduction-3.1']).toMatchObject({
      completedAt: expect.any(String),
      tasks: {
        'discover-games': { phase: 'done', reviewed: true },
        appearance: { phase: 'done' },
        wallpapers: { phase: 'done', initialized: true }
      }
    })
    expect(saved.batches['icon-repair-3.1.1'].completedAt).toBeTruthy()
  })

  it('preserves a real partial inherited queue from a direct 3.0 patch ledger', async () => {
    const resolvedPatch = {
      schema: 3,
      version: '3.1.2',
      baseline: '3.1.0',
      appearance: stableRecipe.appearance,
      wallpapers: stableRecipe.wallpapers,
      operations: ['discover-games', 'appearance', 'wallpapers', 'repair-game-icons']
    }
    await write(join(test.data, 'upgrade-migration-3.1.2.json'), {
      schema: 1,
      target: '3.1.2',
      from: '3.0.0',
      source: 'install',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-02T00:00:00.000Z',
      phase: 'running',
      appearanceDone: true,
      fatalError: null,
      policy: resolvedPatch,
      tasks: [{
        id: 'pending-patch-task',
        appId: 'app-1',
        appName: '测试应用',
        wallpaperId: 'w-image',
        wallpaperName: '图片',
        file: 'image.png',
        kind: 'image',
        local: false,
        outcome: 'pending',
        attempts: 1,
        error: null,
        completedAt: null
      }],
      operations: [
        {
          id: 'discover-games',
          phase: 'done',
          attempts: 1,
          message: '快速查找完成，没有需要导入的游戏',
          result: emptyScan,
          reviewed: true
        },
        { id: 'appearance', phase: 'done', attempts: 1, message: '应用升级外观' },
        {
          id: 'wallpapers',
          phase: 'running',
          attempts: 1,
          message: '迁移壁纸',
          initialized: true
        },
        { id: 'repair-game-icons', phase: 'pending', attempts: 0, message: '' }
      ]
    })
    await loadService()
    const state = await service.prepareUpgradeMigration()
    expect(state).toMatchObject({ active: true, target: '3.1.3', done: 0, pending: 1 })
    // Completed discovery/appearance are inherited; the named queue is kept.
    expect(scan).not.toHaveBeenCalled()
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    // The planned-but-never-started repair row is not inherited evidence, but
    // the first-use window is open, so it is admitted and waits behind the
    // still-running introduction queue.
    expect(icons.repair).not.toHaveBeenCalled()

    let saved = await store()
    expect(saved.batches['icon-repair-3.1.1'].tasks['repair-game-icons']).toMatchObject({
      phase: 'pending',
      attempts: 0,
      activatedAt: expect.any(String)
    })
    const batch = saved.batches['introduction-3.1']
    expect(batch.tasks['discover-games']).toMatchObject({ phase: 'done', reviewed: true })
    expect(batch.tasks.appearance).toMatchObject({ phase: 'done' })
    expect(batch.tasks.wallpapers).toMatchObject({ phase: 'running', initialized: true })
    expect(batch.tasks.wallpapers.tasks[0]).toMatchObject({
      id: 'pending-patch-task',
      wallpaperId: 'w-image',
      outcome: 'pending',
      attempts: 1
    })

    const task = await service.upgradeMigrationNext()
    expect(task).toMatchObject({ id: 'pending-patch-task', attempts: 2 })
    await service.upgradeMigrationComplete(task!.id, [PNG, PNG, PNG], false)
    await vi.waitFor(async () =>
      expect((await service.upgradeMigrationStatus()).phase).toBe('complete'))
    saved = await store()
    expect(saved.batches['icon-repair-3.1.1']).toMatchObject({
      completedBy: '3.1.3',
      tasks: { 'repair-game-icons': { phase: 'done', attempts: 1 } }
    })
    expect(icons.repair).toHaveBeenCalledTimes(1)
  })

  it('refuses to apply over an unreadable legacy ledger', async () => {
    const journal = join(test.data, 'upgrade-migration-3.1.0-beta.4.json')
    await fs.mkdir(journal)
    // The ledger is old enough to be attributable, so its unreadable path must
    // block rather than being skipped as a newer-source leftover.
    await source('3.1.2')
    await loadService()
    const state = await service.prepareUpgradeMigration()
    expect(state).toMatchObject({
      active: true,
      canRetry: true,
      fatalError: expect.stringContaining('不可读')
    })
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    await expect(fs.access(join(test.data, 'upgrade-source.json'))).resolves.toBeUndefined()
  })
})

describe('icon repair first eligible use', () => {
  it('runs the repair once on a clean eligible build and never replays it', async () => {
    await seedCompletedIntroduction()
    test.version = '3.2.0'
    await loadService()

    const started = await service.prepareUpgradeMigration()
    expect(operationPhases(started)).toEqual([['repair-game-icons', 'done']])
    expect(icons.repair).toHaveBeenCalledTimes(1)
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).not.toHaveBeenCalled()

    test.version = '3.3.0'
    await source('3.2.0', '3.3.0')
    await loadService()
    expect(await service.prepareUpgradeMigration()).toMatchObject({
      active: false, phase: 'inactive'
    })
    expect(icons.repair).toHaveBeenCalledTimes(1)
  })

  it('does not revive a completed repair batch when the receipt disappears', async () => {
    await seedCompletedIntroduction()
    test.version = '3.2.0'
    await source('3.1.0', '3.2.0')
    await loadService()
    await service.prepareUpgradeMigration()
    expect(icons.repair).toHaveBeenCalledTimes(1)

    // The admission was first-eligible-use, so a completed row stays settled
    // even without the upgrade receipt.
    await fs.rm(join(test.data, 'upgrade-source.json'), { force: true })
    await loadService()
    expect(await service.prepareUpgradeMigration()).toMatchObject({
      active: false, phase: 'complete'
    })
    expect(icons.repair).toHaveBeenCalledTimes(1)
  })

  it('resumes a pending task after a later build leaves its first-use window', async () => {
    await seedCompletedIntroduction()
    test.version = '3.2.0'
    await source('3.1.0', '3.2.0')
    icons.repair.mockRejectedValueOnce(new Error('transient icon failure'))
    await loadService()
    const failed = await service.prepareUpgradeMigration()
    expect(failed).toMatchObject({
      active: true,
      fatalError: expect.stringContaining('transient icon failure')
    })
    const saved = await store()
    const record = saved.batches['icon-repair-3.1.1'].tasks['repair-game-icons']
    expect(record).toMatchObject({
      phase: 'failed',
      attempts: 1,
      activatedAt: expect.any(String)
    })

    // Simulate the journal of an interrupted pending item: it was actually
    // admitted (attempt counted) but no handler result was written. The next
    // build is outside the first-use admission check (no receipt), yet the
    // durable row must resume without resetting attempts.
    record.phase = 'pending'
    record.attempts = 1
    record.message = ''
    record.completedAt = null
    delete saved.fatalError
    await write(service.oneTimeStateFile(test.data), saved)
    await fs.rm(join(test.data, 'upgrade-source.json'), { force: true })

    test.version = '3.3.0'
    await loadService()
    const resumed = await service.prepareUpgradeMigration()
    expect(resumed).toMatchObject({ active: false, phase: 'complete', target: '3.3.0' })
    expect(icons.repair).toHaveBeenCalledTimes(2)
    const final = await store()
    expect(final.batches['icon-repair-3.1.1']).toMatchObject({
      completedBy: '3.3.0',
      tasks: {
        'repair-game-icons': { phase: 'done', attempts: 2 }
      }
    })
  })
})

describe('storage safety', () => {
  it('refuses an unreadable stable store instead of replaying the batch', async () => {
    const file = service.oneTimeStateFile(test.data)
    await fs.writeFile(file, '{not-json')
    const blocked = await service.prepareUpgradeMigration()
    expect(blocked).toMatchObject({
      active: true,
      canRetry: true,
      fatalError: expect.stringContaining('无法读取一次性迁移记录')
    })
    expect(await fs.readFile(file, 'utf8')).toBe('{not-json')
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()

    await fs.rm(file)
    await loadService()
    const retried = await service.prepareUpgradeMigration()
    expect(retried).toMatchObject({ active: true })
  })
})

describe('wallpaper checkpoints', () => {
  it('settles a durable single-depth decision after a crash before its config write', async () => {
    await service.prepareUpgradeMigration()
    const task = await service.upgradeMigrationNext()
    const saved = await store()
    const item = saved.batches['introduction-3.1'].tasks.wallpapers.tasks
      .find((entry: { id: string }) => entry.id === task!.id)
    item.singleReason = 'no-subject'
    item.outcome = 'running'
    await write(service.oneTimeStateFile(test.data), saved)

    await loadService()
    expect(await service.prepareUpgradeMigration()).toMatchObject({
      active: false, phase: 'complete', done: 1
    })
    const current = JSON.parse(await fs.readFile(join(test.data, 'config.json'), 'utf8'))
    expect(current.apps[0].wallpapers[0].depth).toMatchObject({ settings: { mode: 'single' } })
    expect(current.apps[0].wallpapers[0].depth.layers).toBeUndefined()
    const recovered = (await store()).batches['introduction-3.1'].tasks.wallpapers.tasks[0]
    expect(recovered).toMatchObject({
      outcome: 'done', error: null, singleReason: 'no-subject'
    })
  })

  it('reconciles a one-layer write that committed before the store checkpoint', async () => {
    await service.prepareUpgradeMigration()
    const task = await service.upgradeMigrationNext()
    const saved = await store()
    const item = saved.batches['introduction-3.1'].tasks.wallpapers.tasks
      .find((entry: { id: string }) => entry.id === task!.id)
    item.singleReason = 'no-subject'
    item.outcome = 'running'
    await write(service.oneTimeStateFile(test.data), saved)
    const current = JSON.parse(await fs.readFile(join(test.data, 'config.json'), 'utf8'))
    current.apps[0].wallpapers[0].depth = {
      settings: { ...DEFAULT_PARALLAX, mode: 'single' }
    }
    await write(join(test.data, 'config.json'), current)

    await loadService()
    expect(await service.prepareUpgradeMigration()).toMatchObject({
      active: false, phase: 'complete', done: 1
    })
    expect((await store()).batches['introduction-3.1'].tasks.wallpapers.tasks[0])
      .toMatchObject({ outcome: 'done', singleReason: 'no-subject' })
  })

  it('marks a removed wallpaper file as skipped instead of hanging', async () => {
    await write(join(test.data, 'config.json'), config([
      { id: 'w-missing', name: '已删除', file: 'missing.png' }
    ]))
    await loadService()
    const started = await service.prepareUpgradeMigration()
    expect(started).toMatchObject({ pending: 0, failed: 1, canFinish: true })
    const finished = await service.upgradeMigrationFinish()
    expect(finished).toMatchObject({ active: false, phase: 'complete', skipped: 1 })
    expect((await store()).batches['introduction-3.1'].tasks.wallpapers.tasks[0])
      .toMatchObject({ outcome: 'skipped' })
  })

  it('bounds a repeatedly crashing item and keeps the attempt count', async () => {
    for (let attempt = 1; attempt <= 3; attempt++) {
      await service.prepareUpgradeMigration()
      const task = await service.upgradeMigrationNext()
      expect(task?.attempts).toBe(attempt)
      expect(task).not.toBeNull()
      await loadService()
    }
    await service.prepareUpgradeMigration()
    expect(await service.upgradeMigrationNext()).toBeNull()
    const saved = (await store()).batches['introduction-3.1'].tasks.wallpapers.tasks[0]
    expect(saved).toMatchObject({ outcome: 'failed', attempts: 3 })
    expect(await service.upgradeMigrationStatus()).toMatchObject({ canFinish: true, failed: 1 })
  })

  it('re-queues an item left running by a reloaded renderer', async () => {
    await service.prepareUpgradeMigration()
    const first = await service.upgradeMigrationNext()
    const released = await service.upgradeMigrationRelease()
    expect(released.pending).toBe(1)
    const again = await service.upgradeMigrationNext()
    expect(again).toMatchObject({ id: first!.id, attempts: 2 })
  })
})

describe('legacy no-subject repair', () => {
  async function legacyNoSubjectJournal(
    target: string,
    error: string,
    options: { depth?: unknown; updatedAt?: string } = {}
  ): Promise<void> {
    await write(join(test.data, 'upgrade-migration-' + target + '.json'), {
      schema: 1,
      target,
      from: '3.1.0-beta.4',
      source: 'install',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-02T00:00:00.000Z',
      phase: 'complete',
      appearanceDone: false,
      fatalError: null,
      policy: { ...beta4Recipe, version: target },
      tasks: [{
        id: 'legacy-task',
        appId: 'app-1',
        appName: '测试应用',
        wallpaperId: 'w-image',
        wallpaperName: '图片',
        file: 'image.png',
        kind: 'image',
        local: false,
        outcome: 'skipped',
        attempts: 3,
        error,
        completedAt: '2026-12-02T00:00:00.000Z'
      }],
      operations: [
        { id: 'discover-games', phase: 'done', attempts: 1, message: '', reviewed: true },
        { id: 'wallpapers', phase: 'done', attempts: 1, message: '', initialized: true }
      ]
    })
    const current = JSON.parse(await fs.readFile(join(test.data, 'config.json'), 'utf8'))
    if (options.depth) current.apps[0].wallpapers[0].depth = options.depth
    if (options.updatedAt) current.apps[0].updatedAt = options.updatedAt
    await write(join(test.data, 'config.json'), current)
    await loadService()
  }

  it('settles an exact legacy no-subject skip as one-layer depth', async () => {
    await legacyNoSubjectJournal('3.1.0-beta.5', '未能识别出壁纸主体，可能画面过于模糊')
    await service.prepareUpgradeMigration()
    const current = JSON.parse(await fs.readFile(join(test.data, 'config.json'), 'utf8'))
    expect(current.apps[0].wallpapers[0].depth).toMatchObject({ settings: { mode: 'single' } })
    expect(current.apps[0].wallpapers[0].depth.layers).toBeUndefined()
  })

  it('does not overwrite manual layers or a technical skip', async () => {
    await legacyNoSubjectJournal('3.1.0-beta.5', '未能识别出壁纸主体，可能画面过于模糊', {
      depth: {
        settings: { ...DEFAULT_PARALLAX, mode: 'smart' },
        layers: { front: 'front.png', back: 'back.png', mask: 'mask.png' }
      }
    })
    await service.prepareUpgradeMigration()
    let current = JSON.parse(await fs.readFile(join(test.data, 'config.json'), 'utf8'))
    expect(current.apps[0].wallpapers[0].depth).toMatchObject({
      settings: { mode: 'smart' },
      layers: { front: 'front.png', back: 'back.png', mask: 'mask.png' }
    })

    await fs.rm(join(test.data, 'upgrade-migration-3.1.0-beta.5.json'))
    await fs.rm(service.oneTimeStateFile(test.data))
    await legacyNoSubjectJournal('3.1.0-beta.6', '显卡暂时不可用', {
      depth: { settings: { ...DEFAULT_PARALLAX, mode: 'off' } }
    })
    await service.prepareUpgradeMigration()
    current = JSON.parse(await fs.readFile(join(test.data, 'config.json'), 'utf8'))
    expect(current.apps[0].wallpapers[0].depth).toMatchObject({ settings: { mode: 'off' } })
  })
})

describe('shared first-use discovery', () => {
  it('uses one scan and one review for a fresh introduction', async () => {
    scan.mockResolvedValue({ ...emptyScan, candidates: [candidate] })
    const boot = await import('../src/main/services/bootDiscovery')
    await boot.markFirstUseEligibility(true)
    const started = await service.prepareUpgradeMigration()
    expect(started.operation).toBe('discover-games')
    expect(started.operations?.[0]).toMatchObject({
      phase: 'running', reviewed: false, result: { candidates: [candidate] }
    })
    expect(scan).toHaveBeenCalledTimes(1)
    expect(JSON.parse(await fs.readFile(
      join(test.data, 'first-use-discovery.json'), 'utf8'
    ))).toMatchObject({ phase: 'ready', reviewed: false })

    const reviewed = await service.upgradeMigrationAction('discover-games', 'reviewed')
    expect(reviewed.operations?.[0]).toMatchObject({ phase: 'done', reviewed: true })
    expect(JSON.parse(await fs.readFile(
      join(test.data, 'first-use-discovery.json'), 'utf8'
    ))).toMatchObject({ phase: 'done', reviewed: true })

    // The welcome card must not start a second lookup for the same profile.
    expect(await boot.prepareBootDiscovery(false)).toMatchObject({
      active: false, phase: 'inactive'
    })
    expect(scan).toHaveBeenCalledTimes(1)
  })

  it('settles a fresh receipt when the store already proves discovery', async () => {
    await write(service.oneTimeStateFile(test.data), {
      schema: 1,
      batches: {
        'introduction-3.1': {
          startedBy: '3.1.3',
          startedAt: '2026-12-01T00:00:00.000Z',
          completedBy: null,
          completedAt: null,
          tasks: {
            'discover-games': {
              phase: 'done',
              attempts: 1,
              message: '',
              reviewed: true,
              completedAt: '2026-12-01T00:00:00.000Z'
            }
          }
        }
      }
    })
    await write(join(test.data, 'first-use-discovery.json'), {
      schema: 1,
      version: '3.1.3',
      phase: 'scanning',
      message: '正在核对 Windows 安装记录和常见安装路径…',
      result: null,
      error: null,
      reviewed: false,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z'
    })
    await loadService()
    await service.prepareUpgradeMigration()
    expect(JSON.parse(await fs.readFile(
      join(test.data, 'first-use-discovery.json'), 'utf8'
    ))).toMatchObject({ phase: 'done', reviewed: true })
    expect(scan).not.toHaveBeenCalled()
  })
})
