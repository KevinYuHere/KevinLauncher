import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { EMPTY_THEME_CHOICE } from '@shared/themePack'
import { applyReleaseMigrationTheme } from '../src/main/services/themeRegistry'

/**
 * The stable 3.1.0 release writer must publish the current official pack as a
 * uniform launcher theme, keep unrelated parameter values and disabled user
 * packs, and force the page-transition rain axis even when a Beta saved a
 * different direction.
 */

const host = vi.hoisted(() => ({ data: '' }))

vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getPath: () => host.data,
    getVersion: () => '3.1.0'
  }
}))
vi.mock('../src/main/services/appVersion', () => ({
  currentAppVersion: () => '3.1.0',
  loadedApplication: () => undefined
}))
vi.mock('../src/main/services/logger', () => ({ log: vi.fn(), recordDiagnostic: vi.fn() }))
vi.mock('../src/main/services/powershell', () => ({ runPowerShell: vi.fn(async () => 'False') }))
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

let root: string

async function write(path: string, value: unknown): Promise<void> {
  await fs.mkdir(join(path, '..'), { recursive: true })
  await fs.writeFile(path, JSON.stringify(value))
}

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'kl-migration-theme-'))
  host.data = root
})

afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(root, { recursive: true, force: true })
})

describe('stable release theme writer', () => {
  it('applies the official pack uniformly and resets only the page rain direction', async () => {
    const id = 'creators.signal-deck'
    await write(join(root, 'theme-choice.json'), {
      ...structuredClone(EMPTY_THEME_CHOICE),
      global: 'off',
      click: 'off',
      hold: 'off',
      areas: { cards: 'lin.first-snow' },
      scopes: { 'page.home': { theme: 'lin.first-snow' } },
      pageTransition: 'lin.first-snow',
      params: {
        'lin.first-snow/theme/snow': 0.7,
        [`${id}/transition.page/direction`]: 'left'
      },
      disabled: [id, 'lin.first-snow']
    })

    await applyReleaseMigrationTheme(id, id, 'right')

    const choice = JSON.parse(await fs.readFile(join(root, 'theme-choice.json'), 'utf8'))
    expect(choice).toMatchObject({
      global: id,
      click: id,
      hold: id,
      areas: {},
      scopes: {},
      materials: null,
      ambience: null,
      pageTransition: null,
      launchTransition: null,
      disabled: ['lin.first-snow']
    })
    expect(choice.params[`${id}/transition.page/direction`]).toBe('right')
    expect(choice.params['lin.first-snow/theme/snow']).toBe(0.7)
    const modules = JSON.parse(await fs.readFile(join(root, 'theme-modules.json'), 'utf8'))
    expect(modules.disabledPacks).not.toContain(id)
  })
})
