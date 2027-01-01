import { afterEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { discoveredGameToNewApp } from '@shared/gameDiscovery'
import { discoverGames } from '../src/main/services/gameDiscovery'
import {
  parseGameRegistryCandidates,
  type RegistryGameCandidate
} from '../src/main/services/gameRegistry'

const roots: string[] = []
const ISO = '2026-12-02T04:30:00.000Z'

async function file(path: string): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true })
  await fs.writeFile(path, '')
}

async function dir(path: string): Promise<void> {
  await fs.mkdir(path, { recursive: true })
}

async function temporaryRoot(): Promise<string> {
  const root = await fs.mkdtemp(join(tmpdir(), 'kl-endfield-discovery-'))
  roots.push(root)
  return root
}

type ClientChannel = 'official' | 'bilibili' | 'both' | 'none'

async function endfieldGame(
  directory: string,
  config: 'data' | 'root' = 'data',
  channel: ClientChannel = 'official'
): Promise<void> {
  await file(join(directory, 'Endfield.exe'))
  await dir(join(directory, 'Endfield_Data'))
  await fs.writeFile(join(directory, 'Endfield_Data', 'config.ini'), 'version=1.7.2\n')
  if (config === 'root') {
    await fs.writeFile(join(directory, 'config.ini'), 'version=1.7.2\n')
  }
  if (channel === 'official' || channel === 'both') {
    await file(join(directory, 'hgsdk.dll'))
  }
  if (channel === 'bilibili' || channel === 'both') {
    await file(join(directory, 'PCGameSDK.dll'))
  }
}

async function launcherRoot(directory: string): Promise<void> {
  await file(join(directory, 'Launcher.exe'))
}

async function discover(registryRows: RegistryGameCandidate[], base: string) {
  const programFiles = join(base, 'Program Files')
  await dir(programFiles)
  return discoverGames({
    environment: { ProgramFiles: programFiles, USERPROFILE: join(base, 'user') },
    identityVInstall: false,
    now: () => new Date(ISO),
    registry: { readCandidates: async () => registryRows }
  })
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })))
})

