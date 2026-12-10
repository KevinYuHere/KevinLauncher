import { availableSelection } from '@shared/classicAppearance'
import { resolveThemeSlot } from '@shared/themeChoice'
import { effectiveThemeAmbience } from '@shared/themeParameters'
import { THEME_VISUAL_PROTOCOL_VERSION, type ThemeAmbience, type ThemeRegistrySnapshot } from '@shared/themePack'
import { compareVersions } from '@shared/version'
import {
  hudSweepEdgeFraction,
  hudSweepEdgePx,
  hudSweepExitFromEnter,
  type HudSweepMode
} from '../components/hudSweep'
import { rainPaceSpeedMultiplier } from './rainPace'
import {
  RAIN_DEFAULT_DENSITY,
  type RainDirection,
  type RainField
} from './signalField'
import {
  buildRainSweepField,
  drawRainSweep,
  rainSweepBand
} from './rainSweep'

/**
 * The game-bar rain belongs to the theme selected for the real games bar.
 * The launcher-level scene-atmosphere selection is deliberately not consulted
 * here: changing that setting must not paint a differently themed game bar.
 */
type GamesBarRain = Pick<ThemeAmbience, 'density' | 'color' | 'signalField'>

export function gamesBarSignal(
  state: ThemeRegistrySnapshot,
  targets: readonly string[] = ['gamesBar'],
  brand?: string | null
): GamesBarRain | undefined {
  if (state.safe) return undefined
  const { choice } = state
  const id = resolveThemeSlot(choice, targets, 'theme', (selection) =>
    availableSelection(selection, state)
  )
  if (!id) return undefined
  const pack = state.packs.find(
    (item) => item.manifest.id === id && !choice.disabled.includes(item.manifest.id)
  )
  if (!pack) return undefined
  const toggle = pack.areas.gamesBar?.toggleMotion
  // Before explicit toggle recipes, a package signal field also selected the game-bar wipe.
  if (toggle === 'none' || (!toggle && (!pack.ambience?.signalField ||
      compareVersions(pack.manifest.minLauncherVersion, THEME_VISUAL_PROTOCOL_VERSION) >= 0))) return undefined
  return effectiveThemeAmbience(pack, choice, brand) ?? {
    density: RAIN_DEFAULT_DENSITY, color: pack.areas.gamesBar?.color ?? brand ?? undefined
  }
}

const clamp01 = (value: number): number =>
  Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0

/** The game-bar gesture and the HUD share one sweep mode vocabulary. */
export function gamesBarSweepMode(expand: boolean): HudSweepMode {
  return expand ? 'enter' : 'exit'
}

/**
 * 0..1 reveal edge. This is the HUD's exact reveal fraction, not a second
 * linear wipe: expand uses the entrance band (left→right) and collapse the exit
 * band (right→left), including their clamped leading edge.
 */
export function gamesBarWipeEdge(expand: boolean, progress: number): number {
  return hudSweepEdgeFraction(gamesBarSweepMode(expand), progress)
}

/**
 * Pixel position of the bar's reveal frontier for one frame. The game bar uses
 * the *same* `hudSweepEdgePx` helper as the HUD; the bar's retained open width
 * is the only input that differs.
 */
export function gamesBarRevealEdge(
  expand: boolean,
  progress: number,
  retainedWidth: number
): number {
  return hudSweepEdgePx(gamesBarSweepMode(expand), progress, retainedWidth)
}

/** Same feather law as the HUD: a 20 px soft edge that closes at the far side. */
export const GAMES_BAR_REVEAL_FEATHER_PX = 20
export function gamesBarRevealFeather(edge: number, retainedWidth: number): number {
  if (!(retainedWidth > 0)) return 0
  return Math.max(0, 1 - Math.max(0, edge) / retainedWidth) * GAMES_BAR_REVEAL_FEATHER_PX
}

/** The scene rain's horizontal motion axis for the open/close gesture. */
export function gamesBarRainDirection(expand: boolean): RainDirection {
  return expand ? 'right' : 'left'
}

/**
 * The rain band itself travels across the bar. Expand carries the band from
 * the left edge to the right; collapse carries it back from right to left.
 * Exposed separately so the direction is covered by an offline regression
 * instead of being inferred from a mask.
 */
