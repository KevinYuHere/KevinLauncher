import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DEFAULT_PARALLAX } from '@shared/parallax'
import { DEFAULT_KEVIN_HUD } from '@shared/kevinHud'
import {
  LEGACY_NO_SUBJECT_MESSAGES,
  legacyNoSubjectReason,
  normalizeUpgradeMigrationPolicy,
  type UpgradeMigrationJournal,
  type UpgradeMigrationTask
} from '@shared/upgradeMigration'
import { selectUniformTheme, validateChoice } from '@shared/themeChoice'
import { acceptsMigrationVersion, migrationRelease } from '@shared/version'
import { validateWallpaperPngLayers } from '../src/main/services/wallpaperLayers'

// Several cases exercise real atomic writes, module reloads and model-free
// recovery. Keep them robust when the whole suite runs in parallel.
vi.setConfig({ testTimeout: 15000 })

const BATCH = '3.1.0-beta.4'
const test = vi.hoisted(() => ({ data: '', resources: '', version: '3.1.0-beta.4' }))
const theme = vi.hoisted(() => ({
  applyReleaseMigrationTheme: vi.fn(async (_id: string, _click?: string) => undefined)
}))
const scan = vi.hoisted(() => vi.fn<typeof import('../src/main/services/installedGameScan').scanInstalledGames>())
vi.mock('../src/main/services/installedGameScan', () => ({scanInstalledGames:scan}))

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

// 1x1 PNG: enough for the layer validator without depending on a renderer.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)

function policyFor(version = BATCH): any {
  return {
    schema: 3,
    version,
    operations: ['appearance', 'wallpapers', 'discover-games'],
    appearance: {
      themeId: 'official.frostcrown',
      clickWork: 'official.frostcrown',
      launchWork: 'official.frostcrown',
      hudSkin: 'official.frostcrown'
    },
    wallpapers: { video: 'single', image: 'smart' }
  }
}

function wallpapersOnly(version = BATCH): any {
  return {
    schema: 3,
    version,
    operations: ['wallpapers'],
    appearance: null,
    wallpapers: { video: 'single', image: 'smart' }
  }
}
const TASK_PLAN = policyFor()
// A future synthetic release must not present the retired pack as current.
const CURRENT_APPEARANCE = {
  themeId: 'creators.signal-deck',
  clickWork: 'creators.signal-deck',
  launchWork: 'creators.signal-deck',
  hudSkin: 'creators.signal-deck'
}
const completedScan = {mode:'quick' as const, candidates:[], warnings:[], scannedAt:'2026-12-03T00:00:00.000Z'}

let root: string
let service: typeof import('../src/main/services/upgradeMigration')

async function write(path: string, value: unknown): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true })
  await fs.writeFile(path, JSON.stringify(value))
}

async function writeFile(path: string, value = 'fixture'): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true })
  await fs.writeFile(path, value)
}

function wallpaper(id: string, file: string, depth?: unknown) {
  return { id, name: file, file, ...(depth ? { depth } : {}) }
}

function app(id: string, wallpapers: unknown[], extra: Record<string, unknown> = {}) {
  return { id, name: id, wallpapers, ...extra }
}

async function load() {
  vi.resetModules()
  return import('../src/main/services/upgradeMigration')
}

async function setup(options: {
  version?: string
  from?: string | null
  to?: string
  policy?: unknown | null
  config?: unknown
} = {}) {
  test.version = options.version ?? BATCH
  if (options.from === null) {
    await fs.rm(join(test.data, 'upgrade-source.json'), { force: true })
  } else {
    await write(join(test.data, 'upgrade-source.json'), {
      schema: 1,
      from: options.from ?? '3.0.0',
      to: options.to ?? test.version,
      source: 'install'
    })
  }
  if (options.policy !== null) {
    await write(join(test.resources, `app-${test.version}`, 'upgrade-migration.json'),
      options.policy ?? policyFor(test.version))
  }
  if (options.config !== undefined) {
    await write(join(test.data, 'config.json'), options.config)
  }
  service = await load()
}

async function config(): Promise<any> {
  return JSON.parse(await fs.readFile(join(test.data, 'config.json'), 'utf8'))
}

function defaultConfig(wallpapers = [wallpaper('w-image', 'image.png')]): unknown {
  return {
    version: 14,
    apps: [app('app-1', wallpapers, {
      kevinHud: { ...DEFAULT_KEVIN_HUD, metrics: ['fps', 'gpu'] },
      glass: { material: 'mica' }
    })]
  }
}

function legacyTask(overrides: Partial<UpgradeMigrationTask> = {}): UpgradeMigrationTask {
  return {
    id: 'legacy-task',
    appId: 'app-1',
    appName: 'app-1',
    wallpaperId: 'w-image',
    wallpaperName: 'image.png',
    file: 'image.png',
    kind: 'image',
    local: false,
    outcome: 'skipped',
    attempts: 3,
    error: LEGACY_NO_SUBJECT_MESSAGES[0],
    completedAt: '2026-12-03T00:00:00.000Z',
    ...overrides
  }
}

function legacyJournal(
  tasks: UpgradeMigrationTask[],
  target = '3.1.0-beta.4'
): UpgradeMigrationJournal {
  return {
    schema: 1,
    target,
    from: '3.1.0-beta.3',
    source: 'install',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-03T00:00:00.000Z',
    phase: 'complete',
    appearanceDone: true,
    fatalError: null,
    policy: policyFor(target),
    tasks
  }
}

function legacyConfig(
  wallpapers: unknown[],
  entryExtra: Record<string, unknown> = {}
): unknown {
  return {
    version: 14,
    apps: [app('app-1', wallpapers, {
      updatedAt: '2026-12-02T00:00:00.000Z',
      ...entryExtra
    })]
  }
}

