/**
 * Read the visible wallpaper once, composite each local surface, then publish
 * its black/white ink in one write phase. Glass defaults still come from
 * applyGlass; local overrides never change a stored theme or wallpaper.
 */
import {
  type Rgba, compositeOver, cssColor, gradientSampler, inkRamp,
  fieldContrast, foregroundFor, labelContrast, parseCssColor, readableTint, relativeLuminance, textBackdrop
} from './contrastColors'
import {
  type Box, type Pixels, type Tone, backdropSampler, backdropTone, blurRadius, combineTone, coverSource, filteredColor
} from './contrastBackdrop'

import { stageArtwork } from './contrastArtwork'

export * from './contrastColors'

const HUD_TEXT = [
  '.kh-head-sub', '.kh-wordmark', '.kh-fresh', '.kh-notice', '.kh-num-label', '.kh-size-note > span',
  '.kh-metrics-note', '.kh-status', '.kh-style-badge', '.kh-drawer-title', '.kh-style-field-label',
  '.khg-label', '.khg-preview-copy > span', '.khg-hint', '.khg-stop-name', '.khg-stop-hex',
  '.khg-stops-title', '.khg-stops-count', '.khg-foot', '.khg-inline-label', '.khg-mini-label'
].join(',')
const CHROME = [
  '.page-title', '.page-heading', '.page-context', '.page-subtitle', '.pools-bar .panel-title > :is(span,small)', '.pools-bar .switch',
  '.pools-bar .hint', '.gacha-progress', '.game-chip:not(.daily-chip)', '.game-add', '.games-toggle',
  '.win-btn', '.linked-cap', '.kh-section-label'
].join(',')
const RAIL = '.rail-item,.rail-update-btn'
const SELECTED = '.seg.active,.tab.active,.switch-track[data-on="true"],.checkbox-box[data-on="true"]'
const ACCENT = '.btn.primary:enabled,.start-btn,.select-option.active,.daily-chip.active,.drawer-opt[data-active="true"]'
const FORM_TEXT = [
  '.cutout-title h2', '.cutout-title > .scroll-text', '.cutout-status', '.cutout-readout > span', '.cutout-readout b', '.cutout-tools p',
  '.label', '.field-hint', '.radio-label', '.history-caption > span', '.history-summary summary', '.history-account > span', '.history-origin',
  '.history-head > span', '.history-proof [role=cell]', '.history-staged span[role=cell]', '.history-reward', '.history-draft b'
].join(',')
const GLASS = [
  '.panel', '.stat-card', '.settings', '.pool-col', '.glass', '.modal', '.cutout-workbench', '.toast', '.gacha-toast',
  '.glass-pop', '.select-menu', '.launch-drawer', '.segmented', '.tabs', '.daily-chip',
  '.panel-title', '.settings-name', '.settings-desc', '.settings-group-title', '.settings-section-title',
  '.about-link', '.about-dep > span', '.about-dep > em', '.about-key', '.about-disclaimer', '.usage-value', '.usage-value small',
  '.theme-pack-grid :is(h4, small, p)',
  '.inline-edit-text', '.inline-edit-input', '.inline-edit-btn', '.path-field',
  '.crop-zoom > span', '.crop-zoom output', '.crop-hint',
  '.switch-label', '.launcher-icon.is-placeholder',
  '.ll-meta > span', '.check-group-title', '.method-index', '.ll-apps .checkbox-label > span',
  '.wl-name', '.range-value', '.kh-metric-name', '.kh-metric-desc', '.kh-copy-head', '.kh-copy-body',
  '.slider', HUD_TEXT, FORM_TEXT,
  '.stat-label', '.stat-value', '.hm-months > span', '.hm-weekday', '.hm-selected', '.hm-legend',
  '.hint', '.btn', '.seg', '.tab', '.select-trigger', '.input', '.switch-track', '.checkbox-box',
  '.hi-title', '.hi-state', '.hi-sub > span', '.hi-stats', '.home-insight', '.home-message', '.home-history',
  '.home-history > span:first-child', '.daily-tally > div > span:first-child',
  '.playtime-pill', '.pool-col-name', '.pool-col-count',
  '.pool-row-name', '.pool-row-pity', '.draw-latest b', '.pp-tier', '.pp-val', '.draw-lead', '.draw-kicker',
  '.desc dt', '.desc dd', '.modal-title', '.modal-close', '.select-option', '.hub-identity b', '.panel-head > b',
  '.modal-header h2', '.confirm-text', '.update-notes',
  '.empty-icon', '.hub-count', '.hub-count small', '.hub-stats b', '.hub-stats span', '.archive-facts span', '.daily-tally', '.checkbox-label',
  '.queue-index', '.hub-fields label', '.draw-readout > :is(span,b)', '.empty-title', '.empty > p',
  '.daily-energy b', '.daily-energy .hub-line span', '.daily-deadline b', '.daily-deadline time',
  '.update-progress-meta > span', '.dl-row-sub', '.dl-row-percent', '.dl-row-eta',
  '.rank-top', '.rank-second', '.rank-third', '.live', '.error', '.switch'
].join(',')
const TEXT_RUN = [
  '.pools-bar .panel-title > :is(span,small)', '.panel-title:not(.pools-bar .panel-title)', '.hub-count small',
  '.page-heading', '.page-title:not(:has(> .page-context))', '.page-subtitle', '.page-context', '.settings-name', '.settings-desc', '.hm-selected',
  '.about-dep > span', '.about-dep > em', '.about-key', '.about-disclaimer', '.inline-edit-text',
  '.theme-pack-grid :is(h4, small, p)', FORM_TEXT,
  '.switch-label', '.settings-group-title', '.settings-section-title',
  '.about-link', '.modal-header h2', '.confirm-text', '.crop-hint',
  '.kh-metric-name', '.kh-metric-desc', '.wl-name', '.range-value', '.usage-value', HUD_TEXT,
  '.desc dt', '.desc dd', '.dl-row-sub', '.update-progress-meta > span',
  '.stat-label', '.stat-value', '.hint', '.hi-state', '.hi-sub > span', '.checkbox-label', '.empty-title', '.empty > p', '.pool-col-name',
  '.daily-energy b', '.daily-energy .hub-line span', '.daily-deadline b', '.daily-deadline time',
  '.draw-latest b', '.panel-head > b', '.daily-tally > div > span:first-child', '.hi-title', '.home-message', '.draw-readout > :is(span,b)'
].join(',')
const TARGETS = [CHROME, RAIL, SELECTED, ACCENT, GLASS].join(',')
const TRACKED = '.stage,.page,.page-curve,.home,.home-module,.home-insight,.home-history,.start-btn,.games,.modal,.cutout-workbench,.history-summary details,.history-draft,.history-record,.panel,.settings,.select-menu,.glass-pop,.toast,.gacha-toast,.launch-drawer,.segmented,.tabs,.switch,.checkbox,.rail,.collapse,.app,.bg-layer'
const MIN_RECOMPUTE_MS = 80
let canvas: HTMLCanvasElement | null = null
let sampleCache: (Pixels & { key: string }) | null = null
type SampleBackground = ReturnType<typeof backdropSampler>
const backdrops: { key: string; sample: SampleBackground }[] = []
let lastRun = 0
let scheduledTimer = 0
let scheduledFrame = 0
let visibilityBound = false
let controlObserver: MutationObserver | null = null
let previous = new Map<HTMLElement, Rgba>()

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
): Pixels | null {
  if (sampleCache?.key === key) return sampleCache
  const nw = isVideo(background) ? background.videoWidth : background.naturalWidth
  const nh = isVideo(background) ? background.videoHeight : background.naturalHeight
  if (!nw || !nh) return null

  // Cache stills at roughly four CSS pixels per sample for sharp silhouettes.
  // Video frames change twice a second and keep their smaller working set.
  const width = isVideo(background) ? 96 : Math.min(256, Math.max(96, Math.ceil(viewportWidth / 4)))
  const height = Math.min(256, Math.max(2, Math.round((width * viewportHeight) / viewportWidth)))
  canvas = canvas ?? document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null

  const layer = {
    left: background.offsetLeft, top: background.offsetTop,
    width: background.offsetWidth, height: background.offsetHeight
  }
  if (!layer.width || !layer.height) return null
  const box = coverSource({ width: nw, height: nh }, layer,
    { left: 0, top: 0, width: viewportWidth, height: viewportHeight })
  try {
    ctx.drawImage(background, box.left, box.top, box.width, box.height, 0, 0, width, height)
    const data = ctx.getImageData(0, 0, width, height).data
    sampleCache = { key, width, height, data }
    return sampleCache
  } catch {
    return null
  }
}

