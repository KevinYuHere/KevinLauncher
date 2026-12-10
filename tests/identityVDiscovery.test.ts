import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  discoveredGameToNewApp,
  isGameDiscoveryCandidateAlreadyAdded,
  type GameDiscoveryCandidate
} from '@shared/gameDiscovery'
import { discoverGames } from '../src/main/services/gameDiscovery'
import { InstalledGameScanner } from '../src/main/services/installedGameScan'

const roots: string[] = []

async function file(path: string, content = ''): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true })
  await fs.writeFile(path, content)
}

async function dir(path: string): Promise<void> {
  await fs.mkdir(path, { recursive: true })
}

/**
 * Synthetic v6.3.4-stable Inno layout. It deliberately mirrors only the
 * documented files and never touches the real `D:/ProgramData/IDV-Login`.
 */
async function makeIdvInstall(root: string, version: string | null = '6.3.4-stable'): Promise<void> {
  await dir(root)
  await file(join(root, '点我启动工具.bat'), '@echo off\r\n')
  await file(join(root, 'python-embed', 'python.exe'))
  await file(join(root, 'src', 'main.pyc'))
  await file(join(root, 'assets', 'mpay.dll'))
  if (version !== null) {
    await fs.writeFile(
      join(root, 'src', 'buildinfo.pyc'),
      Buffer.concat([
        Buffer.from([0x6f, 0x0d, 0x0d, 0x0a, 0xe3, 0x00]),
        Buffer.from(`VERSION="${version}"`),
        Buffer.from([0])
      ])
    )
  }
}

/** Metadata written by idv-login into the real game root (never credentials). */
async function makeGameRoot(
  root: string,
  options: { markerPath?: string; startupPath?: string | null; marker?: boolean } = {}
): Promise<void> {
  const executable = join(root, 'dwrg.exe')
  await file(executable)
  if (options.marker === false) return
  const record: Record<string, unknown> = {
    schema_version: 1,
    game_id: 'synthetic-game',
    path: (options.markerPath ?? executable).replace(/\\/g, '/'),
    installed_version: 'v3_synthetic'
  }
  if (options.startupPath !== null) record.startup_path = options.startupPath ?? 'dwrg.exe'
  await fs.writeFile(join(root, '.idv-login-installation.json'), JSON.stringify(record))
}

async function writeInstallFlag(programData: string, installRoot: string): Promise<void> {
  await file(join(programData, 'idv-login', 'install_root.flag'), `${installRoot}\r\n`)
}

async function makeBase(): Promise<{ root: string; programData: string; programFiles: string }> {
  const root = await fs.mkdtemp(join(tmpdir(), 'kl-identityv-discovery-'))
  roots.push(root)
  return {
    root,
    programData: join(root, 'ProgramData'),
    programFiles: join(root, 'Program Files')
  }
}

function isolatedScan(
  programData: string,
  programFiles: string,
  rows: Array<{ game: 'identityv'; path: string }> = [],
  driveRoots?: readonly string[]
) {
  return {
    environment: { ProgramData: programData, ProgramFiles: programFiles },
    identityVInstall: { env: { ProgramData: programData }, includeDefaultDirectories: false },
    registry: { readCandidates: async () => rows },
    ...(driveRoots ? { identityVDriveRoots: driveRoots } : {}),
    now: () => new Date('2026-12-02T00:00:00.000Z')
  }
}

function identityCandidate(candidates: GameDiscoveryCandidate[]): GameDiscoveryCandidate {
  const candidate = candidates.find(({ game }) => game === 'identityv')
  if (!candidate) throw new Error('Identity V candidate was not discovered')
  return candidate
}

/** Quick mode must never enumerate volumes; failing loudly catches an accidental index request. */
function quickScanner(
  programData: string,
  programFiles: string,
  rows: Array<{ game: 'identityv'; path: string }>,
  driveRoots: readonly string[]
): InstalledGameScanner {
  return new InstalledGameScanner(
    async () => { throw new Error('quick mode must not enumerate volumes') },
    isolatedScan(programData, programFiles, rows, driveRoots)
  )
}

