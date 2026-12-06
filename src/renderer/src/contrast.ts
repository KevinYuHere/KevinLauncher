/**
 * Pick the black/white foreground for text/icons from the background they are
 * actually drawn on.
 *
 * Two surfaces live here:
 *  - page chrome (page titles, game row, window buttons) sits directly on the
 *    wallpaper → the wallpaper is sampled once and the visible cover region is
 *    composited through the scrim/dim layers (`--chrome-fg*`);
 *  - the rail has its own region (`--contrast-rail-fg*`) because the left edge
 *    of a wallpaper is often much darker/brighter than the page average; the
 *    selected control additionally composites the rail glass, the moving brand
 *    thumb and any theme gradient/transparency over that region
 *    (`--contrast-selection-fg*`).
 *
 * Glass text still uses the glass-brightness tokens (`--fg*`). The values here
 * are only for controls drawn over the wallpaper / a themed translucent strip.
 */

export interface Rgba {
  r: number
  g: number
  b: number
  a: number
}

/** The two foregrounds the launcher uses. */
export const LIGHT_FG: Rgba = { r: 255, g: 255, b: 255, a: 1 }
export const DARK_FG: Rgba = { r: 16, g: 19, b: 26, a: 1 }

/** Elements drawn over the background (kept only to clear stale inline values). */
const TARGETS =
  '.page-title, .page-subtitle, .pools-bar .panel-title, .rail-item, .game-chip, .game-add, .games-toggle, .win-btn, .rail-update-btn'

/** Controls whose selected/active surface can differ from a plain brand fill. */
const ACTIVE_CONTROLS =
  '.seg.active, .tab.active, .switch-track[data-on="true"], .checkbox-box[data-on="true"]'

const MIN_RECOMPUTE_MS = 80
const MAX_ACTIVE_CONTROLS = 12
const MAX_ACTIVE_SCAN = 80

let canvas: HTMLCanvasElement | null = null
let sampleCache: { key: string; width: number; height: number; data: Uint8ClampedArray } | null =
  null
let lastSignature = ''
let lastRun = 0
let scheduledTimer = 0
let scheduledFrame = 0
let visibilityBound = false
let controlObserver: MutationObserver | null = null
let controlTokens = new Set<HTMLElement>()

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

