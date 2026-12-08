import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
  DEFAULT_GLASS_APPEARANCE,
  DEFAULT_WALLPAPER_SETTINGS,
  type AppEntry
} from '../src/shared/types'
import type { GameDiscoveryCandidate } from '../src/shared/gameDiscovery'

/**
 * The two discovered games must use the icon from their verified real game
 * root. Nothing is shipped: PowerShell extracts the icon on this machine.
 *
 * Identity V's idv-login BAT is only a launcher. Its real body is the directory
 * with `dwrg.exe` and the marker; that body and `dwrg.exe` tracking are also
 * repaired for existing entries. Petit Planet's own executable gives the real
 * icon while Electron's large shell icon did not.
 */

const host = vi.hoisted(() => ({
  data: '',
  fileIcon: vi.fn(),
  runPowerShell: vi.fn()
}))
const scan = vi.hoisted(() => vi.fn())

vi.mock('electron', () => ({
  app: {
    getPath: () => host.data,
    getFileIcon: (...args: unknown[]) => host.fileIcon(...args)
  }
}))
vi.mock('../src/main/services/logger', () => ({ log: vi.fn() }))
vi.mock('../src/main/services/powershell', async importOriginal => ({
  ...await importOriginal<typeof import('../src/main/services/powershell')>(),
  runPowerShell: (...args: unknown[]) => host.runPowerShell(...args)
}))
vi.mock('../src/main/services/installedGameScan', () => ({
  scanInstalledGames: scan
}))

const legacyBatIcon = resolve('tests/fixtures/discovered-game-icons/legacy-shell-bat.png')
const legacyExeIcon = resolve('tests/fixtures/discovered-game-icons/legacy-shell-exe.png')
const ISO = '2026-12-06T00:00:00.000Z'
const IDV_BAT = '点我启动工具.bat'

interface EntryOptions {
  id: string
  addonId: AppEntry['addonId']
  targetPath: string
  arguments?: string
  iconFile: string | null
  gameDirectory?: string | null
  monitorProcessNames?: string[]
}

function entry(options: EntryOptions): AppEntry {
  const method = {
    id: `${options.id}-default`,
    name: '默认',
    targetPath: options.targetPath,
    arguments: options.arguments ?? '',
    workingDirectory: dirname(options.targetPath),
    runAsAdmin: true
  }
  return {
    id: options.id,
    name: options.id,
    moduleLabel: null,
    launchMethods: [method],
    defaultLaunchMethodId: method.id,
    gameDirectory: options.gameDirectory ?? null,
    environmentVariables: {},
    addonId: options.addonId,
    iconFile: options.iconFile,
    wallpapers: [],
    wallpaperSettings: { ...DEFAULT_WALLPAPER_SETTINGS },
    wallpaperIndex: 0,
    themeColor: null,
    glass: { ...DEFAULT_GLASS_APPEARANCE },
    autoTheme: true,
    backgroundBlur: 0,
    backgroundDim: 25,
    screenshotDirectory: null,
    monitorProcessNames: options.monitorProcessNames ?? [],
    gachaShowSecond: true,
    linkedLaunchIds: [],
    defaultLinkedLaunchId: null,
    launchEffect: 'none',
    createdAt: ISO,
    updatedAt: ISO
  }
}

let work: string

function iconPath(name: string): string {
  return join(host.data, 'icons', name)
}

async function writeConfig(apps: AppEntry[]): Promise<void> {
  await fs.mkdir(host.data, { recursive: true })
  await fs.writeFile(join(host.data, 'config.json'), JSON.stringify({ version: 14, apps }))
}

async function readConfig(): Promise<{ apps: AppEntry[] }> {
  return JSON.parse(await fs.readFile(join(host.data, 'config.json'), 'utf8'))
}

async function saveIcon(bytes: Buffer): Promise<string> {
  const { IconStore } = await import('../src/main/services/icon')
  return IconStore.savePng(bytes)
}

async function makeIdentityVGame(name = 'dwrg', withIco = true): Promise<string> {
  const root = join(work, name)
  await fs.mkdir(root, { recursive: true })
  const executable = join(root, 'dwrg.exe')
  await fs.writeFile(executable, 'temporary fake executable')
  await fs.writeFile(join(root, '.idv-login-installation.json'), JSON.stringify({
    path: executable,
    startup_path: 'dwrg.exe'
  }))
  if (withIco) await fs.writeFile(join(root, 'dwrg.ico'), 'temporary fake icon')
  return root
}

