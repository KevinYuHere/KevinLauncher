import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { DEFAULT_KEVIN_HUD } from '@shared/kevinHud'
import { DEFAULT_PARALLAX } from '@shared/parallax'
import { validateWallpaperPngLayers } from '../src/main/services/wallpaperLayers'

// The suite runs many real journal/config/bundle writes; avoid a 5 s bound when
// all test files execute in parallel.
vi.setConfig({ testTimeout: 20000 })

/**
 * Regression coverage for the 3.1 migration's build/runtime boundary.
 *
 * The stable 3.1.0 introduction is its own exact ledger: any earlier 3.1.0
 * Beta may have completed or partially finished a different batch, but the
 * stable release starts all three tasks once. Only verified results with the
 * same semantics (for example a complete three-layer image) are reused.
 */

const test = vi.hoisted(() => ({ data: '', resources: '', project: '', version: '3.1.0' }))
const theme = vi.hoisted(() => ({
  applyReleaseMigrationTheme: vi.fn(async (_id: string, _click?: string, _page?: string) => undefined)
}))
const scan = vi.hoisted(() => vi.fn<typeof import('../src/main/services/installedGameScan').scanInstalledGames>())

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

// 1x1 PNG; the real layer validator checks the container only.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)
const stableRecipe = JSON.parse(readFileSync(
  join(process.cwd(), 'resources/release-migrations/3.1.0.json'), 'utf8'
))
const beta4Recipe = JSON.parse(readFileSync(
  join(process.cwd(), 'resources/release-migrations/3.1.0-beta.4.json'), 'utf8'
))
const stableOperations = ['discover-games', 'appearance', 'wallpapers']
const betaOperations = ['discover-games', 'wallpapers']
const completedScan = { mode: 'quick' as const, candidates: [], warnings: [], scannedAt: '2026-12-03T00:00:00.000Z' }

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

async function recipes(): Promise<void> {
  await write(join(test.project, 'resources/release-migrations/3.1.0-beta.4.json'), beta4Recipe)
  await write(join(test.project, 'resources/release-migrations/3.1.0.json'), stableRecipe)
}

/** Copy the build-selected recipe exactly as afterPack embeds it. */
async function embed(version: string) {
  const selected = embedMigrationRecipe(test.project, test.resources, version)
  if (!selected) throw new Error(`no recipe for ${version}`)
  return selected
}

async function source(from: string, to: string): Promise<void> {
  await write(join(test.data, 'upgrade-source.json'), { schema: 1, from, to, source: 'install' })
}

function defaultConfig(image = 'image.png', extra: Record<string, unknown> = {}): unknown {
  return {
    version: 14,
    launcher: { themeAreas: {}, themeLocks: {}, legacyClickWork: 'starsnow' },
    apps: [{
      id: 'app-1',
      name: '测试应用',
      wallpapers: [{ id: 'w-image', name: '图片', file: image }],
      kevinHud: { ...DEFAULT_KEVIN_HUD, enabled: false, metrics: ['fps', 'gpu'] },
      glass: { material: 'mica', blur: 22 },
      themeColor: '#123456',
      autoTheme: false,
      themeWorkParams: { 'lin.first-snow/transition.launch/direction': 'up' },
      ...extra
    }]
  }
}

async function config(): Promise<any> {
  return JSON.parse(await fs.readFile(join(test.data, 'config.json'), 'utf8'))
}

async function loadService(): Promise<void> {
  vi.resetModules()
  service = await import('../src/main/services/upgradeMigration')
}

async function completeWallpapers(): Promise<void> {
  for (let guard = 0; guard < 20; guard++) {
    const task = await service.upgradeMigrationNext()
    if (!task) return
    await service.upgradeMigrationComplete(task.id, [PNG, PNG, PNG], false)
  }
  throw new Error('wallpaper queue did not settle')
}

