export interface Rgba {
  r: number
  g: number
  b: number
  a: number
}

/** The two foregrounds the launcher uses. */
export const LIGHT_FG: Rgba = { r: 255, g: 255, b: 255, a: 1 }
export const DARK_FG: Rgba = { r: 16, g: 19, b: 26, a: 1 }

/** WCAG relative luminance (0 = black, 1 = white). */
export function relativeLuminance(color: { r: number; g: number; b: number }): number {
  const channel = (value: number): number => {
    const s = Math.min(255, Math.max(0, value)) / 255
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b)
}

/** WCAG contrast ratio (1…21). */
export function contrastRatio(a: number, b: number): number {
  const light = Math.max(a, b)
  const dark = Math.min(a, b)
  return (light + 0.05) / (dark + 0.05)
}

function clampChannel(value: number): number {
  return Math.round(Math.min(255, Math.max(0, value)))
}

function numberToken(value: string, percentScale = 255): number | null {
  const text = value.trim()
  if (!text) return null
  const number = Number.parseFloat(text)
  if (!Number.isFinite(number)) return null
  return text.endsWith('%') ? (number / 100) * percentScale : number
}

function alphaToken(value: string | undefined): number {
  if (!value) return 1
  const parsed = numberToken(value, 1)
  return parsed == null ? 1 : Math.min(1, Math.max(0, parsed))
}

function linearToSrgb(value: number): number {
  const v = Math.max(0, Math.min(1, value))
  return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055
}

/** OKLab/OKLCH → sRGB (Chrome serialises some `color-mix` values this way). */
function oklab(l: number, a: number, b: number, alpha: number): Rgba {
  const l_ = l + 0.3963377774 * a + 0.2158037573 * b
  const m_ = l - 0.1055613458 * a - 0.0638541728 * b
  const s_ = l - 0.0894841775 * a - 1.291485548 * b
  const ll = l_ * l_ * l_
  const mm = m_ * m_ * m_
  const ss = s_ * s_ * s_
  const red = 4.0767416621 * ll - 3.3077115913 * mm + 0.2309699292 * ss
  const green = -1.2684380046 * ll + 2.6097574011 * mm - 0.3413193965 * ss
  const blue = -0.0041960863 * ll - 0.7034186147 * mm + 1.707614701 * ss
  return {
    r: clampChannel(linearToSrgb(red) * 255),
    g: clampChannel(linearToSrgb(green) * 255),
    b: clampChannel(linearToSrgb(blue) * 255),
    a: alpha
  }
}

/** Parse the colour forms computed styles return (hex/rgb/rgba/color(srgb)/oklab/oklch). */
export function parseCssColor(input: string): Rgba | null {
  const value = String(input ?? '').trim().toLowerCase()
  if (!value) return null
  if (value === 'transparent') return { r: 0, g: 0, b: 0, a: 0 }
  if (value.startsWith('#')) {
    const hex = value.slice(1)
    if (!/^[\da-f]{3,8}$/.test(hex)) return null
    if (hex.length === 3 || hex.length === 4) {
      return {
        r: Number.parseInt(hex[0] + hex[0], 16),
        g: Number.parseInt(hex[1] + hex[1], 16),
        b: Number.parseInt(hex[2] + hex[2], 16),
        a: hex.length === 4 ? Number.parseInt(hex[3] + hex[3], 16) / 255 : 1
      }
    }
    if (hex.length === 6 || hex.length === 8) {
      return {
        r: Number.parseInt(hex.slice(0, 2), 16),
        g: Number.parseInt(hex.slice(2, 4), 16),
        b: Number.parseInt(hex.slice(4, 6), 16),
        a: hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1
      }
    }
    return null
  }

  const fn = /^([a-z-]+)\((.*)\)$/s.exec(value)
  if (!fn) return null
  const name = fn[1]
  const body = fn[2]
  // `color(srgb r g b / a)` keeps its colour-space keyword in front.
  const parts = body.split(/[,/\s]+/).filter(Boolean)
  if (name === 'rgb' || name === 'rgba') {
    if (parts.length < 3) return null
    return {
      r: clampChannel(numberToken(parts[0]) ?? 0),
      g: clampChannel(numberToken(parts[1]) ?? 0),
      b: clampChannel(numberToken(parts[2]) ?? 0),
      a: alphaToken(parts[3])
    }
  }
  if (name === 'color') {
    if (parts[0] !== 'srgb' || parts.length < 4) return null
    return {
      r: clampChannel((numberToken(parts[1], 1) ?? 0) * 255),
      g: clampChannel((numberToken(parts[2], 1) ?? 0) * 255),
      b: clampChannel((numberToken(parts[3], 1) ?? 0) * 255),
      a: alphaToken(parts[4])
    }
  }
  if (name === 'oklab') {
    if (parts.length < 3) return null
    return oklab(
      numberToken(parts[0], 1) ?? 0,
      numberToken(parts[1], 1) ?? 0,
      numberToken(parts[2], 1) ?? 0,
      alphaToken(parts[3])
    )
  }
  if (name === 'oklch') {
    if (parts.length < 3) return null
    const l = numberToken(parts[0], 1) ?? 0
    const c = numberToken(parts[1], 1) ?? 0
    const h = (numberToken(parts[2], 1) ?? 0) * (Math.PI / 180)
    return oklab(l, c * Math.cos(h), c * Math.sin(h), alphaToken(parts[3]))
  }
  return null
}