async function makePetitPlanetGame(name = 'petitplanet'): Promise<string> {
  const root = join(work, name)
  await fs.mkdir(join(root, 'PetitPlanet_Data'), { recursive: true })
  await fs.writeFile(join(root, 'PetitPlanet.exe'), 'temporary fake executable')
  return root
}

async function makeLauncher(name = 'idv-login'): Promise<{ root: string; target: string }> {
  const root = join(work, name)
  await fs.mkdir(root, { recursive: true })
  const target = join(root, IDV_BAT)
  await fs.writeFile(target, 'temporary fake bat')
  return { root, target }
}

function idvDiscoveryCandidate(
  installDirectory: string,
  targetPath: string,
  suggestedGameDirectory: string | null
): GameDiscoveryCandidate {
  return {
    game: 'identityv',
    name: '第五人格',
    installDirectory,
    executablePath: targetPath,
    executableName: IDV_BAT,
    marker: '点我启动工具.bat + python-embed/python.exe + src/main.pyc',
    source: 'third-party',
    alreadyAdded: true,
    requiresGameDirectory: true,
    suggestedGameDirectory,
    monitorProcessNames: ['dwrg.exe'],
    launch: {
      targetPath,
      arguments: '--open-ui',
      workingDirectory: installDirectory,
      runAsAdmin: true
    }
  }
}

function scanResult(candidates: GameDiscoveryCandidate[]) {
  return { candidates, warnings: [], scannedAt: ISO }
}

beforeEach(async () => {
  work = await fs.mkdtemp(join(tmpdir(), 'kl-discovered-icons-'))
  host.data = join(work, 'data')
  await fs.mkdir(host.data, { recursive: true })
  host.fileIcon.mockReset()
  host.fileIcon.mockResolvedValue(undefined)
  host.runPowerShell.mockReset()
  host.runPowerShell.mockResolvedValue(Buffer.from('extracted-game-icon').toString('base64'))
  scan.mockReset()
  scan.mockResolvedValue(scanResult([]))
  vi.resetModules()
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.resetModules()
  await fs.rm(work, { recursive: true, force: true })
})

