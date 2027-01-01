import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  assertMigratedAppearance,
  assertRestartStableAppearance,
  assertStableFeatureIntroPolicy,
  assertStableMigrationJournal,
  assertStableMigrationPolicy,
  migrationParameterKey,
  STABLE_FEATURE_INTRO_TITLES,
  STABLE_MIGRATION_OPERATIONS
} from '../scripts/verify-windows-migration.mjs'

const policy = JSON.parse(readFileSync('resources/release-migrations/3.1.0.json', 'utf8'))
const appearance = policy.appearance
const launchDirection = migrationParameterKey(appearance.launchWork, 'transition.launch', 'direction')
const pageDirection = migrationParameterKey(appearance.themeId, 'transition.page', 'direction')

function snapshot() {
  return {
    choice: {
      global: appearance.themeId,
      click: appearance.clickWork,
      hold: appearance.clickWork,
      pageTransition: null,
      launchTransition: null,
      areas: {},
      scopes: {},
      materials: null,
      ambience: null,
      params: { [pageDirection]: appearance.pageTransitionDirection }
    },
    settings: {
      sceneAtmosphere: appearance.sceneAtmosphere,
      themeAreas: {},
      themeLocks: {},
      legacyClickWork: undefined
    },
    apps: [{
      id: 'fixture',
      name: 'Windows 验收夹具',
      themeColor: '#17468C',
      glass: { material: 'mica' },
      launchWork: appearance.launchWork,
      launchEffect: 'none',
      kevinHud: { enabled: true, skin: appearance.hudSkin },
      themeWorkParams: { [launchDirection]: appearance.launchTransitionDirection }
    }]
  }
}

describe('stable 3.1.0 Windows migration acceptance', () => {
  it('accepts the exact installed schema-3 three-operation recipe', () => {
    expect(assertStableMigrationPolicy(policy)).toMatchObject({
      themeId: 'creators.signal-deck',
      pageTransitionDirection: 'right',
      launchTransitionDirection: 'down'
    })
    expect(policy.operations).toEqual([...STABLE_MIGRATION_OPERATIONS])
  })

  it('rejects a shared recipe, missing appearance or reordered operations', () => {
    for (const invalid of [
      { ...policy, schema: 2 },
      { ...policy, operations: ['appearance', 'discover-games', 'wallpapers'] },
      { ...policy, operations: ['discover-games', 'wallpapers'] },
      { ...policy, appearance: { ...appearance, themeId: 'official.classics' } },
      { ...policy, appearance: { ...appearance, pageTransitionDirection: 'sideways' } }
    ]) {
      expect(() => assertStableMigrationPolicy(invalid)).toThrow()
    }
  })

  it('asserts the product bridge state equals the installed recipe', () => {
    const proof = assertMigratedAppearance(policy, snapshot(), {
      fixture: { themeColor: '#17468C', glassMaterial: 'mica' }
    })
    expect(proof).toMatchObject({
      themeId: 'creators.signal-deck',
      pageTransitionDirection: 'right',
      launchTransitionDirection: 'down',
      hudSkin: 'creators.signal-deck'
    })
  })

  it('rejects a stale global theme, local launch override or overwritten user material', () => {
    const staleTheme = snapshot()
    staleTheme.choice.global = 'official.classics'
    expect(() => assertMigratedAppearance(policy, staleTheme)).toThrow('全局主题')

    const localEffect = snapshot()
    localEffect.apps[0].launchEffect = 'bloom'
    expect(() => assertMigratedAppearance(policy, localEffect)).toThrow('启动特效')

    expect(() => assertMigratedAppearance(policy, snapshot(), {
      fixture: { themeColor: '#FFFFFF', glassMaterial: 'mica' }
    })).toThrow('主题色')
  })

  it('requires a completed journal with the same recipe and a settled video task', () => {
    const journal = {
      schema: 1,
      target: '3.1.0',
      from: '2.0.5',
      phase: 'complete',
      fatalError: null,
      appearanceDone: true,
      policy,
      operations: policy.operations.map((id: string) => ({ id, phase: 'done' })),
      tasks: [{
        wallpaperId: 'video', kind: 'video', file: 'clip.webm', local: true,
        outcome: 'done', wallpaperName: 'clip.webm'
      }]
    }
    expect(assertStableMigrationJournal(journal, {
      version: '3.1.0',
      from: '2.0.5',
      policy,
      wallpaper: { wallpaperId: 'video', file: 'clip.webm' }
    })).toBe(journal)
    expect(() => assertStableMigrationJournal({ ...journal, phase: 'running' }, {
      version: '3.1.0', from: '2.0.5', policy
    })).toThrow('未完成')
    expect(() => assertStableMigrationJournal({
      ...journal,
      tasks: [{ ...journal.tasks[0], outcome: 'failed' }]
    }, {
      version: '3.1.0', from: '2.0.5', policy
    })).toThrow('未完成')
  })
})

function restartSnapshot() {
  const base = snapshot()
  return {
    ...base,
    apps: [{
      ...base.apps[0],
      wallpapers: [
        { id: 'w0', file: 'w0.png', name: 'w0', depth: { settings: { mode: 'smart' } } },
        { id: 'w1', file: 'w1.png', name: 'w1', depth: { settings: { mode: 'single' } } }
      ],
      wallpaperSettings: { strategy: 'loop', trigger: 'appSwitch', intervalMinutes: 30 },
      wallpaperIndex: 0,
      updatedAt: '2026-12-05T19:55:13.552Z'
    }]
  }
}