describe('Endfield registry discovery', () => {
  it('lists Arknights from the shared launcher root without reporting Endfield', async () => {
    const base = await temporaryRoot()
    const launcher = join(base, 'Hypergryph Launcher')
    await launcherRoot(launcher)
    const arknights = join(launcher, 'games', 'Arknights')
    await file(join(arknights, 'Arknights.exe'))
    await dir(join(arknights, 'Arknights_Data'))
    // A nested lookalike still must not make this an Endfield install.
    await file(join(arknights, 'Endfield.exe'))

    const result = await discover([
      { game: 'endfield', path: launcher, launcher: 'hypergryph' }
    ], base)

    expect(result.warnings).toEqual([])
    expect(result.candidates).toHaveLength(1)
    const candidate = result.candidates[0]
    expect(candidate).toMatchObject({
      game: 'arknights',
      name: '明日方舟',
      installDirectory: arknights,
      executablePath: join(arknights, 'Arknights.exe'),
      executableName: 'Arknights.exe',
      marker: 'Arknights_Data',
      source: 'registry',
      alreadyAdded: false,
      launch: {
        targetPath: join(arknights, 'Arknights.exe'),
        arguments: '',
        workingDirectory: arknights,
        runAsAdmin: true
      },
      monitorProcessNames: ['Arknights.exe'],
      suggestedScreenshotDirectory: null
    })
    expect(result.candidates.some(({ game }) => game === 'endfield')).toBe(false)
    expect(discoveredGameToNewApp(candidate)).toMatchObject({
      addonId: 'arknights',
      gameDirectory: arknights,
      launchMethods: [{
        targetPath: join(arknights, 'Arknights.exe'),
        arguments: '',
        workingDirectory: arknights,
        runAsAdmin: true
      }],
      monitorProcessNames: ['Arknights.exe']
    })
  })

  it('finds the CN Endfield layout under the exact registered launcher root', async () => {
    const base = await temporaryRoot()
    const launcher = join(base, 'Hypergryph Launcher')
    await launcherRoot(launcher)
    const game = join(launcher, 'games', 'EndField Game')
    await endfieldGame(game)
    const pictures = join(base, 'user', 'Pictures', 'ENDFIELD')
    await dir(pictures)

    const result = await discover([
      { game: 'endfield', path: launcher, launcher: 'hypergryph' }
    ], base)

    expect(result.warnings).toEqual([])
    expect(result.candidates).toHaveLength(1)
    const candidate = result.candidates[0]
    expect(candidate).toMatchObject({
      game: 'endfield',
      name: '明日方舟：终末地',
      installDirectory: game,
      executablePath: join(game, 'Endfield.exe'),
      executableName: 'Endfield.exe',
      marker: 'Endfield_Data + config.ini',
      source: 'registry',
      alreadyAdded: false,
      launchName: '鹰角启动器',
      launch: {
        targetPath: join(launcher, 'Launcher.exe'),
        arguments: '--game=Endfield --reason=4',
        workingDirectory: launcher,
        runAsAdmin: true
      },
      monitorProcessNames: ['Endfield.exe'],
      suggestedScreenshotDirectory: pictures
    })
    expect(discoveredGameToNewApp(candidate)).toMatchObject({
      addonId: 'endfield',
      gameDirectory: game,
      launchMethods: [{
        name: '鹰角启动器',
        targetPath: join(launcher, 'Launcher.exe'),
        arguments: '--game=Endfield --reason=4',
        workingDirectory: launcher,
        runAsAdmin: true
      }],
      monitorProcessNames: ['Endfield.exe']
    })
  })

  it('uses the confirmed official launcher for a separately registered game directory', async () => {
    const base = await temporaryRoot()
    const launcher = join(base, 'Hypergryph Launcher')
    await launcherRoot(launcher)
    const game = join(base, 'Custom Games', 'Endfield')
    await endfieldGame(game, 'root')
    // A same-name file in an unrelated directory must not be selected.
    await file(join(base, 'Unrelated', 'Launcher.exe'))

    const result = await discover([
      { game: 'endfield', path: launcher, launcher: 'hypergryph' },
      { game: 'endfield', path: game }
    ], base)

    expect(result.warnings).toEqual([])
    expect(result.candidates).toHaveLength(1)
    expect(result.candidates[0]).toMatchObject({
      game: 'endfield',
      installDirectory: game,
      executablePath: join(game, 'Endfield.exe'),
      marker: 'Endfield_Data + config.ini',
      source: 'registry',
      launchName: '鹰角启动器',
      launch: {
        targetPath: join(launcher, 'Launcher.exe'),
        arguments: '--game=Endfield --reason=4',
        workingDirectory: launcher
      },
      monitorProcessNames: ['Endfield.exe']
    })
  })

  it('does not attach the official launcher to a Bilibili client', async () => {
    const base = await temporaryRoot()
    const launcher = join(base, 'Hypergryph Launcher')
    await launcherRoot(launcher)
    const game = join(base, 'Custom Games', 'Endfield')
    await endfieldGame(game, 'root', 'bilibili')

    const result = await discover([
      { game: 'endfield', path: launcher, launcher: 'hypergryph' },
      { game: 'endfield', path: game }
    ], base)

    expect(result.warnings).toEqual([])
    expect(result.candidates).toEqual([])
  })

  it('does not attach the official launcher when the client channel is ambiguous', async () => {
    const base = await temporaryRoot()
    const launcher = join(base, 'Hypergryph Launcher')
    await launcherRoot(launcher)
    const game = join(base, 'Custom Games', 'Endfield')
    await endfieldGame(game, 'root', 'both')

    const result = await discover([
      { game: 'endfield', path: launcher, launcher: 'hypergryph' },
      { game: 'endfield', path: game }
    ], base)

    expect(result.warnings).toEqual([])
    expect(result.candidates).toEqual([])
  })

  it('does not guess between multiple registered launchers for an external game', async () => {
    const base = await temporaryRoot()
    const firstLauncher = join(base, 'Launcher A')
    const secondLauncher = join(base, 'Launcher B')
    await launcherRoot(firstLauncher)
    await launcherRoot(secondLauncher)
    const game = join(base, 'Elsewhere', 'Endfield Game')
    await endfieldGame(game)

    const result = await discover([
      { game: 'endfield', path: firstLauncher, launcher: 'hypergryph' },
      { game: 'endfield', path: secondLauncher, launcher: 'hypergryph' },
      { game: 'endfield', path: game }
    ], base)

    expect(result.warnings).toEqual([])
    expect(result.candidates).toEqual([])
  })

  it('does not scan a sibling Launcher.exe for an unregistered external game', async () => {
    const base = await temporaryRoot()
    const game = join(base, 'Elsewhere', 'Endfield Game')
    await endfieldGame(game)
    await file(join(base, 'Elsewhere', 'Tools', 'Launcher.exe'))

    const result = await discover([{ game: 'endfield', path: game }], base)

    expect(result.warnings).toEqual([])
    expect(result.candidates).toEqual([])
  })

  it('does not accept the launcher root itself as a game folder', async () => {
    const base = await temporaryRoot()
    const launcher = join(base, 'Hypergryph Launcher')
    await launcherRoot(launcher)
    await endfieldGame(launcher)

    const result = await discover([
      { game: 'endfield', path: launcher, launcher: 'hypergryph' }
    ], base)

    expect(result.candidates).toEqual([])
  })
})

describe('Endfield launcher registry rows', () => {
  it('accepts only the exact Hypergryph launcher role on an Endfield row', () => {
    const rows = parseGameRegistryCandidates(JSON.stringify([
      { game: 'endfield', path: 'D:\\Hypergryph Launcher', launcher: 'hypergryph' },
      { game: 'endfield', path: 'D:\\Games\\Endfield' },
      { game: 'genshin', path: 'C:\\Genshin', launcher: 'hypergryph' },
      { game: 'endfield', path: 'C:\\Bad', launcher: 'other' },
      { game: 'endfield', path: 'D:\\Hypergryph Launcher', launcher: 'hypergryph' }
    ]))
    expect(rows).toEqual([
      { game: 'endfield', path: 'D:\\Hypergryph Launcher', launcher: 'hypergryph' },
      { game: 'endfield', path: 'D:\\Games\\Endfield' }
    ])
  })

  it('keeps launcher and game rows at the same path distinct', () => {
    const rows = parseGameRegistryCandidates(JSON.stringify([
      { game: 'endfield', path: 'D:\\Both', launcher: 'hypergryph' },
      { game: 'endfield', path: 'D:\\Both' }
    ]))
    expect(rows).toEqual([
      { game: 'endfield', path: 'D:\\Both', launcher: 'hypergryph' },
      { game: 'endfield', path: 'D:\\Both' }
    ])
  })
})
