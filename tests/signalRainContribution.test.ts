import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { compileTheme } from '../src/main/services/themePackage'
import { EMPTY_THEME_CHOICE, type ThemeRegistrySnapshot } from '../src/shared/themePack'
import { sceneAtmosphereOptions } from '../src/shared/sceneAtmosphere'
import { screenPassShaders } from '../src/renderer/src/theme/screenPass'

const id = 'creators.signal-deck'
const source = resolve('theme-sdk', id)
const carrier = JSON.parse(readFileSync(resolve(source, 'ambience/carrier.json'), 'utf8'))
const manifest = {
  schemaVersion: 2,
  minLauncherVersion: '3.1.0-beta.4',
  id,
  version: '2.0.0',
  name: '数据骇客',
  author: 'KevinLauncher',
  license: 'MIT',
  capabilities: ['ambience'],
  works: ['ambience']
}

function compile(recipe = carrier) {
  const files = new Map<string, Buffer>([
    ['manifest.json', Buffer.from(JSON.stringify(manifest))],
    ['ambience/carrier.json', Buffer.from(JSON.stringify(recipe))]
  ])
  return { ...compileTheme(files, '3.1.0'), source: 'bundled' as const }
}

function state(pack = compile(), disabled: string[] = []): ThemeRegistrySnapshot {
  return {
    choice: { ...EMPTY_THEME_CHOICE, disabled },
    packs: [pack],
    safe: false,
    warnings: []
  }
}

describe('signal pack scene-atmosphere contribution', () => {
  it('declares one enabled code-rain contribution with a public name', () => {
    expect(carrier).toMatchObject({ name: '码雨', kind: 'digital', signalField: 'filament', density: 30 })
    const pack = compile()
    expect(pack.ambience).toMatchObject({ name: '码雨', kind: 'digital', signalField: 'filament' })
    const option = sceneAtmosphereOptions(state(pack)).find((item) => item.id === id)
    expect(option).toMatchObject({ id, label: '码雨', description: '数据骇客' })
    expect(option?.recipe).toMatchObject({ kind: 'digital', signalField: 'filament' })
  })

  it('disappears while the pack is disabled and returns without a second declaration', () => {
    expect(sceneAtmosphereOptions(state(compile(), [id])).some((item) => item.id === id)).toBe(false)
    expect(sceneAtmosphereOptions(state(compile())).filter((item) => item.id === id)).toHaveLength(1)
  })

  it('rejects an empty public name instead of shipping it', () => {
    expect(() => compile({ ...carrier, name: '   ' })).toThrow()
  })

  it('keeps the full-screen launch rain travelling downward', () => {
    expect(screenPassShaders.rain).toContain('surface=1.02-1.12*smoothstep(0.,.88,t)')
    expect(screenPassShaders.rain).toContain('smoothstep(surface-.02,surface+.02,uv.y)')
    expect(screenPassShaders.rain).not.toContain('surface=1.02-1.12*smoothstep(0.,.88,1.-t)')
  })

  it('strips the left edge from the homepage and game-bar containers only', () => {
    const optics = readFileSync('src/renderer/src/theme/signalOptics.css', 'utf8')
    const { targets } = JSON.parse(readFileSync(resolve(source, 'areas/targets.json'), 'utf8'))
    expect(Object.entries(targets).filter(([, recipe]) => (recipe as { ornament?: string }).ornament === 'hidden').map(([key]) => key))
      .toEqual(['page.home', 'gamesBar'])
    expect(optics).toContain("data-kl-ornament='hidden'")
    expect(optics).toMatch(/\[data-kl-optical\]\[data-kl-area='navSelected'\]/)
  })
})
