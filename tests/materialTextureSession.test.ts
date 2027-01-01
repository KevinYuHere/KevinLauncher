import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  createMaterialTextureSession,
  createSessionSeed,
  hashTextureKey,
  homeModuleTextureKey,
  materialTexturePageKey
} from '../src/renderer/src/theme/textureSession'

const source = (relative: string): string =>
  readFileSync(new URL(relative, import.meta.url), 'utf8')

const themeSource = source('../src/renderer/src/theme.ts')
const appSource = source('../src/renderer/src/App.tsx')
const homeSource = source('../src/renderer/src/components/HomeView.tsx')
const css = source('../src/renderer/src/assets/main.css')

const PAGE = materialTexturePageKey('app-a', 'home')
const SURFACE = homeModuleTextureKey('info')

describe('material texture session identity', () => {
  it('uses one fixed random seed per launch', () => {
    expect(createSessionSeed(() => 0.42)).toBe(
      Math.floor(0.42 * 0x100000000) >>> 0
    )
    const session = createMaterialTextureSession(0xdecafbad)
    expect(session.seed).toBe(0xdecafbad)
  })

  it('reproduces angle and offset after remount, drag and page return', () => {
    const session = createMaterialTextureSession(0x12345678)
    const first = {
      angle: session.angle('starfrost', PAGE),
      offset: session.offset('starfrost', PAGE, SURFACE)
    }
    // A remount / drag / leave-and-return repeats the same pure lookup.
    const again = {
      angle: session.angle('starfrost', PAGE),
      offset: session.offset('starfrost', PAGE, SURFACE)
    }
    expect(again).toEqual(first)
  })

  it('restores a material pattern after switching away and back', () => {
    const session = createMaterialTextureSession(42)
    const first = {
      angle: session.angle('astral', PAGE),
      offset: session.offset('astral', PAGE, SURFACE)
    }
    session.angle('mica', PAGE)
    session.offset('mica', PAGE, SURFACE)
    session.angle('astral', materialTexturePageKey('app-b', 'gacha'))
    expect(session.angle('astral', PAGE)).toBe(first.angle)
    expect(session.offset('astral', PAGE, SURFACE)).toEqual(first.offset)
  })

  it('keeps one launch stable while different launches get a new field', () => {
    const first = createMaterialTextureSession(0x0badf00d)
    const second = createMaterialTextureSession(0x0badf00e)
    const fingerprint = (session: ReturnType<typeof createMaterialTextureSession>): unknown[] => [
      session.angle('astral', PAGE),
      session.offset('astral', PAGE, SURFACE),
      session.offset('starfrost', PAGE, SURFACE)
    ]
    expect(fingerprint(first)).toEqual(fingerprint(first))
    expect(fingerprint(first)).not.toEqual(fingerprint(second))
  })

  it('uses semantic page keys, not list positions or window state', () => {
    expect(materialTexturePageKey('app-a', 'home')).toBe(
      materialTexturePageKey(' app-a ', 'home')
    )
    expect(materialTexturePageKey('app-a', 'home')).not.toBe(
      materialTexturePageKey('app-b', 'home')
    )
    expect(materialTexturePageKey('app-a', 'home')).not.toBe(
      materialTexturePageKey('app-a', 'settings')
    )
    expect(materialTexturePageKey(null, 'home')).toBe(
      materialTexturePageKey(undefined, 'home')
    )
  })

  it('binds tile origins to the material tile size', () => {
    const session = createMaterialTextureSession(7)
    for (const [material, tile] of [
      ['mica', 140],
      ['starfrost', 360],
      ['astral', 900]
    ] as const) {
      const offset = session.offset(material, PAGE, SURFACE)
      expect(offset.x).toBeGreaterThanOrEqual(0)
      expect(offset.x).toBeLessThan(tile)
      expect(offset.y).toBeGreaterThanOrEqual(0)
      expect(offset.y).toBeLessThan(tile)
    }
    for (const material of ['blur', 'liquid', 'shine'] as const) {
      expect(session.offset(material, PAGE, SURFACE)).toEqual({ x: 0, y: 0 })
    }
  })

  it('keys home module origins by semantic id, not list order', () => {
    const modules = ['info', 'launch', 'playtime', 'wallpaper', 'linkedLaunch'] as const
    const blocks = modules.map((id) => {
      const selector = `.home-module[data-texture-id='home-module:${id}']`
      return new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`)
        .exec(css)?.[1] ?? ''
    })
    expect(blocks.every((block) => block.includes('--glass-texture-module-x'))).toBe(true)
    expect(new Set(blocks).size).toBe(modules.length)
    expect(homeSource).toContain('data-texture-id={homeModuleTextureKey(moduleId)}')
    expect(homeSource).not.toContain('textureStyle')
  })

  it('hashes equal keys equally without depending on object identity', () => {
    expect(hashTextureKey('logical-page')).toBe(hashTextureKey('logical-page'))
    expect(hashTextureKey('a')).not.toBe(hashTextureKey('b'))
  })
})

describe('material texture regression guards', () => {
  it('does not scan the DOM or re-randomise on interaction', () => {
    expect(themeSource).not.toMatch(
      /Math\.random|WeakSet|MutationObserver|querySelectorAll|backgroundPosition/
    )
    expect(themeSource).not.toMatch(
      /scatterTextureOffsets|resetTextureScatter|installTextureScatter/
    )
    expect(appSource).not.toMatch(/scatterTextureOffsets|installTextureScatter/)
    expect(appSource).toContain('applyMaterialTexturePage(')
    expect(appSource).toContain('materialTexturePageKey(currentId, view)')
    expect(appSource).toContain('texturePageRef.current')
    expect(appSource).toContain('ref={texturePageRef}')
    expect(themeSource).toContain("materialTexturePageKey(null, 'chrome')")
    expect(themeSource).toContain('materialTextureSession.angle(material, page)')
    expect(themeSource).toContain('materialTextureSession.offset(material, page)')
  })

  it('keeps the grain slider from changing the pattern layout', () => {
    // Grain is only part of the cache signature / SVG alpha, never identity.
    expect(themeSource).toContain(
      'const signature = `${textureMaterial}|${textureGrain}|${texturePage}`'
    )
    expect(themeSource).not.toMatch(
      /materialTextureSession\.(?:angle|offset)\([^)]*grain/
    )
  })

  it('positions the texture through inherited CSS variables, not inline styles', () => {
    expect(css).toMatch(/--glass-texture-x:\s*0px/)
    expect(css).toMatch(/--glass-texture-y:\s*0px/)
    expect(
      (css.match(/background-position:\s*var\(--glass-texture-x/g) ?? []).length
    ).toBeGreaterThanOrEqual(4)
    expect(themeSource).not.toContain('backgroundPosition')
    expect(homeSource).not.toContain('backgroundPosition')
    expect(homeSource).not.toContain('--glass-texture')
    expect(homeSource).toContain('data-texture-id={homeModuleTextureKey(moduleId)}')
    expect(css).toContain(":root[data-material='starfrost'] .home-module .glass")
    expect(css).toContain('var(--glass-texture-module-x, 0px)')
  })

  it('anchors popup wallpaper and material independently, with the blur inside the crop', () => {
    const layer = /\.wp-region-layer\s*\{([^}]+)\}/.exec(css)?.[1] ?? ''
    const finish = /\.wp-region-layer::after\s*\{([^}]+)\}/.exec(css)?.[1] ?? ''
    expect(layer).toContain('var(--wallpaper-image)')
    expect(layer).toMatch(/background-position:\s*center,\s*var\(--wp-x[^;]*var\(--wp-y/)
    expect(layer).toContain('overflow: hidden')
    expect(layer).not.toMatch(/filter:\s*blur/)
    expect(finish).toMatch(/background-position:\s*var\(--glass-texture-x[^;]*var\(--glass-texture-y/)
    expect(finish).toContain('var(--glass-sheen)')
    expect(finish).toMatch(/backdrop-filter:[^;]*--wallpaper-blur[^;]*--glass-backdrop/)
  })
})
