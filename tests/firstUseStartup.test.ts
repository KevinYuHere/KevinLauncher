import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

/**
 * Regression for the real startup order: the appearance/session initialization
 * imports the legacy pointer through AppStore and therefore creates config.json
 * on an empty profile. First-use eligibility must already be durable by then.
 */

const host = vi.hoisted(() => ({ data: '', version: '3.1.0' }))
const scan = vi.hoisted(() =>
  vi.fn<typeof import('../src/main/services/installedGameScan').scanInstalledGames>()
)

vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getPath: () => host.data,
    getVersion: () => host.version
  }
}))
vi.mock('../src/main/services/logger', () => ({ log: vi.fn() }))
vi.mock('../src/main/services/powershell', async importOriginal => ({
  ...await importOriginal<typeof import('../src/main/services/powershell')>(),
  runPowerShell: vi.fn(async () => 'False')
}))
vi.mock('../src/main/services/installedGameScan', () => ({ scanInstalledGames: scan }))
vi.mock('../theme-sdk/creators.signal-deck.kltheme?asset', () => ({ default: resolve('theme-sdk/creators.signal-deck.kltheme') }))
vi.mock('../theme-sdk/official.classics.kltheme?asset', () => ({ default: resolve('theme-sdk/official.classics.kltheme') }))
vi.mock('../theme-sdk/official.kevinhud.kltheme?asset', () => ({ default: resolve('theme-sdk/official.kevinhud.kltheme') }))
vi.mock('../theme-sdk/official.qinglan.kltheme?asset', () => ({ default: resolve('theme-sdk/official.qinglan.kltheme') }))

const candidate = {
  game: 'genshin' as const,
  name: '原神',
  source: 'registry' as const,
  alreadyAdded: false,
  installDirectory: 'C:\\Games\\原神',
  executablePath: 'C:\\Games\\原神\\YuanShen.exe',
  executableName: 'YuanShen.exe',
  marker: 'YuanShen_Data'
}
const result = {
  mode: 'quick' as const,
  candidates: [candidate],
  warnings: [],
  scannedAt: '2026-12-03T00:00:00.000Z'
}

let root: string

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'kl-first-use-startup-'))
  host.data = join(root, 'data')
  host.version = '3.1.0'
  await fs.mkdir(host.data)
  vi.resetModules()
  scan.mockReset()
  scan.mockResolvedValue(result)
})

afterEach(async () => {
  vi.resetModules()
  await fs.rm(root, { recursive: true, force: true })
})

describe('first-use eligibility across real startup initialization', () => {
  it('resumes wait-for-selection after the appearance snapshot created config.json', async () => {
    const boot = await import('../src/main/services/bootDiscovery')
    const { hasPersistedSettings } = await import('../src/main/services/settingsBackup')
    const { beginThemeSession, snapshot } = await import('../src/main/services/themeRegistry')
    const { AppStore } = await import('../src/main/services/appStore')

    const fresh = !(await hasPersistedSettings(host.data))
    expect(fresh).toBe(true)
    await boot.markFirstUseEligibility(fresh)

    // Same order as src/main/index.ts: theme session, registry snapshot (which
    // imports the legacy pointer through AppStore), then normal settings load.
    await beginThemeSession()
    await snapshot()
    await AppStore.load()

    await expect(fs.access(join(host.data, 'config.json'))).resolves.toBeUndefined()
    await expect(fs.access(join(host.data, 'theme-choice.json'))).resolves.toBeUndefined()
    expect(await hasPersistedSettings(host.data)).toBe(true)
    // Marking eligibility only records the receipt; the scan still starts at the
    // normal discovery position later in startup.
    expect(scan).not.toHaveBeenCalled()

    // Simulate a restart after those side effects: only the durable receipt can
    // still tell that this profile was genuinely fresh. No isFresh=true is
    // handed to preparation here.
    vi.resetModules()
    const restarted = await import('../src/main/services/bootDiscovery')
    const resumed = await restarted.prepareBootDiscovery(false)
    expect(resumed).toMatchObject({ active: true, phase: 'scanning' })
    await vi.waitFor(async () =>
      expect((await restarted.bootDiscoveryStatus()).phase).toBe('ready')
    )
    expect(await restarted.bootDiscoveryStatus()).toMatchObject({
      active: true,
      phase: 'ready',
      result: { candidates: [candidate] }
    })
    expect(scan).toHaveBeenCalledTimes(1)
    expect(JSON.parse(await fs.readFile(join(host.data, 'first-use-discovery.json'), 'utf8')))
      .toMatchObject({ phase: 'ready', reviewed: false })
  })

  it('keeps a valid persisted empty app list on skip without a receipt', async () => {
    await fs.writeFile(join(host.data, 'config.json'), JSON.stringify({ version: 14, apps: [] }))
    const boot = await import('../src/main/services/bootDiscovery')
    const { hasPersistedSettings } = await import('../src/main/services/settingsBackup')

    const fresh = !(await hasPersistedSettings(host.data))
    expect(fresh).toBe(false)
    await boot.markFirstUseEligibility(fresh)

    expect(await boot.prepareBootDiscovery(false)).toMatchObject({ active: false, phase: 'inactive' })
    expect(scan).not.toHaveBeenCalled()
    await expect(fs.access(join(host.data, 'first-use-discovery.json')))
      .rejects.toMatchObject({ code: 'ENOENT' })
  })
})
