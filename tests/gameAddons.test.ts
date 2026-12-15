import { describe, expect, it } from 'vitest'
import type { AddonId, GachaGame, UpdateInfo } from '@shared/types'
import { ADDON_IDS, ADDONS } from '../src/main/addons/registry'
import {
  ConfigValidationError,
  normalizeLauncherConfig,
  validateLauncherConfig
} from '../src/main/services/configValidation'

const NEW_IDS = ['petitplanet', 'endfield', 'nte', 'identityv'] as const

describe('add-on catalog', () => {
  it('keeps every stable id and the real game process names', () => {
    expect(ADDON_IDS).toEqual([
      'genshin',
      'starrail',
      'zzz',
      'arknights',
      'petitplanet',
      'endfield',
      'nte',
      'identityv'
    ])
    expect(ADDONS.find(({ id }) => id === 'petitplanet')).toMatchObject({
      name: '星布谷地',
      capabilities: { gacha: true, update: true, gallery: true },
      defaultMonitorProcessNames: ['PetitPlanet.exe']
    })
    expect(ADDONS.find(({ id }) => id === 'endfield')).toMatchObject({
      name: '明日方舟：终末地',
      defaultMonitorProcessNames: ['Endfield.exe']
    })
    expect(ADDONS.find(({ id }) => id === 'nte')).toMatchObject({
      name: '异环',
      // The real game, not the root NTELauncher.exe.
      defaultMonitorProcessNames: ['HTGame.exe']
    })
    expect(ADDONS.find(({ id }) => id === 'identityv')).toMatchObject({
      name: '第五人格',
      capabilities: { gacha: false, update: true, gallery: true },
      // The real CN PC game, not the user's idv-login helper or installer.
      defaultMonitorProcessNames: ['dwrg.exe']
    })
  })
})

describe('config validation for new add-ons', () => {
  it.each(NEW_IDS)('accepts %s and keeps it after normalization', (addonId: AddonId) => {
    const config = normalizeLauncherConfig({
      version: 14,
      apps: [{ id: `app-${addonId}`, name: `Game ${addonId}`, addonId }]
    })
    expect(config.apps[0].addonId).toBe(addonId)
  })

  it('accepts a game directory that differs from the official launcher target', () => {
    const gameDirectory = 'D:\\Games\\EndField Game'
    const launcher = 'D:\\Games\\Hypergryph Launcher\\Launcher.exe'
    const config = normalizeLauncherConfig({
      version: 14,
      apps: [{
        id: 'endfield-app',
        name: '终末地',
        addonId: 'endfield',
        gameDirectory,
        launchMethods: [{
          id: 'official',
          name: '鹰角启动器',
          targetPath: launcher,
          arguments: '--game=Endfield --reason=4',
          workingDirectory: 'D:\\Games\\Hypergryph Launcher',
          runAsAdmin: true
        }],
        defaultLaunchMethodId: 'official'
      }]
    })
    expect(config.apps[0].gameDirectory).toBe(gameDirectory)
    expect(config.apps[0].launchMethods[0].targetPath).toBe(launcher)
  })

  it('still rejects an unknown add-on id', () => {
    expect(() => validateLauncherConfig({
      version: 14,
      apps: [{ id: 'unknown-app', name: 'Unknown', addonId: 'not-a-game' }]
    })).toThrow(ConfigValidationError)
  })
})

describe('shared game id contracts', () => {
  it('keeps the three new gacha games and excludes Identity V', () => {
    const games: GachaGame[] = ['petitplanet', 'endfield', 'nte']
    expect(games).toEqual(['petitplanet', 'endfield', 'nte'])
    const update: UpdateInfo = {
      game: 'identityv',
      currentVersion: null,
      latestVersion: null,
      preDownloadVersion: null,
      hasUpdate: false,
      supported: false,
      mainSizeBytes: 0,
      preDownloadSizeBytes: 0
    }
    expect(update.game).toBe('identityv')
    // @ts-expect-error Identity V has no gacha module.
    const identityVGacha: GachaGame = 'identityv'
    void identityVGacha
  })
})