export function gamesBarRainBand(expand: boolean, progress: number, width: number) {
  return rainSweepBand(progress, gamesBarRainDirection(expand), width)
}

/**
 * Paint one frame of the game-bar rain through the shared foreground painter.
 * The travelling band is a destination clip, not a second rain implementation:
 * glyphs, font size, speed, colour, head/tail fade and mutation stay identical
 * to the scene atmosphere.
 */
export function paintGamesBarRain(
  ctx: CanvasRenderingContext2D,
  field: RainField,
  width: number,
  height: number,
  elapsed: number,
  progress: number,
  expand: boolean
): void {
  drawRainSweep(
    ctx,
    field,
    width,
    height,
    elapsed,
    progress,
    gamesBarRainDirection(expand)
  )
}

const GAME_BAR = '.games-wrap[data-kl-area="gamesBar"]'
const BAR_WRAP = '.games-wrap'
const BAR_COLLAPSER = '.games-collapser'
const BAR_ROW = '.games'
const BAR_LINKED_ROW = '.linked-row-wrap'
const BAR_TOGGLE = '.games-toggle'

/** Layout beat; the shared pace table owns glyph speed, not this gesture. */
export const GAMES_BAR_SWEEP_DURATION_MS = 320
export const GAMES_BAR_SWEEP_ATTR = 'data-kl-games-sweep'
/** Kept only so the retained content width is still one declarative CSS value. */
export const GAMES_BAR_RETAINED_VAR = '--kl-games-sweep-retained'

/**
 * Backing-store ceiling for the bar canvas. The bar is a short strip, so the
 * normal 1.5x cap wins; an extremely wide window is reduced just enough to stay
 * inside the pixel budget instead of allocating a second full-width surface.
 */
export const GAMES_BAR_MAX_DPR = 1.5
export const GAMES_BAR_MIN_DPR = 0.75
/** ~2.5 MB RGBA at 4 bytes/px; normal bars never approach it. */
export const GAMES_BAR_CANVAS_PIXEL_BUDGET = 1_500_000

export function gamesBarCanvasDpr(width: number, height: number, dpr = 1): number {
  const cssWidth = Number.isFinite(width) ? Math.max(1, width) : 1
  const cssHeight = Number.isFinite(height) ? Math.max(1, height) : 1
  const requested = Number.isFinite(dpr) && dpr > 0 ? dpr : 1
  const budget = Math.sqrt(GAMES_BAR_CANVAS_PIXEL_BUDGET / (cssWidth * cssHeight))
  return Math.max(
    GAMES_BAR_MIN_DPR,
    Math.min(GAMES_BAR_MAX_DPR, Math.max(1, requested), budget)
  )
}

/**
 * The bar's per-frame reveal is one inline mask on the two real horizontal
 * surfaces. The feather is the HUD's `(1 - edge / width) * 20px` law, computed
 * here instead of publishing inherited custom properties: changing those on the
 * collapser invalidates every chip below it on every frame.
 */
export function gamesBarMaskGradient(edge: number, width: number): string {
  const safeWidth = Number.isFinite(width) ? Math.max(0, width) : 0
  const safeEdge = Math.max(
    0,
    Math.min(safeWidth, Number.isFinite(edge) ? edge : 0)
  )
  if (!(safeWidth > 0) || safeEdge <= 0) {
    return 'linear-gradient(90deg, transparent 0px, transparent 0px)'
  }
  const feather = gamesBarRevealFeather(safeEdge, safeWidth)
  const solid = Math.max(0, safeEdge - feather)
  return `linear-gradient(90deg, #000 0px, #000 ${solid.toFixed(2)}px, transparent ${safeEdge.toFixed(2)}px)`
}

/**
 * Body-level overlay slot for the bar wipe. The value sits above the topbar's
 * chrome (`.topbar`, z 6) and every in-bar chip, but below the dialog, select,
 * toast and glass-popup band (z 50+). `.kl-transition` (z 36) is a transient
 * launch cover and deliberately stays above the bar.
 */
export const GAMES_BAR_RAIN_Z_INDEX = 35
export const GAMES_BAR_RAIN_CLASS = 'kl-weather-games'