function readBackdrop(viewport: Box, rootStyle: CSSStyleDeclaration, region = false) {
  const background = document.querySelector<HTMLImageElement | HTMLVideoElement>('.bg-layer')
  const key = background ? wallpaperKey(background, viewport.width, viewport.height) : ''
  const pixels = background ? sampleWallpaper(background, viewport.width, viewport.height, key) : null
  const art = region ? undefined : stageArtwork(viewport, pixels, scheduleChromeContrast)
  const base = parseCssColor(getComputedStyle(document.querySelector('.app') ?? document.body).backgroundColor)
  const veil = region ? null : document.querySelector<HTMLElement>('.bg-scrim')
  const dim = document.querySelector('.bg-dim')
  const scrim = parseScrim(rootStyle.getPropertyValue('--scrim-rgb'))
  scrim.a = veil ? Number(getComputedStyle(veil).opacity) : 0
  const shade = region ? Number(rootStyle.getPropertyValue('--wallpaper-dim')) : dim ? Number(getComputedStyle(dim).opacity) : 0
  const solid = region ? { ...scrim, a: 1 } : base?.a ? base : { r: 11, g: 13, b: 18, a: 1 }
  const area = veil?.getBoundingClientRect() ?? viewport
  const signature = [pixels ? key : 'plain', viewport.width, viewport.height, cssColor(solid),
    cssColor(scrim), area.left, area.top, area.width, area.height, shade, art?.key].join('|')
  const slot = region ? 1 : 0
  if (backdrops[slot]?.key !== signature) {
    backdrops[slot] = {
      key: signature,
      sample: backdropSampler(pixels, viewport, solid, scrim, area.width && area.height ? area : viewport, shade, art)
    }
  }
  return backdrops[slot].sample
}

