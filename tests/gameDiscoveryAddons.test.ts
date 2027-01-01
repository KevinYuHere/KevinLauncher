import { afterEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { discoveredGameToNewApp } from '@shared/gameDiscovery'
import { discoverGames } from '../src/main/services/gameDiscovery'
import { parseGameRegistryCandidates } from '../src/main/services/gameRegistry'

const roots: string[] = []
const ISO = '2026-12-02T00:00:00.000Z'

async function file(path: string): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true })
  await fs.writeFile(path, '')
}

async function dir(path: string): Promise<void> {
  await fs.mkdir(path, { recursive: true })
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })))
})

async function base(): Promise<{ root: string; programFiles: string; profile: string }> {
  const root = await fs.mkdtemp(join(tmpdir(), 'kl-game-addons-'))
  roots.push(root)
  return {
    root,
    programFiles: join(root, 'Program Files'),
    profile: join(root, 'user')
  }
}

describe('new game layouts', () => {
  it('discovers Petit Planet, Endfield and NTE only from exact verified layouts', async () => {
    const { programFiles, profile } = await base()
    const petit = join(programFiles, '星布谷地', 'PetitPlanet Game')
    await file(join(petit, 'PetitPlanet.exe'))
    await dir(join(petit, 'PetitPlanet_Data'))
    await dir(join(petit, 'PhotoAlbum'))

    const launcher = join(programFiles, 'Hypergryph Launcher')
    await file(join(launcher, 'Launcher.exe'))
    const endfield = join(launcher, 'games', 'EndField Game')
    await file(join(endfield, 'Endfield.exe'))
    await dir(join(endfield, 'Endfield_Data'))
    await file(join(endfield, 'Endfield_Data', 'config.ini'))

    const nte = join(programFiles, 'NTE')
    await file(join(nte, 'NTELauncher.exe'))
    await file(join(nte, 'Client', 'WindowsNoEditor', 'HT', 'Binaries', 'Win64', 'HTGame.exe'))

    await dir(join(profile, 'Pictures', 'ENDFIELD'))
    await dir(join(profile, 'Pictures', 'NevernessToEverness'))

    const result = await discoverGames({
      environment: { ProgramFiles: programFiles, USERPROFILE: profile },
      identityVInstall: false,
      now: () => new Date(ISO),
      registry: { readCandidates: async () => [] }
    })

    expect(result.warnings).toEqual([])
    expect(result.candidates.map(({ game }) => game)).toEqual(['petitplanet', 'endfield', 'nte'])

    const petitCandidate = result.candidates[0]
    expect(petitCandidate).toMatchObject({
      installDirectory: petit,
      executablePath: join(petit, 'PetitPlanet.exe'),
      executableName: 'PetitPlanet.exe',
      marker: 'PetitPlanet_Data',
      source: 'common-path',
      alreadyAdded: false,
      launch: {
        targetPath: join(petit, 'PetitPlanet.exe'),
        arguments: '',
        workingDirectory: petit,
        runAsAdmin: true
      },
      monitorProcessNames: ['PetitPlanet.exe'],
      suggestedScreenshotDirectory: join(petit, 'PhotoAlbum')
    })

    const endfieldCandidate = result.candidates[1]
    expect(endfieldCandidate).toMatchObject({
      installDirectory: endfield,
      executablePath: join(endfield, 'Endfield.exe'),
      marker: 'Endfield_Data + config.ini',
      launchName: '鹰角启动器',
      launch: {
        targetPath: join(launcher, 'Launcher.exe'),
        arguments: '--game=Endfield --reason=4',
        workingDirectory: launcher,
        runAsAdmin: true
      },
      monitorProcessNames: ['Endfield.exe'],
      suggestedScreenshotDirectory: join(profile, 'Pictures', 'ENDFIELD')
    })

    const nteCandidate = result.candidates[2]
    const nteGame = join(nte, 'Client', 'WindowsNoEditor', 'HT', 'Binaries', 'Win64')
    expect(nteCandidate).toMatchObject({
      installDirectory: nte,
      executablePath: join(nteGame, 'HTGame.exe'),
      marker: 'NTELauncher.exe + HTGame.exe',
      launch: {
        targetPath: join(nteGame, 'HTGame.exe'),
        arguments: '',
        workingDirectory: nteGame,
        runAsAdmin: true
      },
      monitorProcessNames: ['HTGame.exe'],
      suggestedScreenshotDirectory: join(profile, 'Pictures', 'NevernessToEverness')
    })
    // The launcher is still the required detection/registration marker, but it
    // must never be offered as the default launch target or launcher label.
    expect(nteCandidate.launchName).toBeUndefined()
    expect(nteCandidate.launch?.targetPath).not.toBe(join(nte, 'NTELauncher.exe'))

    expect(discoveredGameToNewApp(endfieldCandidate)).toMatchObject({
      name: '明日方舟：终末地',
      addonId: 'endfield',
      gameDirectory: endfield,
      launchMethods: [{
        name: '鹰角启动器',
        targetPath: join(launcher, 'Launcher.exe'),
        arguments: '--game=Endfield --reason=4',
        workingDirectory: launcher,
        runAsAdmin: true
      }],
      monitorProcessNames: ['Endfield.exe']
    })
    const nteApp = discoveredGameToNewApp(nteCandidate)
    expect(nteApp).toMatchObject({
      addonId: 'nte',
      gameDirectory: nte,
      launchMethods: [{
        targetPath: join(nteGame, 'HTGame.exe'),
        arguments: '',
        workingDirectory: nteGame,
        runAsAdmin: true
      }],
      monitorProcessNames: ['HTGame.exe']
    })
    expect(nteApp.launchMethods[0]).not.toHaveProperty('name')
    // Discovery may suggest a screenshot folder, but the add payload must not
    // carry an unauthorised directory into config.
    expect(discoveredGameToNewApp(endfieldCandidate)).not.toHaveProperty('screenshotDirectory')
  })

  it('does not suggest screenshot folders that do not exist yet', async () => {
    const { programFiles, profile } = await base()
    const petit = join(programFiles, 'PetitPlanet', 'PetitPlanet Game')
    await file(join(petit, 'PetitPlanet.exe'))
    await dir(join(petit, 'PetitPlanet_Data'))
    await file(join(programFiles, 'Endfield', 'Game', 'Endfield.exe'))
    await dir(join(programFiles, 'Endfield', 'Game', 'Endfield_Data'))
    await file(join(programFiles, 'Endfield', 'Game', 'Endfield_Data', 'config.ini'))
    await file(join(programFiles, 'Endfield', 'Launcher.exe'))
    const nte = join(programFiles, '异环')
    await file(join(nte, 'NTELauncher.exe'))
    await file(join(nte, 'Client', 'WindowsNoEditor', 'HT', 'Binaries', 'Win64', 'HTGame.exe'))

    const result = await discoverGames({
      environment: { ProgramFiles: programFiles, USERPROFILE: profile },
      identityVInstall: false,
      registry: { readCandidates: async () => [] }
    })
    expect(result.candidates.map(({ game }) => game)).toEqual(['petitplanet', 'endfield', 'nte'])
    for (const candidate of result.candidates) {
      expect(candidate.suggestedScreenshotDirectory).toBeNull()
    }
  })

  it('accepts the plain config.ini fallback at the Endfield game root', async () => {
    const { programFiles } = await base()
    const launcher = join(programFiles, 'GRYPHLINK')
    await file(join(launcher, 'Launcher.exe'))
    const endfield = join(launcher, 'EndField Game')
    await file(join(endfield, 'Endfield.exe'))
    await dir(join(endfield, 'Endfield_Data'))
    await file(join(endfield, 'config.ini'))

    const result = await discoverGames({
      environment: { ProgramFiles: programFiles },
      identityVInstall: false,
      registry: { readCandidates: async () => [] }
    })
    expect(result.candidates).toHaveLength(1)
    expect(result.candidates[0]).toMatchObject({
      game: 'endfield',
      installDirectory: endfield,
      launch: {
        targetPath: join(launcher, 'Launcher.exe'),
        workingDirectory: launcher
      }
    })
  })

  it('rejects lookalike, missing-launcher, wrong-region and IdentityV shortcuts', async () => {
    const { programFiles } = await base()

    // Global Petit Planet folder is intentionally not a CN discovery layout.
    const globalPetit = join(programFiles, 'Petit Planet', 'Petit Planet Game')
    await file(join(globalPetit, 'PetitPlanet.exe'))
    await dir(join(globalPetit, 'PetitPlanet_Data'))

    // Endfield without its official launcher must not receive a direct-start
    // candidate (the game rejects that entry).
    const endfield = join(programFiles, 'Endfield', 'Game')
    await file(join(endfield, 'Endfield.exe'))
    await dir(join(endfield, 'Endfield_Data'))
    await file(join(endfield, 'config.ini'))

    // Same name but incomplete marker set.
    const incomplete = join(programFiles, 'Endfield 2', 'Game')
    await file(join(incomplete, 'Endfield.exe'))
    await dir(join(incomplete, 'Endfield_Data'))

    // NTE without the root launcher is not a verified install.
    const nte = join(programFiles, 'NTE')
    await file(join(nte, 'Client', 'WindowsNoEditor', 'HT', 'Binaries', 'Win64', 'HTGame.exe'))

    // A bare lookalike executable is not an idv-login install and must never
    // become an Identity V candidate. The real CN process is dwrg.exe.
    await file(join(programFiles, 'Netease', 'IdentityV', 'IdentityV.exe'))

    // Unrelated executable under a known base is ignored.
    await file(join(programFiles, 'Hypergryph Launcher', 'Unrelated.exe'))

    const result = await discoverGames({
      environment: { ProgramFiles: programFiles },
      identityVInstall: false,
      registry: { readCandidates: async () => [] }
    })
    expect(result.candidates).toEqual([])
  })
})

describe('new registry rows', () => {
  it('accepts stable ids for the added modules and still rejects unknown ones', () => {
    const parsed = parseGameRegistryCandidates(JSON.stringify([
      { game: 'petitplanet', path: 'D:\\Games\\PetitPlanet Game' },
      { game: 'endfield', path: 'D:\\Games\\EndField Game' },
      { game: 'nte', path: 'D:\\Games\\NTE' },
      { game: 'identityv', path: 'D:\\Games\\IdentityV' },
      { game: 'unknown', path: 'D:\\Games\\x' },
      { game: 'endfield', path: 42 },
      { game: 'nte', path: '   ' },
      { game: 'petitplanet', path: 'D:\\Games\\PetitPlanet Game' }
    ]))
    expect(parsed).toEqual([
      { game: 'petitplanet', path: 'D:\\Games\\PetitPlanet Game' },
      { game: 'endfield', path: 'D:\\Games\\EndField Game' },
      { game: 'nte', path: 'D:\\Games\\NTE' },
      { game: 'identityv', path: 'D:\\Games\\IdentityV' }
    ])
  })
})