/**
 * A short bar cannot rely on `rainColumnCount`'s height/16 foreground cap: that
 * produced only three lanes here. Use overlapping, scattered lanes instead; the
 * shared painter clamps each lane inside the bar and keeps the 11 CSS px glyph.
 */
export function gamesBarRainLanes(height: number): number {
  const live = Number.isFinite(height) ? Math.max(0, height) : 0
  return Math.max(8, Math.min(16, Math.round(live / 4)))
}

export function gamesBarRainRecipe(recipe: GamesBarRain, height = 60) {
  return {
    color: recipe.color && /^#[0-9a-f]{6}$/i.test(recipe.color) ? recipe.color : '#17468C',
    density: recipe.density > 0 ? recipe.density : RAIN_DEFAULT_DENSITY,
    style: recipe.signalField,
    layers: 'front' as const,
    columns: gamesBarRainLanes(height),
    // The shared foreground painter owns the stream-family cap (four); the
    // density gain here comes from more scattered overlapping lanes.
    streamsPerColumn: 4,
    scatter: 0.95
    // No speedMultiplier here: `buildRainSweepField` derives it from the real
    // horizontal span through the one `rainPace.ts` table.
  }
}

/**
 * The real game-bar entry recipe; tests must paint this, not a thinner copy.
 * `alongSpan` is the real visible horizontal travel (the retained bar content
 * width), so the shared pace table owns the glyph speed.
 */
export function gamesBarRainField(
  recipe: GamesBarRain,
  direction: RainDirection,
  seed = 0,
  height = 60,
  alongSpan?: number
): RainField {
  const bar = gamesBarRainRecipe(recipe, height)
  return buildRainSweepField(
    { color: bar.color, density: bar.density, style: bar.style, seed },
    direction,
    height,
    alongSpan
  )
}

/** The pace actually used by the bar for its real horizontal span. */
export function gamesBarRainSpeed(span: number): number {
  return rainPaceSpeedMultiplier(span)
}

/**
 * The bar wipe belongs to the body-level overlay family (`.kl-weather`,
 * `.kl-weather-feedback`, `.kl-transition`). Appending it to the caller's host
 * would inherit `.app-anim` transforms or `.games-collapser > .games`
 * `overflow: clip`, which creates a stacking context / clip and can cover or
 * cut the rain during expand/collapse. Keep it fixed and pointer-transparent.
 */
export function createGamesBarRainCanvas(): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  // Keep the literal class in source so the scoped-motion regression can audit
  // this file without importing renderer code; the exported constant is the
  // same value for tests and callers.
  canvas.className = 'kl-weather-games'
  canvas.ariaHidden = 'true'
  canvas.dataset.klOverlay = 'gamesBarRain'
  canvas.dataset.klGamesRain = 'true'
  canvas.style.position = 'fixed'
  canvas.style.left = '0'
  canvas.style.top = '0'
  canvas.style.width = '0'
  canvas.style.height = '0'
  canvas.style.pointerEvents = 'none'
  canvas.style.zIndex = String(GAMES_BAR_RAIN_Z_INDEX)
  canvas.style.display = 'none'
  return canvas
}

interface BarGeometry {
  left: number
  top: number
  width: number
  height: number
}

interface BarSweep {
  expand: boolean
  from: number
  startedAt: number
}

interface BarElements {
  wrap: HTMLElement
  collapser: HTMLElement
  row: HTMLElement
  linked: HTMLElement | null
  toggle: HTMLElement | null
}

interface BarMetrics {
  elements: BarElements
  wrapRect: DOMRect
  rowRect: DOMRect
  available: number
  natural: number
  live: number
  linkedWidth: number
}

interface BarViewport {
  elements: BarElements
  retainedWidth: number
  linkedRetainedWidth: number
  geometry: BarGeometry
}

const clampProgress = (value: number): number => clamp01(value)

/**
 * Inverse of the shared edge function: the progress at which `expand`'s band
 * leading edge sits at `edge`. A forward/back toggle must continue from the
 * exact visible frontier instead of jumping to progress 0.
 */