interface Paint {
  color: Rgba
  sample?: (box: Box) => Rgba
  blur: number
  tone?: Tone
  clip?: Box
  region?: boolean
}

const CLEAR: Paint = { color: { r: 0, g: 0, b: 0, a: 0 }, blur: 0 }

/** Each ancestor contributes its tint once per pass. Do not scan SVG texture
 * bytes as gradient stops. A moving selected thumb is a sibling of its label. */
function paintReader(rootStyle: CSSStyleDeclaration) {
  const texture = parseCssColor(rootStyle.getPropertyValue('--glass-texture-tint'))
  function readSurface(el: Element, style: CSSStyleDeclaration, region = false): Paint {
    const tint = parseCssColor(style.backgroundColor) ?? CLEAR.color
    const image = style.backgroundImage
    const color = texture && image.includes('url("data:image/svg+xml,') ? compositeOver(texture, tint) : tint
    const filter = style.backdropFilter
    const blur = blurRadius(filter)
    const tone = backdropTone(filter)
    const gradient = style.backgroundClip !== 'text' && image.includes('gradient(')
    const linear = gradient && image.includes('linear-gradient(')
    const frame = blur || region || linear ? el.getBoundingClientRect() : undefined
    const clip = blur || region ? frame : undefined
    if (!gradient) return { color, blur, clip, tone, region }
    const paint = gradientSampler(image, color, image.includes('radial-gradient(') ? style.backgroundSize : '', frame)
    const sample = linear && frame?.width && frame.height ? (box: Box) => paint(
      (box.top + box.height / 2 - frame.top) / frame.height,
      (box.left + box.width / 2 - frame.left) / frame.width
    ) : undefined
    return { color: paint(), sample, blur, clip, tone, region }
  }
  const surfaces = new Map<Element, Paint>()
  const stacks = new Map<Element, Paint>()
  function surface(el: Element | null): Paint {
    if (!el) return CLEAR
    const cached = surfaces.get(el)
    if (cached) return cached
    const style = getComputedStyle(el)
    if (!visibleStyle(style)) return CLEAR
    const paint = readSurface(el, style)
    surfaces.set(el, paint)
    return paint
  }
  function add(top: Paint, base: Paint): Paint {
    if (!top.sample && !top.color.a && !top.blur && !top.tone) return base
    if (!top.sample && top.color.a >= 1) return top
    return {
      color: compositeOver(top.color, filteredColor(base.color, top.tone)),
      sample: top.sample || base.sample ? box => compositeOver(
        top.sample?.(box) ?? top.color, filteredColor(base.sample?.(box) ?? base.color, top.tone)
      ) : undefined,
      tone: combineTone(base.tone, top.tone), blur: Math.max(top.blur, base.blur),
      clip: top.blur > base.blur ? top.clip : base.clip, region: base.region
    }
  }
  function stack(el: Element | null, isRail = false): Paint {
    if (!el || el === document.body || el.classList.contains('app')) return CLEAR
    const cached = stacks.get(el)
    if (cached) return cached
    // A static wallpaper popup paints a copy of its own image region. Page
    // text, the page scrim and the dialog mask are below that copy.
    if (el.classList.contains('wallpaper-region') && document.documentElement.dataset.wallpaperRegion === 'image') {
      const layer = el.querySelector(':scope > .wp-region-layer')
      if (layer) {
        const paint = readSurface(el, getComputedStyle(layer, '::after'), true)
        stacks.set(el, paint)
        return paint
      }
    }
    let base: Paint
    if (isRail) {
      const rail = el.closest('.rail')
      base = add(surface(rail), stack(rail?.parentElement ?? null))
      base = add(surface(rail?.querySelector('.rail-glass') ?? null), base)
      if (el.classList.contains('active')) base = add(surface(rail?.querySelector('.rail-thumb') ?? null), base)
    } else base = stack(el.parentElement)
    if (el.matches('.tab.active,.seg.active')) {
      const thumb = el.closest('.tabs,.segmented')?.querySelector('.tab-thumb,.seg-thumb')
      if (thumb) base = add(surface(thumb), base)
    }
    const result = add(surface(el), base)
    stacks.set(el, result)
    return result
  }
  return stack
}

