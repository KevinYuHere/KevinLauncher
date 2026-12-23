import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  averagePaint,
  compositeOver,
  contrastPassAllowed,
  cssColor,
  extractCssColors,
  foregroundFor,
  foregroundForStops,
  parseCssColor,
  relativeLuminance,
  wallpaperScrimAlpha
} from '../src/renderer/src/contrast'
import {
  innerCornerRadii,
  parseRadiusPx,
  radiusCss
} from '../src/renderer/src/theme/cornerRadius'

const css = (path: string): string => readFileSync(resolve(path), 'utf8')

describe('contrast colour maths', () => {
  it('parses the colour forms computed styles return', () => {
    expect(parseCssColor('#fff')).toMatchObject({ r: 255, g: 255, b: 255, a: 1 })
    expect(parseCssColor('#10131a')).toMatchObject({ r: 16, g: 19, b: 26, a: 1 })
    expect(parseCssColor('#a6deff36')).toMatchObject({ r: 166, g: 222, b: 255 })
    expect(parseCssColor('rgba(126, 216, 255, 0.16)')).toMatchObject({ r: 126, g: 216, b: 255 })
    expect(parseCssColor('rgb(10 20 30 / 50%)')).toMatchObject({ r: 10, g: 20, b: 30, a: 0.5 })
    expect(parseCssColor('color(srgb 0.2 0.4 0.6 / 0.25)')).toMatchObject({
      r: 51,
      g: 102,
      b: 153,
      a: 0.25
    })
    expect(parseCssColor('oklch(0.7 0.1 250)')).not.toBeNull()
    expect(parseCssColor('transparent')).toMatchObject({ a: 0 })
    expect(parseCssColor('color-mix(in srgb, red, blue)')).toBeNull()
  })

  it('keeps alpha while collapsing gradient stops', () => {
    const paint = averagePaint([
      { r: 255, g: 255, b: 255, a: 0.5 },
      { r: 0, g: 0, b: 0, a: 0 }
    ])
    expect(paint.a).toBeCloseTo(0.25, 5)
    expect(paint.r).toBe(255)
  })

  it('composites translucent layers over the real backdrop', () => {
    const white = { r: 255, g: 255, b: 255, a: 0.5 }
    const black = { r: 0, g: 0, b: 0, a: 1 }
    expect(compositeOver(white, black)).toMatchObject({ r: 128, g: 128, b: 128, a: 1 })
    expect(compositeOver({ r: 0, g: 0, b: 0, a: 0 }, black)).toMatchObject(black)
  })

  it('picks black or white by WCAG contrast, not by a fixed theme colour', () => {
    expect(cssColor(foregroundFor({ r: 8, g: 10, b: 15, a: 1 }))).toBe('rgba(255, 255, 255, 1.000)')
    expect(cssColor(foregroundFor({ r: 245, g: 245, b: 245, a: 1 }))).toBe('rgba(16, 19, 26, 1.000)')
    // A bright pale-blue crystal rail glow must get dark icons even when the
    // theme's brand colour is dark.
    const translucent = [{ r: 166, g: 222, b: 255, a: 0.21 }, { r: 189, g: 229, b: 255, a: 0.04 }]
    expect(cssColor(foregroundForStops(translucent, { r: 238, g: 244, b: 250, a: 1 }))).toBe(
      'rgba(16, 19, 26, 1.000)'
    )
  })

  it('stays valid for dark, light and themed active surfaces', () => {
    const cases: { name: string; backdrop: { r: number; g: number; b: number; a: number }; stops: { r: number; g: number; b: number; a: number }[]; expect: string }[] = [
      {
        name: 'default brand thumb over a dark wallpaper',
        backdrop: { r: 10, g: 12, b: 18, a: 1 },
        stops: [{ r: 55, g: 120, b: 229, a: 1 }],
        expect: 'rgba(16, 19, 26, 1.000)'
      },
      {
        name: 'signal rail beam over a dark wallpaper',
        backdrop: { r: 11, g: 20, b: 34, a: 1 },
        stops: [{ r: 23, g: 70, b: 140, a: 0.3 }, { r: 23, g: 70, b: 140, a: 0 }],
        expect: 'rgba(255, 255, 255, 1.000)'
      },
      {
        name: 'crystal rail glow over a pale wallpaper',
        backdrop: { r: 242, g: 246, b: 250, a: 1 },
        stops: [{ r: 166, g: 222, b: 255, a: 0.21 }, { r: 189, g: 229, b: 255, a: 0.04 }],
        expect: 'rgba(16, 19, 26, 1.000)'
      },
      {
        name: 'frost rail gradient over a light glass strip',
        backdrop: { r: 214, g: 230, b: 240, a: 1 },
        stops: [{ r: 126, g: 216, b: 255, a: 0.16 }, { r: 226, g: 193, b: 122, a: 0.06 }],
        expect: 'rgba(16, 19, 26, 1.000)'
      }
    ]
    for (const item of cases) {
      expect(`${item.name}: ${cssColor(foregroundForStops(item.stops, item.backdrop))}`).toBe(
        `${item.name}: ${item.expect}`
      )
    }
  })

  it('keeps the Signal Deck active label readable on its deep-blue fill', () => {
    expect(cssColor(foregroundFor({ r: 23, g: 70, b: 140, a: 1 }))).toBe(
      'rgba(255, 255, 255, 1.000)'
    )
  })

  it('refreshes selected foregrounds while paused only from an already-cached sample', () => {
    expect(contrastPassAllowed(false, true, true)).toBe(true)
    expect(contrastPassAllowed(false, true, false)).toBe(false)
    expect(contrastPassAllowed(false, false, false)).toBe(true)
    expect(contrastPassAllowed(true, false, true)).toBe(false)
    expect(contrastPassAllowed(true, true, true)).toBe(false)
  })

  it('uses the weakest gradient stop for the choice', () => {
    const backdrop = { r: 200, g: 200, b: 200, a: 1 }
    const stops = [
      { r: 255, g: 255, b: 255, a: 0.9 },
      { r: 0, g: 0, b: 0, a: 0.9 }
    ]
    // Neither black nor white can cover both ends; the minimax choice must be
    // deterministic and still one of the two tokens.
    const chosen = cssColor(foregroundForStops(stops, backdrop))
    expect(['rgba(255, 255, 255, 1.000)', 'rgba(16, 19, 26, 1.000)']).toContain(chosen)
  })

  it('finds every colour inside a computed gradient', () => {
    const colors = extractCssColors(
      'linear-gradient(90deg, rgba(126, 216, 255, 0.16) 0%, rgba(226, 193, 122, 0.06) 55%, transparent 88%)'
    )
    expect(colors).toHaveLength(3)
    expect(colors[0]).toMatchObject({ r: 126, g: 216, b: 255 })
    expect(colors[2].a).toBe(0)
    expect(
      extractCssColors('url("data:image/svg+xml,%3Csvg fill=%23fff%3E") , linear-gradient(rgba(1, 2, 3, 0.5), transparent)')
    ).toHaveLength(2)
  })

  it('keeps the scrim maths monotonic', () => {
    expect(wallpaperScrimAlpha(0, 0, 1)).toBeCloseTo(0.775, 5)
    expect(wallpaperScrimAlpha(0.5, 0.26, 1)).toBeCloseTo(0.12, 5)
    expect(wallpaperScrimAlpha(0.5, 1, 1)).toBeCloseTo(0.72, 5)
    expect(wallpaperScrimAlpha(0.5, 1, 0)).toBe(0)
    expect(relativeLuminance({ r: 255, g: 255, b: 255 })).toBeCloseTo(1, 5)
    expect(relativeLuminance({ r: 0, g: 0, b: 0 })).toBe(0)
  })
})

