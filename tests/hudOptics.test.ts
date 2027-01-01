import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement, type FunctionComponent } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_KEVIN_HUD, type KevinHudFrame } from '../src/shared/kevinHud'
import {
  DEFAULT_CRYSTAL_FROST,
  DEFAULT_CRYSTAL_REFRACTION,
  crystalOptics,
  hudLensGeometry,
  hudSnowClip
} from '../src/shared/hudOptics'
import KevinHudOverlay from '../src/renderer/src/components/KevinHudOverlay'

const readProjectFile = (...parts: string[]): string =>
  readFileSync(join(process.cwd(), ...parts), 'utf8')

describe('shared crystal optics', () => {
  it('scales native lens displacement from the same refraction value as the shader', () => {
    const facets = [
      { points: [[0, 0], [1, 0], [0, 1]] as [number, number][], offset: [3, -2] as [number, number] }
    ]
    expect(hudLensGeometry(facets, 0.6)).toBe('3,-2,0,0,1,0,0,1')
    const stronger = hudLensGeometry(facets, 1).split(',')
    expect(Number(stronger[0])).toBeCloseTo(5, 3)
    expect(Number(stronger[1])).toBeCloseTo(-3.333, 3)
    // The native helper's own validation stays in range.
    expect(Number(stronger[0])).toBeLessThanOrEqual(8)
    expect(Number(stronger[1])).toBeGreaterThanOrEqual(-8)
    expect(hudLensGeometry([], 0.6)).toBe('')
  })

  it('keeps the HUD snow lip deterministic for one skin and uneven across skins', () => {
    const first = hudSnowClip('tests.crystal:cryo', 6)
    expect(hudSnowClip('tests.crystal:cryo', 6)).toBe(first)
    expect(first).toMatch(/^polygon\(/)
    expect(hudSnowClip('tests.crystal:cryo', 8)).toBe(first)
    expect(hudSnowClip('creator.other:cryo', 6)).not.toBe(first)
  })

  it('clamps malformed shared values instead of emitting NaN geometry', () => {
    expect(crystalOptics({})).toEqual({
      frost: DEFAULT_CRYSTAL_FROST,
      refraction: DEFAULT_CRYSTAL_REFRACTION
    })
    expect(crystalOptics({ u_custom_frost: 4, u_custom_refraction: -2 })).toEqual({
      frost: 1,
      refraction: 0
    })
    const geometry = hudLensGeometry(
      [{ points: [[0, 0], [1, 1], [0, 1]], offset: [20, -20] }],
      1
    )
    expect(geometry).toBe('8,-8,0,0,1,1,0,1')
  })

  it('renders the shared frost/refraction values into the HUD surface', () => {
    const Overlay = KevinHudOverlay as unknown as FunctionComponent<{ frame: KevinHudFrame }>
    const frame: KevinHudFrame = {
      phase: 'monitor',
      config: { ...DEFAULT_KEVIN_HUD, skin: 'tests.crystal' },
      appName: '测试应用',
      iconUrl: null,
      fontFamily: null,
      appGlass: null,
      values: { fps: '60' },
      themeSkin: {
        shape: 'crystal',
        cut: 9,
        accent: '#9BE8FF',
        snow: true,
        accumulation: 'dynamic',
        thickness: 6,
        seconds: 30,
        rim: 1,
        shimmer: true,
        ripple: true,
        facets: [{ points: [[0, 0], [1, 0], [0, 1]], offset: [2, 3] }],
        optics: { frost: 0.73, refraction: 0.91 }
      }
    }
    const html = renderToStaticMarkup(createElement(Overlay, { frame }))
    expect(html).toContain('--kh-skin-frost:0.73')
    expect(html).toContain('--kh-skin-refraction:0.91')
    expect(html).toContain('data-pack-optics="true"')
  })

  it('uses real OS magnification in the native helper, never a CSS cross-window sample', () => {
    const native = readProjectFile('scripts', 'kevin-hud', 'HudLens.cs')
    expect(native).toContain('Magnification.dll')
    expect(native).toContain('MagSetWindowSource')
    expect(native).toContain('MagSetWindowFilterList')
    expect(native).not.toContain('BitBlt')
    expect(native).not.toContain('GetDC')
    const css = readProjectFile('src', 'renderer', 'src', 'assets', 'kevinHudOverlay.css')
    expect(css).toContain('@import \'../theme/crystalOptics.css\'')
    expect(css).toContain('--kh-skin-frost')
    expect(css).toContain('.kevin-hud-surface[data-pack-optics] .kevin-hud-background')
    expect(css).toContain('backdrop-filter: none')
    expect(css).not.toContain('cut-crystal.png')
  })
})