// The ring surrounds a control. Use the nearest sampled backing surface,
// keeping the authored colour whenever it is distinct from that surface.
// Keyboard traversal reuses the last paint pass, even on a video wallpaper.
function updateFocusInk(backgrounds: ReadonlyMap<HTMLElement, Rgba>): void {
  const el = document.activeElement
  if (!(el instanceof HTMLElement) || !el.matches(':focus-visible') || el.closest('.is-critical,.theme-rescue')) return
  const style = getComputedStyle(el)
  const inset = style.clipPath !== 'none'
  const ownPaint = inset || el.dataset.klKeyboardFocus === 'underline' || !el.matches(ACCENT + ',' + SELECTED)
  let owner: HTMLElement | null = ownPaint ? el : el.parentElement
  while (owner && !backgrounds.has(owner)) owner = owner.parentElement
  const bg = backgrounds.get(owner ?? el)
  if (!bg) return
  const source = parseCssColor(style.getPropertyValue('--focus-source'))
  if (!source) return
  const ink = cssColor(readableTint(source, bg, 3.65))
  el.toggleAttribute('data-inset-focus', inset)
  put(el.style, '--focus-ink', ink)
  if (el.dataset.klKeyboardFocus === 'corners') {
    const corners = document.querySelector<HTMLElement>('.kl-keyboard-corners')
    if (corners) put(corners.style, '--focus-ink', ink)
  }
}