describe('actual game icon extraction', () => {
  it('uses the sibling dwrg.ico for Identity V and never asks Electron', async () => {
    const { target } = await makeLauncher()
    const game = await makeIdentityVGame()
    host.runPowerShell.mockResolvedValue(Buffer.from('idv-icon').toString('base64'))
    const app = entry({
      id: 'idv',
      addonId: 'identityv',
      targetPath: target,
      arguments: '--open-ui',
      iconFile: null,
      gameDirectory: game
    })

    const { applyImportedAppIcon } = await import('../src/main/services/discoveredGameIcons')
    await applyImportedAppIcon(app)

    expect(app.iconFile).not.toBeNull()
    expect(await fs.readFile(iconPath(app.iconFile!))).toEqual(Buffer.from('idv-icon'))
    expect(host.runPowerShell).toHaveBeenCalledTimes(1)
    const script = host.runPowerShell.mock.calls[0][0] as string
    expect(script).toContain('Add-Type -AssemblyName System.Drawing')
    expect(script).toContain('dwrg.ico')
    expect(script).toContain('ExtractAssociatedIcon')
    expect(host.fileIcon).not.toHaveBeenCalled()
  })

  it('falls back to the verified dwrg.exe when dwrg.ico is absent', async () => {
    const { target } = await makeLauncher()
    const game = await makeIdentityVGame('dwrg', false)
    host.runPowerShell.mockResolvedValue(Buffer.from('idv-exe-icon').toString('base64'))
    const app = entry({
      id: 'idv',
      addonId: 'identityv',
      targetPath: target,
      arguments: '--open-ui',
      iconFile: null,
      gameDirectory: game
    })

    const { applyImportedAppIcon } = await import('../src/main/services/discoveredGameIcons')
    await applyImportedAppIcon(app)

    expect(await fs.readFile(iconPath(app.iconFile!))).toEqual(Buffer.from('idv-exe-icon'))
    const script = host.runPowerShell.mock.calls[0][0] as string
    expect(script).toContain('dwrg.exe')
    expect(script).toContain('ExtractAssociatedIcon')
    expect(host.fileIcon).not.toHaveBeenCalled()
  })

  it('never treats the idv-login launcher directory as the game root', async () => {
    const { root, target } = await makeLauncher()
    const app = entry({
      id: 'idv',
      addonId: 'identityv',
      targetPath: target,
      arguments: '--open-ui',
      iconFile: null,
      gameDirectory: root
    })

    const { applyImportedAppIcon } = await import('../src/main/services/discoveredGameIcons')
    await applyImportedAppIcon(app)

    expect(app.iconFile).toBeNull()
    expect(host.runPowerShell).not.toHaveBeenCalled()
    expect(host.fileIcon).not.toHaveBeenCalled()
  })

  it('extracts Petit Planet only from the verified executable layout', async () => {
    const game = await makePetitPlanetGame()
    host.runPowerShell.mockResolvedValue(Buffer.from('petit-icon').toString('base64'))
    const app = entry({
      id: 'petit',
      addonId: 'petitplanet',
      targetPath: join(game, 'PetitPlanet.exe'),
      iconFile: null,
      gameDirectory: game
    })

    const { applyImportedAppIcon } = await import('../src/main/services/discoveredGameIcons')
    await applyImportedAppIcon(app)

    expect(await fs.readFile(iconPath(app.iconFile!))).toEqual(Buffer.from('petit-icon'))
    const script = host.runPowerShell.mock.calls[0][0] as string
    expect(script).toContain('PetitPlanet.exe')
    expect(script).toContain('ExtractAssociatedIcon')
    expect(host.fileIcon).not.toHaveBeenCalled()

    const incomplete = join(work, 'petitplanet-incomplete')
    await fs.mkdir(incomplete, { recursive: true })
    await fs.writeFile(join(incomplete, 'PetitPlanet.exe'), 'temporary fake executable')
    const bad = entry({
      id: 'petit-bad',
      addonId: 'petitplanet',
      targetPath: join(incomplete, 'PetitPlanet.exe'),
      iconFile: null,
      gameDirectory: incomplete
    })
    await applyImportedAppIcon(bad)
    expect(bad.iconFile).toBeNull()
    expect(host.runPowerShell).toHaveBeenCalledTimes(1)
    expect(host.fileIcon).not.toHaveBeenCalled()
  })

  it('keeps the old Electron extraction for unrelated add-ons and custom launch shapes', async () => {
    const shellPng = Buffer.from('shell-extracted-png')
    host.fileIcon.mockResolvedValue({
      isEmpty: () => false,
      toPNG: () => shellPng
    })
    const genshin = entry({
      id: 'genshin',
      addonId: 'genshin',
      targetPath: join(work, 'Genshin', 'YuanShen.exe'),
      iconFile: null,
      gameDirectory: join(work, 'Genshin')
    })
    const customIdentityV = entry({
      id: 'custom-idv',
      addonId: 'identityv',
      targetPath: join(work, 'Tools', 'start-game.exe'),
      arguments: '--open-ui',
      iconFile: null
    })

    const { applyImportedAppIcon } = await import('../src/main/services/discoveredGameIcons')
    await applyImportedAppIcon(genshin)
    await applyImportedAppIcon(customIdentityV)

    expect(host.runPowerShell).not.toHaveBeenCalled()
    expect(host.fileIcon).toHaveBeenCalledTimes(2)
    expect(await fs.readFile(iconPath(genshin.iconFile!))).toEqual(shellPng)
    expect(await fs.readFile(iconPath(customIdentityV.iconFile!))).toEqual(shellPng)
  })

  it('keeps Electron failures best-effort for unrelated apps', async () => {
    host.fileIcon.mockRejectedValue(new Error('shell extraction failed'))
    const app = entry({
      id: 'genshin',
      addonId: 'genshin',
      targetPath: join(work, 'Genshin', 'YuanShen.exe'),
      iconFile: null
    })

    const { applyImportedAppIcon } = await import('../src/main/services/discoveredGameIcons')
    await expect(applyImportedAppIcon(app)).resolves.toBeUndefined()
    expect(app.iconFile).toBeNull()
  })
})