function progressForEdge(expand: boolean, edge: number): number {
  const mode = gamesBarSweepMode(expand)
  const target = clamp01(edge)
  if (target <= 0) return mode === 'enter' ? 0 : 1
  if (target >= 1) return mode === 'enter' ? 1 : 0
  let low = 0
  let high = 1
  for (let i = 0; i < 24; i++) {
    const mid = (low + high) / 2
    const at = hudSweepEdgeFraction(mode, mid)
    if (mode === 'enter' ? at < target : at > target) low = mid
    else high = mid
  }
  return (low + high) / 2
}

/** Progress for a gesture that reverses/interrupts the current one. */
export function gamesBarReversedProgress(
  nextExpand: boolean,
  currentExpand: boolean,
  currentProgress: number
): number {
  if (nextExpand === currentExpand) return clampProgress(currentProgress)
  const currentMode = gamesBarSweepMode(currentExpand)
  const edge = hudSweepEdgeFraction(currentMode, currentProgress)
  if (currentExpand) return hudSweepExitFromEnter(clampProgress(currentProgress))
  return progressForEdge(nextExpand, edge)
}

/**
 * One bar-local code-rain canvas plus the real reveal frontier.
 *
 * The actual `.games-collapser` is never unmounted or replaced by a JS list.
 * The open row is retained for the whole gesture, so its width, the chips and
 * the menu button never reflow per frame. The visible frontier is one inline
 * mask (the HUD's exact `hudSweepEdgePx` boundary) plus a compositor transform
 * on the existing menu button; layout is only read when a gesture starts or a
 * real resize happens.
 */