function ensureControlObserver(): void {
  if (controlObserver || typeof MutationObserver === 'undefined' || !document.body) return
  document.addEventListener('focusin', () => queueMicrotask(() => updateFocusInk(previous)))
  document.addEventListener('focusout', event => {
    if (event.target instanceof HTMLElement) {
      event.target.style.removeProperty('--focus-ink')
      event.target.removeAttribute('data-inset-focus')
    }
  })
  // Moving between two options with the same class list still changes the
  // surface. Only watch layout/selection changes, never our own ink styles.
  controlObserver = new MutationObserver(records => {
    for (const record of records) {
      const el = record.target
      if (!(el instanceof Element) || el.closest('.kl-ornament, .glass-defs')) continue
      if (record.type === 'childList') {
        if (el.matches('.page-body,.settings,.modal-body,.tab-panel,.panel-body') ||
            [...record.addedNodes, ...record.removedNodes].some(node => node instanceof Element &&
              !node.matches('.kl-ornament') && (node.matches(TRACKED) || node.querySelector(TRACKED)))) {
          scheduleChromeContrast()
          return
        }
      } else if (el.matches(TRACKED) || el.matches('.seg,.tab,.switch-track,.checkbox-box,.rail-item,.select-option,.game-chip,.btn')) {
        scheduleChromeContrast()
        return
      }
    }
  })
  controlObserver.observe(document.body, {
    attributes: true, childList: true, subtree: true,
    attributeFilter: ['class', 'data-on', 'aria-selected', 'data-kl-area', 'data-kl-treatment',
      'data-kl-crystal', 'data-kl-frost-finish', 'data-kl-optical', 'hidden', 'disabled', 'open']
  })
  const refresh = (event: Event): void => {
    const target = event.target
    if (!(target instanceof Element)) return
    const paintChanged = event instanceof TransitionEvent && event.propertyName === 'background-color' &&
      target.matches('.select-option,.btn,.tab,.seg,.switch-track,.checkbox-box,.wp-btn,.game-add,.win-btn')
    if (paintChanged || target.matches(
      '.page,.page-curve,.modal-body,.history-lines,.wallpaper-region,.cutout-workbench aside,.toast,.gacha-toast,.select-options,.games,.stage,.collapse,.home-module,.tab-panel,.app-anim,.pool-records'
    )) scheduleChromeContrast()
  }
  document.addEventListener('scroll', refresh, { capture: true, passive: true })
  document.addEventListener('animationend', refresh)
  document.addEventListener('transitionend', refresh)
}

function put(style: CSSStyleDeclaration, name: string, value: string): void {
  if (style.getPropertyValue(name) !== value) style.setProperty(name, value)
}

function writeInk(style: CSSStyleDeclaration, token: string, ramp: ReturnType<typeof inkRamp>): void {
  put(style, token, ramp[0])
  put(style, token + '-2', ramp[1])
  put(style, token + '-3', ramp[2])
  if (token === '--local-ink') put(style, token + '-4', ramp[3])
}

// Palette values on mixed areas are inline declarations. Read their original
// pigment, not this pass's local result, so changing wallpaper is reversible.
function authoredInk(el: HTMLElement, token: string, host: CSSStyleDeclaration | null): Rgba | null {
  const area = el.closest<HTMLElement>('[data-kl-mix-boundary]')
  const raw = area?.style.getPropertyValue(token) || host?.getPropertyValue(token)
  return raw ? parseCssColor(raw) : null
}

function localTint(el: HTMLElement, bg: Rgba): string {
  const classes = el.classList
  const name = classes.contains('rank-top') ? '--r-top' : classes.contains('rank-second') ? '--r-second' :
    classes.contains('rank-third') ? '--r-third' : classes.contains('live') ? '--success' :
    classes.contains('error') || classes.contains('danger') ? '--error' :
    classes.contains('about-link') || classes.contains('wl-name') || el.matches('.kh-style-badge.custom') ? '--brand' :
    el.matches('.slider, .playtime-page .panel, .pool-col, .hub-card, .daily-overview, .empty-icon, .home-insight, .draw-chart, .draw-plan-layout section') ? '--draw-color' : null
  if (!name) return ''
  const style = getComputedStyle(el)
  const color = parseCssColor(classes.contains('empty-icon') ? style.color
    : style.getPropertyValue(name) || style.getPropertyValue('--brand'))
  return color ? cssColor(readableTint(color, bg, name === '--draw-color' ? 3.45 : 5.2)) : ''
}

