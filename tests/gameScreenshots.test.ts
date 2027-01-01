import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { discoveredGameToNewApp } from '@shared/gameDiscovery'

const electron = vi.hoisted(() => ({ pictures: '' }))
vi.mock('electron', () => ({
  app: {
    getPath: (name: string): string => {
      if (name !== 'pictures') throw new Error(`unexpected path ${name}`)
      if (!electron.pictures) throw new Error('pictures unavailable')
      return electron.pictures
    }
  }
}))

import {
  discoverGames,
  resolveGameScreenshotSuggestion,
  verifyGameDirectory
} from '../src/main/services/gameDiscovery'
import {
  applySuggestedScreenshotDirectory,
  isScreenshotSuggestionGame,
  knownPicturesDirectories,
  suggestScreenshotDirectoryForApp,
  suggestScreenshotDirectoryForGame
} from '../src/main/services/gameScreenshots'

let root = ''
let programFiles = ''
let profile = ''
let knownPictures = ''
let literalPictures = ''

async function file(path: string): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true })
  await fs.writeFile(path, '')
}

async function dir(path: string): Promise<void> {
  await fs.mkdir(path, { recursive: true })
}

async function petitPlanet(): Promise<string> {
  const directory = join(programFiles, '星布谷地', 'PetitPlanet Game')
  await file(join(directory, 'PetitPlanet.exe'))
  await dir(join(directory, 'PetitPlanet_Data'))
  return directory
}

async function endfield(): Promise<string> {
  const launcher = join(programFiles, 'Hypergryph Launcher')
  await file(join(launcher, 'Launcher.exe'))
  const directory = join(launcher, 'games', 'EndField Game')
  await file(join(directory, 'Endfield.exe'))
  await dir(join(directory, 'Endfield_Data'))
  await file(join(directory, 'Endfield_Data', 'config.ini'))
  return directory
}

async function nte(): Promise<string> {
  const directory = join(programFiles, 'NTE')
  await file(join(directory, 'NTELauncher.exe'))
  await file(join(directory, 'Client', 'WindowsNoEditor', 'HT', 'Binaries', 'Win64', 'HTGame.exe'))
  return directory
}

const environment = (): NodeJS.ProcessEnv => ({
  ProgramFiles: programFiles,
  USERPROFILE: profile
})

const emptyRegistry = { readCandidates: async () => [] }

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'kl-game-screenshots-'))
  programFiles = join(root, 'Program Files')
  profile = join(root, 'user')
  knownPictures = join(root, 'redirected Pictures')
  literalPictures = join(profile, 'Pictures')
  electron.pictures = knownPictures
  vi.stubEnv('USERPROFILE', profile)
  vi.stubEnv('HOME', '')
})

afterEach(async () => {
  vi.unstubAllEnvs()
  electron.pictures = ''
  await fs.rm(root, { recursive: true, force: true })
})