describe('concentric decoration corners', () => {
  it('subtracts the border so the decoration arc matches the host edge', () => {
    expect(
      innerCornerRadii(
        { topLeft: 14, topRight: 14, bottomRight: 14, bottomLeft: 14 },
        { top: 1, right: 1, bottom: 1, left: 1 }
      )
    ).toEqual({ topLeft: 13, topRight: 13, bottomRight: 13, bottomLeft: 13 })
    expect(
      innerCornerRadii(
        { topLeft: 12, topRight: 12, bottomRight: 12, bottomLeft: 12 },
        { top: 2, right: 1, bottom: 2, left: 1 }
      )
    ).toEqual({ topLeft: 10, topRight: 10, bottomRight: 10, bottomLeft: 10 })
    expect(
      innerCornerRadii(
        { topLeft: 1, topRight: 0, bottomRight: 2, bottomLeft: 0 },
        { top: 3, right: 3, bottom: 3, left: 3 }
      )
    ).toEqual({ topLeft: 0, topRight: 0, bottomRight: 0, bottomLeft: 0 })
  })

  it('only rewrites pixel radii and serialises all four corners', () => {
    expect(parseRadiusPx('14px')).toBe(14)
    expect(parseRadiusPx('0px')).toBe(0)
    expect(parseRadiusPx('50%')).toBeNull()
    expect(parseRadiusPx('')).toBeNull()
    expect(radiusCss({ topLeft: 13, topRight: 13, bottomRight: 0, bottomLeft: 0 })).toBe(
      '13px 13px 0px 0px'
    )
  })
})