describe('stable 3.1.0 restart appearance acceptance', () => {
  it('allows only the normal startup rotation of the selected wallpaper', () => {
    const before = restartSnapshot()

    expect(assertRestartStableAppearance(before, restartSnapshot())).toEqual(before)

    const rotated = restartSnapshot()
    rotated.apps[0].wallpaperIndex = 1
    rotated.apps[0].updatedAt = '2026-12-05T19:55:15.280Z'
    expect(assertRestartStableAppearance(before, rotated)).toBe(rotated)
  })

  it('still compares the HUD, theme, wallpaper sources, list, depth and strategy', () => {
    const changes: Array<(value: ReturnType<typeof restartSnapshot>) => void> = [
      value => { value.choice.global = 'official.classics' },
      value => { value.apps[0].kevinHud.skin = 'official.classics' },
      value => { value.apps[0].wallpapers[1].file = 'other.png' },
      value => { value.apps[0].wallpapers[1].name = '改名' },
      value => { value.apps[0].wallpapers[1].depth.settings.mode = 'smart' },
      value => { value.apps[0].wallpaperSettings.strategy = 'random' },
      value => { value.apps[0].wallpaperSettings.trigger = 'launcherStart' },
      value => { value.apps[0].wallpapers.reverse() },
      value => { value.settings.sceneAtmosphere = 'official.classics' }
    ]
    for (const change of changes) {
      const before = restartSnapshot()
      const after = restartSnapshot()
      change(after)
      expect(() => assertRestartStableAppearance(before, after)).toThrow()
    }
  })

  it('requires the selected wallpaper index to stay inside the unchanged list', () => {
    for (const index of [-1, 1.5, 2]) {
      const before = restartSnapshot()
      const after = restartSnapshot()
      after.apps[0].wallpaperIndex = index
      expect(() => assertRestartStableAppearance(before, after)).toThrow('壁纸序号')
    }
  })

  it('does not excuse a selection or timestamp change without startup rotation', () => {
    const before = restartSnapshot()
    before.apps[0].wallpaperSettings.trigger = 'appLaunch'
    const moved = restartSnapshot()
    moved.apps[0].wallpaperSettings.trigger = 'appLaunch'
    moved.apps[0].wallpaperIndex = 1
    expect(() => assertRestartStableAppearance(before, moved)).toThrow('壁纸选择')

    const touched = restartSnapshot()
    touched.apps[0].wallpaperSettings.trigger = 'appLaunch'
    touched.apps[0].updatedAt = '2026-12-05T19:55:15.280Z'
    expect(() => assertRestartStableAppearance(before, touched)).toThrow('更新时间')
  })

  it('allows the no-op rotation timestamp but not a rolled-back clock', () => {
    const single = restartSnapshot()
    single.apps[0].wallpapers = [single.apps[0].wallpapers[0]]
    single.apps[0].wallpaperIndex = 0
    const touched = structuredClone(single)
    touched.apps[0].updatedAt = '2026-12-05T19:55:15.280Z'
    expect(assertRestartStableAppearance(single, touched)).toBe(touched)

    const rolledBack = restartSnapshot()
    rolledBack.apps[0].wallpaperIndex = 1
    rolledBack.apps[0].updatedAt = '2026-12-05T19:55:00.000Z'
    expect(() => assertRestartStableAppearance(restartSnapshot(), rolledBack)).toThrow('更新时间')
  })
})

describe('stable 3.1.0 one-time feature introduction policy', () => {
  const intro = {
    title: '3.1.0 新功能',
    body: '本次更新带来以下能力：',
    features: [
      '开放扩展包能力：扩展体系与 SDK v2 主题包协议',
      '景深壁纸：视频、单层与智能抠图双层',
      '数据骇客主题：码雨、发光条与场景氛围'
    ]
  }

  it('requires the three capability titles in order', () => {
    expect(assertStableFeatureIntroPolicy(intro)).toMatchObject({
      title: '3.1.0 新功能',
      titles: [...STABLE_FEATURE_INTRO_TITLES]
    })
    expect(() => assertStableFeatureIntroPolicy({
      ...intro,
      features: [intro.features[1], intro.features[0], intro.features[2]]
    })).toThrow('未按顺序')
    expect(() => assertStableFeatureIntroPolicy({
      ...intro,
      features: [intro.features[0], intro.features[1]]
    })).toThrow('数据骇客主题')
  })

  it('accepts the same ordered titles in body copy but rejects empty copy', () => {
    expect(assertStableFeatureIntroPolicy({
      title: '3.1.0 新功能',
      body: STABLE_FEATURE_INTRO_TITLES.map(title => title + '（随包说明）').join('\n'),
      features: []
    })).toMatchObject({ features: [], titles: [...STABLE_FEATURE_INTRO_TITLES] })
    expect(assertStableFeatureIntroPolicy({
      title: '3.1.0 新功能',
      body: STABLE_FEATURE_INTRO_TITLES.join('\n'),
      features: []
    })).toMatchObject({ features: [], titles: [...STABLE_FEATURE_INTRO_TITLES] })
    expect(() => assertStableFeatureIntroPolicy({ title: '3.1.0 新功能', body: '', features: [] }))
      .toThrow('没有可显示文案')
    expect(() => assertStableFeatureIntroPolicy({ body: intro.body, features: intro.features }))
      .toThrow('标题')
  })

  it('does not require prose beyond the bundled policy', () => {
    expect(() => assertStableFeatureIntroPolicy({
      ...intro,
      body: '任意随包正文',
      features: STABLE_FEATURE_INTRO_TITLES.map(title => title + '：随包说明')
    })).not.toThrow()
  })
})
