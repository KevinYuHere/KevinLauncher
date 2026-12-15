import { readFileSync } from 'node:fs'
import postcss, { type Declaration, type Rule } from 'postcss'
import { describe, expect, it } from 'vitest'

/**
 * Offline check for the Signal Deck launch-edge light.
 *
 * beta10 painted the 2px left bar with `color-mix(in oklch, var(--hk-glow) 80%, white)`
 * and its peak with `var(--hk-core) 38% + white`. The shared `--hk-glow` already
 * contains 38% white, so the bar lost most of the accent's chroma and read as a
 * white/grey line. The current recipe lifts only OKLCH lightness and keeps the
 * accent's hue and chroma. These tests reproduce the old OKLCH mixes, prove the
 * chroma loss, and check the replacement against saturated deep-blue / red /
 * green accents.
 *
 * The sRGB conversion below is deliberately conservative: it maps an
 * out-of-gamut OKLCH colour by reducing chroma at constant lightness and hue.
 * Chromium's actual gamut mapping can keep more chroma (and, for very light
 * red/blue highlights, move lightness instead); the rendered numbers are
 * recorded in the task report, so these assertions are lower bounds.
 */
const css = readFileSync('src/renderer/src/theme/signalOptics.css', 'utf8')

type Rgb = readonly [number, number, number]
interface Oklch {
  l: number
  c: number
  h: number
}

const WHITE: Rgb = [255, 255, 255]
const SAMPLES = [
  { name: 'deep blue', hex: '#17468C' },
  { name: 'red', hex: '#C62828' },
  { name: 'green', hex: '#1E8E3E' }
] as const

function srgbToLinear(channel: number): number {
  const value = channel / 255
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
}

function linearToSrgb(channel: number): number {
  return channel <= 0.0031308 ? 12.92 * channel : 1.055 * channel ** (1 / 2.4) - 0.055
}

function rgbToOklch(rgb: Rgb): Oklch {
  const r = srgbToLinear(rgb[0])
  const g = srgbToLinear(rgb[1])
  const b = srgbToLinear(rgb[2])
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const axisA = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s
  const axisB = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
  const hue = (Math.atan2(axisB, axisA) * 180) / Math.PI
  return {
    l: 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    c: Math.hypot(axisA, axisB),
    h: hue < 0 ? hue + 360 : hue
  }
}

function oklchToLinear(l: number, c: number, h: number): Rgb {
  const radians = (h * Math.PI) / 180
  const axisA = c * Math.cos(radians)
  const axisB = c * Math.sin(radians)
  const lRoot = l + 0.3963377774 * axisA + 0.2158037573 * axisB
  const mRoot = l - 0.1055613458 * axisA - 0.0638541728 * axisB
  const sRoot = l - 0.0894841775 * axisA - 1.2914855480 * axisB
  const lCube = lRoot ** 3
  const mCube = mRoot ** 3
  const sCube = sRoot ** 3
  return [
    4.0767416621 * lCube - 3.3077115913 * mCube + 0.2309699292 * sCube,
    -1.2684380046 * lCube + 2.6097574011 * mCube - 0.3413193965 * sCube,
    -0.0041960863 * lCube - 0.7034186147 * mCube + 1.7076147010 * sCube
  ]
}

function inSrgbGamut(l: number, c: number, h: number): boolean {
  return oklchToLinear(l, c, h).every((channel) => channel >= -1e-7 && channel <= 1 + 1e-7)
}

function toSrgb(lch: Oklch): { rgb: Rgb; lch: Oklch } {
  let chroma = lch.c
  if (!inSrgbGamut(lch.l, chroma, lch.h)) {
    let low = 0
    let high = chroma
    for (let index = 0; index < 48; index += 1) {
      const middle = (low + high) / 2
      if (inSrgbGamut(lch.l, middle, lch.h)) low = middle
      else high = middle
    }
    chroma = low
  }
  const linear = oklchToLinear(lch.l, chroma, lch.h)
  const rgb: Rgb = [
    Math.round(linearToSrgb(Math.min(1, Math.max(0, linear[0]))) * 255),
    Math.round(linearToSrgb(Math.min(1, Math.max(0, linear[1]))) * 255),
    Math.round(linearToSrgb(Math.min(1, Math.max(0, linear[2]))) * 255)
  ]
  return { rgb, lch: rgbToOklch(rgb) }
}