function depth(mode: string, layers?: Record<string, string>): unknown {
  return {
    settings: { ...DEFAULT_PARALLAX, mode },
    ...(layers ? { layers } : {})
  }
}

function journalPath(version = test.version): string {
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

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'kl-upgrade-migration-'))
  test.data = join(root, 'data')
  test.resources = join(root, 'resources')
  test.version = BATCH
  Object.defineProperty(process, 'resourcesPath', { configurable: true, value: test.resources })
  theme.applyReleaseMigrationTheme.mockClear()
  scan.mockReset()
  scan.mockResolvedValue(completedScan)
  await fs.mkdir(join(test.data, 'bg'), { recursive: true })
})

afterEach(async () => {
  vi.restoreAllMocks()
  Reflect.deleteProperty(process, 'resourcesPath')
  await fs.rm(root, { recursive: true, force: true })
})

describe('versioned batch policy', () => {
  it('accepts only an exact target with compiled, non-duplicated operations', () => {
    expect(normalizeUpgradeMigrationPolicy(policyFor())).toMatchObject({
      schema: 3,
      version: BATCH,
      operations: ['appearance', 'wallpapers', 'discover-games']
    })
    expect(normalizeUpgradeMigrationPolicy({
      version: '3.1.0',
      appearance: { themeId: 'official.frostcrown' }
    })).toMatchObject({ schema: 1, version: '3.1.0' })
    for (const operations of [
      ['appearance', 'appearance'],
      ['file.js'],
      [{command:'run'}],
      ['toString'],
      []
    ]) {
      expect(normalizeUpgradeMigrationPolicy({...policyFor(),operations})).toBeNull()
    }
    for (const firstBeta of [1, 3]) {
      expect(normalizeUpgradeMigrationPolicy({...policyFor(),firstBeta})).toBeNull()
    }
    expect(normalizeUpgradeMigrationPolicy({...policyFor(),version:'3.1.0-beta.3'})).toMatchObject({
      version: '3.1.0-beta.3'
    })
    expect(normalizeUpgradeMigrationPolicy({schema:3,version:'3.1.0',operations:['appearance']})).toBeNull()
    expect(normalizeUpgradeMigrationPolicy({
      ...policyFor('3.1.0'),
      appearance: {
        ...CURRENT_APPEARANCE,
        sceneAtmosphere: 'creators.signal-deck',
        pageTransitionDirection: 'right',
        launchTransitionDirection: 'down'
      }
    })).toMatchObject({
      appearance: {
        sceneAtmosphere: 'creators.signal-deck',
        pageTransitionDirection: 'right',
        launchTransitionDirection: 'down'
      }
    })
    expect(normalizeUpgradeMigrationPolicy({
      ...policyFor('3.1.0'),
      appearance: { ...CURRENT_APPEARANCE, pageTransitionDirection: 'sideways' }
    })).toBeNull()
    expect(normalizeUpgradeMigrationPolicy({
      ...policyFor('3.1.0'),
      appearance: { ...CURRENT_APPEARANCE, sceneAtmosphere: 'not a pack' }
    })).toBeNull()
  })

  it('recognizes every valid numbered 3.1.0 beta, including zero', () => {
    for (const version of ['3.1.0-beta.0', '3.1.0-beta.1', '3.1.0-beta.12', '3.1.0-beta.37']) {
      expect(migrationRelease(version)).toBe('3.1.0')
    }
    expect(migrationRelease('3.1.0-beta.01')).toBeNull()
    expect(migrationRelease('3.1.0-rc.1')).toBeNull()
    expect(acceptsMigrationVersion('3.1.0-beta.12', '3.1.0', 3)).toBe(true)
    expect(acceptsMigrationVersion('3.1.0-beta.0', '3.1.0', 3)).toBe(false)
  })

  it('recognizes only the two exact legacy no-subject messages', () => {
    expect(legacyNoSubjectReason(LEGACY_NO_SUBJECT_MESSAGES[0])).toBe('no-subject')
    expect(legacyNoSubjectReason(LEGACY_NO_SUBJECT_MESSAGES[1])).toBe('subject-fills-frame')
    expect(legacyNoSubjectReason('壁纸处理失败')).toBeNull()
    expect(legacyNoSubjectReason(' 未能识别出壁纸主体，可能画面过于模糊 ')).toBeNull()
  })

  it('clears the old area/slot mix while keeping the target pack enabled and unrelated parameters', () => {
    const current = validateChoice({
      independentEffects: true,
      global: 'starsnow',
      areas: { cards: 'mitia', launchButton: 'starsnow' },
      scopes: { cards: { theme: 'mitia', click: 'official.classics' } },
      materials: 'official.classics/cryo',
      ambience: 'official.classics',
      click: 'official.classics',
      hold: 'official.classics',
      pageTransition: 'official.classics',
      launchTransition: 'official.classics',
      disabled: ['official.frostcrown', 'tests.uniform'],
      params: { 'tests.uniform/theme/frost': 0.4 }
    })
    const next = selectUniformTheme(current, 'tests.uniform')
    expect(next.global).toBe('tests.uniform')
    expect(next.areas).toEqual({})
    expect(next.scopes).toEqual({})
    expect(next.materials).toBeNull()
    expect(next.ambience).toBeNull()
    expect(next.click).toBe('tests.uniform')
    expect(next.hold).toBe('tests.uniform')
    expect(next.pageTransition).toBeNull()
    expect(next.launchTransition).toBeNull()
    expect(next.disabled).toEqual(['official.frostcrown'])
    expect(next.params).toEqual({ 'tests.uniform/theme/frost': 0.4 })
    expect(() => selectUniformTheme(current, 'not-a-theme')).toThrow('升级主题标识无效')
  })
})