describe('known game screenshot locations', () => {
  it('prefers the redirected known Pictures folder for Endfield and NTE', async () => {
    const petit = await petitPlanet()
    const endfieldDirectory = await endfield()
    const nteDirectory = await nte()
    await dir(join(petit, 'PhotoAlbum'))
    await dir(join(knownPictures, 'ENDFIELD'))
    await dir(join(knownPictures, 'NevernessToEverness'))
    // A stale literal folder must not win over the redirected known folder.
    await dir(join(literalPictures, 'ENDFIELD'))
    await dir(join(literalPictures, 'NevernessToEverness'))

    expect(knownPicturesDirectories()).toEqual([knownPictures])
    const result = await discoverGames({
      environment: environment(),
      picturesDirectories: knownPicturesDirectories(),
      identityVInstall: false,
      registry: emptyRegistry
    })

    expect(result.candidates.map(({ game }) => game)).toEqual(['petitplanet', 'endfield', 'nte'])
    expect(result.candidates[0].suggestedScreenshotDirectory).toBe(join(petit, 'PhotoAlbum'))
    expect(result.candidates[1].suggestedScreenshotDirectory).toBe(join(knownPictures, 'ENDFIELD'))
    expect(result.candidates[2].suggestedScreenshotDirectory)
      .toBe(join(knownPictures, 'NevernessToEverness'))

    // The same resolver is used by manual binding and gallery re-checks.
    await expect(suggestScreenshotDirectoryForGame('endfield', endfieldDirectory))
      .resolves.toBe(join(knownPictures, 'ENDFIELD'))
    await expect(suggestScreenshotDirectoryForGame('nte', nteDirectory))
      .resolves.toBe(join(knownPictures, 'NevernessToEverness'))
  })

  it('falls back to literal Pictures when the known folder is unavailable or lacks the folder', async () => {
    const endfieldDirectory = await endfield()
    const nteDirectory = await nte()
    await dir(join(literalPictures, 'ENDFIELD'))
    await dir(join(literalPictures, 'NevernessToEverness'))

    // Electron reported a known folder, but it has no matching sub-folder.
    await dir(knownPictures)
    await expect(suggestScreenshotDirectoryForGame('endfield', endfieldDirectory))
      .resolves.toBe(join(literalPictures, 'ENDFIELD'))

    // Electron cannot report the known folder: the literal profile path is the fallback.
    electron.pictures = ''
    expect(knownPicturesDirectories()).toEqual([])
    const result = await discoverGames({
      environment: environment(),
      picturesDirectories: knownPicturesDirectories(),
      identityVInstall: false,
      registry: emptyRegistry
    })
    expect(result.candidates.find(({ game }) => game === 'endfield')?.suggestedScreenshotDirectory)
      .toBe(join(literalPictures, 'ENDFIELD'))
    await expect(suggestScreenshotDirectoryForGame('nte', nteDirectory))
      .resolves.toBe(join(literalPictures, 'NevernessToEverness'))
  })

  it('rejects a wrong addon or game identity and keeps the add payload path-free', async () => {
    const petit = await petitPlanet()
    await dir(join(petit, 'PhotoAlbum'))
    const result = await discoverGames({
      environment: environment(),
      picturesDirectories: [],
      identityVInstall: false,
      registry: emptyRegistry
    })
    const candidate = result.candidates[0]

    expect(await verifyGameDirectory('petitplanet', petit)).toBe(petit)
    expect(await verifyGameDirectory('endfield', petit)).toBeNull()
    expect(isScreenshotSuggestionGame('petitplanet')).toBe(true)
    expect(isScreenshotSuggestionGame('endfield')).toBe(true)
    expect(isScreenshotSuggestionGame('nte')).toBe(true)
    expect(isScreenshotSuggestionGame('genshin')).toBe(false)
    expect(isScreenshotSuggestionGame('identityv')).toBe(false)
    await expect(suggestScreenshotDirectoryForGame('genshin', petit)).resolves.toBeNull()
    await expect(suggestScreenshotDirectoryForGame('endfield', petit)).resolves.toBeNull()

    // Even after the player checks the box, discovery carries only the explicit
    // opt-in; the main process derives the real folder again on add.
    const optedIn = discoveredGameToNewApp(candidate, { useScreenshotSuggestion: true })
    expect(optedIn).toMatchObject({ useSuggestedScreenshotDirectory: true })
    expect(optedIn).not.toHaveProperty('screenshotDirectory')
    expect(discoveredGameToNewApp(candidate)).not.toHaveProperty('useSuggestedScreenshotDirectory')
    // A candidate without a verified suggestion cannot opt in.
    expect(discoveredGameToNewApp({ ...candidate, suggestedScreenshotDirectory: null }, {
      useScreenshotSuggestion: true
    })).not.toHaveProperty('useSuggestedScreenshotDirectory')
  })

  it('does not suggest a missing folder', async () => {
    const petit = await petitPlanet()
    const endfieldDirectory = await endfield()
    const nteDirectory = await nte()
    await dir(knownPictures)

    await expect(resolveGameScreenshotSuggestion('petitplanet', petit, { picturesDirectories: [] }))
      .resolves.toBeNull()
    await expect(suggestScreenshotDirectoryForGame('endfield', endfieldDirectory)).resolves.toBeNull()
    await expect(suggestScreenshotDirectoryForGame('nte', nteDirectory)).resolves.toBeNull()
  })

  it.skipIf(process.platform !== 'win32')('does not suggest a junction or symlinked screenshot folder', async () => {
    const petit = await petitPlanet()
    const endfieldDirectory = await endfield()
    const outside = join(root, 'outside')
    await dir(outside)
    await fs.symlink(outside, join(petit, 'PhotoAlbum'), 'junction')
    await dir(knownPictures)
    await fs.symlink(outside, join(knownPictures, 'ENDFIELD'), 'junction')

    await expect(suggestScreenshotDirectoryForGame('petitplanet', petit)).resolves.toBeNull()
    await expect(suggestScreenshotDirectoryForGame('endfield', endfieldDirectory)).resolves.toBeNull()
  })

  it('never auto-fills, applies only after explicit confirmation, and preserves a custom folder', async () => {
    const endfieldDirectory = await endfield()
    await dir(join(knownPictures, 'ENDFIELD'))
    const saved = join(knownPictures, 'ENDFIELD')

    const entry = {
      addonId: 'endfield' as const,
      gameDirectory: endfieldDirectory,
      screenshotDirectory: null
    }
    await expect(suggestScreenshotDirectoryForApp(entry)).resolves.toBe(saved)
    // Merely offering the suggestion does not change the entry.
    expect(entry.screenshotDirectory).toBeNull()
    await expect(applySuggestedScreenshotDirectory(entry)).resolves.toBe(saved)
    expect(entry.screenshotDirectory).toBe(saved)

    const custom = join(root, 'my own screenshots')
    await dir(custom)
    const existing = { ...entry, screenshotDirectory: custom }
    await expect(suggestScreenshotDirectoryForApp(existing)).resolves.toBeNull()
    await expect(applySuggestedScreenshotDirectory(existing)).rejects.toThrow('已设置截图目录')
    expect(existing.screenshotDirectory).toBe(custom)

    // Merely resolving the known folder neither stores a renderer-supplied path
    // nor widens the ordinary media authorisation for that directory.
    const { resolveScreenshotDirectoryChange } = await import('../src/main/services/mediaAccess')
    await expect(resolveScreenshotDirectoryChange(null, saved)).rejects.toThrow('未授权')
  })
})