/** Opaque `color-mix(in oklch, a weightA, b calc(1 - weightA))`. */
function mixOklch(a: Rgb, b: Rgb, weightA: number): Rgb {
  const first = rgbToOklch(a)
  const second = rgbToOklch(b)
  let firstHue = first.h
  let secondHue = second.h
  // An achromatic colour has a powerless hue in OKLCH interpolation. White
  // must not drag a blue/red/green hue toward its own arbitrary angle.
  if (first.c < 1e-7 && second.c >= 1e-7) firstHue = secondHue
  if (second.c < 1e-7 && first.c >= 1e-7) secondHue = firstHue
  let delta = secondHue - firstHue
  if (delta > 180) delta -= 360
  if (delta < -180) delta += 360
  return toSrgb({
    l: first.l * weightA + second.l * (1 - weightA),
    c: first.c * weightA + second.c * (1 - weightA),
    h: (firstHue + delta * (1 - weightA) + 360) % 360
  }).rgb
}

function relativeLuminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map(srgbToLinear)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function hueDistance(a: number, b: number): number {
  return Math.abs(((a - b + 540) % 360) - 180)
}

function hexToRgb(hex: string): Rgb {
  const value = hex.replace('#', '')
  return [
    Number.parseInt(value.slice(0, 2), 16),
    Number.parseInt(value.slice(2, 4), 16),
    Number.parseInt(value.slice(4, 6), 16)
  ]
}

function ruleValue(selector: string, property: string): string {
  const root = postcss.parse(css)
  const rule = root.nodes.find(
    (node): node is Rule =>
      node.type === 'rule' &&
      node.selector.includes(selector) &&
      node.nodes.some((child): child is Declaration => child.type === 'decl' && child.prop === property)
  )
  if (!rule) throw new Error(`missing rule for ${selector}`)
  const declaration = rule.nodes.find(
    (child): child is Declaration => child.type === 'decl' && child.prop === property
  )
  if (!declaration) throw new Error(`missing ${property}`)
  return declaration.value
}

function launchEdgeValues(): { edge: string; peak: string } {
  return {
    edge: ruleValue("[data-kl-area='launchButton'].start-btn", '--hk-edge'),
    peak: ruleValue("[data-kl-area='launchButton'].start-btn", '--hk-edge-peak')
  }
}

function lightnessFloor(value: string): number {
  const match = /max\(l, ([0-9.]+)\)/.exec(value)
  if (!match) throw new Error(`missing lightness floor: ${value}`)
  return Number(match[1])
}