export function startGamesBarSignal(host: HTMLElement, recipe: GamesBarRain): () => void {
  const canvas = createGamesBarRainCanvas()
  // Mount on the document body, never inside the observed bar: this is the
  // existing fixed overlay layer shared by weather, feedback and transitions.
  const overlay = document.body ?? document.documentElement
  overlay.append(canvas)
  const brush = canvas.getContext('2d')
  const motion = typeof matchMedia === 'function'
    ? matchMedia('(prefers-reduced-motion: reduce)')
    : null
  /** Small atlas cache; a gesture only ever needs the two directions at one size. */
  const fields = new Map<string, RainField>()
  let frame = 0
  let sweep: BarSweep | null = null
  let elements: BarElements | null = null
  let collapsed = false
  let retainedWidth = 0
  let linkedRetainedWidth = 0
  let cachedOpenWidth = 0
  let geometry: BarGeometry = { left: 0, top: 0, width: 0, height: 0 }
  let activeField: RainField | null = null
  let lastRowMask = ''
  let lastLinkedMask = ''
  let lastToggleTransform = ''
  const mountedAt = performance.now()

  const pausedNow = (): boolean =>
    typeof document !== 'undefined' &&
    (document.hidden || document.documentElement.hasAttribute('data-visual-paused'))

  const wrapElement = (): HTMLElement | null =>
    document.querySelector<HTMLElement>(BAR_WRAP)

  const collapserElement = (wrap: HTMLElement | null): HTMLElement | null =>
    wrap?.querySelector<HTMLElement>(BAR_COLLAPSER) ?? null

  const rowElement = (wrap: HTMLElement | null): HTMLElement | null =>
    wrap?.querySelector<HTMLElement>(BAR_ROW) ?? wrap

  const linkedRowElement = (wrap: HTMLElement | null): HTMLElement | null =>
    wrap?.querySelector<HTMLElement>(BAR_LINKED_ROW) ?? null

  function isCollapsed(wrap: HTMLElement | null): boolean {
    return wrap?.classList.contains('collapsed') ?? false
  }

  function elementsFor(wrap: HTMLElement): BarElements | null {
    const collapser = collapserElement(wrap)
    if (!collapser) return null
    return {
      wrap,
      collapser,
      row: rowElement(wrap) ?? wrap,
      linked: linkedRowElement(wrap),
      toggle: wrap.querySelector<HTMLElement>(BAR_TOGGLE)
    }
  }

  /**
   * All gesture-boundary layout reads happen here, before any write. One
   * forced layout answers wrap, row, linked strip and menu button at once.
   */
  function readBarMetrics(wrap: HTMLElement): BarMetrics | null {
    const found = elementsFor(wrap)
    if (!found) return null
    const wrapRect = wrap.getBoundingClientRect()
    const rowRect = found.row.getBoundingClientRect()
    const linkedRect = found.linked?.getBoundingClientRect()
    const toggleWidth = found.toggle?.getBoundingClientRect().width || 34
    const collapsedNow = isCollapsed(wrap)
    return {
      elements: found,
      wrapRect,
      rowRect,
      available: Math.max(0, wrapRect.width - toggleWidth),
      natural: found.row.scrollWidth ?? 0,
      live: collapsedNow ? 0 : Math.max(0, rowRect.width),
      // The strip is hidden on non-home views via max-height/opacity, not
      // display:none, so its box still reports the real width. Measuring it even
      // while hidden means a mid-gesture view change cannot inherit the chip
      // row's edge by accident.
      linkedWidth: linkedRect && linkedRect.width >= 24 ? linkedRect.width : 0
    }
  }

  /**
   * The width used by the reveal. Prefer the live open row width; while the
   * bar is collapsed (or already at 0fr) the row's scrollWidth still describes
   * the content, capped to the real space left of the menu button.
   */
  function openWidthFor(metrics: BarMetrics): number {
    const { available, live, natural } = metrics
    const fallback = cachedOpenWidth || natural || available
    const best = live > 0 ? live : Math.min(Math.max(cachedOpenWidth, natural), fallback)
    const bound = available > 0 ? available : best
    const measured = Math.max(0, Math.min(best, bound))
    // A theme can be applied while the bar is pinned closed; an empty
    // scrollWidth must not turn the first expand into a no-op.
    return measured >= 24 || available < 24 ? measured : available
  }

  /**
   * The retained width for a gesture. Collapse starts from the open layout;
   * expand starts from the last open width remembered before the bar folded.
   * Both are capped by the real space left of the menu after a resize.
   */
  function retainedWidthFor(metrics: BarMetrics): number {
    const { available, natural, live } = metrics
    const measured = Math.max(cachedOpenWidth, natural, live)
    const cap = available > 0 ? available : measured
    const retained = Math.max(0, Math.min(measured, cap))
    return retained >= 24 || available < 24 ? retained : available
  }

  function geometryFor(metrics: BarMetrics, width: number): BarGeometry {
    const { rowRect, wrapRect } = metrics
    const height =
      rowRect.height > 0 ? rowRect.height : Math.max(8, wrapRect.height - 14)
    return {
      left: rowRect.left ?? wrapRect.left,
      top: rowRect.top ?? wrapRect.top,
      width,
      height: Math.max(8, height)
    }
  }

  function viewportFor(metrics: BarMetrics): BarViewport {
    const width = retainedWidthFor(metrics)
    return {
      elements: metrics.elements,
      retainedWidth: width,
      linkedRetainedWidth: metrics.linkedWidth,
      geometry: geometryFor(metrics, width)
    }
  }

  function refreshCachedOpenWidth(): void {
    if (sweep) return
    const wrap = wrapElement()
    if (!wrap || isCollapsed(wrap)) return
    const metrics = readBarMetrics(wrap)
    if (!metrics) return
    const width = openWidthFor(metrics)
    if (width >= 24) cachedOpenWidth = width
  }

  function setCanvasStyle(name: 'left' | 'top' | 'width' | 'height', value: string): void {
    if (canvas.style[name] !== value) canvas.style[name] = value
  }

  function maskEdge(expand: boolean, progress: number, width: number): number {
    return gamesBarRevealEdge(expand, progress, width)
  }

  function writeMask(
    element: HTMLElement,
    edge: number,
    width: number,
    slot: 'row' | 'linked'
  ): void {
    const gradient = gamesBarMaskGradient(edge, width)
    if (slot === 'row') {
      if (gradient === lastRowMask) return
      lastRowMask = gradient
    } else {
      if (gradient === lastLinkedMask) return
      lastLinkedMask = gradient
    }
    // One inline paint-only property. Writing inherited custom properties here
    // made every chip restyle on each frame; a direct mask invalidates only the
    // real masked surface.
    element.style.setProperty('mask-image', gradient)
  }

  function writeToggle(edge: number): void {
    const toggle = elements?.toggle
    if (!toggle) return
    const offset = Math.max(0, Math.min(retainedWidth, edge)) - retainedWidth
    const transform = offset === 0 ? '' : `translate3d(${offset.toFixed(2)}px, 0, 0)`
    if (transform === lastToggleTransform) return
    lastToggleTransform = transform
    if (transform) toggle.style.setProperty('transform', transform)
    else toggle.style.removeProperty('transform')
  }

  function applyEdge(edge: number, expand: boolean, progress: number): void {
    if (!elements) return
    const safeEdge = Math.max(0, Math.min(retainedWidth, Number.isFinite(edge) ? edge : 0))
    writeMask(elements.row, safeEdge, retainedWidth, 'row')
    // The linked strip is its own real horizontal surface; it receives the same
    // edge fraction for its own width instead of popping in past the chip row.
    if (elements.linked && linkedRetainedWidth >= 24) {
      writeMask(
        elements.linked,
        maskEdge(expand, progress, linkedRetainedWidth),
        linkedRetainedWidth,
        'linked'
      )
    }
    // The menu button follows the frontier through a compositor transform, not
    // a per-frame layout width. The collapser layout stays at the retained open
    // width until the gesture ends.
    writeToggle(safeEdge)
    const rounded = String(Math.round(safeEdge))
    if (canvas.dataset.klGamesRevealEdge !== rounded) canvas.dataset.klGamesRevealEdge = rounded
  }

  function clearReveal(): void {
    if (elements) {
      const { wrap, collapser, row, linked, toggle } = elements
      wrap.removeAttribute(GAMES_BAR_SWEEP_ATTR)
      collapser.style.removeProperty(GAMES_BAR_RETAINED_VAR)
      collapser.style.removeProperty('width')
      if (lastRowMask) row.style.removeProperty('mask-image')
      if (lastLinkedMask && linked) linked.style.removeProperty('mask-image')
      if (lastToggleTransform && toggle) toggle.style.removeProperty('transform')
    }
    lastRowMask = ''
    lastLinkedMask = ''
    lastToggleTransform = ''
    delete canvas.dataset.klGamesRevealEdge
    canvas.style.display = 'none'
    if (brush) {
      try {
        brush.clearRect(0, 0, canvas.width, canvas.height)
      } catch {
        // A detached canvas has nothing to clear.
      }
    }
    elements = null
  }

  function stopSweep(): void {
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    sweep = null
    activeField = null
    clearReveal()
  }

  function fieldFor(direction: RainDirection, height: number, width: number): RainField {
    const laneCount = gamesBarRainLanes(height)
    const key =
      direction + ':' + laneCount + ':' + Math.round(width) + ':' + Math.round(height)
    const cached = fields.get(key)
    if (cached) return cached
    // The atlas lives inside the field. Keep at most the two directions at the
    // current size; a resize reuses the same buckets instead of leaking one
    // atlas per width.
    if (fields.size >= 4) {
      const oldest = fields.keys().next().value
      if (oldest !== undefined) fields.delete(oldest)
    }
    const field = gamesBarRainField(recipe, direction, 0, height, width)
    fields.set(key, field)
    return field
  }

  function configureCanvas(): void {
    const dpr = gamesBarCanvasDpr(retainedWidth, geometry.height, devicePixelRatio || 1)
    const pixelWidth = Math.max(1, Math.round(retainedWidth * dpr))
    const pixelHeight = Math.max(1, Math.round(geometry.height * dpr))
    // Resizing a canvas resets its backing store. Do it only when the real CSS
    // size (or DPR budget) changes, never on a normal animation frame.
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight
    if (brush) brush.setTransform(dpr, 0, 0, dpr, 0, 0)
    canvas.style.display = 'block'
    setCanvasStyle('left', `${geometry.left}px`)
    setCanvasStyle('top', `${geometry.top}px`)
    setCanvasStyle('width', `${retainedWidth}px`)
    setCanvasStyle('height', `${geometry.height}px`)
  }

  function updateGestureState(expand: boolean): void {
    if (!elements) return
    const direction = gamesBarRainDirection(expand)
    canvas.dataset.klSignalDirection = direction
    canvas.dataset.klGamesRainPhase = expand ? 'expand' : 'collapse'
    canvas.dataset.klGamesRainLanes = String(gamesBarRainLanes(geometry.height))
    canvas.dataset.klGamesRainSpan = String(Math.round(retainedWidth))
    canvas.dataset.klGamesRainSpeed = gamesBarRainSpeed(retainedWidth).toFixed(2)
    activeField = fieldFor(direction, geometry.height, retainedWidth)
    // Rasterize the reverse atlas now, at the gesture boundary. A quick reversal
    // then reuses a cached field instead of building glyphs mid-animation.
    fieldFor(gamesBarRainDirection(!expand), geometry.height, retainedWidth)
  }

  function paint(now: number): void {
    frame = 0
    if (!sweep || !elements) return
    if (!activeField) {
      stopSweep()
      return
    }
    if (pausedNow() || motion?.matches) {
      stopSweep()
      return
    }
    if (elements.wrap.isConnected === false || retainedWidth < 24 || geometry.height < 8) {
      stopSweep()
      return
    }
    const elapsedMs =
      sweep.from * GAMES_BAR_SWEEP_DURATION_MS +
      Math.max(0, now - sweep.startedAt)
    const progress = clampProgress(elapsedMs / GAMES_BAR_SWEEP_DURATION_MS)
    const edge = gamesBarRevealEdge(sweep.expand, progress, retainedWidth)
    applyEdge(edge, sweep.expand, progress)

    if (brush) {
      brush.clearRect(0, 0, retainedWidth, geometry.height)
      paintGamesBarRain(
        brush,
        activeField,
        retainedWidth,
        geometry.height,
        Math.max(0, (now - mountedAt) / 1000),
        progress,
        sweep.expand
      )
      brush.globalAlpha = 1
    }
    if (progress >= 1) {
      stopSweep()
      return
    }
    frame = requestAnimationFrame(paint)
  }

  function applyRetainedLayout(expand: boolean): void {
    if (!elements) return
    // These are the only gesture-time layout writes: retain the real open width
    // once so the chips and menu button do not reflow while the frontier moves.
    elements.wrap.setAttribute(GAMES_BAR_SWEEP_ATTR, expand ? 'expand' : 'collapse')
    elements.collapser.style.setProperty(GAMES_BAR_RETAINED_VAR, `${retainedWidth}px`)
    elements.collapser.style.width = `${retainedWidth}px`
  }

  function setSweepPhase(expand: boolean): void {
    elements?.wrap.setAttribute(GAMES_BAR_SWEEP_ATTR, expand ? 'expand' : 'collapse')
  }

  function play(nextExpand: boolean): void {
    if (pausedNow() || motion?.matches) {
      stopSweep()
      return
    }
    const now = performance.now()
    // A quick reversal continues from the exact visible frontier. The retained
    // row, cached geometry and both atlas fields stay exactly as they are, so
    // there is no layout read, width write or backing-store reset on this path.
    if (
      sweep &&
      elements &&
      elements.wrap.isConnected !== false &&
      retainedWidth >= 24
    ) {
      const elapsedMs =
        sweep.from * GAMES_BAR_SWEEP_DURATION_MS +
        Math.max(0, now - sweep.startedAt)
      const progress = clampProgress(elapsedMs / GAMES_BAR_SWEEP_DURATION_MS)
      const from = gamesBarReversedProgress(nextExpand, sweep.expand, progress)
      sweep = { expand: nextExpand, from, startedAt: now }
      setSweepPhase(nextExpand)
      updateGestureState(nextExpand)
      applyEdge(gamesBarRevealEdge(nextExpand, from, retainedWidth), nextExpand, from)
      if (!frame) frame = requestAnimationFrame(paint)
      return
    }
    if (sweep) stopSweep()
    const wrap = wrapElement()
    if (!wrap) {
      stopSweep()
      return
    }
    const metrics = readBarMetrics(wrap)
    if (!metrics) {
      stopSweep()
      return
    }
    const viewport = viewportFor(metrics)
    if (!(viewport.retainedWidth >= 24)) {
      stopSweep()
      return
    }
    elements = viewport.elements
    retainedWidth = viewport.retainedWidth
    linkedRetainedWidth = viewport.linkedRetainedWidth
    cachedOpenWidth = Math.max(cachedOpenWidth, retainedWidth)
    geometry = viewport.geometry
    sweep = { expand: nextExpand, from: 0, startedAt: now }
    applyRetainedLayout(nextExpand)
    configureCanvas()
    updateGestureState(nextExpand)
    applyEdge(gamesBarRevealEdge(nextExpand, 0, retainedWidth), nextExpand, 0)
    if (!frame) frame = requestAnimationFrame(paint)
  }

  function onVisibilityOrPause(): void {
    if (sweep && pausedNow()) stopSweep()
  }

  function onMotionChange(): void {
    if (motion?.matches) stopSweep()
  }

  function onResize(): void {
    const wrap = wrapElement()
    if (!wrap) return
    if (!sweep) {
      refreshCachedOpenWidth()
      return
    }
    // A real resize is the only place (besides a gesture boundary) allowed to
    // re-read layout. The gesture keeps its progress; only the retained span
    // and canvas size follow the new viewport.
    const metrics = readBarMetrics(wrap)
    if (!metrics) return
    const next = retainedWidthFor(metrics)
    if (!(next >= 24)) {
      stopSweep()
      return
    }
    elements = metrics.elements
    retainedWidth = next
    linkedRetainedWidth = metrics.linkedWidth
    cachedOpenWidth = Math.max(cachedOpenWidth, next)
    geometry = geometryFor(metrics, next)
    applyRetainedLayout(sweep.expand)
    configureCanvas()
    updateGestureState(sweep.expand)
    const elapsedMs =
      sweep.from * GAMES_BAR_SWEEP_DURATION_MS +
      Math.max(0, performance.now() - sweep.startedAt)
    const progress = clampProgress(elapsedMs / GAMES_BAR_SWEEP_DURATION_MS)
    applyEdge(
      gamesBarRevealEdge(sweep.expand, progress, retainedWidth),
      sweep.expand,
      progress
    )
    if (!frame) frame = requestAnimationFrame(paint)
  }

  const observer = new MutationObserver((records) => {
    if (
      !records.some(
        (rec) =>
          rec.type === 'attributes' &&
          rec.target instanceof Element &&
          // The class change may land on `.games-wrap` (pinned/peeking) or on
          // `.games-collapser` (the animated row); the themed area attribute is
          // only present when the theme actually installs a gamesBar recipe.
          (rec.target.matches(GAME_BAR) ||
            rec.target.matches(BAR_WRAP) ||
            rec.target.matches(BAR_COLLAPSER))
      )
    )
      return
    const wrap = wrapElement()
    if (!wrap) return
    const next = isCollapsed(wrap)
    if (next === collapsed) return
    collapsed = next
    play(!next)
  })
  observer.observe(host, { subtree: true, attributes: true, attributeFilter: ['class'] })

  const pauseObserver =
    typeof MutationObserver === 'function'
      ? new MutationObserver(onVisibilityOrPause)
      : null
  pauseObserver?.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-visual-paused']
  })
  document.addEventListener?.('visibilitychange', onVisibilityOrPause)
  motion?.addEventListener?.('change', onMotionChange)
  const view = typeof window !== 'undefined' ? window : undefined
  view?.addEventListener?.('resize', onResize)

  const resizeObserver =
    typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => {
          if (!sweep) refreshCachedOpenWidth()
        })
      : null
  const initialWrap = wrapElement()
  const initialMetrics = initialWrap ? readBarMetrics(initialWrap) : null
  if (resizeObserver && initialWrap) {
    resizeObserver.observe(initialWrap)
    const row = initialMetrics?.elements.row
    if (row && row !== initialWrap) resizeObserver.observe(row)
  }

  collapsed = isCollapsed(initialWrap)
  cachedOpenWidth = initialMetrics ? openWidthFor(initialMetrics) : 0

  return () => {
    observer.disconnect()
    pauseObserver?.disconnect()
    resizeObserver?.disconnect()
    document.removeEventListener?.('visibilitychange', onVisibilityOrPause)
    motion?.removeEventListener?.('change', onMotionChange)
    view?.removeEventListener?.('resize', onResize)
    stopSweep()
    fields.clear()
    canvas.remove()
  }
}