describe('legacy auto-imported tracking and icon repair', () => {
  it('is a no-op on a clean profile with no historical entry', async () => {
    await writeConfig([])

    const { repairLegacyDiscoveredGameIcons } = await import('../src/main/services/discoveredGameIcons')
    await expect(repairLegacyDiscoveredGameIcons()).resolves.toBe(0)

    expect(scan).not.toHaveBeenCalled()
    expect(host.runPowerShell).not.toHaveBeenCalled()
    expect(host.fileIcon).not.toHaveBeenCalled()
    await expect(readConfig()).resolves.toEqual({ version: 14, apps: [] })
  })

  it('repairs missing Identity V tracking from one quick scan without touching a custom icon', async () => {
    const { root: launcher, target } = await makeLauncher()
    const game = await makeIdentityVGame()
    const custom = await saveIcon(Buffer.from('user-selected-identityv-icon'))
    await writeConfig([
      entry({
        id: 'idv',
        addonId: 'identityv',
        targetPath: target,
        arguments: '--open-ui',
        iconFile: custom,
        gameDirectory: null,
        monitorProcessNames: []
      })
    ])
    scan.mockResolvedValue(scanResult([idvDiscoveryCandidate(launcher, target, game)]))

    const { repairLegacyDiscoveredGameIcons } = await import('../src/main/services/discoveredGameIcons')
    await expect(repairLegacyDiscoveredGameIcons()).resolves.toBe(1)

    expect(scan).toHaveBeenCalledTimes(1)
    expect(scan).toHaveBeenCalledWith({ mode: 'quick', addonId: 'identityv' })
    expect(host.runPowerShell).not.toHaveBeenCalled()
    let after = await readConfig()
    expect(after.apps[0].gameDirectory).toBe(game)
    expect(after.apps[0].monitorProcessNames).toEqual(['dwrg.exe'])
    expect(after.apps[0].iconFile).toBe(custom)

    // Once the body is verified, a second run is a no-op and does not scan.
    await expect(repairLegacyDiscoveredGameIcons()).resolves.toBe(0)
    expect(scan).toHaveBeenCalledTimes(1)
    after = await readConfig()
    expect(after.apps[0].gameDirectory).toBe(game)
    expect(after.apps[0].monitorProcessNames).toEqual(['dwrg.exe'])
    expect(after.apps[0].iconFile).toBe(custom)
  })

  it('keeps a cleared Identity V icon cleared while repairing tracking', async () => {
    const { root: launcher, target } = await makeLauncher()
    const game = await makeIdentityVGame()
    await writeConfig([
      entry({
        id: 'idv',
        addonId: 'identityv',
        targetPath: target,
        arguments: '--open-ui',
        iconFile: null,
        gameDirectory: null
      })
    ])
    scan.mockResolvedValue(scanResult([idvDiscoveryCandidate(launcher, target, game)]))

    const { repairLegacyDiscoveredGameIcons } = await import('../src/main/services/discoveredGameIcons')
    await expect(repairLegacyDiscoveredGameIcons()).resolves.toBe(1)

    const after = await readConfig()
    expect(after.apps[0].gameDirectory).toBe(game)
    expect(after.apps[0].monitorProcessNames).toEqual(['dwrg.exe'])
    expect(after.apps[0].iconFile).toBeNull()
    expect(host.runPowerShell).not.toHaveBeenCalled()
  })

  it('repairs the known Identity V generic icon and tracking in the same entry count', async () => {
    const { root: launcher, target } = await makeLauncher()
    const game = await makeIdentityVGame()
    const generic = await saveIcon(await fs.readFile(legacyBatIcon))
    await writeConfig([
      entry({
        id: 'idv',
        addonId: 'identityv',
        targetPath: target,
        arguments: '--open-ui',
        iconFile: generic,
        gameDirectory: null
      })
    ])
    scan.mockResolvedValue(scanResult([idvDiscoveryCandidate(launcher, target, game)]))
    host.runPowerShell.mockResolvedValue(Buffer.from('repaired-idv-icon').toString('base64'))

    const { repairLegacyDiscoveredGameIcons } = await import('../src/main/services/discoveredGameIcons')
    await expect(repairLegacyDiscoveredGameIcons()).resolves.toBe(1)

    expect(scan).toHaveBeenCalledTimes(1)
    expect(host.runPowerShell).toHaveBeenCalledTimes(1)
    expect(host.runPowerShell.mock.calls[0][0] as string).toContain('dwrg.ico')
    const after = await readConfig()
    expect(after.apps[0].gameDirectory).toBe(game)
    expect(after.apps[0].monitorProcessNames).toEqual(['dwrg.exe'])
    expect(after.apps[0].iconFile).not.toBe(generic)
    expect(await fs.readFile(iconPath(after.apps[0].iconFile!))).toEqual(Buffer.from('repaired-idv-icon'))

    await expect(repairLegacyDiscoveredGameIcons()).resolves.toBe(0)
    expect(scan).toHaveBeenCalledTimes(1)
    expect(host.runPowerShell).toHaveBeenCalledTimes(1)
  })

  it('repairs the known Petit Planet generic icon without a launcher scan', async () => {
    const game = await makePetitPlanetGame()
    const generic = await saveIcon(await fs.readFile(legacyExeIcon))
    await writeConfig([
      entry({
        id: 'petit',
        addonId: 'petitplanet',
        targetPath: join(game, 'PetitPlanet.exe'),
        iconFile: generic,
        gameDirectory: game
      })
    ])
    host.runPowerShell.mockResolvedValue(Buffer.from('repaired-petit-icon').toString('base64'))

    const { repairLegacyDiscoveredGameIcons } = await import('../src/main/services/discoveredGameIcons')
    await expect(repairLegacyDiscoveredGameIcons()).resolves.toBe(1)

    expect(scan).not.toHaveBeenCalled()
    expect(host.runPowerShell).toHaveBeenCalledTimes(1)
    expect(host.runPowerShell.mock.calls[0][0] as string).toContain('PetitPlanet.exe')
    const after = await readConfig()
    expect(after.apps[0].iconFile).not.toBe(generic)
    expect(await fs.readFile(iconPath(after.apps[0].iconFile!))).toEqual(Buffer.from('repaired-petit-icon'))

    await expect(repairLegacyDiscoveredGameIcons()).resolves.toBe(0)
    expect(scan).not.toHaveBeenCalled()
    expect(host.runPowerShell).toHaveBeenCalledTimes(1)
  })

  it('recognizes a stored icon byte-identical to the current shell default', async () => {
    const game = await makePetitPlanetGame()
    const shellBytes = Buffer.from('current-machine-shell-default')
    const generic = await saveIcon(shellBytes)
    host.fileIcon.mockResolvedValue({
      isEmpty: () => false,
      toPNG: () => shellBytes
    })
    await writeConfig([
      entry({
        id: 'petit',
        addonId: 'petitplanet',
        targetPath: join(game, 'PetitPlanet.exe'),
        iconFile: generic,
        gameDirectory: game
      })
    ])
    host.runPowerShell.mockResolvedValue(Buffer.from('repaired-petit-icon').toString('base64'))

    const { repairLegacyDiscoveredGameIcons } = await import('../src/main/services/discoveredGameIcons')
    await expect(repairLegacyDiscoveredGameIcons()).resolves.toBe(1)

    expect(host.fileIcon).toHaveBeenCalledWith(join(game, 'PetitPlanet.exe'), { size: 'large' })
    expect(host.runPowerShell).toHaveBeenCalledTimes(1)
    const after = await readConfig()
    expect(after.apps[0].gameDirectory).toBe(game)
    expect(await fs.readFile(iconPath(after.apps[0].iconFile!))).toEqual(Buffer.from('repaired-petit-icon'))
  })

  it('fills missing monitoring for a valid configured Identity V root without touching its path or custom icon', async () => {
    const { root: launcher, target } = await makeLauncher()
    const configured = await makeIdentityVGame('dwrg-configured')
    const suggested = await makeIdentityVGame('dwrg-suggested')
    const custom = await saveIcon(Buffer.from('custom-icon'))
    await writeConfig([
      entry({
        id: 'idv',
        addonId: 'identityv',
        targetPath: target,
        arguments: '--open-ui',
        iconFile: custom,
        gameDirectory: configured,
        monitorProcessNames: []
      })
    ])
    scan.mockResolvedValue(scanResult([
      idvDiscoveryCandidate(launcher, target, suggested)
    ]))

    const { repairLegacyDiscoveredGameIcons } = await import('../src/main/services/discoveredGameIcons')
    await expect(repairLegacyDiscoveredGameIcons()).resolves.toBe(1)

    // The valid explicit root is already enough; no launcher body scan is needed.
    expect(scan).not.toHaveBeenCalled()
    expect(host.runPowerShell).not.toHaveBeenCalled()
    let after = await readConfig()
    expect(after.apps[0].gameDirectory).toBe(configured)
    expect(after.apps[0].monitorProcessNames).toEqual(['dwrg.exe'])
    expect(after.apps[0].iconFile).toBe(custom)

    // The versioned repair is idempotent.
    await expect(repairLegacyDiscoveredGameIcons()).resolves.toBe(0)
    after = await readConfig()
    expect(after.apps[0].gameDirectory).toBe(configured)
    expect(after.apps[0].monitorProcessNames).toEqual(['dwrg.exe'])
    expect(after.apps[0].iconFile).toBe(custom)
  })

  it('keeps a non-empty custom monitor list on a valid configured Identity V root', async () => {
    const { root: launcher, target } = await makeLauncher()
    const configured = await makeIdentityVGame('dwrg-configured')
    const custom = await saveIcon(Buffer.from('custom-icon'))
    await writeConfig([
      entry({
        id: 'idv',
        addonId: 'identityv',
        targetPath: target,
        arguments: '--open-ui',
        iconFile: custom,
        gameDirectory: configured,
        monitorProcessNames: ['custom-game.exe']
      })
    ])
    scan.mockResolvedValue(scanResult([
      idvDiscoveryCandidate(launcher, target, await makeIdentityVGame('dwrg-suggested'))
    ]))

    const { repairLegacyDiscoveredGameIcons } = await import('../src/main/services/discoveredGameIcons')
    await expect(repairLegacyDiscoveredGameIcons()).resolves.toBe(0)

    expect(scan).not.toHaveBeenCalled()
    const after = await readConfig()
    expect(after.apps[0].gameDirectory).toBe(configured)
    expect(after.apps[0].monitorProcessNames).toEqual(['custom-game.exe'])
    expect(after.apps[0].iconFile).toBe(custom)
  })

  it('pairs the same normalized BAT target and refuses the launcher directory', async () => {
    const { root: launcher, target } = await makeLauncher()
    const game = await makeIdentityVGame()
    const custom = await saveIcon(Buffer.from('custom-icon'))
    await writeConfig([
      entry({
        id: 'idv',
        addonId: 'identityv',
        targetPath: target,
        arguments: '--open-ui',
        iconFile: custom,
        gameDirectory: null
      })
    ])
    scan.mockResolvedValue(scanResult([
      // Same target, but the suggestion is the launcher itself.
      idvDiscoveryCandidate(launcher, target, launcher),
      // Different target, even though its suggestion is a real body.
      idvDiscoveryCandidate(launcher, join(launcher, 'another.bat'), game)
    ]))

    const { repairLegacyDiscoveredGameIcons } = await import('../src/main/services/discoveredGameIcons')
    await expect(repairLegacyDiscoveredGameIcons()).resolves.toBe(0)

    expect(scan).toHaveBeenCalledTimes(1)
    const after = await readConfig()
    expect(after.apps[0].gameDirectory).toBeNull()
    expect(after.apps[0].monitorProcessNames).toEqual([])
    expect(after.apps[0].iconFile).toBe(custom)
  })

  it('re-checks the current game root inside the transaction', async () => {
    const { root: launcher, target } = await makeLauncher()
    const userRoot = await makeIdentityVGame('dwrg-user')
    const scanRoot = await makeIdentityVGame('dwrg-scan')
    const custom = await saveIcon(Buffer.from('custom-icon'))
    await writeConfig([
      entry({
        id: 'idv',
        addonId: 'identityv',
        targetPath: target,
        arguments: '--open-ui',
        iconFile: custom,
        gameDirectory: null
      })
    ])
    scan.mockImplementation(async () => {
      const { AppStore } = await import('../src/main/services/appStore')
      await AppStore.mutate((draft) => {
        const item = draft.apps.find(({ id }) => id === 'idv')
        if (item) item.gameDirectory = userRoot
      })
      return scanResult([idvDiscoveryCandidate(launcher, target, scanRoot)])
    })

    const { repairLegacyDiscoveredGameIcons } = await import('../src/main/services/discoveredGameIcons')
    await expect(repairLegacyDiscoveredGameIcons()).resolves.toBe(0)

    const after = await readConfig()
    expect(after.apps[0].gameDirectory).toBe(userRoot)
    expect(after.apps[0].monitorProcessNames).toEqual([])
    expect(after.apps[0].iconFile).toBe(custom)
  })
})