describe('Signal Deck launch edge light', () => {
  it('derives both edge colours from the live accent instead of white', () => {
    const { edge, peak } = launchEdgeValues()
    expect(edge).toBe('oklch(from var(--hk-core) max(l, 0.8) c h)')
    expect(peak).toBe('oklch(from var(--hk-core) max(l, 0.84) c h)')
    for (const value of [edge, peak]) {
      expect(value).toContain('var(--hk-core)')
      expect(value).toContain(' c h)')
      expect(value).not.toMatch(/white|--hk-glow|#|rgb\(|hsl\(/i)
    }
    // The shared white-blended token is intentionally untouched; only the
    // launch key opts out of it.
    expect(ruleValue('[data-kl-optical]', '--hk-glow')).toBe(
      'color-mix(in oklch, var(--hk-core) 62%, white)'
    )
  })

  it('quantifies the beta10 wash and keeps hue, chroma and a visible light', () => {
    const { edge, peak } = launchEdgeValues()
    const edgeFloor = lightnessFloor(edge)
    const peakFloor = lightnessFloor(peak)
    expect(edgeFloor).toBeGreaterThanOrEqual(0.78)
    expect(peakFloor).toBeGreaterThanOrEqual(0.82)
    expect(peakFloor).toBeGreaterThan(edgeFloor)

    for (const sample of SAMPLES) {
      const core = hexToRgb(sample.hex)
      const coreLch = rgbToOklch(core)

      // Exactly beta10's two steps: the shared 62% accent glow, then another
      // 20% white on the edge and a 38% accent / 62% white peak.
      const sharedGlow = mixOklch(core, WHITE, 0.62)
      const oldEdge = rgbToOklch(mixOklch(sharedGlow, WHITE, 0.8))
      const oldPeak = rgbToOklch(mixOklch(core, WHITE, 0.38))

      // This is the reported defect, in numbers: the edge keeps about half of
      // the accent's chroma, the peak barely more than a third.
      expect(oldEdge.c / coreLch.c).toBeLessThan(0.55)
      expect(oldPeak.c / coreLch.c).toBeLessThan(0.45)

      const newEdge = toSrgb({
        l: Math.max(coreLch.l, edgeFloor),
        c: coreLch.c,
        h: coreLch.h
      })
      const newPeak = toSrgb({
        l: Math.max(coreLch.l, peakFloor),
        c: coreLch.c,
        h: coreLch.h
      })

      // Same hue as the accent; only lightness was raised, and the gamut model
      // removes chroma only where sRGB cannot represent it.
      expect(hueDistance(newEdge.lch.h, coreLch.h)).toBeLessThanOrEqual(1)
      expect(hueDistance(newPeak.lch.h, coreLch.h)).toBeLessThanOrEqual(1)
      expect(newEdge.lch.c / coreLch.c).toBeGreaterThanOrEqual(0.54)
      expect(newPeak.lch.c / coreLch.c).toBeGreaterThanOrEqual(0.42)
      expect(newEdge.lch.c).toBeGreaterThan(oldEdge.c * 1.1)
      expect(newPeak.lch.c).toBeGreaterThan(oldPeak.c * 1.1)

      // Still a light rather than a dim line. The Signal Deck deep blue also
      // gains relative luminance over beta10 on both stops.
      expect(relativeLuminance(newEdge.rgb)).toBeGreaterThanOrEqual(0.3)
      expect(relativeLuminance(newPeak.rgb)).toBeGreaterThanOrEqual(0.4)
      if (sample.name === 'deep blue') {
        expect(relativeLuminance(newEdge.rgb)).toBeGreaterThan(relativeLuminance(mixOklch(sharedGlow, WHITE, 0.8)))
        expect(relativeLuminance(newPeak.rgb)).toBeGreaterThan(relativeLuminance(mixOklch(core, WHITE, 0.38)))
      }
    }
  })

  it('fades inward before the label and never fills the button', () => {
    const surface = postcss.parse(css).nodes.find(
      (node): node is Rule =>
        node.type === 'rule' &&
        node.selector.includes("[data-kl-area='launchButton'].start-btn > .kl-ornament > .surface")
    )
    expect(surface).toBeDefined()
    const background = surface!.nodes.find(
      (node): node is Declaration => node.type === 'decl' && node.prop === 'background-image'
    )?.value
    expect(background).toBeDefined()
    expect(background).not.toMatch(/white|--hk-glow|#[0-9a-f]{3,8}|radial-gradient|conic-gradient/i)
    expect(background).not.toMatch(/filter|backdrop|box-shadow/)
    const stops = [...background!.matchAll(/transparent\s+(\d+)%/g)].map((match) => Number(match[1]))
    expect(stops).toEqual([26, 52, 84])
    // The widest halo is already down to a low tint where the label starts.
    expect(background).toContain('var(--hk-core) 7%')
    expect(background!.match(/90deg/g)).toHaveLength(3)
  })
})
