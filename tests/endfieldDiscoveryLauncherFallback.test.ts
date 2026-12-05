import { afterEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { discoverGames } from '../src/main/services/gameDiscovery'

const roots: string[] = []
const ISO = '2026-12-02T05:00:00.000Z'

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

describe('Endfield standard layout without a launcher registration', () => {
  it('uses the trusted launcher root of the exact registered game under a non-ProgramFiles path', async () => {
    const base = await fs.mkdtemp(join(tmpdir(), 'kl-endfield-launcher-fallback-'))
    roots.push(base)

    const launcher = join(base, 'Portable Games', 'Hypergryph Launcher')
    const game = join(launcher, 'games', 'EndField Game')
    await dir(join(base, 'Program Files'))
    await file(join(launcher, 'Launcher.exe'))
    await file(join(game, 'Endfield.exe'))
    await dir(join(game, 'Endfield_Data'))
    await fs.writeFile(join(game, 'config.ini'), 'version=1.7.2\n')
    // The official client marker is needed to keep the official/Bilibili
    // distinction. A decoy launcher next to the trusted root must be ignored.
    await file(join(game, 'hgsdk.dll'))
    await file(join(base, 'Portable Games', 'Tools', 'Launcher.exe'))

    const result = await discoverGames({
      environment: {
        ProgramFiles: join(base, 'Program Files'),
        USERPROFILE: join(base, 'user')
      },
      identityVInstall: false,
      now: () => new Date(ISO),
      registry: {
        readCandidates: async () => [{ game: 'endfield', path: game }]
      }
    })

    expect(result.warnings).toEqual([])
    expect(result.candidates).toHaveLength(1)
    expect(result.candidates[0]).toMatchObject({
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
      monitorProcessNames: ['Endfield.exe']
    })
  })
})