/** Every colour token inside a computed gradient (used for theme tints). */
export function extractCssColors(input: string): Rgba[] {
  const raw = String(input ?? '')
  if (!raw || raw === 'none') return []
  // A data URL may contain `#fff` / `rgb(...)` inside its SVG payload; those are
  // image content, not paint stops.
  const value = raw.replace(/url\((?:[^()]|\([^()]*\))*\)/gi, '')
  const tokens =
    value.match(/transparent\b|#[\da-f]{3,8}\b|(?:rgba?|oklch|oklab|color)\([^()]*\)/gi) ?? []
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

/** Collapse a control's colour stops into one translucent layer (alpha kept). */
export function averagePaint(layers: readonly Rgba[]): Rgba {
  if (layers.length === 0) return { r: 0, g: 0, b: 0, a: 0 }
  let alpha = 0
  let r = 0
  let g = 0
  let b = 0
  for (const layer of layers) {
    alpha += layer.a
    r += layer.r * layer.a
    g += layer.g * layer.a
    b += layer.b * layer.a
  }
  if (alpha <= 0) return { r: 0, g: 0, b: 0, a: 0 }
  return {
    r: clampChannel(r / alpha),
    g: clampChannel(g / alpha),
    b: clampChannel(b / alpha),
    a: Math.min(1, alpha / layers.length)
  }
}

/** Average a list of paint layers over `bottom` (one representative colour). */
export function averageOver(layers: readonly Rgba[], bottom: Rgba): Rgba {
  if (layers.length === 0) return bottom
  let r = 0
  let g = 0
  let b = 0
  for (const layer of layers) {
    const painted = compositeOver(layer, bottom)
    r += painted.r
    g += painted.g
    b += painted.b
  }
  return {
    r: clampChannel(r / layers.length),
    g: clampChannel(g / layers.length),
    b: clampChannel(b / layers.length),
    a: 1
  }
}

/** Pick the black/white foreground with the higher WCAG contrast. */
export function foregroundFor(background: Rgba): Rgba {
  const luminance = relativeLuminance(background)
  const light = contrastRatio(luminance, relativeLuminance(LIGHT_FG))
  const dark = contrastRatio(luminance, relativeLuminance(DARK_FG))
  return light >= dark ? LIGHT_FG : DARK_FG
}

/**
 * Pick one foreground that stays legible across every stop of a gradient (a
 * minimax choice: the stop with the weakest contrast decides).
 */
export function foregroundForStops(layers: readonly Rgba[], backdrop: Rgba): Rgba {
  if (layers.length === 0) return foregroundFor(backdrop)
  let worstLight = Infinity
  let worstDark = Infinity
  const lightLum = relativeLuminance(LIGHT_FG)
  const darkLum = relativeLuminance(DARK_FG)
  for (const layer of layers) {
    const background = compositeOver(layer, backdrop)
    const luminance = relativeLuminance(background)
    worstLight = Math.min(worstLight, contrastRatio(luminance, lightLum))
    worstDark = Math.min(worstDark, contrastRatio(luminance, darkLum))
  }
  return worstLight >= worstDark ? LIGHT_FG : DARK_FG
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

function parseScrim(value: string): Rgba {
  const match = /(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(value)
  return match
    ? { r: Number(match[1]), g: Number(match[2]), b: Number(match[3]), a: 1 }
    : { r: 8, g: 10, b: 15, a: 1 }
}

function visibleStyle(style: CSSStyleDeclaration): boolean {
  return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || '1') > 0
}

function isVideo(element: Element): element is HTMLVideoElement {
  return typeof HTMLVideoElement !== 'undefined' && element instanceof HTMLVideoElement
}

function wallpaperKey(
  background: HTMLImageElement | HTMLVideoElement,
  viewportWidth: number,
  viewportHeight: number
): string {
  const width = isVideo(background) ? background.videoWidth : background.naturalWidth
  const height = isVideo(background) ? background.videoHeight : background.naturalHeight
  const frame = isVideo(background)
    ? // Two samples per second are plenty for a moving wallpaper.
      Math.floor((background.currentTime || 0) * 2)
    : 0
  return [
    background.currentSrc || background.src,
    width,
    height,
    viewportWidth,
    viewportHeight,
    frame
  ].join('|')
}

function sampleWallpaper(
  background: HTMLImageElement | HTMLVideoElement,
  viewportWidth: number,
  viewportHeight: number,
  key: string
): { width: number; height: number; data: Uint8ClampedArray } | null {
  if (sampleCache?.key === key) return sampleCache
  const nw = isVideo(background) ? background.videoWidth : background.naturalWidth
  const nh = isVideo(background) ? background.videoHeight : background.naturalHeight
  if (!nw || !nh) return null

  const width = 96
  const height = Math.max(2, Math.round((96 * viewportHeight) / viewportWidth))
  canvas = canvas ?? document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null

  // Draw the visible part of the background (object-fit: cover) to a small canvas.
  const scale = Math.max(viewportWidth / nw, viewportHeight / nh)
  const sx = (nw * scale - viewportWidth) / 2 / scale
  const sy = (nh * scale - viewportHeight) / 2 / scale
  try {
    ctx.drawImage(
      background,
      sx,
      sy,
      viewportWidth / scale,
      viewportHeight / scale,
      0,
      0,
      width,
      height
    )
    const data = ctx.getImageData(0, 0, width, height).data
    sampleCache = { key, width, height, data }
    return sampleCache
  } catch {
    return null
  }
}

/** Average the sampled wallpaper in a normalised viewport rectangle. */
function regionColor(
  sample: { width: number; height: number; data: Uint8ClampedArray },
  left: number,
  top: number,
  right: number,
  bottom: number,
  scrim: Rgba,
  dim: number
): Rgba {
  const x0 = Math.max(0, Math.floor(left * sample.width))
  const x1 = Math.min(sample.width, Math.max(x0 + 1, Math.ceil(right * sample.width)))
  const y0 = Math.max(0, Math.floor(top * sample.height))
  const y1 = Math.min(sample.height, Math.max(y0 + 1, Math.ceil(bottom * sample.height)))
  const darken = 1 - 0.7 * dim
  let r = 0
  let g = 0
  let b = 0
  let count = 0
  for (let y = y0; y < y1; y++) {
    const ny = y / sample.height
    for (let x = x0; x < x1; x++) {
      const index = (y * sample.width + x) * 4
      const alpha = wallpaperScrimAlpha(x / sample.width, ny, dim)
      r += (sample.data[index] * (1 - alpha) + scrim.r * alpha) * darken
      g += (sample.data[index + 1] * (1 - alpha) + scrim.g * alpha) * darken
      b += (sample.data[index + 2] * (1 - alpha) + scrim.b * alpha) * darken
      count++
    }
  }
  if (count === 0) return { r: 8, g: 10, b: 15, a: 1 }
  return { r: r / count, g: g / count, b: b / count, a: 1 }
}

/**
 * Paint one element's background colour then its computed gradient stops over
 * `background`. Returns `null` when the element contributes no paint.
 */
function paintOverStyle(style: CSSStyleDeclaration, background: Rgba): Rgba | null {
  if (!visibleStyle(style)) return null
  let next = background
  const fill = parseCssColor(style.backgroundColor)
  if (fill && fill.a > 0.01) next = compositeOver(fill, next)
  // Computed gradients are resolved to concrete colours. A `url(...)` layer is
  // a texture/photo and has no single colour, so it is ignored.
  const stops = extractCssColors(style.backgroundImage)
  if (stops.length) next = averageOver(stops, next)
  return next === background ? null : next
}

function paintOver(element: Element | null, background: Rgba): Rgba | null {
  if (!element) return null
  return paintOverStyle(getComputedStyle(element), background)
}

/** Ancestor glass/tint/fill layers under a control (outermost first). */
function backdropLayers(element: HTMLElement): { style: CSSStyleDeclaration }[] {
  const layers: { style: CSSStyleDeclaration }[] = []
  let current = element.parentElement
  let depth = 0
  while (current && depth < 6 && !current.classList.contains('app')) {
    const style = getComputedStyle(current)
    const fill = parseCssColor(style.backgroundColor)
    if (visibleStyle(style) && ((fill?.a ?? 0) > 0.01 || extractCssColors(style.backgroundImage).length)) {
      layers.push({ style })
    }
    current = current.parentElement
    depth++
  }
  return layers.reverse()
}

function activeSignature(): string {
  const root = document.documentElement
  const rail = document.querySelector<HTMLElement>('.rail-item.active')
  const controls = Array.from(document.querySelectorAll<HTMLElement>(ACTIVE_CONTROLS))
    .map((element) => `${element.className}:${element.dataset.on ?? element.getAttribute('aria-selected') ?? ''}`)
    .join(',')
  const parts = [
    root.dataset.specialTheme ?? '',
    root.dataset.sidebarMaterial ?? '',
    root.dataset.material ?? '',
    rail ? `${rail.className}|${rail.dataset.klArea ?? ''}|${rail.dataset.klTreatment ?? ''}` : '',
    controls
  ]
  return parts.join('~')
}

/** Selection changes happen inside React without re-running the App effect. */
function ensureControlObserver(): void {
  if (controlObserver || typeof MutationObserver === 'undefined' || !document.body) return
  controlObserver = new MutationObserver((records) => {
    for (const record of records) {
      const target = record.target
      if (!(target instanceof Element)) continue
      if (
        target.matches(ACTIVE_CONTROLS) ||
        target.matches('.seg,.tab,.switch,.checkbox,.rail-item') ||
        target.closest('.segmented,.tabs')
      ) {
        scheduleChromeContrast()
        return
      }
    }
  })
  controlObserver.observe(document.body, {
    attributes: true,
    subtree: true,
    attributeFilter: [
      'class',
      'data-on',
      'aria-selected',
      'data-kl-area',
      'data-kl-treatment',
      'data-kl-crystal',
      'data-kl-frost-finish',
      'data-kl-optical'
    ]
  })
}

/**
 * Recompute the page/rail/selected-control foregrounds.
 *
 * The wallpaper is sampled once per wallpaper + viewport; later calls only read
 * the cached pixels and a handful of computed styles. Callers should use
 * `scheduleChromeContrast()` so slider drags and resize bursts collapse into at
 * most one pass per frame interval.
 */
export function updateChromeContrast(): void {
  if (typeof document === 'undefined') return
  const background = document.querySelector<HTMLImageElement | HTMLVideoElement>('.bg-layer')
  if (!background) return

  const viewportWidth = window.innerWidth
  const viewportHeight = window.innerHeight
  if (viewportWidth < 2 || viewportHeight < 2) return

  const rootStyle = getComputedStyle(document.documentElement)
  const scrim = parseScrim(rootStyle.getPropertyValue('--scrim-rgb'))
  const dim = Math.max(0, Math.min(1, Number.parseFloat(rootStyle.getPropertyValue('--bg-dim')) || 0))
  const key = wallpaperKey(background, viewportWidth, viewportHeight)
  const signature = [
    key,
    `${scrim.r},${scrim.g},${scrim.b}`,
    dim.toFixed(3),
    rootStyle.getPropertyValue('--glass'),
    rootStyle.getPropertyValue('--brand'),
    rootStyle.getPropertyValue('--on-brand'),
    activeSignature()
  ].join('|')
  if (signature === lastSignature) return

  const sample = sampleWallpaper(background, viewportWidth, viewportHeight, key)
  if (!sample) return
  lastSignature = signature
  ensureControlObserver()

  const page = regionColor(sample, 0, 0, 1, 1, scrim, dim)
  const pageForeground = foregroundFor(page)
  const root = document.documentElement.style
  root.setProperty('--chrome-fg', cssColor(pageForeground))
  root.setProperty('--chrome-fg-2', cssColor(pageForeground, 0.72))
  root.setProperty('--chrome-fg-3', cssColor(pageForeground, 0.5))

  // The rail is its own narrow strip: sample it separately, then composite the
  // sidebar-glass strip when the material is enabled.
  const railWidth = Math.min(1, 64 / viewportWidth)
  let railBackground = regionColor(sample, 0, 0, railWidth, 1, scrim, dim)
  const railGlass = document.querySelector<HTMLElement>('.rail-glass')
  if (railGlass && getComputedStyle(railGlass).display !== 'none') {
    railBackground = paintOver(railGlass, railBackground) ?? railBackground
  }
  const railForeground = foregroundFor(railBackground)
  root.setProperty('--contrast-rail-fg', cssColor(railForeground))
  root.setProperty('--contrast-rail-fg-2', cssColor(railForeground, 0.72))
  root.setProperty('--contrast-rail-fg-3', cssColor(railForeground, 0.5))

  const brand =
    parseCssColor(rootStyle.getPropertyValue('--brand')) ??
    parseCssColor(rootStyle.getPropertyValue('--on-brand')) ??
    { r: 55, g: 120, b: 229, a: 1 }
  // Filled controls (slider thumb, primary button cap) use the brand fill; if
  // the theme supplies a translucent brand, composite it over the rail/backdrop.
  const brandSurface = compositeOver(brand, railBackground)
  root.setProperty('--contrast-brand-fg', cssColor(foregroundFor(brandSurface)))
  const railActive = document.querySelector<HTMLElement>('.rail-item.active')
  const selectionBackground = railActive
    ? selectedBackground(railActive, railBackground, true)
    : averageOver([brand], railBackground)
  const selectionForeground = foregroundFor(selectionBackground)
  root.setProperty('--contrast-selection-fg', cssColor(selectionForeground))
  root.setProperty('--contrast-selection-bg', cssColor(selectionBackground))

  // Read everything first; write the custom properties afterwards so the pass
  // cannot interleave style/layout reads with mutations.
  const updates: { element: HTMLElement; background: Rgba; foreground: Rgba }[] = []
  if (railActive) {
    updates.push({
      element: railActive,
      background: selectionBackground,
      foreground: selectionForeground
    })
  }
  let measuredControls = 0
  for (const element of document.querySelectorAll<HTMLElement>(ACTIVE_CONTROLS)) {
    if (measuredControls >= MAX_ACTIVE_SCAN || updates.length > MAX_ACTIVE_CONTROLS) break
    measuredControls++
    if (element.closest('.rail')) continue
    const rect = element.getBoundingClientRect()
    if (rect.width < 2 || rect.height < 2) continue
    const left = Math.max(0, Math.min(1, rect.left / viewportWidth))
    const right = Math.max(left, Math.min(1, rect.right / viewportWidth))
    const top = Math.max(0, Math.min(1, rect.top / viewportHeight))
    const bottom = Math.max(top, Math.min(1, rect.bottom / viewportHeight))
    const base = regionColor(sample, left, top, right, bottom, scrim, dim)
    const background = selectedBackground(element, base, false)
    updates.push({
      element,
      background,
      foreground: foregroundFor(background)
    })
  }
  const nextTokens = new Set<HTMLElement>()
  for (const update of updates) {
    nextTokens.add(update.element)
    update.element.style.setProperty('--contrast-selection-bg', cssColor(update.background))
    update.element.style.setProperty('--contrast-selection-fg', cssColor(update.foreground))
  }
  for (const element of controlTokens) {
    if (nextTokens.has(element)) continue
    element.style.removeProperty('--contrast-selection-bg')
    element.style.removeProperty('--contrast-selection-fg')
  }
  controlTokens = nextTokens

  // Drop any stale per-element override so the page/rail-wide value wins.
  for (const element of document.querySelectorAll<HTMLElement>(TARGETS)) {
    element.style.removeProperty('--chrome-fg')
    element.style.removeProperty('--chrome-fg-2')
    element.style.removeProperty('--chrome-fg-3')
  }
  lastRun = performance.now()
}

/**
 * Composite the active control's real paint stack over `base`:
 * ancestor glass/panel layers → moving thumb (if any) → the control's own
 * background/gradient. The average of the stack is used for the final choice.
 */
function selectedBackground(element: HTMLElement, base: Rgba, rail: boolean): Rgba {
  let background = base
  if (rail) {
    const thumb = document.querySelector<HTMLElement>('.rail-thumb')
    background = paintOver(thumb, background) ?? background
  } else {
    for (const layer of backdropLayers(element)) {
      background = paintOverStyle(layer.style, background) ?? background
    }
    const thumb = element
      .closest('.segmented, .tabs')
      ?.querySelector<HTMLElement>('.seg-thumb, .tab-thumb')
    background = paintOver(thumb ?? null, background) ?? background
  }
  background = paintOver(element, background) ?? background
  return background
}

function flushWhenVisible(): void {
  if (visibilityBound || typeof document === 'undefined') return
  visibilityBound = true
  const wake = (): void => {
    const root = document.documentElement
    if (!document.hidden && !root.hasAttribute('data-visual-paused')) scheduleChromeContrast()
  }
  document.addEventListener('visibilitychange', wake, { passive: true })
  // `data-visual-paused` covers lost focus, hidden/minimized/tray, lock and
  // display sleep. Recompute once the shared visual gate releases instead of
  // sampling while the user cannot see the launcher.
  new MutationObserver(wake).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-visual-paused']
  })
}

/**
 * Paused decoration still needs the selected control's foreground to follow the
 * new theme background. That is a one-shot colour calculation, not continuous
 * motion, so allow it when the wallpaper sample is already cached. A hidden
 * window or a cold sample stays deferred until the visual gate releases.
 */
export function contrastPassAllowed(hidden: boolean, paused: boolean, cached: boolean): boolean {
  return !hidden && (!paused || cached)
}

function cachedWallpaperSample(): boolean {
  const background = document.querySelector<HTMLImageElement | HTMLVideoElement>('.bg-layer')
  if (!background) return false
  return sampleCache?.key === wallpaperKey(background, window.innerWidth, window.innerHeight)
}

/**
 * Coalesce contrast work. Repeated calls while a slider is dragged or the
 * window is resized collapse into at most one pass every `MIN_RECOMPUTE_MS`.
 * Hidden/tray windows only mark the tokens dirty; the next visible call (or the
 * visibility listener) catches up.
 */
export function scheduleChromeContrast(): void {
  if (typeof document === 'undefined') return
  if (
    !contrastPassAllowed(
      document.hidden,
      document.documentElement.hasAttribute('data-visual-paused'),
      cachedWallpaperSample()
    )
  ) {
    flushWhenVisible()
    return
  }
  if (scheduledTimer || scheduledFrame) return
  const wait = Math.max(0, MIN_RECOMPUTE_MS - (performance.now() - lastRun))
  scheduledTimer = window.setTimeout(() => {
    scheduledTimer = 0
    scheduledFrame = requestAnimationFrame(() => {
      scheduledFrame = 0
      if (
        !contrastPassAllowed(
          document.hidden,
          document.documentElement.hasAttribute('data-visual-paused'),
          cachedWallpaperSample()
        )
      ) {
        flushWhenVisible()
        return
      }
      updateChromeContrast()
    })
  }, wait)
}
