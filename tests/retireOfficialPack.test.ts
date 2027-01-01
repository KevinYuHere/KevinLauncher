import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { EMPTY_THEME_CHOICE } from '../src/shared/themePack'
import { retireRemovedOfficialChoices } from '../src/shared/themeChoice'
import { DEFAULT_GLASS_APPEARANCE } from '../src/shared/types'
import { DEFAULT_KEVIN_HUD } from '../src/shared/kevinHud'
import { retireRemovedOfficialSettings, type LauncherConfig } from '../src/main/services/configValidation'
import { isRetiredOfficialPack } from '../src/shared/officialExtensions'
import { normalizeUpgradeMigrationPolicy } from '../src/shared/upgradeMigration'
import { readFileSync } from 'node:fs'
import { CURRENT_VERSION } from '../src/main/services/appMigrations'

const host = vi.hoisted(() => ({ data: '', version: '3.1.0' }))
vi.mock('electron', () => ({
  app: { getPath: () => host.data, getVersion: () => host.version }
}))
vi.mock('../src/main/services/logger', () => ({ log: vi.fn(), recordDiagnostic: vi.fn() }))
vi.mock('../src/main/services/powershell', async importOriginal => ({
  ...await importOriginal<typeof import('../src/main/services/powershell')>(),
  runPowerShell: vi.fn(async () => 'False')
}))
vi.mock('../theme-sdk/creators.signal-deck.kltheme?asset', () => ({
  default: resolve('theme-sdk/creators.signal-deck.kltheme')
}))
vi.mock('../theme-sdk/official.classics.kltheme?asset', () => ({
  default: resolve('theme-sdk/official.classics.kltheme')
}))
vi.mock('../theme-sdk/official.kevinhud.kltheme?asset', () => ({
  default: resolve('theme-sdk/official.kevinhud.kltheme')
}))
vi.mock('../theme-sdk/official.qinglan.kltheme?asset', () => ({
  default: resolve('theme-sdk/official.qinglan.kltheme')
}))

const retired = 'official.frostcrown'
const userPack = 'lin.first-snow'

describe('retired official pack selection cleanup', () => {
  it('only retires the exact legacy owner and keeps every other selection', () => {
    const choice = {
      ...structuredClone(EMPTY_THEME_CHOICE),
      global: retired,
      click: retired,
      hold: retired,
      areas: { cards: retired, gallery: userPack, toast: retired + '.extra' },
      scopes: {
        'page.home': { theme: retired, materials: userPack + '/ink' },
        'page.gallery': { theme: retired }
      },
      params: {
        [retired + '/theme/frost']: 0.4,
        [userPack + '/theme/snow']: 0.7,
        [retired + '.extra/theme/frost']: 0.2
      },
      disabled: [retired, retired + '.extra', userPack],
      snow: { density: 27, thickness: 6 }
    }
    const result = retireRemovedOfficialChoices(choice, 'creators.signal-deck')
    expect(result.changed).toBe(true)
    expect(result.choice.global).toBe('creators.signal-deck')
    expect(result.choice.click).toBe('off')
    expect(result.choice.hold).toBe('off')
    expect(result.choice.areas).toEqual({ gallery: userPack, toast: retired + '.extra' })
    expect(result.choice.scopes).toEqual({
      'page.home': { materials: userPack + '/ink' }
    })
    expect(result.choice.params).toEqual({
      [userPack + '/theme/snow']: 0.7,
      [retired + '.extra/theme/frost']: 0.2
    })
    expect(result.choice.disabled).toEqual([retired + '.extra', userPack])
    expect(result.choice.snow).toEqual({ density: 27, thickness: 6 })
  })

  it('does not touch a choice that has no retired owner', () => {
    const choice = {
      ...structuredClone(EMPTY_THEME_CHOICE),
      global: userPack,
      click: 'off',
      hold: 'off',
      params: { [userPack + '/theme/snow']: 0.4 }
    }
    const result = retireRemovedOfficialChoices(choice, 'creators.signal-deck')
    expect(result.changed).toBe(false)
    expect(result.choice).toBe(choice)
  })

  it('recognises the retired ID only as a whole value', () => {
    expect(isRetiredOfficialPack(retired)).toBe(true)
    expect(isRetiredOfficialPack(retired + '.extra')).toBe(false)
    expect(isRetiredOfficialPack('official.classics')).toBe(false)
  })
})

