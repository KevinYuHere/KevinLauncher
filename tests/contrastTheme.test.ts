import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { backdropSampler, backdropTone, blurRadius, combineTone, filteredColor, coverSource } from '../src/renderer/src/contrastBackdrop'
import { artworkBox, artworkSource } from '../src/renderer/src/contrastArtwork'
import {
  accentPalette,
  averagePaint,
  contrastRatio,
  textBackdrop,
  gradientSampler,
  inkRamp,
  readableTint,
  type Rgba,
  compositeOver,
  contrastPassAllowed,
  cssColor,
  extractCssColors,
  fieldContrast,
  foregroundFor,
  foregroundForStops,
  labelContrast,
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

  it('weights a narrow specular highlight by its coverage, not the count of stops', () => {
    const clear = parseCssColor('transparent')!
    const light = gradientSampler('linear-gradient(120deg, transparent 30%, rgba(255,255,255,.2) 47%, transparent 64%)', clear)
    expect(light().a).toBeCloseTo(.034,5)
    expect(light().r).toBe(255)
    const end = gradientSampler('linear-gradient(90deg, #000 80%, #fff 100%)', clear)
    // White occupies 10 percent of the line after interpolation. Either
    // adjacent 8-bit value is within the half-channel rounding error.
    expect(Math.abs(end().r - 25.5)).toBeLessThanOrEqual(.5)
    const even = gradientSampler('linear-gradient(#000, #fff)', clear)
    expect(even().r).toBe(128)
    expect(even(.25).r).toBe(64)
  })

  it('projects a diagonal reflection beneath each control on a wide sheet', () => {
    const base = parseCssColor('#777777')!
    const sheen = 'linear-gradient(120deg, transparent 30%, rgba(255,255,255,.2) 47%, transparent 64%)'
    const wide = gradientSampler(sheen, base, '', { width: 796, height: 162 })
    expect(wide(.78, .41).r).toBeGreaterThan(140)
    expect(wide(.78, .9)).toEqual(base)
    expect(wide(.1, .28)).toEqual(base)
    const diagonal = gradientSampler('linear-gradient(45deg, #000, #fff)', base, '', { width: 300, height: 100 })
    expect(diagonal(1, 0).r).toBe(0)
    expect(diagonal(0, 1).r).toBe(255)
    expect(diagonal(1, 1).r).toBe(191)
    expect(diagonal(0, 0).r).toBe(64)
  })

  it('weights tiny stars by tile area, including a URL layer before them', () => {
    const dark = parseCssColor('#585d62')!
    const stars = 'radial-gradient(circle at 22% 24%, rgba(230,246,255,.16) 0px 1px, rgba(0,0,0,0) 2px)'
    const specks = gradientSampler('url("stars.svg"), ' + stars + ', ' + stars, dark, 'auto, 180px 180px, 220px 220px')
    expect(specks()).toEqual(dark)
    const light = gradientSampler(stars, parseCssColor('transparent')!, '10px 10px')
    expect(light().a).toBeCloseTo(.16 * Math.PI * 7 / 300)
    const expanded = stars.replace('0px 1px', '0px, rgba(230,246,255,.16) 1px')
    expect(gradientSampler(expanded, parseCssColor('transparent')!, '10px 10px')()).toEqual(light())
    expect(gradientSampler(expanded + ', ' + expanded, dark, '180px 180px, 220px 220px')()).toEqual(dark)
    expect(gradientSampler('radial-gradient(circle, #fff, transparent)', dark)().r).toBeGreaterThan(160)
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
        expect: 'rgba(0, 0, 0, 1.000)'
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
    // Neither ink covers both ends. Choose the one with the strongest minimum.
    expect(cssColor(foregroundForStops(stops, backdrop))).toBe('rgba(0, 0, 0, 1.000)')
  })

  it('keeps the limiting label patch for secondary tints without counting the rest of a wide button', () => {
    const gray = (v: number): Rgba => ({ r: v, g: v, b: v, a: 1 })
    const light = [gray(239), gray(143), gray(210)]
    const dark = [gray(41), gray(102), gray(14)]
    expect(labelContrast(light, gray(4))).toEqual({ ink: foregroundFor(gray(143)), background: gray(143) })
    expect(labelContrast(dark, gray(239))).toEqual({ ink: gray(255), background: gray(102) })
    expect(labelContrast([], gray(83))).toEqual({ ink: gray(255), background: gray(83) })
    const tint = { ...gray(200), a: .5 }
    expect(labelContrast([tint, gray(55)], gray(0)).background).toEqual(gray(100))
  })

  it('keeps clear input glass intact and stabilises the whole field near the ink threshold', () => {
    const gray = (v: number): Rgba => ({ r: v, g: v, b: v, a: 1 })
    for (const v of [15, 46, 175, 221, 255]) {
      const base = gray(v)
      expect(fieldContrast([base], base)).toEqual({ background: base, ink: foregroundFor(base) })
    }
    for (const values of [[109, 124, 110], [116, 117, 125], [0, 255], [245, 90, 22, 44]]) {
      const stops = values.map(gray)
      const result = fieldContrast(stops, gray(119))
      expect(result.shade).toBeDefined()
      expect(result.shade!.a).toBeLessThan(.65)
      expect(fieldContrast([...stops].reverse(), gray(119))).toEqual(result)
      for (const bg of stops) {
        const painted = compositeOver(result.shade!, bg)
        const [normal, , placeholder] = inkRamp(result.background, result.ink).map(s => parseCssColor(s)!)
        for (const fg of [normal, placeholder]) {
          expect(contrastRatio(relativeLuminance(compositeOver(fg, painted)), relativeLuminance(painted))).toBeGreaterThanOrEqual(5.3)
        }
      }
    }
  })

  it('rechecks the weakest field patch after blending saturated colours in sRGB', () => {
    const layers = [
      { r: 90, g: 68, b: 100, a: 1 },
      { r: 32, g: 0, b: 251, a: 1 },
      { r: 71, g: 248, b: 12, a: 1 }
    ]
    const { ink, background, shade } = fieldContrast(layers, layers[0])
    expect(shade).toBeDefined()
    const tinted = layers.map(c => compositeOver(shade!, c))
    expect(background).toEqual(tinted[1])
    const hint = parseCssColor(inkRamp(background, ink)[2])!
    for (const patch of tinted) {
      expect(contrastRatio(relativeLuminance(ink), relativeLuminance(patch))).toBeGreaterThanOrEqual(5.6)
      expect(contrastRatio(relativeLuminance(compositeOver(hint, patch)), relativeLuminance(patch))).toBeGreaterThanOrEqual(5.3)
    }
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

  it('composes a sidebar above its grid and samples icons at their actual height', () => {
    const base = parseCssColor('#ffffff')!
    const sample = gradientSampler(
      'linear-gradient(180deg, rgba(14,20,48,.94), rgba(14,20,48,.52) 58%, rgba(14,20,48,.9)), ' +
      'repeating-linear-gradient(90deg, rgba(167,139,250,.05) 0px 1px, transparent 1px 40px)', base)
    expect(sample(0).r).toBeLessThan(32)
    expect(sample(.58).r).toBeGreaterThan(120)
    expect(sample(1).r).toBeLessThan(42)
    expect(foregroundFor(sample(.08)).r).toBe(255)
    expect(foregroundFor(sample(.58)).r).toBeLessThan(20)
    expect(gradientSampler('url("data:image/svg+xml,%23fff")', base)(.5)).toEqual(base)
    expect(gradientSampler('linear-gradient(rgb(10, 40, 80), transparent)', base)(.5))
      .toMatchObject({ r: 133, g: 148, b: 168, a: 1 })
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

describe('local legibility', () => {
  const rgb = (r: number, g = r, b = r, a = 1) => ({ r, g, b, a })
  const ratio = (fg: Rgba, bg: Rgba) => contrastRatio(
    relativeLuminance(compositeOver(fg, bg)), relativeLuminance(bg)
  )

  it('keeps the gradient decision when a mixed palette supplies its own foreground', () => {
    const backdrop = rgb(131, 128, 130)
    const samples = [rgb(129, 113, 122), rgb(134, 120, 128), rgb(141, 130, 136), rgb(139, 131, 136)]
    const { background, ink } = labelContrast(samples, backdrop)
    expect(ink).toEqual(rgb(0))
    expect(foregroundFor(background)).toEqual(rgb(255))
    const actual = readableTint(rgb(26, 28, 36), background, 5.2, ink)
    for (const patch of samples) expect(ratio(actual, patch)).toBeGreaterThanOrEqual(4.5)
  })

  it('favours label coverage for a near tie without sacrificing high-contrast edges', () => {
    const low = rgb(125, 112, 119), high = rgb(131, 118, 126)
    const samples = [low, low, low, low, high]
    expect(labelContrast(samples, high)).toEqual({ ink: rgb(255), background: high })
    expect(labelContrast([high, high, high, low], low)).toEqual({ ink: rgb(0), background: low })
    expect(labelContrast([rgb(24), rgb(24), rgb(24), rgb(255)], low).ink).toEqual(rgb(0))
  })

  it('distinguishes the keyboard focus indicator from its actual surroundings', () => {
    const context = [rgb(18), rgb(119), rgb(244), rgb(255, 125, 80), rgb(20, 84, 143)]
    for (const bg of context) {
      const ring = readableTint({ ...bg, a: .55 }, bg, 3.65)
      expect(ratio(ring, bg)).toBeGreaterThanOrEqual(3.65)
    }
  })

  it('composes nested material filters before adding foreground controls', () => {
    const panel = backdropTone('blur(54.4px) saturate(110%) brightness(1.03)')
    const popup = backdropTone('blur(0px) blur(54.4px) brightness(103%) saturate(1.1)')
    expect(filteredColor(rgb(119), panel)).toEqual(rgb(123))
    expect(filteredColor(rgb(119), combineTone(panel, popup))).toEqual(rgb(126))
    expect(filteredColor(rgb(255, 0, 0, 0.5), backdropTone('saturate(0)'))).toEqual(rgb(54,54,54,0.5))
    expect(filteredColor(rgb(95,135,246), backdropTone('brightness(1.5)'))).toEqual(rgb(143,203,255))
    expect(backdropTone('url("#kl-liquid-lens") blur(12px) saturate(1)')).toBeUndefined()
    expect(backdropTone('none')).toBeUndefined()
  })

  it('keeps labels readable across the neutral ramp and saturated colours', () => {
    const colors = Array.from({ length: 256 }, (_, n) => rgb(n))
    for (let r = 0; r < 256; r += 51) {
      for (let g = 0; g < 256; g += 51) {
        for (let b = 0; b < 256; b += 51) colors.push(rgb(r, g, b))
      }
    }
    for (const bg of colors) {
      const [main, second, hint, mark] = inkRamp(bg).map(value => parseCssColor(value)!)
      expect(Math.min(...[main, second, hint].map(ink => ratio(ink, bg)))).toBeGreaterThanOrEqual(4.5)
      expect(ratio(mark, bg)).toBeGreaterThanOrEqual(3)
      expect(main.a).toBeGreaterThanOrEqual(second.a)
      expect(second.a).toBeGreaterThanOrEqual(hint.a)
      expect(hint.a).toBeGreaterThanOrEqual(mark.a)
      const palette = accentPalette(bg)
      expect(parseCssColor(palette['--brand-line'])).toEqual({...bg, a: 0.5})
      expect(parseCssColor(palette['--brand-dim'])).toEqual({...bg, a: 0.18})
      const ink = parseCssColor(palette['--on-brand'])!
      expect(ratio(ink, bg)).toBeGreaterThanOrEqual(4.5)
      expect(ratio(ink, parseCssColor(palette['--brand-hover'])!)).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('supports text across mixed wallpaper while leaving uniform backgrounds alone', () => {
    expect(textBackdrop(rgb(40), [rgb(10), rgb(70), rgb(53)])).toEqual({ background: rgb(70) })
    expect(textBackdrop(rgb(220), [rgb(209), rgb(255), rgb(233)])).toEqual({ background: rgb(209) })
    for (const patches of [
      [rgb(14), rgb(22), rgb(250)], [rgb(224), rgb(159), rgb(18), rgb(241)],
      [rgb(20), rgb(255), rgb(25), rgb(230), rgb(40)]
    ]) {
      const { gradient } = textBackdrop(averagePaint(patches), patches)
      const colors = extractCssColors(gradient!)
      const ends = [...gradient!.matchAll(/% ([\d.]+)%/g)].map(m => Number(m[1]))
      for (const [i, patch] of patches.entries()) {
        const stop = ends.findIndex(end => end > (i + .5) * 100 / patches.length)
        expect(ratio(colors[stop], patch)).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it('keeps the whole run readable at the grey where both black and white pass', () => {
    for (const edge of [115, 116, 117, 118, 119, 120]) {
      for (const other of [20, 64, 100, 150, 192, 240]) {
        const patches = [rgb(other), rgb(edge), rgb(other)]
        const run = textBackdrop(averagePaint(patches), patches)
        if (!run.gradient) {
          for (const bg of patches) expect(ratio(run.ink ?? foregroundFor(run.background), bg)).toBeGreaterThanOrEqual(4.5)
        }
      }
    }
  })

  it('uses one dark ink through a grey band that can take either ink', () => {
    const mid = rgb(117)
    for (const patches of [[mid,rgb(226),mid], [rgb(250),mid,rgb(242)]]) {
      const run = textBackdrop(averagePaint(patches), patches)
      expect(run).toEqual({ background: mid, ink: rgb(0) })
      for (const patch of patches) expect(ratio(run.ink!, patch)).toBeGreaterThanOrEqual(4.5)
    }
    expect(textBackdrop(rgb(140), [rgb(116),rgb(241)]).gradient).toBeDefined()
    expect(textBackdrop(rgb(85), [mid,rgb(20)])).toEqual({ background: mid })
  })

  it('locates a sharp edge inside a stripe and avoids extra samples on uniform text', () => {
    const patches = [rgb(255), rgb(255), rgb(0)]
    let samples = 0
    const at = (x: number) => {
      samples++
      return x < .59 ? rgb(255) : rgb(0)
    }
    const { gradient } = textBackdrop(averagePaint(patches), patches, at)
    const ends = [...gradient!.matchAll(/% ([\d.]+)%/g)].map(m => Number(m[1]))
    expect(Math.abs(ends[0] - 59)).toBeLessThan(1.1)
    expect(ends.at(-1)).toBe(100)
    expect(samples).toBe(4)
    textBackdrop(rgb(55), [rgb(40), rgb(50)], at)
    expect(samples).toBe(4)
  })

  it('retains readable pigments and repairs gold, purple and state colours on glass', () => {
    const gold = parseCssColor('#e7b45c')!
    expect(readableTint(gold, rgb(16))).toEqual(gold)
    expect(readableTint(gold, rgb(255)).r).toBeGreaterThan(readableTint(gold, rgb(255)).b)
    for (const hex of ['#e7b45c', '#b98cff', '#5b9dff', '#4cd964', '#ff5a5f']) {
      const pigment = parseCssColor(hex)!
      for (const bg of [rgb(255), rgb(0), rgb(119), rgb(115), rgb(110, 112, 130)]) {
        expect(ratio(readableTint(pigment, bg), bg)).toBeGreaterThanOrEqual(4.5)
        expect(ratio(readableTint(pigment, bg, 3.45), bg)).toBeGreaterThanOrEqual(3)
      }
    }
  })

  const frame = { left: 0, top: 0, width: 100, height: 50 }
  it('combines wallpaper and material blurs without counting other filters', () => {
    expect(blurRadius('none')).toBe(0)
    expect(blurRadius('blur(0px) blur(60px) saturate(1.4)')).toBe(60)
    expect(blurRadius('blur(3px) brightness(1.03) blur(4px)')).toBe(5)
    expect(blurRadius('url("#lens") saturate(1.4) blur(2.25px)')).toBe(2.25)
  })

  it('maps a cover wallpaper through overscan before reading the screen rectangle', () => {
    const layer = { left: -10, top: -10, width: 120, height: 70 }
    expect(coverSource({ width: 300, height: 140 }, layer, frame))
      .toEqual({ left: 50, top: 20, width: 200, height: 100 })
    expect(coverSource({ width: 240, height: 200 }, layer, frame))
      .toEqual({ left: 20, top: 50, width: 200, height: 100 })
  })

  it('keeps the two sides of a split wallpaper distinct, including alpha and blur', () => {
    const image = { width: 2, height: 1, data: new Uint8ClampedArray([255,255,255,255,0,0,0,128]) }
    const sample = backdropSampler(image, frame, rgb(20), rgb(0,0,0,0), frame, 0)
    const left = { ...frame, width: 50 }
    const right = { ...left, left: 50 }
    expect(sample(left)).toEqual(rgb(255))
    expect(sample(right)).toEqual(rgb(10))
    expect(sample(left, 20).r).toBeGreaterThan(sample(frame).r)
    expect(sample(left, 20).r).toBeLessThan(sample(left).r)
    expect(sample({ ...left, left: 12.5 }).r).toBe(194)
    expect(sample(left, 20, left)).toEqual(sample(left))
    expect(sample(right, 20, right)).toEqual(sample(right))
    expect(foregroundFor(sample(left))).not.toEqual(foregroundFor(sample(right)))
    expect(sample({ ...left, left: -50 })).toEqual(rgb(255))
  })

  it('keeps the classic curve and compiled stage artwork in their own slots', () => {
    const curve = 'data:image/svg+xml,%3Csvg%20viewBox%3D%220%200%20600%20710%22%2F%3E'
    const landscape = 'kevin-media://theme-asset/official.qinglan/river.svg'
    expect(artworkSource('curve', 'url("' + curve + '")')).toBe(curve)
    expect(artworkSource('stage', 'url("' + landscape + '")')).toBe(landscape)
    expect(artworkSource('curve', 'url("' + landscape + '")')).toBeUndefined()
    expect(artworkSource('stage', 'url("' + curve + '")')).toBeUndefined()
    for (const css of ['none', 'url("https://example.org/page.svg")', 'url("file:///C:/icon.jpg")']) {
      expect(artworkSource('curve', css)).toBeUndefined()
      expect(artworkSource('stage', css)).toBeUndefined()
    }
  })

  it('keeps the decorative curve on its axis and within one hundredth of a pixel of the original', () => {
    const sheet = css('theme-sdk/official.classics/areas/classics.css')
    const encoded = sheet.match(/\.page-curve\s*\{[^}]*?url\("data:image\/svg\+xml,([^"]+)"/)?.[1]
    const source = decodeURIComponent(encoded!)
    const stroke = source.match(/<path d='M0 130 C([\d. ]+)' fill='none'/)?.[1]
    const points = stroke!.split(' ').map(Number)
    let x = 0, y = 130, error = 0
    for (let i = 0; i < points.length; i += 6) {
      const [ax, ay, bx, by, end, last] = points.slice(i, i + 6)
      const bezier = (p: number, q: number, r: number, s: number, t: number) =>
        (1-t)**3 * p + 3*(1-t)**2*t * q + 3*(1-t)*t**2 * r + t**3 * s
      for (let step = 0; step <= 30; step++) {
        const t = step / 30
        const u = bezier(x,ax,bx,end,t) / 128
        const target = 693 - (1126*u + 563) * Math.exp(-u)
        error = Math.max(error, Math.abs(bezier(y,ay,by,last,t) - target))
      }
      x = end
      y = last
    }
    expect(x).toBe(600)
    expect(error).toBeLessThan(.01)
  })

  it('paints stage art after the wallpaper dim and leaves copied popup wallpaper alone', () => {
    const stage = {left:60,top:66,width:720,height:500}
    expect(artworkBox(stage, 3)).toEqual({left:60,top:326,width:720,height:240})
    const overlay = {width:2,height:1,data:new Uint8ClampedArray([199,178,70,0,56,190,145,255])}
    const sample = backdropSampler(null, frame, rgb(100), rgb(0,0,0,0), frame, .8, overlay)
    expect(sample({...frame,width:50})).toEqual(rgb(20))
    expect(sample({...frame,width:50,left:50})).toEqual(rgb(56,190,145))
    expect(backdropSampler(null,frame,rgb(100),rgb(0,0,0,0),frame,.8)(frame)).toEqual(rgb(20))
  })

  it('keeps near-threshold labels dark enough for moving grain', () => {
    const ink = foregroundFor(rgb(128))
    expect(ratio(ink, rgb(124))).toBeGreaterThanOrEqual(4.5)
  })

  it('samples the reflected wallpaper inside each glass card at a split edge', () => {
    const screen = { left: 0, top: 0, width: 900, height: 600 }
    const data = new Uint8ClampedArray(96 * 64 * 4)
    for (let i = 0; i < data.length / 4; i++) {
      const tone = i % 96 < 32 ? 250 : 14
      data.set([tone, tone, tone, 255], i * 4)
    }
    const sample = backdropSampler({ width: 96, height: 64, data }, screen, rgb(0), rgb(0,0,0,0), screen, 0)
    const status = { left: 304, top: 398, width: 48, height: 18 }
    const card = { left: 84, top: 360, width: 288, height: 208 }
    const paint = sample(status, 60, card)
    expect(paint.r).toBeGreaterThan(70)
    expect(paint.r).toBeLessThan(110)
    expect(foregroundFor(paint).r).toBe(255)
    const near = sample({ ...status, left: 305 }, 60, card)
    expect(Math.abs(near.r - paint.r)).toBeLessThan(4)
  })

  it('accounts for both dim layers, including a blank launcher', () => {
    const solid = rgb(100)
    const a = backdropSampler(null, frame, solid, rgb(255,255,255,0), frame, 0.2)
    const b = backdropSampler(null, frame, solid, rgb(255), frame, 0)
    expect(a(frame)).toEqual(rgb(80))
    expect(b({ ...frame, height: 8 }).r).toBeGreaterThan(b({ ...frame, top: 12, height: 4 }).r)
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

  it('keeps the hover treatment independent of the ink chosen on top of it', () => {
    const surface = /\[data-ink-surface='glass'\]\s*\{([^}]+)\}/.exec(main)?.[1] ?? ''
    expect(surface).toContain('--local-ink')
    expect(surface).not.toContain('--glass-hover:')
    expect(main).toMatch(/\.select-option\.highlighted\s*\{[^}]*var\(--glass-hover\)/)
    expect(main).toMatch(/\.select-option\[data-ink-surface='accent'\]\s*\{[^}]*--fg:\s*var\(--local-ink\)/)
  })

  it('keeps disabled labels legible without dimming the entire control', () => {
    const disabled = /\.btn:disabled\s*\{([^}]+)\}/.exec(main)?.[1] ?? ''
    expect(disabled).toContain('color: var(--fg-3)')
    expect(disabled).not.toContain('opacity:')
    expect(main).toMatch(/\.btn\.primary:disabled\s*\{[^}]*color: var\(--fg-2\)/)
    expect(main).toContain('color: GrayText')
  })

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