describe('shared stylesheet regressions', () => {
  const main = css('src/renderer/src/assets/main.css')
  const area = css('src/renderer/src/theme/areaPresentation.css')
  const packs = css('src/renderer/src/theme/themePacks.css')
  const signal = css('src/renderer/src/theme/signalOptics.css')

  it('routes rail and selected controls through the sampled contrast tokens', () => {
    expect(main).toMatch(/\.rail-item\s*\{[^}]*--contrast-rail-fg-2/s)
    expect(main).toMatch(/\.rail-item\.active\s*\{[^}]*--contrast-selection-fg/s)
    expect(main).toMatch(/\.seg\.active\s*\{[^}]*--contrast-selection-fg/s)
    expect(main).toMatch(/\.tab\.active\s*\{[^}]*--contrast-selection-fg/s)
    expect(main).toMatch(/\.slider::-webkit-slider-thumb\s*\{[^}]*--contrast-brand-fg/s)
    expect(packs).toMatch(/\.rail-item\[data-kl-area='navSelected'\]\[data-kl-crystal\][^{]*\{[^}]*--contrast-selection-fg/s)
    expect(signal).toMatch(/\[data-kl-optical\]\[data-kl-area='navSelected'\][^{]*\{[^}]*--contrast-selection-fg/s)
  })

  it('removes the stepped tick pattern from range tracks but keeps the thumb treatment', () => {
    const stepped = /\[data-kl-treatment="stepped"\][^{]*\{[^}]*\}/s.exec(area)?.[0] ?? ''
    expect(stepped).toContain('data-kl-area="switch"')
    expect(stepped).not.toContain('data-kl-area="slider"')
    expect(area).toMatch(/\[data-kl-area="slider"\]\[data-kl-treatment="round"\]::-webkit-slider-thumb/)
  })

  it('clips the update page panel/header/ornament to one rounded edge', () => {
    const update = /\.update-page \.panel\s*\{[^}]*\}/s.exec(main)?.[0] ?? ''
    expect(update).toContain('overflow: clip')
    expect(main).toMatch(/\.update-page \.panel-head\s*\{[^}]*border-radius: inherit/s)
    expect(main).toMatch(/\.update-page \.panel > \.kl-ornament\s*\{[^}]*border-radius: inherit/s)
  })

  it('gives crystal hosts and their ornament the same octagonal outline', () => {
    expect(packs).toMatch(
      /\[data-kl-crystal\]:is\(\[data-kl-area='cards'\][^{]*\{[^}]*clip-path: polygon/s
    )
    expect(packs).toMatch(/\[data-kl-crystal\][^{]*> \.kl-ornament\s*\{[^}]*clip-path: inherit/s)
  })

  it('wires the concentric radius into the decoration runtime', () => {
    const runtime = css('src/renderer/src/theme/packRuntime.tsx')
    expect(runtime).toContain('innerCornerRadii(')
    expect(runtime).toContain('decoration.style.borderRadius')
  })
})