describe('retired official app settings cleanup', () => {
  it('falls back to valid local options and preserves apps, wallpapers, fonts and user packages', () => {
    const config = {
      version: 3,
      apps: [
        {
          id: 'game-a',
          name: '游戏 A',
          launchWork: retired,
          clickWork: retired,
          ambienceWork: retired,
          launchEffect: 'nova',
          themeColor: '#123456',
          glass: { ...DEFAULT_GLASS_APPEARANCE, work: retired + '/cryo' },
          themeWorkParams: {
            [retired + '/transition.launch/assembly']: 'ridge',
            [userPack + '/transition.launch/assembly']: 2
          },
          kevinHud: {
            ...DEFAULT_KEVIN_HUD,
            skin: retired,
            skinSettings: { [retired]: { settings: { borderWidth: 1 } } }
          },
          wallpapers: [{ id: 'w1', file: 'w1.png', name: '旧壁纸', addedAt: '2020-01-01T00:00:00.000Z' }],
          wallpaperIndex: 0,
          launchMethods: [],
          updatedAt: '2020-01-01T00:00:00.000Z',
          createdAt: '2020-01-01T00:00:00.000Z'
        },
        {
          id: 'game-b',
          name: '游戏 B',
          launchWork: userPack,
          clickWork: 'starsnow',
          ambienceWork: 'off',
          kevinHud: { ...DEFAULT_KEVIN_HUD, skin: 'off' },
          launchMethods: [],
          updatedAt: '2020-01-01T00:00:00.000Z',
          createdAt: '2020-01-01T00:00:00.000Z'
        }
      ],
      launcher: {
        themeAreas: { cards: retired, toast: 'starsnow' },
        themeLocks: { cards: retired },
        legacyClickWork: retired,
        sceneAtmosphere: retired,
        fontFamily: 'Microsoft YaHei'
      }
    } as unknown as LauncherConfig
    expect(retireRemovedOfficialSettings(config)).toBe(true)
    const [first, second] = config.apps
    expect(first.launchWork).toBeUndefined()
    expect(first.clickWork).toBe('off')
    expect(first.ambienceWork).toBeUndefined()
    expect(first.glass?.work).toBeUndefined()
    expect(first.themeWorkParams).toEqual({
      [userPack + '/transition.launch/assembly']: 2
    })
    expect(first.kevinHud?.skin).toBeUndefined()
    expect(first.kevinHud?.skinSettings?.[retired]).toEqual({ settings: { borderWidth: 1 } })
    expect(first.launchEffect).toBe('nova')
    expect(first.themeColor).toBe('#123456')
    expect(first.wallpapers).toHaveLength(1)
    expect(second.launchWork).toBe(userPack)
    expect(second.clickWork).toBe('starsnow')
    expect(second.ambienceWork).toBe('off')
    expect(second.kevinHud?.skin).toBe('off')
    expect(config.launcher?.themeAreas).toEqual({ toast: 'starsnow' })
    expect(config.launcher?.themeLocks).toEqual({})
    expect(config.launcher?.legacyClickWork).toBeUndefined()
    expect(config.launcher?.sceneAtmosphere).toBe('none')
    expect(config.launcher?.fontFamily).toBe('Microsoft YaHei')
    expect(retireRemovedOfficialSettings(config)).toBe(false)
  })
  it('persists the fallback once so a later launch cannot restore the stale selection', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kl-retired-config-'))
    host.data = join(root, 'data')
    try {
      await mkdir(host.data, { recursive: true })
      const file = join(host.data, 'config.json')
      await writeFile(file, JSON.stringify({
        version: CURRENT_VERSION,
        apps: [{
          id: 'app', name: '应用', launchWork: retired,
          kevinHud: { ...DEFAULT_KEVIN_HUD, skin: retired },
          launchMethods: [{ id: 'app', name: '默认', targetPath: '', arguments: '', workingDirectory: '', runAsAdmin: true }]
        }],
        launcher: { sceneAtmosphere: retired }
      }))
      const { AppStore } = await import('../src/main/services/appStore')
      const loaded = await AppStore.load()
      expect(loaded.apps[0].launchWork).toBeUndefined()
      expect(loaded.apps[0].kevinHud?.skin).toBeUndefined()
      expect(loaded.launcher?.sceneAtmosphere).toBe('none')
      const onDisk = JSON.parse(await readFile(file, 'utf8'))
      expect(onDisk.apps[0].launchWork).toBeUndefined()
      expect(onDisk.apps[0].kevinHud.skin).toBeUndefined()
      expect(onDisk.launcher.sceneAtmosphere).toBe('none')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('one-time upgrade policy', () => {
  it('uses the current official pack for stable and keeps the retired pack out of Beta batches', () => {
    const stable = normalizeUpgradeMigrationPolicy(
      JSON.parse(readFileSync(join('resources', 'release-migrations', '3.1.0.json'), 'utf8'))
    )
    expect(stable).not.toBeNull()
    expect(stable?.operations).toEqual(['discover-games', 'appearance', 'wallpapers'])
    expect(stable?.appearance).toMatchObject({
      themeId: 'creators.signal-deck',
      clickWork: 'creators.signal-deck',
      launchWork: 'creators.signal-deck',
      hudSkin: 'creators.signal-deck',
      sceneAtmosphere: 'creators.signal-deck',
      pageTransitionDirection: 'right',
      launchTransitionDirection: 'down'
    })
    expect(stable?.wallpapers).toEqual({ video: 'single', image: 'smart' })

    const beta = normalizeUpgradeMigrationPolicy(
      JSON.parse(readFileSync(join('resources', 'release-migrations', '3.1.0-beta.4.json'), 'utf8'))
    )
    expect(beta).not.toBeNull()
    expect(beta?.appearance).toBeNull()
    expect(beta?.operations).toEqual(['discover-games', 'wallpapers'])
    expect(beta?.wallpapers).toEqual({ video: 'single', image: 'smart' })
  })

  it('still validates an old journal policy so its wallpaper batch can finish', () => {
    const legacy = normalizeUpgradeMigrationPolicy({
      schema: 2,
      version: '3.1.0',
      firstBeta: 3,
      replayFrom: '3.1.0-beta.4',
      operations: ['discover-games', 'appearance', 'wallpapers'],
      appearance: { themeId: retired, clickWork: retired, launchWork: retired, hudSkin: retired },
      wallpapers: { video: 'single', image: 'smart' }
    })
    expect(legacy).not.toBeNull()
    expect(legacy?.appearance?.themeId).toBe(retired)
    expect(legacy?.operations).toContain('wallpapers')
  })
})

describe('installed retired official archive', () => {
  let root = ''
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'kl-retired-pack-'))
    host.data = join(root, 'data')
    host.version = '3.1.0'
    await mkdir(join(host.data, 'theme-packs'), { recursive: true })
    vi.resetModules()
  })
  afterEach(async () => {
    vi.resetModules()
    await rm(root, { recursive: true, force: true })
  })

  it('keeps the old file on disk but never advertises or loads it', async () => {
    // The registry must skip this exact name before parsing the archive, so the
    // payload is deliberately not a valid theme package.
    const archive = join(host.data, 'theme-packs', retired + '.kltheme')
    await writeFile(archive, 'retained user file')
    await writeFile(join(host.data, 'theme-choice.json'), JSON.stringify({
      ...structuredClone(EMPTY_THEME_CHOICE),
      global: retired,
      click: retired,
      hold: retired,
      disabled: [retired]
    }))
    const { snapshot } = await import('../src/main/services/themeRegistry')
    const state = await snapshot()
    expect(state.packs.some((pack) => pack.manifest.id === retired)).toBe(false)
    expect(state.choice.global).toBe('creators.signal-deck')
    expect(state.choice.click).toBe('off')
    expect(state.choice.disabled).toEqual([])
    expect(state.warnings.join('\n')).not.toContain(retired + '.kltheme')
    expect(await readFile(archive, 'utf8')).toBe('retained user file')
  })
})