const URL_LAYER = /url\((?:[^()]|\([^()]*\))*\)/gi
const COLOR_TOKEN = /transparent\b|#[\da-f]{3,8}\b|(?:rgba?|oklch|oklab|color)\([^()]*\)/gi

/** Every colour token inside a computed gradient (used for theme tints). */
export function extractCssColors(input: string): Rgba[] {
  const raw = String(input ?? '')
  if (!raw || raw === 'none') return []
  // A data URL may contain `#fff` / `rgb(...)` inside its SVG payload; those are
  // image content, not paint stops.
  const tokens = raw.replace(URL_LAYER, '').match(COLOR_TOKEN) ?? []
  return tokens.map(parseCssColor).filter((color): color is Rgba => !!color)
}

/** `top` painted over an opaque `bottom`. */
export function compositeOver(top: Rgba, bottom: Rgba): Rgba {
  const alpha = top.a + bottom.a * (1 - top.a)
  if (alpha <= 0) return { r: 0, g: 0, b: 0, a: 0 }
  return {
    r: clampChannel((top.r * top.a + bottom.r * bottom.a * (1 - top.a)) / alpha),
    g: clampChannel((top.g * top.a + bottom.g * bottom.a * (1 - top.a)) / alpha),
    b: clampChannel((top.b * top.a + bottom.b * bottom.a * (1 - top.a)) / alpha),
    a: Math.min(1, alpha)
  }
}

/** Average premultiplied colours. For a linear gradient each stop contributes
 * half of each adjacent interval plus any flat region at the ends. */
export function averagePaint(layers: readonly Rgba[], stops?: readonly number[]): Rgba {
  if (layers.length === 0) return { r: 0, g: 0, b: 0, a: 0 }
  let alpha = 0
  let r = 0
  let g = 0
  let b = 0
  let left = 0
  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i]
    const right = stops
      ? i + 1 === layers.length ? 1 : (stops[i] + stops[i + 1]) / 2
      : (i + 1) / layers.length
    const weight = layer.a * (right - left)
    alpha += weight
    r += layer.r * weight
    g += layer.g * weight
    b += layer.b * weight
    left = right
  }
  if (alpha <= 0) return { r: 0, g: 0, b: 0, a: 0 }
  return {
    r: clampChannel(r / alpha),
    g: clampChannel(g / alpha),
    b: clampChannel(b / alpha),
    a: Math.min(1, alpha)
  }
}

/** CSS paints the first image on top. Averaging stops across different layers
 * would turn a dark sidebar transparent just because it has a faint grid. */
