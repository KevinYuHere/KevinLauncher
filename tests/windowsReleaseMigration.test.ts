import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  assertMigratedAppearance,
  assertStableMigrationJournal,
  assertStableMigrationPolicy,
  migrationParameterKey,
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