/** Read layout and computed paint before making any style changes. Only
 * visible surfaces need ink, even when a large history has thousands of rows. */
export function updateChromeContrast(): void {
  if (typeof document === 'undefined' || !document.body) return
  const viewport = { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight }
  if (viewport.width < 2 || viewport.height < 2) return
  ensureControlObserver()
  const html = document.documentElement
  const rootStyle = getComputedStyle(html)
  const sample = readBackdrop(viewport, rootStyle)
  const page = sample(viewport)
  let regionSample: SampleBackground | undefined
  const host = document.querySelector('.app')
  const styles = host && getComputedStyle(host)
  const pack = html.hasAttribute('data-kl-palette') ? styles : null
  const brand = parseCssColor((styles ?? rootStyle).getPropertyValue('--brand')) ?? { r: 55, g: 120, b: 229, a: 1 }
  const accent = compositeOver(brand, page)
  const stack = paintReader(rootStyle)
  let textRange: Range | undefined
  const next = new Map<HTMLElement, Rgba>()
  const updates: { el: HTMLElement; kind: string; bg: Rgba; ink: Rgba; tint: string; gradient?: string; fieldShade?: string }[] = []
  const ramps = new Map<string, ReturnType<typeof inkRamp>>()
  const wallpaperBlur = blurRadius(document.querySelector<HTMLElement>('.bg-layer')?.style.filter ?? '')
  let selection = accent
  let rail = sample({ ...viewport, width: 62 })
  for (const el of document.querySelectorAll<HTMLElement>(TARGETS)) {
    const rect = el.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1 || rect.right <= 0 || rect.left >= viewport.width ||
        rect.bottom <= 0 || rect.top >= viewport.height || el.closest('[inert],.is-critical,.theme-rescue')) continue
    const isRail = el.matches(RAIL)
    const selected = isRail ? el.classList.contains('active') : el.matches(SELECTED)
    const kind = selected ? 'selected' : isRail ? 'rail' :
      el.matches(ACCENT) ? 'accent' : el.matches(CHROME) ? 'chrome' : 'glass'
    const { color, sample: tintAt, blur, tone, clip, region } = stack(el, isRail)
    const radius = region ? blur : Math.hypot(blur, wallpaperBlur)
    const backdrop = region ? regionSample ??= readBackdrop(viewport, rootStyle, true) : sample
    const at = (box: Box): Rgba => {
      const local = tintAt?.(box) ?? color
      return local.a >= 1 ? local : compositeOver(local, filteredColor(backdrop(box, radius, clip), tone))
    }
    const mean = at(rect)
    let bg = mean, gradient: string | undefined, controlInk: Rgba | undefined, fieldShade: string | undefined
    if (el.matches('input.input, textarea.input, input.inline-edit-input')) {
      // Read only the underlying material. An inset shadow never appears in
      // paintReader's input, so consecutive contrast passes are idempotent.
      const cols = Math.min(12, Math.max(3, Math.ceil(rect.width / 40)))
      const rows = el instanceof HTMLTextAreaElement ? 3 : 1
      const width = rect.width / cols, height = rect.height / rows
      const patches = Array.from({ length: cols * rows }, (_, i) => at({
        left: rect.left + width * (i % cols), top: rect.top + height * Math.floor(i / cols), width, height
      }))
      const choice = fieldContrast(patches, mean)
      bg = choice.background
      controlInk = choice.ink
      if (choice.shade) fieldShade = 'inset 0 0 0 ' + Math.ceil(Math.min(rect.width, rect.height)) + 'px ' + cssColor(choice.shade)
    } else if ((tintAt || color.a < .95) && el.matches('.btn,.select-trigger,.select-option,.tab,.seg,.home-history > span:first-child')) {
      const label = el.querySelector('.select-value,.select-option-label') ?? el
      textRange ??= document.createRange()
      textRange.selectNodeContents(label)
      const glyphs = textRange.getBoundingClientRect()
      const left = Math.max(rect.left, glyphs.left)
      const right = Math.min(rect.right, glyphs.right)
      if (right > left) {
        const width = (right - left) / 5
        const patches = Array.from({ length: 5 }, (_, i) => at({
          left: left + width * i, top: glyphs.top, width, height: glyphs.height
        }))
        const choice = labelContrast(patches, mean)
        controlInk = choice.ink
        bg = choice.background
      }
    } else if ((tintAt || color.a < .95) && rect.width > 18 && el.matches(TEXT_RUN)) {
      const n = Math.min(48, Math.max(3, Math.ceil(rect.width / 12)))
      const width = rect.width / n
      const patches = Array.from({ length: n }, (_, i) =>
        at({ left: rect.left + width * i, top: rect.top, width, height: rect.height }))
      const run = textBackdrop(mean, patches, fraction =>
        at({ left: rect.left + rect.width * fraction - .5, top: rect.top, width: 1, height: rect.height }))
      bg = run.background
      controlInk = run.ink
      gradient = run.gradient
    }
    if (isRail) {
      if (selected) selection = bg
      else rail = bg
    }
    const preferred = kind === 'glass' || kind === 'chrome'
      ? authoredInk(el, kind === 'chrome' ? '--chrome-fg' : '--fg', pack) : null
    const natural = controlInk ?? foregroundFor(bg)
    const ink = preferred && preferred.a === 1 &&
      (relativeLuminance(preferred) > 0.18) === (natural.r === 255) ? readableTint(preferred, bg, 5.2, natural) : natural
    next.set(el, bg)
    updates.push({ el, kind, bg, ink, gradient, fieldShade, tint: localTint(el, bg) })
  }

  updateFocusInk(next)
  writeInk(html.style, '--chrome-fg', inkRamp(page))
  writeInk(html.style, '--contrast-rail-fg', inkRamp(rail))
  put(html.style, '--contrast-brand-fg', cssColor(foregroundFor(accent)))
  put(html.style, '--contrast-selection-fg', cssColor(foregroundFor(selection)))
  put(html.style, '--contrast-selection-bg', cssColor(selection))

  for (const { el, kind, bg, ink, gradient, fieldShade, tint } of updates) {
    if (el.dataset.inkSurface !== kind) el.dataset.inkSurface = kind
    if (gradient) {
      if (!el.hasAttribute('data-ink-gradient')) el.setAttribute('data-ink-gradient', '')
      put(el.style, '--ink-gradient', gradient)
    } else if (el.hasAttribute('data-ink-gradient')) {
      el.removeAttribute('data-ink-gradient')
      el.style.removeProperty('--ink-gradient')
    }
    if (fieldShade) put(el.style, '--field-shade', fieldShade)
    else if (el.style.getPropertyValue('--field-shade')) el.style.removeProperty('--field-shade')
    if (tint) put(el.style, '--readable-color', tint)
    else el.style.removeProperty('--readable-color')
    if (kind === 'selected') {
      put(el.style, '--contrast-selection-bg', cssColor(bg))
      put(el.style, '--contrast-selection-fg', cssColor(ink))
    } else {
      el.style.removeProperty('--contrast-selection-bg')
      el.style.removeProperty('--contrast-selection-fg')
      const key = cssColor(bg) + cssColor(ink)
      let ramp = ramps.get(key)
      if (!ramp) {
        ramp = inkRamp(bg, ink)
        ramps.set(key, ramp)
      }
      writeInk(el.style, '--local-ink', ramp)
      put(el.style, '--local-scheme', relativeLuminance(ink) > 0.18 ? 'dark' : 'light')
    }
  }
  for (const el of previous.keys()) {
    if (next.has(el) || !el.isConnected) continue
    delete el.dataset.inkSurface
    el.removeAttribute('data-ink-gradient')
    el.style.removeProperty('--ink-gradient')
    for (const name of ['--field-shade', '--local-ink', '--local-ink-2', '--local-ink-3', '--local-ink-4',
      '--local-scheme', '--readable-color', '--contrast-selection-bg', '--contrast-selection-fg']) el.style.removeProperty(name)
  }
  previous = next
  lastRun = performance.now()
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
  if (!background) return true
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