export function gradientSampler(
  image: string, base: Rgba, size = '', frame?: Pick<DOMRect, 'width' | 'height'>
): (y?: number, x?: number) => Rgba {
  const layers = image.replace(URL_LAYER, 'url()')
    .match(/url\(\)|(?:repeating-)?(?:linear|radial|conic)-gradient\((?:[^()]|\([^()]*\))*\)/gi) ?? []
  const tiles = size.split(',')
  const paints = layers.map((layer, index) => {
    const colors = extractCssColors(layer)
    // A tiled star has a solid centre and a linear fade to transparent.
    // Integrate its alpha over the tile so a 2px dot does not tint half of it.
    if (layer.startsWith('radial-gradient(circle') && colors.at(-1)?.a === 0) {
      // Chromium expands a two-position stop into two identical colours.
      const solid = colors.length === 2 || (colors.length === 3 && cssColor(colors[0]) === cssColor(colors[1]))
      const tile = /^\s*([\d.]+)px\s+([\d.]+)px\s*$/.exec(tiles[index % tiles.length])
      const stops = /@(?:\s+0px)?\s+([\d.]+)px,\s*@\s+([\d.]+)px\)$/.exec(layer.replace(COLOR_TOKEN, '@'))
      if (solid && tile && stops) {
        const inner = Number(stops[1]), outer = Number(stops[2])
        const w = Number(tile[1]), h = Number(tile[2])
        if (inner <= outer && outer > 0 && 2 * outer <= Math.min(w, h)) {
          const area = Math.PI * (inner ** 2 + inner * outer + outer ** 2) / 3
          const dot = { ...colors[0], a: colors[0].a * area / (w * h) }
          return () => dot
        }
      }
    }
    if (colors.length < 2 || !layer.startsWith('linear-gradient(') || layer.includes('px')) {
      const mean = averagePaint(colors)
      return () => mean
    }
    const stops = layer.replace(COLOR_TOKEN, '@').split('@').slice(1).map((part, i) => {
      const match = /^\s*([\d.]+)%/.exec(part)
      return match ? Math.min(1, Number(match[1]) / 100) : i / (colors.length - 1)
    })
    for (let i = 1; i < stops.length; i++) stops[i] = Math.max(stops[i], stops[i - 1])
    const mean = averagePaint(colors, stops)
    // Project relative coordinates along the CSS gradient line. A diagonal
    // highlight intersects a different part of each row of a wide panel.
    const angle = /^linear-gradient\(([-\d.]+)deg,/.exec(layer)
    const vertical = /^linear-gradient\((?:180deg,|to bottom,|rgba?|color|okl|#|transparent)/i.test(layer)
    if (!vertical && !angle) return () => mean
    const radians = vertical ? Math.PI : Number(angle![1]) * Math.PI / 180
    const dx = vertical ? 0 : Math.sin(radians) * (frame?.width ?? 1)
    const dy = vertical ? 1 : -Math.cos(radians) * (frame?.height ?? 1)
    const extent = Math.abs(dx) + Math.abs(dy)
    return (y?: number, x?: number): Rgba => {
      if (y === undefined || !vertical && x === undefined || !extent) return mean
      const offset = vertical ? y : .5 + (((x ?? .5) - .5) * dx + (y - .5) * dy) / extent
      const end = stops.findIndex(at => at >= offset)
      if (end < 0) return colors[colors.length - 1]
      if (!end) return colors[0]
      const t = (offset - stops[end - 1]) / (stops[end] - stops[end - 1])
      const a = colors[end - 1], b = colors[end]
      const first = a.a * (1 - t), second = b.a * t
      const alpha = first + second
      if (!alpha) return { ...a, a: 0 }
      const mix = (x: number, y: number) => Math.round((x * first + y * second) / alpha)
      return { r: mix(a.r, b.r), g: mix(a.g, b.g), b: mix(a.b, b.b), a: alpha }
    }
  }).reverse()
  return (y, x) => paints.reduce((color, paint) => compositeOver(paint(y, x), color), base)
}

/** Prefer the softer dark ink on bright surfaces. In the small midtone band
 * where it falls short, black gives small text the contrast it needs. */
const BLACK: Rgba = { r: 0, g: 0, b: 0, a: 1 }
const TEXT_RATIO = 4.5
const DARK_LUMINANCE = relativeLuminance(DARK_FG)

function bestInk(light: number, dark: number, black: number): Rgba {
  // The lightest patch of a dark sentence can lie in the small range where
  // both inks pass. Prefer white there, so dark neighbours keep their ink.
  if (light >= TEXT_RATIO) return LIGHT_FG
  // Leave room for spatial variation in mica and refracted edges.
  if (dark >= 5.2) return DARK_FG
  return black > light ? BLACK : LIGHT_FG
}

export function foregroundFor(background: Rgba): Rgba {
  const y = relativeLuminance(background)
  return bestInk(contrastRatio(y, 1), contrastRatio(y, DARK_LUMINANCE), contrastRatio(y, 0))
}

/** Keep the limiting stop for secondary colours as well as the main ink.
 * If a shallow gradient straddles the threshold and neither ink passes
 * everywhere, prefer the one covering more of the label. */
export function labelContrast(layers: readonly Rgba[], backdrop: Rgba): { ink: Rgba; background: Rgba } {
  if (!layers.length) return { ink: foregroundFor(backdrop), background: backdrop }
  let darkest = backdrop, brightest = backdrop
  let low = Infinity, high = -Infinity
  let coverage = 0
  for (const layer of layers) {
    const color = layer.a === 1 ? layer : compositeOver(layer, backdrop)
    const y = relativeLuminance(color)
    if (contrastRatio(y, 1) < TEXT_RATIO) coverage++
    else if (contrastRatio(y, 0) < TEXT_RATIO) coverage--
    if (y < low) { low = y; darkest = color }
    if (y > high) { high = y; brightest = color }
  }
  const light = contrastRatio(high, 1), black = contrastRatio(low, 0)
  // Preserve the strongest minimum for sharp light/dark boundaries. Only
  // break a near tie when both alternatives retain at least 4:1 throughout.
  const ink = light < TEXT_RATIO && black < TEXT_RATIO && Math.min(light, black) >= 4 && coverage
    ? coverage > 0 ? BLACK : LIGHT_FG
    : bestInk(light, contrastRatio(low, DARK_LUMINANCE), black)
  return { ink, background: ink === LIGHT_FG ? brightest : darkest }
}

/** Native fields paint the caret, selection, placeholder and text together.
 * Keep one foreground across the editable area, independent of the value.
 * Only tint fields with insufficient headroom for texture and refraction. */
export function fieldContrast(
  layers: readonly Rgba[], backdrop: Rgba
): { ink: Rgba; background: Rgba; shade?: Rgba } {
  const { ink, background } = labelContrast(layers, backdrop)
  const target = 5.6
  const y = relativeLuminance(background)
  if (contrastRatio(relativeLuminance(ink), y) >= target) return { ink, background }
  const text = ink === LIGHT_FG ? LIGHT_FG : BLACK
  const edge = text === BLACK ? LIGHT_FG : BLACK
  const value = text === BLACK ? 0 : 1
  if (contrastRatio(value, y) >= target) return { ink: text, background }
  // Mixing in sRGB can reverse the luminance order of saturated colours.
  // Check every patch at each step and carry the limiting tinted patch into
  // the secondary ink ramp. The same shade covers the whole field.
  const patches = layers.length ? layers.map(c => c.a === 1 ? c : compositeOver(c, backdrop)) : [background]
  let lo = 0, hi = 64
  let limiting = edge
  while (hi - lo > 1) {
    const mid = (lo + hi) / 2
    const shade = { ...edge, a: mid / 64 }
    let minimum = Infinity, weakest = edge
    for (const patch of patches) {
      const adjusted = compositeOver(shade, patch)
      const ratio = contrastRatio(relativeLuminance(adjusted), value)
      if (ratio < minimum) { minimum = ratio; weakest = adjusted }
      if (minimum < target) break
    }
    if (minimum >= target) { hi = mid; limiting = weakest }
    else lo = mid
  }
  return { ink: text, background: limiting, shade: { ...edge, a: hi / 64 } }
}

export function foregroundForStops(layers: readonly Rgba[], backdrop: Rgba): Rgba {
  return labelContrast(layers, backdrop).ink
}

export function cssColor(color: Rgba, alpha = color.a): string {
  return `rgba(${clampChannel(color.r)}, ${clampChannel(color.g)}, ${clampChannel(color.b)}, ${Math.min(1, Math.max(0, alpha)).toFixed(3)})`
}

/** The two gradients on .bg-scrim are composited before its group opacity. */
export function wallpaperScrimAlpha(x: number, y: number, opacity: number): number {
  const vertical = y <= 0.26 ? 0.5 + ((0.12 - 0.5) * y) / 0.26 : 0.12 + ((0.72 - 0.12) * (y - 0.26)) / 0.74
  const horizontal = x < 0.22 ? 0.55 * (1 - x / 0.22) : 0
  return opacity * (1 - (1 - vertical) * (1 - horizontal))
}

/** Retain the pack's pigment when readable. For semantic labels (rarity,
 * success, errors), move only as far towards the local ink as necessary.
 * A control may have picked a shared fallback across several stops. A
 * single stop near the crossover must not flip that choice back. */
export function readableTint(tint: Rgba, background: Rgba, target = 5.2, fallback?: Rgba): Rgba {
  const y = relativeLuminance(background)
  const ratio = (color: Rgba) => contrastRatio(y, relativeLuminance(color))
  const source = compositeOver(tint, background)
  if (ratio(source) >= target) return tint
  const ink = fallback ?? foregroundFor(background)
  if (ratio(ink) <= target) return ink
  let low = 0, high = 1, result = ink
  for (let n = 0; n < 8; n++) {
    const mid = (low + high) / 2
    const sample = compositeOver({ ...ink, a: mid }, source)
    if (ratio(sample) >= target) {
      high = mid
      result = sample
    } else low = mid
  }
  return result
}

/** Use the least legible part of a sentence to set the opacity of its ink.
 * If the same ink cannot cover both sides, change it only where the wall
 * crosses the black/white threshold. Nothing is painted behind the text. */
export function textBackdrop(
  average: Rgba, patches: Rgba[], at?: (fraction: number) => Rgba
): { background: Rgba; ink?: Rgba; gradient?: string } {
  let darkest = average, brightest = average
  let low = relativeLuminance(average), high = low
  for (const part of patches) {
    const y = relativeLuminance(part)
    if (y < low) { darkest = part; low = y }
    if (y > high) { brightest = part; high = y }
  }
  if (contrastRatio(1, high) >= TEXT_RATIO) return { background: brightest }
  if (low > 1.05 / TEXT_RATIO - .05) return { background: darkest }
  // Both black and white work on a small band of middle greys. When the
  // rest of the line is light, keep the entire phrase in a single dark ink.
  if (contrastRatio(0, low) >= TEXT_RATIO) return { background: darkest, ink: BLACK }

  const stops: string[] = []
  const count = patches.length
  if (!count) return { background: average }
  let light = foregroundFor(patches[0]) === LIGHT_FG
  let from = '0.00'
  for (let i = 1; i <= count; i++) {
    if (i < count && (foregroundFor(patches[i]) === LIGHT_FG) === light) continue
    let boundary = i / count
    // Only sharpen actual crossings. The regular pass uses broad stripes to
    // avoid following individual pixels or ringing around every character.
    if (at && i < count) {
      let lo = (i - .5) / count, hi = (i + .5) / count
      for (let step = 0; step < 4; step++) {
        const mid = (lo + hi) / 2
        if ((foregroundFor(at(mid)) === LIGHT_FG) === light) lo = mid
        else hi = mid
      }
      boundary = (lo + hi) / 2
    }
    const to = (boundary * 100).toFixed(2)
    stops.push(cssColor(light ? LIGHT_FG : BLACK) + ' ' + from + '% ' + to + '%')
    from = to
    light = !light
  }
  return stops.length > 1
    ? { background: average, gradient: 'linear-gradient(to right, ' + stops.join(', ') + ')' }
    : { background: average }
}

/** Leave a small margin for noise textures and edge refraction. */
export function inkRamp(background: Rgba, ink: Rgba = foregroundFor(background)): [string, string, string, string] {
  const luminance = relativeLuminance(background)
  const enough = (alpha: number, ratio: number): boolean => {
    const blended = compositeOver({ ...ink, a: alpha }, background)
    return contrastRatio(luminance, relativeLuminance(blended)) >= ratio
  }
  const soft = (start: number, target: number): number => {
    if (enough(start, target)) return start
    let low = start, high = 1
    for (let step = 0; step < 5; step++) {
      const mid = (low + high) / 2
      if (enough(mid, target)) high = mid
      else low = mid
    }
    return Math.ceil(high * 100) / 100
  }
  const hint = soft(0.65, 5.35)
  return [cssColor(ink), cssColor(ink, Math.max(0.8, hint)), cssColor(ink, hint),
    cssColor(ink, soft(0.42, 3.3))]
}

/** A theme pack, the default accent and an app colour all use the same
 * foreground. Choose hover fill without flipping text midway through hover. */
export function accentPalette(background: Rgba) {
  const ink = foregroundFor(background)
  const toHex = (color: Rgba) => '#' + [color.r, color.g, color.b]
    .map(v => clampChannel(v).toString(16).padStart(2, '0')).join('')
  const lighter = compositeOver({ ...LIGHT_FG, a: 0.12 }, background)
  const hover = ink === LIGHT_FG && foregroundFor(lighter) !== ink
    ? compositeOver({ ...BLACK, a: 0.12 }, background)
    : lighter
  return {
    '--on-brand': toHex(ink),
    '--on-brand-soft': cssColor(ink, 0.65),
    '--brand-dim': cssColor(background, 0.18),
    '--brand-line': cssColor(background, 0.5),
    '--brand-hover': toHex(hover)
  }
}