describe('exact-version batch receipts', () => {
  it('re-runs beta4 after beta3 completed, preserves beta3 history, then never repeats', async () => {
    const beta3Journal: UpgradeMigrationJournal = {
      schema: 1,
      target: '3.1.0-beta.3',
      from: '3.1.0-beta.2',
      source: 'install',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
      phase: 'complete',
      appearanceDone: true,
      fatalError: null,
      policy: {
        schema: 3,
        version: '3.1.0-beta.3',
        operations: ['appearance'],
        appearance: {
          themeId: 'official.frostcrown',
          clickWork: 'official.frostcrown',
          launchWork: 'official.frostcrown',
          hudSkin: 'official.frostcrown'
        },
        wallpapers: null
      },
      tasks: []
    }
    await write(journalPath('3.1.0-beta.3'), beta3Journal)
    const beta3Bytes = await fs.readFile(journalPath('3.1.0-beta.3'))
    // A stale stable-named ledger must not be adopted by a later stable build.
    await write(join(test.data, 'upgrade-migration.json'), { marker: 'legacy-beta3' })

    await writeFile(join(test.data, 'bg', 'image.png'))
    await setup({ from: '3.1.0-beta.3', config: defaultConfig() })
    const started = await service.prepareUpgradeMigration()
    expect(started).toMatchObject({ active: true, target: BATCH, from: '3.1.0-beta.3', done: 0 })
    // The historical beta.4 appearance named the retired Frostcrown pack. It is
    // acknowledged without being installed or forced onto the user.
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    await completeWallpapers()
    expect(await service.upgradeMigrationStatus()).toMatchObject({ phase: 'complete', active: false })

    // Same-version restart reads only the beta4 ledger and applies nothing.
    theme.applyReleaseMigrationTheme.mockClear()
    service = await load()
    expect(await service.prepareUpgradeMigration()).toMatchObject({
      active: false, phase: 'complete', target: BATCH
    })
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()

    // The formal release has its own exact ledger and recipe. A missing stable
    // recipe is a packaging fault that must be reported, never silently skipped.
    service = await load()
    test.version = '3.1.0'
    await write(join(test.data, 'upgrade-source.json'), {
      schema: 1, from: BATCH, to: '3.1.0', source: 'install'
    })
    await fs.rm(join(test.resources, 'app-3.1.0'), { recursive: true, force: true })
    expect(await service.prepareUpgradeMigration()).toMatchObject({
      active: true, fatalError: expect.stringContaining('缺少 3.1.0 升级策略')
    })
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    await expect(fs.access(journalPath('3.1.0'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await fs.readFile(journalPath('3.1.0-beta.3'))).toEqual(beta3Bytes)
    expect(JSON.parse(await fs.readFile(join(test.data, 'upgrade-migration.json'), 'utf8')))
      .toEqual({ marker: 'legacy-beta3' })
  }, 15000)

  it('runs a future release from its own recipe and resumes at the next operation', async () => {
    const version = '3.2.0'
    await writeFile(join(test.data, 'bg', 'image.png'))
    await setup({ version, from:'3.1.0', policy: {...policyFor(version), appearance: CURRENT_APPEARANCE}, config: defaultConfig() })
    const first = await service.prepareUpgradeMigration(true)
    expect(first.operations?.map(op => [op.id,op.phase])).toEqual(TASK_PLAN.operations.map(id => [id,'pending']))
    expect((await service.upgradeMigrationAdvance()).operations?.map(op => op.phase)).toEqual(['done','pending','pending'])
    const changed = await config()
    changed.apps[0].clickWork = 'off'
    await write(join(test.data, 'config.json'), changed)
    service = await load()
    expect((await service.prepareUpgradeMigration()).operation).toBe('wallpapers')
    await completeWallpapers()
    expect(await service.upgradeMigrationStatus()).toMatchObject({phase:'complete',active:false})
    const ledger = JSON.parse(await fs.readFile(journalPath(version), 'utf8'))
    expect(ledger.operations.map((op: {attempts:number}) => op.attempts)).toEqual([1,1,1])
    expect((await config()).apps[0].clickWork).toBe('off')
    expect(theme.applyReleaseMigrationTheme).toHaveBeenCalledTimes(1)
    expect(scan).toHaveBeenCalledTimes(1)
    service = await load()
    expect((await service.prepareUpgradeMigration()).phase).toBe('complete')
    expect(scan).toHaveBeenCalledTimes(1)
  }, 15000)

  it('keeps a quick lookup result for review without importing or rescanning', async () => {
    const candidate = {game:'genshin' as const,name:'原神',source:'registry' as const,alreadyAdded:false,
      installDirectory:join(root,'自定义','原神'),executablePath:join(root,'自定义','原神','YuanShen.exe'),
      executableName:'YuanShen.exe',marker:'YuanShen_Data'}
    scan.mockResolvedValue({...completedScan,candidates:[candidate],warnings:['仅检查常见位置']})
    await setup({
      policy:{schema:3,version:BATCH,operations:['discover-games'],appearance:null,wallpapers:null},
      config:defaultConfig([])
    })
    const state = await service.prepareUpgradeMigration()
    expect(state).toMatchObject({active:true,target:BATCH,operation:'discover-games'})
    expect(state.operations?.[0]).toMatchObject({
      id:'discover-games',phase:'running',reviewed:false,result:{candidates:[candidate]}
    })
    expect(scan).toHaveBeenCalledWith(expect.objectContaining({mode:'quick',refresh:false}))
    expect((await config()).apps).toHaveLength(1)

    // A renderer reload while the picker is open must preserve the result.
    service = await load()
    expect(await service.prepareUpgradeMigration(true)).toMatchObject({
      active:true,operation:'discover-games',pending:0
    })
    expect(scan).toHaveBeenCalledTimes(1)

    const reviewed = await service.upgradeMigrationAction('discover-games','reviewed')
    expect(reviewed).toMatchObject({active:false,phase:'complete'})
    expect((await config()).apps).toHaveLength(1)
    service = await load()
    expect(await service.prepareUpgradeMigration()).toMatchObject({active:false,phase:'complete'})
    expect(scan).toHaveBeenCalledTimes(1)
  })

  it('finds and confirms selected games before finishing the current beta4 batch', async () => {
    const recipe = JSON.parse(
      await fs.readFile(join(process.cwd(), 'resources/release-migrations/3.1.0-beta.4.json'), 'utf8')
    )
    expect(normalizeUpgradeMigrationPolicy(recipe)?.operations).toEqual([
      'discover-games', 'wallpapers'
    ])
    expect(normalizeUpgradeMigrationPolicy(recipe)?.appearance).toBeNull()
    const candidate = {game:'genshin' as const,name:'原神',source:'registry' as const,alreadyAdded:false,
      installDirectory:join(root,'自定义','原神'),executablePath:join(root,'自定义','原神','YuanShen.exe'),
      executableName:'YuanShen.exe',marker:'YuanShen_Data'}
    scan.mockResolvedValue({...completedScan,candidates:[candidate]})
    await setup({policy:recipe, config:{version:14,apps:[]}})

    const started = await service.prepareUpgradeMigration()
    expect(started.operations?.map(op => op.id)).toEqual(['discover-games','wallpapers'])
    expect(started.operation).toBe('discover-games')
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()

    // The renderer adds only the checked game; the main process must not force
    // the historical retired appearance onto that new entry.
    const {AppStore} = await import('../src/main/services/appStore')
    await AppStore.mutate(draft => {
      draft.apps.push({id:'discovered',name:'原神',wallpapers:[]} as never)
    })
    expect((await service.upgradeMigrationAction('discover-games','reviewed')).phase).toBe('complete')
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect((await config()).apps[0]).toMatchObject({ id:'discovered' })
    expect((await config()).apps[0].launchWork).not.toBe('official.frostcrown')
    expect((await config()).apps[0].kevinHud?.skin).not.toBe('official.frostcrown')
  })

  it('allows skipping a running or failed lookup and records the decision', async () => {
    scan.mockRejectedValueOnce(new Error('读取失败')).mockResolvedValue({...completedScan,candidates:[]})
    await setup({
      policy:{schema:3,version:BATCH,operations:['discover-games'],appearance:null,wallpapers:null},
      config:defaultConfig([])
    })
    const failed = await service.prepareUpgradeMigration()
    expect(failed).toMatchObject({active:true,canRetry:true})
    expect(failed.operations?.[0]).toMatchObject({phase:'failed',message:'查找本机游戏失败：读取失败'})
    const skipped = await service.upgradeMigrationAction('discover-games','skip')
    expect(skipped).toMatchObject({active:false,phase:'complete'})
    expect(skipped.operations?.[0]).toMatchObject({phase:'done',reviewed:true})
    service = await load()
    expect((await service.prepareUpgradeMigration()).phase).toBe('complete')
    expect(scan).toHaveBeenCalledTimes(1)
  })

  it('retries a failed quick lookup only on request and keeps the review decision', async () => {
    const candidate = {game:'genshin' as const,name:'原神',source:'registry' as const,alreadyAdded:false,
      installDirectory:join(root,'自定义','原神'),executablePath:join(root,'自定义','原神','YuanShen.exe'),
      executableName:'YuanShen.exe',marker:'YuanShen_Data'}
    scan.mockRejectedValueOnce(new Error('读取失败')).mockResolvedValue({...completedScan,candidates:[candidate]})
    await setup({
      policy:{schema:3,version:BATCH,operations:['discover-games'],appearance:null,wallpapers:null},
      config:defaultConfig([])
    })
    expect((await service.prepareUpgradeMigration()).operations?.[0]).toMatchObject({phase:'failed'})
    const retried = await service.upgradeMigrationAction('discover-games','retry')
    expect(retried).toMatchObject({fatalError:null})
    expect(retried.operations?.[0]).toMatchObject({phase:'running',result:{candidates:[candidate]}})
    expect(scan.mock.calls.map(([options]) => options?.refresh)).toEqual([false,true])
    expect(scan.mock.calls.every(([options]) => options?.mode === 'quick')).toBe(true)
    await service.upgradeMigrationAction('discover-games','reviewed')
    service = await load()
    expect((await service.prepareUpgradeMigration()).operations?.[0]).toMatchObject({
      phase:'done',reviewed:true,attempts:2
    })
    expect(scan).toHaveBeenCalledTimes(2)
  })

  it('saves the result without claiming disk coverage and reads legacy results without rescanning', async () => {
    const result = {...completedScan,warnings:['无法读取本机游戏登记，已仅检查常见安装路径']}
    scan.mockResolvedValue(result)
    await setup({
      policy:{schema:3,version:BATCH,operations:['discover-games'],appearance:null,wallpapers:null},
      config:defaultConfig([])
    })
    await service.prepareUpgradeMigration()
    await vi.waitFor(async () => expect((await service.upgradeMigrationStatus()).phase).toBe('complete'))
    expect(scan).toHaveBeenCalledWith(expect.objectContaining({mode:'quick',refresh:false}))
    expect((await service.upgradeMigrationStatus()).operations?.[0]).toMatchObject({
      phase:'done',attempts:1,result
    })
    service = await load()
    expect((await service.prepareUpgradeMigration()).operations?.[0].result?.coverage).toBeUndefined()
    const file = journalPath()
    const journal = JSON.parse(await fs.readFile(file, 'utf8'))
    const saved = journal.operations[0].result
    delete saved.mode
    saved.coverage = {complete:true, roots:['Z:\\'], issues:[], issueCount:0}
    await write(file, journal)
    service = await load()
    expect((await service.prepareUpgradeMigration()).operations?.[0]).toMatchObject({
      phase:'done',attempts:1,result:saved
    })
    expect(scan).toHaveBeenCalledTimes(1)
  })
})

describe('beta4 appearance and wallpaper batch', () => {
  it('retires the historical beta4 appearance without forcing it, and adds layers without touching originals', async () => {
    await writeFile(join(test.data, 'bg', 'video.mp4'), 'video-original')
    await writeFile(join(test.data, 'bg', 'image.png'), 'image-original')
    for (const name of ['reuse-front.png', 'reuse-back.png', 'reuse-mask.png'])
      await fs.writeFile(join(test.data, 'bg', name), PNG)
    await setup({
      config: {
        version: 14,
        launcher: { themeAreas: { cards: 'starsnow' }, legacyClickWork: 'mitia' },
        apps: [
          app('app-1', [
            wallpaper('w-video', 'video.mp4', { settings: { ...DEFAULT_PARALLAX, mode: 'smart' } }),
            wallpaper('w-image', 'image.png')
          ], {
            kevinHud: { ...DEFAULT_KEVIN_HUD, metrics: ['fps', 'gpu'] },
            clickWork: 'mitia',
            launchWork: 'official.classics',
            launchEffect: 'nova', glass: { material: 'mica', work: 'official.frostcrown/cryo', blur: 22 },
            autoTheme: false, themeColor: '#FF4400', ambienceWork: 'off'
          }),
          app('app-2', [wallpaper('w-reuse', 'image.png', {
            settings: { ...DEFAULT_PARALLAX, mode: 'pair' },
            layers: { front: 'reuse-front.png', back: 'reuse-back.png', mask: 'reuse-mask.png' }
          })])
        ]
      }
    })

    const started = await service.prepareUpgradeMigration()
    expect(started.active).toBe(true)
    expect(started.target).toBe(BATCH)
    expect(started.from).toBe('3.0.0')
    expect(started.total).toBe(3)
    expect(started.done).toBe(2) // video + reusable pair
    expect(started.pending).toBe(1)
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()

    const first = await config()
    // The retired appearance is acknowledged, not applied: unrelated launcher
    // areas and current packs stay exactly as the user left them.
    expect(first.launcher.themeAreas).toEqual({ cards: 'starsnow' })
    expect(first.launcher.legacyClickWork).toBe('mitia')
    expect(first.apps[0]).toMatchObject({
      launchWork: 'official.classics',
      launchEffect: 'nova',
      glass: { material: 'mica', blur: 22 }, themeColor: '#FF4400',
      kevinHud: { metrics: ['fps', 'gpu'] }
    })
    expect(first.apps[0].clickWork).toBe('mitia')
    expect(first.apps[1].kevinHud.skin).toBeUndefined()
    expect(first.apps[0].wallpapers[0].depth.settings.mode).toBe('single')
    expect(first.apps[1].wallpapers[0].depth.settings.mode).toBe('smart')
    expect(first.apps[0].wallpapers).toHaveLength(2)
    expect(await fs.readFile(join(test.data, 'bg', 'image.png'), 'utf8')).toBe('image-original')
    expect(first.apps[0].glass.work).toBeUndefined()
    expect(first.apps[0].ambienceWork).toBe('off')
    expect(await fs.readFile(join(test.data, 'bg', 'reuse-front.png'))).toEqual(PNG)
    expect(await fs.readFile(join(test.data, 'bg', 'video.mp4'), 'utf8')).toBe('video-original')

    const task = await service.upgradeMigrationNext()
    expect(task).toMatchObject({ appId: 'app-1', wallpaperId: 'w-image', kind: 'image' })
    expect(await service.upgradeMigrationNext()).toBeNull()
    const finished = await service.upgradeMigrationComplete(task!.id, [PNG, PNG, PNG], true)
    expect(finished.active).toBe(false)
    expect(finished.phase).toBe('complete')
    expect(finished.done).toBe(3)
    expect(finished.message).toBe('升级完成')

    const result = await config()
    const image = result.apps[0].wallpapers[1]
    expect(image.depth.settings).toMatchObject({ mode: 'smart', locks: { bottom: true } })
    expect(Object.keys(image.depth.layers).sort()).toEqual(['back', 'front', 'mask'])
    expect(image.file).toBe('image.png')
    expect(result.launcher.themeAreas).toEqual({ cards: 'starsnow' })
    expect(await fs.readFile(join(test.data, 'bg', image.file), 'utf8')).toBe('image-original')
    expect(validateWallpaperPngLayers([PNG, PNG, PNG])).toHaveLength(3)
    for (const name of Object.values(image.depth.layers) as string[]) {
      expect((await fs.stat(join(test.data, 'bg', name))).size).toBe(PNG.length)
    }
    await expect(fs.access(join(test.data, 'upgrade-source.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    // The exact batch ledger is the durable receipt; the beta3 name is untouched.
    expect(JSON.parse(await fs.readFile(journalPath(), 'utf8')).target).toBe(BATCH)
  })

  it('resumes an interrupted queue after restart without reprocessing completed layers', async () => {
    await writeFile(join(test.data, 'bg', 'one.png'))
    await writeFile(join(test.data, 'bg', 'two.png'))
    await setup({
      config: defaultConfig([
        wallpaper('w-one', 'one.png'),
        wallpaper('w-two', 'two.png')
      ])
    })

    const first = await service.upgradeMigrationNext()
    expect(first?.wallpaperId).toBe('w-one')
    await service.upgradeMigrationComplete(first!.id, [PNG, PNG, PNG], false)
    const firstLayers = (await config()).apps[0].wallpapers[0].depth.layers
    const firstJournal = JSON.parse(await fs.readFile(journalPath(), 'utf8'))
    expect(firstJournal.tasks.map((task: any) => task.outcome)).toEqual(['done', 'pending'])
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()

    service = await load()
    const resumed = await service.prepareUpgradeMigration()
    expect(resumed.active).toBe(true)
    expect(resumed.done).toBe(1)
    expect(resumed.pending).toBe(1)
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    expect((await config()).apps[0].wallpapers[0].depth.layers).toEqual(firstLayers)

    const second = await service.upgradeMigrationNext()
    expect(second?.wallpaperId).toBe('w-two')
    const done = await service.upgradeMigrationComplete(second!.id, [PNG, PNG, PNG], false)
    expect(done.active).toBe(false)
    expect(done.done).toBe(2)
  })

  it('does not consume a batch for a fresh install, a mismatched receipt, or a later Beta', async () => {
    const cases: Array<Parameters<typeof setup>[0]> = [
      { from: null },
      { to: '3.0.5' },
      { version: '3.1.0-beta.5', from: BATCH, policy: null },
      { version: '3.1.0-beta.4', from: '3.1.0-beta.4', to: '3.1.0-beta.4' }
    ]
    for (const options of cases) {
      await fs.rm(root, { recursive: true, force: true })
      root = await fs.mkdtemp(join(tmpdir(), 'kl-upgrade-gate-'))
      test.data = join(root, 'data')
      test.resources = join(root, 'resources')
      await fs.mkdir(join(test.data, 'bg'), { recursive: true })
      await writeFile(join(test.data, 'bg', 'image.png'))
      await setup({ ...options, config: defaultConfig() })
      const state = await service.prepareUpgradeMigration()
      expect(state.active, JSON.stringify(options)).toBe(false)
      expect(state.phase, JSON.stringify(options)).toBe('inactive')
      expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    }
  })

  it('keeps later user changes after completion and does not re-apply the policy on restart', async () => {
    await writeFile(join(test.data, 'bg', 'image.png'))
    await setup({ config: defaultConfig() })
    const task = await service.upgradeMigrationNext()
    await service.upgradeMigrationComplete(task!.id, [PNG, PNG, PNG], false)

    const changed = await config()
    changed.apps[0].clickWork = null
    changed.apps[0].launchWork = 'official.classics'
    changed.launcher = { ...changed.launcher, themeAreas: { cards: 'mitia' } }
    await write(join(test.data, 'config.json'), changed)
    await write(join(test.data, 'theme-choice.json'), { global: 'starsnow' })

    theme.applyReleaseMigrationTheme.mockClear()
    await write(join(test.data,'upgrade-source.json'), {
      schema:1,from:'3.1.0-beta.3',to:BATCH,source:'install'
    })
    service = await load()
    const state = await service.prepareUpgradeMigration()
    expect(state.active).toBe(false)
    expect(state.phase).toBe('complete')
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    const after = await config()
    expect(after.apps[0].clickWork).toBeNull()
    expect(after.apps[0].launchWork).toBe('official.classics')
    expect(after.launcher.themeAreas).toEqual({ cards: 'mitia' })
    expect(JSON.parse(await fs.readFile(join(test.data, 'theme-choice.json'), 'utf8')).global).toBe('starsnow')
  })

  it('retains the receipt on a journal read failure and retries in the same process', async () => {
    await writeFile(join(test.data, 'bg', 'image.png'))
    await setup({ config: defaultConfig() })
    const journal = journalPath()
    await fs.mkdir(journal)
    const blocked = await service.prepareUpgradeMigration()
    expect(blocked).toMatchObject({active:true, canRetry:true, canFinish:false, from:null})
    expect(theme.applyReleaseMigrationTheme).not.toHaveBeenCalled()
    await fs.rmdir(journal)
    expect(await service.upgradeMigrationRetry()).toMatchObject({from:'3.0.0',pending:1})
  })

  it('recovers when the layers and config committed but the journal write failed', async () => {
    await writeFile(join(test.data,'bg','image.png'))
    await setup({config:defaultConfig()})
    const task = await service.upgradeMigrationNext()
    const journal = journalPath()
    await fs.rename(journal,journal + '.saved')
    await fs.mkdir(journal)
    await expect(service.upgradeMigrationComplete(task!.id,[PNG,PNG,PNG],false)).rejects.toThrow()
    const saved = (await config()).apps[0].wallpapers[0].depth.layers
    await fs.rmdir(journal)
    await fs.rename(journal + '.saved',journal)
    expect(await service.upgradeMigrationStatus()).toMatchObject({phase:'complete',done:1})
    expect((await config()).apps[0].wallpapers[0].depth.layers).toEqual(saved)
  }, 15000)

  it('regenerates manual layer pairs and truncated previous model output', async () => {
    for (const name of ['image.png','front.png','back.png']) await fs.writeFile(join(test.data,'bg',name),PNG)
    await fs.writeFile(join(test.data,'bg','mask.png'),PNG.subarray(0,33))
    await setup({config: defaultConfig([
      wallpaper('manual','image.png',{layers:{front:'front.png',back:'back.png'}}),
      wallpaper('incomplete','image.png',{layers:{front:'front.png',back:'back.png',mask:'mask.png'}})
    ])})
    expect(await service.prepareUpgradeMigration()).toMatchObject({pending:2,done:0})
  })

  it('retries a transient failure after restart and completes the same wallpaper', async () => {
    await writeFile(join(test.data, 'bg', 'image.png'))
    await setup({ config: defaultConfig() })
    const first = await service.upgradeMigrationNext()
    const failed = await service.upgradeMigrationFailed(first!.id, '显卡暂时不可用')
    expect(failed.active).toBe(true)
    expect(failed.failed).toBe(1)
    expect(failed.canRetry).toBe(true)
    expect(failed.canFinish).toBe(true)

    service = await load()
    const resumed = await service.prepareUpgradeMigration()
    expect(resumed.pending).toBe(1)
    expect(resumed.failed).toBe(0)
    const retried = await service.upgradeMigrationNext()
    expect(retried?.id).toBe(first!.id)
    const done = await service.upgradeMigrationComplete(retried!.id, [PNG, PNG, PNG], true)
    expect(done.active).toBe(false)
    expect(done.done).toBe(1)
  })

  it('requeues an item left running by a reloaded renderer', async () => {
    await writeFile(join(test.data, 'bg', 'image.png'))
    await setup({ config: defaultConfig() })
    const first = await service.upgradeMigrationNext()
    expect(first?.attempts).toBe(1)
    expect(await service.upgradeMigrationNext()).toBeNull()
    const released = await service.upgradeMigrationRelease()
    expect(released.pending).toBe(1)
    const again = await service.upgradeMigrationNext()
    expect(again?.id).toBe(first?.id)
    expect(again?.attempts).toBe(2)
    const done = await service.upgradeMigrationComplete(again!.id, [PNG, PNG, PNG], false)
    expect(done.active).toBe(false)
  })

  it('does not let a repeatedly crashing image block startup forever', async () => {
    await writeFile(join(test.data, 'bg', 'image.png'))
    await setup({ config: defaultConfig() })

    for (let attempt = 0; attempt < 3; attempt++) {
      expect((await service.upgradeMigrationNext())?.wallpaperId).toBe('w-image')
      service = await load()
      await service.prepareUpgradeMigration()
    }
    const journal = JSON.parse(await fs.readFile(journalPath(), 'utf8'))
    expect(journal.tasks[0].attempts).toBe(3)
    expect(await service.upgradeMigrationNext()).toBeNull()
    const status = await service.upgradeMigrationStatus()
    expect(status.failed).toBe(1)
    expect(status.canFinish).toBe(true)
    const finished = await service.upgradeMigrationFinish()
    expect(finished.active).toBe(false)
    expect(finished.skipped).toBe(1)
    expect(finished.message).toContain('未能处理')
    await expect(fs.access(join(test.data,'upgrade-source.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('marks a deleted wallpaper file as skipped instead of hanging the queue', async () => {
    await setup({ config: defaultConfig([wallpaper('gone', 'missing.png')]) })
    const state = await service.prepareUpgradeMigration()
    expect(state.active).toBe(true)
    expect(state.failed).toBe(1)
    expect(state.canFinish).toBe(true)
    expect(await service.upgradeMigrationNext()).toBeNull()
    const finished = await service.upgradeMigrationFinish()
    expect(finished.active).toBe(false)
    expect(finished.skipped).toBe(1)
  })

  it('upgrades a legacy no-operations ledger only for the exact same batch', async () => {
    await writeFile(join(test.data, 'bg', 'image.png'))
    await setup({ config: defaultConfig() })
    await service.prepareUpgradeMigration()
    const journal = JSON.parse(await fs.readFile(journalPath(), 'utf8'))
    delete journal.operations
    await write(journalPath(), journal)
    await write(join(test.resources, `app-${BATCH}`, 'upgrade-migration.json'),
      {...policyFor(), operations:['appearance','wallpapers']})
    service = await load()
    const state = await service.prepareUpgradeMigration()
    expect(state).toMatchObject({active:true,target:BATCH})
    expect(state.operations?.map(op => op.id)).toEqual(['appearance','wallpapers'])
  })
})

describe('legacy no-subject skip repair', () => {
  it('settles an already-skipped legacy no-subject wallpaper as single depth once', async () => {
    await writeFile(join(test.data, 'bg', 'image.png'))
    await write(journalPath('3.1.0-beta.4'), legacyJournal([legacyTask()]))
    await setup({
      version: '3.1.0-beta.6',
      from: null,
      config: legacyConfig([wallpaper('w-image', 'image.png', depth('off'))])
    })

    expect(await service.prepareUpgradeMigration()).toMatchObject({ active: false })
    let current = await config()
    expect(current.apps[0].wallpapers[0].depth).toMatchObject({ settings: { mode: 'single' } })
    expect(current.apps[0].wallpapers[0].depth.layers).toBeUndefined()
    // Repair only settles the wallpaper decision; app metadata and other data stay put.
    expect(current.apps[0].updatedAt).toBe('2026-12-02T00:00:00.000Z')
    const repaired = JSON.parse(await fs.readFile(journalPath('3.1.0-beta.4'), 'utf8'))
    expect(repaired.tasks[0]).toMatchObject({
      outcome: 'done', error: null, singleReason: 'no-subject'
    })

    // A later manual off switch is not undone by another startup.
    current.apps[0].wallpapers[0].depth.settings.mode = 'off'
    current.apps[0].updatedAt = '2026-12-05T00:00:00.000Z'
    await write(join(test.data, 'config.json'), current)
    service = await load()
    expect(await service.prepareUpgradeMigration()).toMatchObject({ active: false })
    expect((await config()).apps[0].wallpapers[0].depth.settings.mode).toBe('off')
  })

  it('repairs an untouched absent depth even after automatic wallpaper rotation', async () => {
    await writeFile(join(test.data, 'bg', 'image.png'))
    await write(journalPath('3.1.0-beta.5'), legacyJournal([
      legacyTask({ id: 'legacy-rotated', error: LEGACY_NO_SUBJECT_MESSAGES[0] })
    ], '3.1.0-beta.5'))
    await setup({
      version: '3.1.0-beta.6',
      from: null,
      // Switching apps advances the wallpaper and updates the app timestamp,
      // but it must not look like a manual depth edit.
      config: legacyConfig([wallpaper('w-image', 'image.png')], {
        updatedAt: '2026-12-05T00:00:00.000Z'
      })
    })

    await service.prepareUpgradeMigration()
    expect((await config()).apps[0].wallpapers[0].depth)
      .toMatchObject({ settings: { mode: 'single' } })
  })

  it('does not overwrite manual layers or a wallpaper edited after the old batch', async () => {
    await writeFile(join(test.data, 'bg', 'manual.png'))
    await writeFile(join(test.data, 'bg', 'edited.png'))
    await write(journalPath('3.1.0-beta.4'), legacyJournal([
      legacyTask({ id: 'legacy-manual', wallpaperId: 'w-manual', file: 'manual.png' }),
      legacyTask({ id: 'legacy-edited', wallpaperId: 'w-edited', file: 'edited.png' })
    ]))
    await setup({
      version: '3.1.0-beta.6',
      from: null,
      // Both share an entry timestamp later than the old completed task. The
      // layer pair alone must already protect the first item; the timestamp
      // protects an off/absent depth the user changed later.
      config: legacyConfig([
        wallpaper('w-manual', 'manual.png', depth('smart', {
          front: 'front.png', back: 'back.png', mask: 'mask.png'
        })),
        wallpaper('w-edited', 'edited.png', depth('off'))
      ], { updatedAt: '2026-12-05T00:00:00.000Z' })
    })

    await service.prepareUpgradeMigration()
    const current = await config()
    expect(current.apps[0].wallpapers[0].depth).toMatchObject({
      settings: { mode: 'smart' },
      layers: { front: 'front.png', back: 'back.png', mask: 'mask.png' }
    })
    expect(current.apps[0].wallpapers[1].depth).toMatchObject({ settings: { mode: 'off' } })
    const ledger = JSON.parse(await fs.readFile(journalPath('3.1.0-beta.4'), 'utf8'))
    expect(ledger.tasks.map((task: { outcome: string }) => task.outcome)).toEqual(['skipped', 'skipped'])
  })

  it('leaves technical skips and their original files completely alone', async () => {
    await writeFile(join(test.data, 'bg', 'image.png'))
    await writeFile(join(test.data, 'bg', 'technical.png'))
    await write(journalPath('3.1.0-beta.5'), legacyJournal([
      legacyTask({ id: 'legacy-technical', wallpaperId: 'w-technical', file: 'technical.png',
        error: '显卡暂时不可用' })
    ], '3.1.0-beta.5'))
    await setup({
      version: '3.1.0-beta.6',
      from: null,
      config: legacyConfig([wallpaper('w-technical', 'technical.png', depth('off'))])
    })

    await service.prepareUpgradeMigration()
    expect((await config()).apps[0].wallpapers[0].depth).toMatchObject({ settings: { mode: 'off' } })
    const ledger = JSON.parse(await fs.readFile(journalPath('3.1.0-beta.5'), 'utf8'))
    expect(ledger.tasks[0]).toMatchObject({ outcome: 'skipped', error: '显卡暂时不可用' })
    expect(await fs.readFile(join(test.data, 'bg', 'technical.png'), 'utf8')).toBe('fixture')
  })

  it('persists a completed no-subject recognition as one layer and finishes normally', async () => {
    await writeFile(join(test.data, 'bg', 'image.png'))
    await setup({ policy: wallpapersOnly(), config: defaultConfig() })
    const task = await service.upgradeMigrationNext()
    const done = await service.upgradeMigrationSingle(task!.id, 'no-subject')

    expect(done).toMatchObject({ active: false, phase: 'complete', done: 1 })
    const current = await config()
    expect(current.apps[0].wallpapers[0].depth).toMatchObject({ settings: { mode: 'single' } })
    expect(current.apps[0].wallpapers[0].depth.layers).toBeUndefined()
    const ledger = JSON.parse(await fs.readFile(journalPath(), 'utf8'))
    expect(ledger.tasks[0]).toMatchObject({
      outcome: 'done', error: null, singleReason: 'no-subject'
    })
  })

  it('recovers a durable single decision after a crash before its config write', async () => {
    await writeFile(join(test.data, 'bg', 'image.png'))
    await setup({ policy: wallpapersOnly(), config: defaultConfig() })
    const task = await service.upgradeMigrationNext()
    const ledger = JSON.parse(await fs.readFile(journalPath(), 'utf8'))
    ledger.tasks[0].singleReason = 'no-subject'
    ledger.tasks[0].outcome = 'running'
    await write(journalPath(), ledger)

    service = await load()
    expect(await service.prepareUpgradeMigration()).toMatchObject({
      active: false, phase: 'complete', done: 1
    })
    const current = await config()
    expect(current.apps[0].wallpapers[0].depth).toMatchObject({ settings: { mode: 'single' } })
    expect(await service.upgradeMigrationNext()).toBeNull()
    const recovered = JSON.parse(await fs.readFile(journalPath(), 'utf8'))
    expect(recovered.tasks[0]).toMatchObject({
      outcome: 'done', error: null, singleReason: 'no-subject'
    })
    expect(task).not.toBeNull()
  })

  it('recovers a crash between the one-layer config write and the journal result', async () => {
    await writeFile(join(test.data, 'bg', 'image.png'))
    await setup({ policy: wallpapersOnly(), config: defaultConfig() })
    await service.upgradeMigrationNext()
    const ledger = JSON.parse(await fs.readFile(journalPath(), 'utf8'))
    ledger.tasks[0].singleReason = 'no-subject'
    ledger.tasks[0].outcome = 'running'
    await write(journalPath(), ledger)
    const current = await config()
    current.apps[0].wallpapers[0].depth = { settings: { ...DEFAULT_PARALLAX, mode: 'single' } }
    await write(join(test.data, 'config.json'), current)

    service = await load()
    expect(await service.prepareUpgradeMigration()).toMatchObject({
      active: false, phase: 'complete', done: 1
    })
    expect(await service.upgradeMigrationNext()).toBeNull()
    const recovered = JSON.parse(await fs.readFile(journalPath(), 'utf8'))
    expect(recovered.tasks[0]).toMatchObject({ outcome: 'done', singleReason: 'no-subject' })
  })
})