function identityEntries(candidates: GameDiscoveryCandidate[]): GameDiscoveryCandidate[] {
  return candidates.filter(({ game }) => game === 'identityv')
}

function identityTool(candidates: GameDiscoveryCandidate[]): GameDiscoveryCandidate {
  const tool = candidates.find(({ requiresGameDirectory }) => requiresGameDirectory === true)
  if (!tool) throw new Error('Identity V launcher candidate was not discovered')
  return tool
}

function identityBodies(candidates: GameDiscoveryCandidate[]): string[] {
  return identityEntries(candidates)
    .filter(({ requiresGameDirectory }) => requiresGameDirectory !== true)
    .map(({ installDirectory }) => installDirectory)
    .sort()
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })))
})

describe('Identity V discovery', () => {
  it('discovers the verified idv-login entry and suggests a verified game root', async () => {
    const { root, programData, programFiles } = await makeBase()
    const idvRoot = join(root, 'IDV-Login')
    const gameRoot = join(root, 'Games', '第五人格')
    await makeIdvInstall(idvRoot)
    await makeGameRoot(gameRoot)
    await writeInstallFlag(programData, idvRoot)

    const result = await discoverGames(isolatedScan(programData, programFiles, [
      { game: 'identityv', path: gameRoot }
    ]))

    expect(result.warnings).toEqual([])
    expect(result.candidates).toHaveLength(1)
    const candidate = identityCandidate(result.candidates)
    expect(candidate).toMatchObject({
      game: 'identityv',
      name: '第五人格',
      installDirectory: idvRoot,
      executablePath: join(idvRoot, '点我启动工具.bat'),
      executableName: '点我启动工具.bat',
      version: '6.3.4-stable',
      source: 'third-party',
      alreadyAdded: false,
      requiresGameDirectory: true,
      suggestedGameDirectory: gameRoot,
      launch: {
        targetPath: join(idvRoot, '点我启动工具.bat'),
        arguments: '--open-ui',
        workingDirectory: idvRoot,
        runAsAdmin: true
      },
      launchName: 'IDV Login',
      monitorProcessNames: ['dwrg.exe']
    })
    expect(candidate.marker).toContain('点我启动工具.bat')
    expect(candidate.marker).toContain('python-embed/python.exe')
    expect(candidate.marker).toContain('src/main.pyc')

    // The launcher directory must never become the monitored game directory.
    const added = discoveredGameToNewApp(candidate)
    expect(added).toMatchObject({
      name: '第五人格',
      addonId: 'identityv',
      gameDirectory: gameRoot,
      monitorProcessNames: ['dwrg.exe'],
      launchMethods: [{
        name: 'IDV Login',
        targetPath: join(idvRoot, '点我启动工具.bat'),
        arguments: '--open-ui',
        workingDirectory: idvRoot,
        runAsAdmin: true
      }]
    })

    expect(isGameDiscoveryCandidateAlreadyAdded(candidate, [
      { gameDirectory: gameRoot, launchMethods: [] }
    ])).toBe(true)
    expect(isGameDiscoveryCandidateAlreadyAdded(candidate, [
      { gameDirectory: idvRoot, launchMethods: [] }
    ])).toBe(true)
    expect(isGameDiscoveryCandidateAlreadyAdded(candidate, [
      { launchMethods: [{ targetPath: join(idvRoot, '点我启动工具.bat') }] }
    ])).toBe(true)
  })

  it('finds the real body from a fixed drive \\dwrg folder and keeps the BAT launch', async () => {
    const { root, programData, programFiles } = await makeBase()
    const idvRoot = join(root, 'IDV-Login')
    const driveRoot = join(root, 'fixed-drive-d')
    const gameRoot = join(driveRoot, 'dwrg')
    await makeIdvInstall(idvRoot)
    await makeGameRoot(gameRoot)
    await writeInstallFlag(programData, idvRoot)

    const result = await discoverGames(isolatedScan(programData, programFiles, [], [driveRoot]))
    const candidate = identityCandidate(result.candidates)
    expect(candidate.installDirectory).toBe(idvRoot)
    expect(candidate.executablePath).toBe(join(idvRoot, '点我启动工具.bat'))
    expect(candidate.suggestedGameDirectory).toBe(gameRoot)
    expect(candidate.monitorProcessNames).toEqual(['dwrg.exe'])
    expect(candidate.launch).toMatchObject({
      targetPath: join(idvRoot, '点我启动工具.bat'),
      arguments: '--open-ui',
      workingDirectory: idvRoot
    })

    // The launcher entry and the timing body stay separate: the BAT launches,
    // the verified game root is what the runtime monitors.
    expect(discoveredGameToNewApp(candidate)).toMatchObject({
      addonId: 'identityv',
      gameDirectory: gameRoot,
      monitorProcessNames: ['dwrg.exe'],
      launchMethods: [{
        targetPath: join(idvRoot, '点我启动工具.bat'),
        arguments: '--open-ui',
        workingDirectory: idvRoot
      }]
    })
  })

  it('ignores an unverified fixed-drive \\dwrg lookalike', async () => {
    const { root, programData, programFiles } = await makeBase()
    const idvRoot = join(root, 'IDV-Login')
    const driveRoot = join(root, 'fixed-drive-e')
    await makeIdvInstall(idvRoot)
    await writeInstallFlag(programData, idvRoot)

    // Same executable name, but the marker points at another copy.
    await makeGameRoot(join(driveRoot, 'dwrg'), {
      markerPath: join(root, 'elsewhere', 'dwrg.exe')
    })

    const result = await discoverGames(isolatedScan(programData, programFiles, [], [driveRoot]))
    expect(identityCandidate(result.candidates).suggestedGameDirectory).toBeNull()
  })

  it('does not pick one body when a fixed-drive and a registered client both verify', async () => {
    const { root, programData, programFiles } = await makeBase()
    const idvRoot = join(root, 'IDV-Login')
    const driveRoot = join(root, 'fixed-drive-f')
    const fixedGame = join(driveRoot, 'dwrg')
    const registeredGame = join(root, 'games', '第五人格 另一份')
    await makeIdvInstall(idvRoot)
    await makeGameRoot(fixedGame)
    await makeGameRoot(registeredGame)
    await writeInstallFlag(programData, idvRoot)

    const candidate = identityCandidate((await discoverGames(isolatedScan(
      programData,
      programFiles,
      [{ game: 'identityv', path: registeredGame }],
      [driveRoot]
    ))).candidates)
    expect(candidate.suggestedGameDirectory).toBeNull()
    // With no unique body, the import payload stays empty rather than guessing.
    const added = discoveredGameToNewApp(candidate)
    expect(added.gameDirectory).toBeNull()
    expect(added.monitorProcessNames).toEqual([])
  })

  it('collapses a junction alias of the same body into one candidate', async () => {
    const { root, programData, programFiles } = await makeBase()
    const idvRoot = join(root, 'IDV-Login')
    const driveRoot = join(root, 'fixed-drive-g')
    const fixedGame = join(driveRoot, 'dwrg')
    const alias = join(root, '第五人格 alias')
    await makeIdvInstall(idvRoot)
    await makeGameRoot(fixedGame)
    await fs.symlink(fixedGame, alias, 'junction')
    await writeInstallFlag(programData, idvRoot)

    const candidate = identityCandidate((await discoverGames(isolatedScan(
      programData,
      programFiles,
      [{ game: 'identityv', path: alias }],
      [driveRoot]
    ))).candidates)
    expect(candidate.suggestedGameDirectory).toBe(alias)
    expect(discoveredGameToNewApp(candidate).gameDirectory).toBe(alias)
  })

  it('quick scan keeps a fixed-drive body and a distinct registered body ambiguous', async () => {
    const { root, programData, programFiles } = await makeBase()
    const idvRoot = join(root, 'IDV-Login')
    const driveRoot = join(root, 'fixed-drive-h')
    const fixedGame = join(driveRoot, 'dwrg')
    const registeredGame = join(root, 'games', '第五人格 已登记')
    await makeIdvInstall(idvRoot)
    await makeGameRoot(fixedGame)
    await makeGameRoot(registeredGame)
    await writeInstallFlag(programData, idvRoot)

    const result = await quickScanner(programData, programFiles, [
      { game: 'identityv', path: registeredGame }
    ], [driveRoot]).scan({ mode: 'quick', addonId: 'identityv' })

    expect(result.mode).toBe('quick')
    // The re-verifier must not collapse the two bodies into the registered one.
    const tool = identityTool(result.candidates)
    expect(tool.installDirectory).toBe(idvRoot)
    expect(tool.suggestedGameDirectory).toBeNull()
    expect(discoveredGameToNewApp(tool).gameDirectory).toBeNull()
    // Both bodies stay available for explicit manual linking.
    expect(identityBodies(result.candidates)).toEqual([fixedGame, registeredGame].sort())
  })

  it('quick scan keeps two fixed-only bodies for manual linking', async () => {
    const { root, programData, programFiles } = await makeBase()
    const idvRoot = join(root, 'IDV-Login')
    const driveA = join(root, 'fixed-drive-i')
    const driveB = join(root, 'fixed-drive-j')
    const firstGame = join(driveA, 'dwrg')
    const secondGame = join(driveB, 'dwrg')
    await makeIdvInstall(idvRoot)
    await makeGameRoot(firstGame)
    await makeGameRoot(secondGame)
    await writeInstallFlag(programData, idvRoot)

    const result = await quickScanner(programData, programFiles, [], [driveA, driveB])
      .scan({ mode: 'quick', addonId: 'identityv' })

    const tool = identityTool(result.candidates)
    expect(tool.suggestedGameDirectory).toBeNull()
    expect(discoveredGameToNewApp(tool).gameDirectory).toBeNull()
    expect(identityBodies(result.candidates)).toEqual([firstGame, secondGame].sort())
  })

  it('quick scan physically deduplicates a registered junction alias of a fixed body', async () => {
    const { root, programData, programFiles } = await makeBase()
    const idvRoot = join(root, 'IDV-Login')
    const driveRoot = join(root, 'fixed-drive-k')
    const fixedGame = join(driveRoot, 'dwrg')
    const alias = join(root, '第五人格 登记别名')
    await makeIdvInstall(idvRoot)
    await makeGameRoot(fixedGame)
    await fs.symlink(fixedGame, alias, 'junction')
    await writeInstallFlag(programData, idvRoot)

    const result = await quickScanner(programData, programFiles, [
      { game: 'identityv', path: alias }
    ], [driveRoot]).scan({ mode: 'quick', addonId: 'identityv' })

    // One physical body: the registered spelling stays the suggestion and no
    // duplicate manual-link candidate is produced.
    expect(identityEntries(result.candidates)).toHaveLength(1)
    const tool = identityTool(result.candidates)
    expect(tool.suggestedGameDirectory).toBe(alias)
    expect(discoveredGameToNewApp(tool).gameDirectory).toBe(alias)
  })

  it('allows adding the discovered tool without the optional game root', async () => {
    const { root, programData, programFiles } = await makeBase()
    const idvRoot = join(root, 'IDV-Login')
    const gameRoot = join(root, 'dwrg')
    await makeIdvInstall(idvRoot, null)
    await writeInstallFlag(programData, idvRoot)

    const result = await discoverGames(isolatedScan(programData, programFiles))
    const candidate = identityCandidate(result.candidates)
    expect(candidate.version).toBeNull()
    expect(candidate.suggestedGameDirectory).toBeNull()
    // The tool directory is never accepted as the game directory. The game
    // root remains only an optional process-monitoring hint.
    expect(candidate.requiresGameDirectory).toBe(true)

    const withoutGameRoot = discoveredGameToNewApp(candidate)
    expect(withoutGameRoot.gameDirectory).toBeNull()
    expect(withoutGameRoot.monitorProcessNames).toEqual([])
    expect(withoutGameRoot.launchMethods).toEqual([{
      targetPath: join(idvRoot, '点我启动工具.bat'),
      arguments: '--open-ui',
      workingDirectory: idvRoot,
      runAsAdmin: true,
      name: 'IDV Login'
    }])

    const withGameRoot = discoveredGameToNewApp(candidate, { gameDirectory: gameRoot })
    expect(withGameRoot.gameDirectory).toBe(gameRoot)
    expect(withGameRoot.monitorProcessNames).toEqual(['dwrg.exe'])

    // Even if a caller bypasses the UI check, the launcher directory or its
    // parent must never become the game/monitoring root.
    for (const invalid of [idvRoot, dirname(idvRoot)]) {
      const unsafe = discoveredGameToNewApp(candidate, { gameDirectory: invalid })
      expect(unsafe.gameDirectory).toBeNull()
      expect(unsafe.monitorProcessNames).toEqual([])
    }
  })

  it('rejects roots missing any file needed by the normal --open-ui entry', async () => {
    const { root, programData, programFiles } = await makeBase()
    const missing = [
      join('src', 'main.pyc'),
      join('python-embed', 'python.exe'),
      '点我启动工具.bat'
    ]

    for (const [index, relative] of missing.entries()) {
      const idvRoot = join(root, `IDV-Login-${index}`)
      await makeIdvInstall(idvRoot)
      await fs.rm(join(idvRoot, relative))
      await writeInstallFlag(programData, idvRoot)
      const result = await discoverGames(isolatedScan(programData, programFiles))
      expect(result.candidates).toEqual([])
    }
  })

  it('only suggests a game root proven by dwrg.exe and the idv-login marker', async () => {
    const { root, programData, programFiles } = await makeBase()
    const idvRoot = join(root, 'IDV-Login')
    await makeIdvInstall(idvRoot)
    await writeInstallFlag(programData, idvRoot)

    const noMarker = join(root, 'games', 'no-marker')
    await makeGameRoot(noMarker, { marker: false })

    const wrongMarker = join(root, 'games', 'wrong-marker')
    await makeGameRoot(wrongMarker, { markerPath: join(root, 'elsewhere', 'dwrg.exe') })

    const wrongStartup = join(root, 'games', 'wrong-startup')
    await makeGameRoot(wrongStartup, { startupPath: 'dwrg_repair.exe' })

    const onlyRepair = join(root, 'games', 'only-repair')
    await file(join(onlyRepair, 'dwrg_repair.exe'))
    await makeGameRoot(onlyRepair)
    await fs.rm(join(onlyRepair, 'dwrg.exe'))

    for (const path of [noMarker, wrongMarker, wrongStartup, onlyRepair]) {
      const result = await discoverGames(isolatedScan(programData, programFiles, [
        { game: 'identityv', path }
      ]))
      expect(identityCandidate(result.candidates).suggestedGameDirectory).toBeNull()
    }

    const verified = join(root, 'games', 'verified')
    await makeGameRoot(verified)
    const result = await discoverGames(isolatedScan(programData, programFiles, [
      { game: 'identityv', path: noMarker },
      { game: 'identityv', path: verified }
    ]))
    expect(identityCandidate(result.candidates).suggestedGameDirectory).toBe(verified)
  })

  it('finds the installer default under an injected ProgramData without probing the real D:/C: roots', async () => {
    const { programData, programFiles } = await makeBase()
    const idvRoot = join(programData, 'IDV-Login')
    await makeIdvInstall(idvRoot)

    // No flag: the synthetic ProgramData default must be found. The injected
    // environment path uses a non-Windows lookup platform internally, so the
    // literal D:/C: IDV-Login roots of this machine are never read.
    const result = await discoverGames({
      environment: { ProgramData: programData, ProgramFiles: programFiles },
      registry: { readCandidates: async () => [] }
    })
    expect(identityCandidate(result.candidates).installDirectory).toBe(idvRoot)
  })

  it('does not fall back to the real process environment when a test supplies one', async () => {
    const { root, programData, programFiles } = await makeBase()
    const idvRoot = join(root, 'IDV-Login')
    await makeIdvInstall(idvRoot)
    await writeInstallFlag(programData, idvRoot)

    const previous = process.env.ProgramData
    process.env.ProgramData = programData
    try {
      // This injected environment has no ProgramData of its own. Discovery must
      // treat it as a complete isolated view, not read the process env flag.
      const result = await discoverGames({
        environment: { ProgramFiles: programFiles },
        registry: { readCandidates: async () => [] }
      })
      expect(result.candidates).toEqual([])
    } finally {
      if (previous === undefined) delete process.env.ProgramData
      else process.env.ProgramData = previous
    }
  })

  it('rejects the launcher directory and overlapping paths as the game root', async () => {
    const { root, programData, programFiles } = await makeBase()
    const idvRoot = join(root, 'IDV-Login')
    const gameRoot = join(root, 'dwrg')
    await makeIdvInstall(idvRoot)
    await writeInstallFlag(programData, idvRoot)

    const result = await discoverGames(isolatedScan(programData, programFiles))
    const candidate = identityCandidate(result.candidates)
    const sibling = discoveredGameToNewApp(candidate, { gameDirectory: gameRoot })
    expect(sibling.gameDirectory).toBe(gameRoot)
    expect(sibling.monitorProcessNames).toEqual(['dwrg.exe'])

    for (const path of [idvRoot, root, join(idvRoot, 'game')]) {
      const rejected = discoveredGameToNewApp(candidate, { gameDirectory: path })
      expect(rejected.gameDirectory).toBeNull()
      expect(rejected.monitorProcessNames).toEqual([])
    }
  })

  const actualGameRoot = 'D:\\dwrg'
  const actualIdvRoot = 'D:\\ProgramData\\IDV-Login'
  const hasActualGame = process.platform === 'win32' &&
    existsSync(join(actualGameRoot, 'dwrg.exe')) &&
    existsSync(join(actualGameRoot, '.idv-login-installation.json'))
  it.skipIf(!hasActualGame)(
    'reads the actual D:/dwrg marker and returns its real game root',
    async () => {
      const { root, programData, programFiles } = await makeBase()
      const idvRoot = join(root, 'IDV-Login')
      await makeIdvInstall(idvRoot)
      await writeInstallFlag(programData, idvRoot)

      const result = await discoverGames(isolatedScan(programData, programFiles, [], ['D:\\']))
      const candidate = identityCandidate(result.candidates)
      expect(candidate.installDirectory).toBe(idvRoot)
      expect(candidate.suggestedGameDirectory).toBe(actualGameRoot)
      expect(candidate.launch?.targetPath).toBe(join(idvRoot, '点我启动工具.bat'))
      expect(discoveredGameToNewApp(candidate)).toMatchObject({
        gameDirectory: actualGameRoot,
        monitorProcessNames: ['dwrg.exe']
      })
    }
  )

  it.skipIf(!hasActualGame || !existsSync(join(actualIdvRoot, '点我启动工具.bat')))(
    'production quick scan locates the actual idv-login and its D:/dwrg body',
    async () => {
      const { scanInstalledGames } = await import('../src/main/services/installedGameScan')
      const result = await scanInstalledGames({ mode: 'quick', addonId: 'identityv', refresh: true })
      const candidate = identityCandidate(result.candidates)
      expect(candidate.installDirectory).toBe(actualIdvRoot)
      expect(candidate.executablePath).toBe(join(actualIdvRoot, '点我启动工具.bat'))
      expect(candidate.suggestedGameDirectory).toBe(actualGameRoot)
      expect(candidate.launch?.targetPath).toBe(join(actualIdvRoot, '点我启动工具.bat'))
      expect(discoveredGameToNewApp(candidate)).toMatchObject({
        gameDirectory: actualGameRoot,
        monitorProcessNames: ['dwrg.exe'],
        launchMethods: [{ targetPath: join(actualIdvRoot, '点我启动工具.bat') }]
      })
    }
  )
})