async function waitForReceiptRemoval(): Promise<void> {
  await vi.waitFor(async () => {
    await expect(fs.access(join(test.data, 'upgrade-source.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
}

async function finishStableImageMigration(
  from: string,
  expected = stableOperations,
  value: unknown = defaultConfig()
) {
  await source(from, '3.1.0')
  await write(join(test.data, 'config.json'), value)
  await loadService()
  const started = await service.prepareUpgradeMigration()
  expect(started).toMatchObject({ active: true, target: '3.1.0', from, operation: 'wallpapers' })
  expect(started.operations?.map(op => op.id)).toEqual(expected)
  await completeWallpapers()
  await vi.waitFor(async () => expect((await service.upgradeMigrationStatus()).phase).toBe('complete'))
  await waitForReceiptRemoval()
  return started
}

/** A real beta4 ledger, as left by the Beta that introduced discovery/depth. */
function beta4Journal(phase: 'running' | 'complete', taskOutcome: 'running' | 'skipped') {
  return {
    schema: 1,
    target: '3.1.0-beta.4',
    from: '3.1.0-beta.3',
    source: 'install',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-03T00:00:00.000Z',
    phase,
    appearanceDone: true,
    fatalError: null,
    policy: beta4Recipe,
    tasks: [{
      id: 'beta-image-task',
      appId: 'app-1',
      appName: '测试应用',
      wallpaperId: 'w-image',
      wallpaperName: '图片',
      file: 'image.png',
      kind: 'image',
      local: false,
      outcome: taskOutcome,
      attempts: 1,
      error: taskOutcome === 'skipped' ? '壁纸处理失败' : null,
      completedAt: taskOutcome === 'skipped' ? '2026-12-03T00:00:00.000Z' : null
    }],
    operations: [
      { id: 'discover-games', phase: 'done', attempts: 1, message: '', reviewed: true },
      { id: 'wallpapers', phase: phase === 'complete' ? 'done' : 'running', attempts: 1, message: '', initialized: true }
    ]
  }
}

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'kl-migration-continuity-'))
  test.data = join(root, 'data')
  test.resources = join(root, 'install/resources')
  test.project = join(root, 'project')
  test.version = '3.1.0'
  Object.defineProperty(process, 'resourcesPath', { configurable: true, value: test.resources })
  theme.applyReleaseMigrationTheme.mockClear()
  scan.mockReset()
  scan.mockResolvedValue(completedScan)
  await fs.mkdir(join(test.data, 'bg'), { recursive: true })
  await fs.mkdir(join(test.resources), { recursive: true })
  await writeFile(join(test.data, 'bg/image.png'))
  await recipes()
})

afterEach(async () => {
  vi.restoreAllMocks()
  Reflect.deleteProperty(process, 'resourcesPath')
  await fs.rm(root, { recursive: true, force: true })
})

describe('build recipe selection', () => {
  it('keeps the exact Beta batch and packages the stable introduction only for 3.1.0', () => {
    const beta4 = selectMigrationRecipe(test.project, '3.1.0-beta.4')
    expect(beta4).toMatchObject({
      kind: 'exact', source: join(test.project, 'resources/release-migrations/3.1.0-beta.4.json'),
      policy: { schema: 3, version: '3.1.0-beta.4', operations: betaOperations }
    })

    const stable = selectMigrationRecipe(test.project, '3.1.0')
    expect(stable).toMatchObject({
      kind: 'exact', source: join(test.project, 'resources/release-migrations/3.1.0.json'),
      policy: { schema: 3, version: '3.1.0', operations: stableOperations }
    })
    expect(stable?.policy.appearance).toMatchObject({
      themeId: 'creators.signal-deck',
      sceneAtmosphere: 'creators.signal-deck',
      pageTransitionDirection: 'right',
      launchTransitionDirection: 'down'
    })

    // A schema-3 stable recipe is never a shared Beta fallback, including
    // arbitrary later Beta numbers.
    for (const beta of ['3.1.0-beta.5', '3.1.0-beta.12', '3.1.0-beta.37']) {
      expect(selectMigrationRecipe(test.project, beta), beta).toBeNull()
    }
    expect(embedMigrationRecipe(test.project, test.resources, '3.1.0-beta.5')).toBeNull()
    expect(selectMigrationRecipe(test.project, '3.2.0')).toBeNull()

    expect(embedMigrationRecipe(test.project, test.resources, '3.1.0')).toMatchObject({ kind: 'exact' })
    expect(JSON.parse(readFileSync(
      join(test.resources, 'app-3.1.0', 'upgrade-migration.json'), 'utf8'
    ))).toEqual(stableRecipe)
  })

  it('lets a later exact recipe override the stable fallback without sharing it further', async () => {
    await write(join(test.project, 'resources/release-migrations/3.1.0-beta.5.json'), {
      ...beta4Recipe,
      version: '3.1.0-beta.5'
    })
    expect(selectMigrationRecipe(test.project, '3.1.0-beta.5')).toMatchObject({
      kind: 'exact',
      policy: { version: '3.1.0-beta.5', operations: betaOperations }
    })
    expect(selectMigrationRecipe(test.project, '3.1.0-beta.6')).toBeNull()
  })

  it('rejects mismatched, incomplete, and malformed stable batches', async () => {
    await write(join(test.project, 'resources/release-migrations/3.1.0-beta.6.json'), {
      ...beta4Recipe,
      version: '3.1.0-beta.5'
    })
    expect(() => selectMigrationRecipe(test.project, '3.1.0-beta.6')).toThrow(/与本次 3\.1\.0-beta\.6 不符/)

    await fs.rm(join(test.project, 'resources/release-migrations/3.1.0-beta.6.json'))
    const incomplete = {
      ...stableRecipe,
      operations: ['discover-games', 'wallpapers'],
      appearance: undefined
    }
    await write(join(test.project, 'resources/release-migrations/3.1.0.json'), incomplete)
    expect(() => selectMigrationRecipe(test.project, '3.1.0')).toThrow(/独立三项完整批次/)

    await write(join(test.project, 'resources/release-migrations/3.1.0.json'), {
      ...stableRecipe,
      appearance: { ...stableRecipe.appearance, pageTransitionDirection: 'sideways' }
    })
    expect(() => selectMigrationRecipe(test.project, '3.1.0')).toThrow(/方向无效/)
  })
})

describe('stable 3.1.0 exact batch', () => {
  it('runs discovery, the current official appearance, and wallpaper depth once on a direct upgrade', async () => {
    await embed('3.1.0')
    const started = await finishStableImageMigration(
      '2.0.5', stableOperations,
      defaultConfig('image.png', {
        themeWorkParams: {
          'lin.first-snow/transition.launch/direction': 'up',
          'creators.signal-deck/transition.launch/direction': 'left'
        }
      })
    )

    expect(started.operations?.map(op => [op.id, op.phase])).toEqual([
      ['discover-games', 'done'], ['appearance', 'done'], ['wallpapers', 'running']
    ])
    expect(theme.applyReleaseMigrationTheme).toHaveBeenCalledTimes(1)
    expect(theme.applyReleaseMigrationTheme).toHaveBeenCalledWith(
      'creators.signal-deck', 'creators.signal-deck', 'right'
    )
    expect(scan).toHaveBeenCalledTimes(1)

    const ledger = JSON.parse(await fs.readFile(
      join(test.data, 'upgrade-migration-3.1.0.json'), 'utf8'
    ))
    expect(ledger).toMatchObject({ target: '3.1.0', from: '2.0.5', phase: 'complete' })
    expect(ledger.operations.map((op: { id: string; phase: string }) => [op.id, op.phase]))
      .toEqual([['discover-games', 'done'], ['appearance', 'done'], ['wallpapers', 'done']])

    const after = await config()
    expect(after.launcher.sceneAtmosphere).toBe('creators.signal-deck')
    expect(after.launcher.themeAreas).toEqual({})
    expect(after.launcher.themeLocks).toEqual({})
    expect(after.launcher.legacyClickWork).toBeUndefined()
    expect(after.apps[0]).toMatchObject({
      launchWork: 'creators.signal-deck',
      launchEffect: 'none',
      themeColor: '#123456',
      glass: { material: 'mica', blur: 22 },
      kevinHud: { enabled: false, skin: 'creators.signal-deck', metrics: ['fps', 'gpu'] }
    })
    expect(after.apps[0].themeWorkParams).toMatchObject({
      'lin.first-snow/transition.launch/direction': 'up',
      'creators.signal-deck/transition.launch/direction': 'down'
    })

    // Later user edits are not overwritten by a second launch.
    const changed = await config()
    changed.apps[0].launchWork = 'manual'
    changed.apps[0].kevinHud.skin = 'manual'
    changed.apps[0].themeWorkParams['creators.signal-deck/transition.launch/direction'] = 'left'
    await write(join(test.data, 'config.json'), changed)
    theme.applyReleaseMigrationTheme.mockClear()
    scan.mockClear()
    await loadService()
    expect(await service.prepareUpgradeMigration()).toMatchObject({ active: false, phase: 'complete' })
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).not.toHaveBeenCalled()
    expect((await config()).apps[0]).toMatchObject({
      launchWork: 'manual',
      kevinHud: { skin: 'manual' },
      themeWorkParams: { 'creators.signal-deck/transition.launch/direction': 'left' }
    })
  })

  it.each(['3.1.0-beta.0', '3.1.0-beta.1', '3.1.0-beta.12', '3.1.0-beta.37', '3.0.0-beta.13'])(
    'runs the same exact stable batch from %s and never repeats it',
    async (from) => {
      await embed('3.1.0')
      await finishStableImageMigration(from)
      expect(theme.applyReleaseMigrationTheme).toHaveBeenCalledWith(
        'creators.signal-deck', 'creators.signal-deck', 'right'
      )
      expect(scan).toHaveBeenCalledTimes(1)
      expect(await config()).toMatchObject({
        launcher: { sceneAtmosphere: 'creators.signal-deck' },
        apps: [{ launchWork: 'creators.signal-deck', kevinHud: { skin: 'creators.signal-deck' } }]
      })

      theme.applyReleaseMigrationTheme.mockClear()
      scan.mockClear()
      await loadService()
      expect(await service.prepareUpgradeMigration()).toMatchObject({
        active: false, phase: 'complete', target: '3.1.0'
      })
      expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
      expect(scan).not.toHaveBeenCalled()
    }
  )

  it('starts its own stable ledger when a completed beta4 ledger exists and does not adopt it', async () => {
    const betaLedger = beta4Journal('complete', 'skipped')
    const betaFile = join(test.data, 'upgrade-migration-3.1.0-beta.4.json')
    await write(betaFile, betaLedger)
    const betaBytes = await fs.readFile(betaFile)
    await write(join(test.data, 'config.json'), defaultConfig())
    const current = await config()
    current.apps[0].wallpapers[0].depth = { settings: { ...DEFAULT_PARALLAX, mode: 'single' } }
    await write(join(test.data, 'config.json'), current)

    await embed('3.1.0')
    await source('3.1.0-beta.4', '3.1.0')
    await loadService()
    const started = await service.prepareUpgradeMigration()
    expect(started).toMatchObject({ active: true, target: '3.1.0', from: '3.1.0-beta.4' })
    expect(started.operations?.map(op => op.id)).toEqual(stableOperations)
    expect(started.target).not.toBe('3.1.0-beta.4')
    expect(started.pending).toBe(1)
    expect(theme.applyReleaseMigrationTheme).toHaveBeenCalledTimes(1)

    const stable = JSON.parse(await fs.readFile(join(test.data, 'upgrade-migration-3.1.0.json'), 'utf8'))
    expect(stable).toMatchObject({ target: '3.1.0', phase: 'running' })
    expect(stable.tasks.map((task: { id: string }) => task.id)).not.toContain('beta-image-task')

    await completeWallpapers()
    await vi.waitFor(async () => expect((await service.upgradeMigrationStatus()).phase).toBe('complete'))
    await waitForReceiptRemoval()
    expect(await fs.readFile(betaFile)).toEqual(betaBytes)
    expect((await config()).apps[0].wallpapers[0].depth.settings.mode).toBe('smart')
  })

  it('does not continue a partially running beta4 ledger into the stable batch', async () => {
    const betaFile = join(test.data, 'upgrade-migration-3.1.0-beta.4.json')
    await write(betaFile, beta4Journal('running', 'running'))
    const betaBytes = await fs.readFile(betaFile)
    await write(join(test.data, 'config.json'), defaultConfig())
    await embed('3.1.0')
    await source('3.1.0-beta.4', '3.1.0')
    await loadService()

    const started = await service.prepareUpgradeMigration()
    expect(started).toMatchObject({ active: true, target: '3.1.0', from: '3.1.0-beta.4', done: 0, pending: 1 })
    expect(started.operations?.map(op => op.id)).toEqual(stableOperations)
    const stable = JSON.parse(await fs.readFile(join(test.data, 'upgrade-migration-3.1.0.json'), 'utf8'))
    expect(stable.tasks[0]).toMatchObject({ outcome: 'pending', attempts: 0 })
    expect(stable.tasks[0].id).not.toBe('beta-image-task')

    // The Beta ledger is history and remains byte-for-byte untouched.
    expect(await fs.readFile(betaFile)).toEqual(betaBytes)
    await completeWallpapers()
    expect(await fs.readFile(betaFile)).toEqual(betaBytes)
  })

  it('resumes the same stable ledger after an interruption without repeating finished tasks', async () => {
    await writeFile(join(test.data, 'bg', 'one.png'))
    await writeFile(join(test.data, 'bg', 'two.png'))
    await write(join(test.data, 'config.json'), {
      version: 14,
      apps: [{
        id: 'app-1', name: '测试应用',
        wallpapers: [
          { id: 'w-one', name: '一', file: 'one.png' },
          { id: 'w-two', name: '二', file: 'two.png' }
        ]
      }]
    })
    await embed('3.1.0')
    await source('3.1.0-beta.12', '3.1.0')
    await loadService()
    expect(await service.prepareUpgradeMigration()).toMatchObject({ done: 0, pending: 2 })
    const first = await service.upgradeMigrationNext()
    await service.upgradeMigrationComplete(first!.id, [PNG, PNG, PNG], false)
    const firstLayers = (await config()).apps[0].wallpapers[0].depth.layers
    theme.applyReleaseMigrationTheme.mockClear()
    scan.mockClear()

    // A process restart sees the same exact stable ledger, not a Beta leftover.
    await loadService()
    const resumed = await service.prepareUpgradeMigration()
    expect(resumed).toMatchObject({ target: '3.1.0', done: 1, pending: 1 })
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).not.toHaveBeenCalled()
    expect((await config()).apps[0].wallpapers[0].depth.layers).toEqual(firstLayers)
    expect(theme.applyReleaseMigrationTheme).toHaveBeenCalledTimes(0)

    // A task left `running` by a renderer crash returns to the pending queue
    // with its attempt count retained, and the same wallpaper is completed.
    const interrupted = await service.upgradeMigrationNext()
    expect(interrupted?.wallpaperId).toBe('w-two')
    await loadService()
    const afterCrash = await service.prepareUpgradeMigration()
    expect(afterCrash).toMatchObject({ done: 1, pending: 1 })
    const remaining = await service.upgradeMigrationNext()
    expect(remaining?.wallpaperId).toBe('w-two')
    expect(remaining?.attempts).toBe(2)
    await service.upgradeMigrationComplete(remaining!.id, [PNG, PNG, PNG], false)
    await vi.waitFor(async () => expect((await service.upgradeMigrationStatus()).phase).toBe('complete'))
    const journal = JSON.parse(await fs.readFile(join(test.data, 'upgrade-migration-3.1.0.json'), 'utf8'))
    expect(journal.tasks.map((task: { outcome: string; attempts: number }) => [task.outcome, task.attempts]))
      .toEqual([['done', 1], ['done', 2]])
  })

  it('does not admit a stable ledger on a mismatched receipt or a same-version receipt', async () => {
    await write(join(test.data, 'config.json'), defaultConfig())
    await embed('3.1.0')
    await source('3.1.0-beta.4', '3.1.0-beta.5')
    await loadService()
    expect(await service.prepareUpgradeMigration()).toMatchObject({ active: false, phase: 'inactive' })
    await expect(fs.access(join(test.data, 'upgrade-migration-3.1.0.json')))
      .rejects.toMatchObject({ code: 'ENOENT' })

    await source('3.1.0', '3.1.0')
    await loadService()
    expect(await service.prepareUpgradeMigration()).toMatchObject({ active: false, phase: 'inactive' })
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
  })

  it('rejects an incomplete or shared stable policy at runtime instead of skipping tasks', async () => {
    await write(join(test.resources, 'app-3.1.0', 'upgrade-migration.json'), {
      schema: 2,
      version: '3.1.0',
      firstBeta: 3,
      replayFrom: '3.1.0-beta.4',
      operations: betaOperations,
      wallpapers: { video: 'single', image: 'smart' }
    })
    await source('3.1.0-beta.4', '3.1.0')
    await write(join(test.data, 'config.json'), defaultConfig())
    await loadService()
    expect(await service.prepareUpgradeMigration()).toMatchObject({
      active: true,
      fatalError: expect.stringContaining('独立三项完整批次')
    })
    await expect(fs.access(join(test.data, 'upgrade-migration-3.1.0.json')))
      .rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('reuses completed layer sets and videos instead of recomputing them', async () => {
    for (const name of ['front.png', 'back.png', 'mask.png'])
      await fs.writeFile(join(test.data, 'bg', name), PNG)
    await writeFile(join(test.data, 'bg', 'video.webm'), 'video-fixture')
    await write(join(test.data, 'config.json'), {
      version: 14,
      apps: [
        {
          id: 'app-1', name: '测试应用',
          wallpapers: [{
            id: 'w-image', name: '图片', file: 'image.png',
            depth: {
              settings: { ...DEFAULT_PARALLAX, mode: 'smart' },
              layers: { front: 'front.png', back: 'back.png', mask: 'mask.png' }
            }
          }]
        },
        {
          id: 'app-2', name: '视频应用',
          wallpapers: [{
            id: 'w-video', name: '视频', file: 'video.webm',
            depth: { settings: { ...DEFAULT_PARALLAX, mode: 'off' } }
          }]
        }
      ]
    })
    const before = await Promise.all(['front.png', 'back.png', 'mask.png']
      .map(name => fs.readFile(join(test.data, 'bg', name))))

    await embed('3.1.0')
    await source('3.1.0-beta.12', '3.1.0')
    await loadService()
    const started = await service.prepareUpgradeMigration()
    expect(started).toMatchObject({ active: false, phase: 'complete', done: 2, pending: 0 })
    expect(await service.upgradeMigrationNext()).toBeNull()
    expect(theme.applyReleaseMigrationTheme).toHaveBeenCalledTimes(1)
    expect(scan).toHaveBeenCalledTimes(1)

    const after = await config()
    expect(after.apps[0].wallpapers[0].depth.settings.mode).toBe('smart')
    expect(after.apps[0].wallpapers[0].depth.layers).toEqual({
      front: 'front.png', back: 'back.png', mask: 'mask.png'
    })
    expect(after.apps[1].wallpapers[0].depth.settings.mode).toBe('single')
    expect(await Promise.all(['front.png', 'back.png', 'mask.png']
      .map(name => fs.readFile(join(test.data, 'bg', name))))).toEqual(before)
    const ledger = JSON.parse(await fs.readFile(join(test.data, 'upgrade-migration-3.1.0.json'), 'utf8'))
    expect(ledger.tasks.map((task: { local: boolean; outcome: string }) => [task.local, task.outcome]))
      .toEqual([[true, 'done'], [true, 'done']])
    expect(validateWallpaperPngLayers([PNG, PNG, PNG])).toHaveLength(3)
  })

  it('applies the appearance to games imported during the one-time flow', async () => {
    const candidate = {
      game: 'genshin' as const, name: '原神', source: 'registry' as const, alreadyAdded: false,
      installDirectory: join(root, '自定义', '原神'),
      executablePath: join(root, '自定义', '原神', 'YuanShen.exe'),
      executableName: 'YuanShen.exe', marker: 'YuanShen_Data'
    }
    scan.mockResolvedValue({ ...completedScan, candidates: [candidate] })
    await write(join(test.data, 'config.json'), defaultConfig())
    await embed('3.1.0')
    await source('3.1.0-beta.4', '3.1.0')
    await loadService()

    const started = await service.prepareUpgradeMigration()
    expect(started).toMatchObject({ active: true, operation: 'discover-games' })
    expect(started.operations?.[0]).toMatchObject({
      id: 'discover-games', phase: 'running', reviewed: false, result: { candidates: [candidate] }
    })
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()

    const { AppStore } = await import('../src/main/services/appStore')
    await AppStore.mutate(draft => {
      draft.apps.push({
        id: 'discovered', name: '原神', wallpapers: [],
        kevinHud: { ...DEFAULT_KEVIN_HUD, enabled: false }
      } as never)
    })
    const reviewed = await service.upgradeMigrationAction('discover-games', 'reviewed')
    expect(reviewed).toMatchObject({ active: true, operation: 'wallpapers', phase: 'running' })
    expect(theme.applyReleaseMigrationTheme).toHaveBeenCalledTimes(1)

    const after = await config()
    expect(after.apps.find((app: { id: string }) => app.id === 'discovered')).toMatchObject({
      launchWork: 'creators.signal-deck',
      launchEffect: 'none',
      kevinHud: { enabled: false, skin: 'creators.signal-deck' }
    })
    expect(after.apps.find((app: { id: string }) => app.id === 'discovered')
      .themeWorkParams['creators.signal-deck/transition.launch/direction']).toBe('down')
    expect(after.apps.find((app: { id: string }) => app.id === 'app-1').kevinHud.enabled).toBe(false)

    await completeWallpapers()
    await vi.waitFor(async () => expect((await service.upgradeMigrationStatus()).phase).toBe('complete'))
  })

  it('keeps a disabled HUD disabled and does not invent a stable ledger for a first install', async () => {
    await write(join(test.data, 'config.json'), defaultConfig())
    await embed('3.1.0')
    await loadService()
    expect(await service.prepareUpgradeMigration()).toMatchObject({ active: false, phase: 'inactive' })
    await expect(fs.access(join(test.data, 'upgrade-migration-3.1.0.json')))
      .rejects.toMatchObject({ code: 'ENOENT' })
    expect((await config()).apps[0].kevinHud.enabled).toBe(false)
  })
})

describe('Beta continuity remains separate from the stable batch', () => {
  it('continues a real beta4 partial ledger under beta5 exactly once without starting a stable ledger', async () => {
    const files = Array.from({ length: 3 }, (_, index) => `image-${index + 1}.png`)
    for (const file of files) await writeFile(join(test.data, 'bg', file), `original-${file}`)
    const initial = defaultConfig() as any
    initial.apps[0].wallpapers = files.map((file, index) => ({
      id: `w-${index + 1}`, name: `壁纸 ${index + 1}`, file
    }))
    await write(join(test.data, 'config.json'), initial)
    test.version = '3.1.0-beta.4'
    await embed('3.1.0-beta.4')
    await source('3.1.0-beta.3', '3.1.0-beta.4')
    await loadService()
    expect(await service.prepareUpgradeMigration()).toMatchObject({
      active: true, target: '3.1.0-beta.4', done: 0, pending: 3
    })
    const first = await service.upgradeMigrationNext()
    await service.upgradeMigrationComplete(first!.id, [PNG, PNG, PNG], false)

    test.version = '3.1.0-beta.5'
    await source('3.1.0-beta.4', '3.1.0-beta.5')
    theme.applyReleaseMigrationTheme.mockClear()
    scan.mockClear()
    await loadService()
    expect(await service.prepareUpgradeMigration()).toMatchObject({
      active: true, target: '3.1.0-beta.4', done: 1, pending: 2
    })
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).not.toHaveBeenCalled()
    await completeWallpapers()
    expect((await service.upgradeMigrationStatus()).phase).toBe('complete')
    await expect(fs.access(join(test.data, 'upgrade-migration-3.1.0-beta.5.json')))
      .rejects.toMatchObject({ code: 'ENOENT' })
    await expect(fs.access(join(test.data, 'upgrade-migration-3.1.0.json')))
      .rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('does not apply the stable introduction to a beta-to-beta upgrade', async () => {
    test.version = '3.1.0-beta.5'
    await source('3.1.0-beta.4', '3.1.0-beta.5')
    await write(join(test.data, 'config.json'), defaultConfig())
    await loadService()
    expect(selectMigrationRecipe(test.project, '3.1.0-beta.5')).toBeNull()
    expect(await service.prepareUpgradeMigration()).toMatchObject({ active: false, phase: 'inactive' })
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).not.toHaveBeenCalled()
    await expect(fs.access(join(test.data, 'upgrade-migration-3.1.0.json')))
      .rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('keeps an independent exact cross-version batch runnable after beta4', async () => {
    test.version = '3.1.0-beta.4'
    await embed('3.1.0-beta.4')
    await source('3.1.0-beta.3', '3.1.0-beta.4')
    await write(join(test.data, 'config.json'), defaultConfig())
    await loadService()
    await completeWallpapers()
    expect((await service.upgradeMigrationStatus()).phase).toBe('complete')
    await waitForReceiptRemoval()

    await write(join(test.project, 'resources/release-migrations/3.1.0-beta.5.json'), {
      ...beta4Recipe,
      version: '3.1.0-beta.5'
    })
    test.version = '3.1.0-beta.5'
    await embed('3.1.0-beta.5')
    await source('3.1.0-beta.4', '3.1.0-beta.5')
    theme.applyReleaseMigrationTheme.mockClear()
    scan.mockClear()
    await loadService()
    expect(await service.prepareUpgradeMigration()).toMatchObject({
      active: false, phase: 'complete', target: '3.1.0-beta.5', done: 1
    })
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect(scan).toHaveBeenCalledTimes(1)
    expect(JSON.parse(await fs.readFile(
      join(test.data, 'upgrade-migration-3.1.0-beta.5.json'), 'utf8'
    ))).toMatchObject({ target: '3.1.0-beta.5', phase: 'complete' })
  })
})

describe('fresh install versus first-use discovery', () => {
  it('uses first-use discovery once on a fresh profile and never starts an upgrade batch', async () => {
    test.version = '3.1.0'
    await loadService()
    expect(await service.prepareUpgradeMigration()).toMatchObject({ active: false, phase: 'inactive' })
    await expect(fs.access(join(test.data, 'upgrade-source.json'))).rejects.toMatchObject({ code: 'ENOENT' })

    vi.resetModules()
    const boot = await import('../src/main/services/bootDiscovery')
    const started = await boot.prepareBootDiscovery(true)
    expect(started.active).toBe(true)
    await vi.waitFor(async () => expect((await boot.bootDiscoveryStatus()).phase).toBe('ready'))
    await boot.bootDiscoveryReview()
    const journal = JSON.parse(await fs.readFile(join(test.data, 'first-use-discovery.json'), 'utf8'))
    expect(journal).toMatchObject({ phase: 'done', reviewed: true, version: '3.1.0' })
    expect(scan).toHaveBeenCalledTimes(1)
    const files = await fs.readdir(test.data)
    expect(files.some(file => file.startsWith('upgrade-migration'))).toBe(false)
  })

  it('does not rescan an existing empty app list as a first use', async () => {
    test.data = join(root, 'existing-data')
    await fs.mkdir(test.data, { recursive: true })
    await write(join(test.data, 'config.json'), { version: 14, apps: [] })
    vi.resetModules()
    const boot = await import('../src/main/services/bootDiscovery')
    expect(await boot.prepareBootDiscovery(false)).toMatchObject({ active: false, phase: 'inactive' })
    expect(scan).not.toHaveBeenCalled()
    await expect(fs.access(join(test.data, 'first-use-discovery.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
