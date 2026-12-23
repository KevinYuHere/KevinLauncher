import type { ThemeAmbience } from '@shared/themePack'

type Style = NonNullable<ThemeAmbience['signalField']>
export type RainDirection = 'down' | 'left' | 'right' | 'up'
/**
 * `depths` is the full launcher scene field (three brightness/depth layers).
 * `front` is the same field restricted to the clearest foreground layer, used
 * by local pointer feedback, the game bar and the HUD. It keeps the scene's
 * actual CSS font size: the 22 px atlas glyph is drawn into the 16 px front
 * cell, so every foreground glyph is 11 CSS px.
 */
export type RainLayers = 'depths' | 'front'

/**
 * The original data-rain glyph set. One definition is shared by the ambient
 * field, the game-bar sweep, local pointer feedback and the HUD so every code
 * rain in the launcher reads as the same signal language.
 */
export const RAIN_GLYPHS = '0123456789ABCDEF∷≡∆∇◊⌁⌖⌘░▒ｱｲｳｴｵｶｷｸｹｺ'

/** The atlas reserves one 32 px cell per glyph and rasterizes it at 22 px. */
export const RAIN_ATLAS_CELL = 32
export const RAIN_ATLAS_FONT = 22
/** Scene depth sizes in CSS px. Index 2 is the closest, clearest foreground. */
export const RAIN_BOXES = [10, 13, 16] as const
export const RAIN_SPEEDS = [30, 66, 118] as const
export const RAIN_ALPHAS = [0.09, 0.22, 0.39] as const
export const RAIN_FRONT_LAYER = 2
export const RAIN_FRONT_BOX = RAIN_BOXES[RAIN_FRONT_LAYER]
/**
 * Actual CSS pixel size of one foreground glyph. The 22 px atlas glyph is
 * sampled into the 16 px front cell; callers must never replace this with a
 * HUD-height-dependent font size.
 */
export const RAIN_FRONT_CSS_PX = (RAIN_ATLAS_FONT * RAIN_FRONT_BOX) / RAIN_ATLAS_CELL
export const RAIN_DEFAULT_DENSITY = 30
/** Local pointer feedback stays in a small clipped window around the pointer. */
export const RAIN_POINTER_WIDTH = 160
export const RAIN_POINTER_HEIGHT = 260

const frac = (n: number) => n - Math.floor(n)
const noise = (n: number) => frac(Math.sin(n * 193.93 + 19.3) * 41891.114)

/** Parse the active theme colour without ever hardcoding a green/cyan signal. */
function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.trim()
  if (/^#[0-9a-f]{6}$/i.test(clean)) {
    return [parseInt(clean.slice(1, 3), 16), parseInt(clean.slice(3, 5), 16), parseInt(clean.slice(5, 7), 16)]
  }
  return [23, 70, 140]
}
function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255
  g /= 255
  b /= 255
  const max = Math.max(r, g, b),
    min = Math.min(r, g, b)
  let h = 0,
    s = 0
  const l = (max + min) / 2
  if (max !== min) {
    const d = max - min
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    h =
      max === r
        ? (g - b) / d + (g < b ? 6 : 0)
        : max === g
          ? (b - r) / d + 2
          : (r - g) / d + 4
    h /= 6
  }
  return [h * 360, s, l]
}
function hslToCss(h: number, s: number, l: number, a = 1): string {
  h = ((h % 360) + 360) % 360
  return a < 1
    ? `hsla(${Math.round(h)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%, ${a.toFixed(3)})`
    : `hsl(${Math.round(h)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%)`
}

export interface RainRecipe {
  color: string
  density: number
  style?: Style
  spotlight?: boolean
  direction?: RainDirection
  layers?: RainLayers
  /** Same seed + same dimensions produce the same stream in any direction. */
  seed?: number
  /**
   * Independent streams sharing one track/column. Foreground contexts raise
   * this instead of shrinking glyphs, so a HUD or launch flood is dense while
   * every head/tail still keeps the scene's 11 CSS px font and speed family.
   */
  streamsPerColumn?: number
  /** Context-only column count (for example a dense, full-screen launch). */
  columns?: number
  /** 0 = the scene's regular spacing, 1 = maximally scattered lane positions. */
  scatter?: number
  /**
   * Multiplies the authored foreground/scene speed family. The default is 1,
   * so every existing surface keeps its exact motion; local pointer feedback
   * raises it for a short, urgent burst without inventing a second speed table.
   */
  speedMultiplier?: number
}

/**
 * One independently falling foreground column. A local pointer gesture emits
 * these along the real pressed path; each one keeps its own birth, head and
 * tail, so the result is not a block of rain translated with the cursor.
 */
export interface RainMote {
  /** Destination CSS x of the 16 px foreground cell. */
  x: number
  /**
   * Destination CSS y where the head starts at age 0. This is also the local
   * generation top: tail rows above this point are not painted, so a column
   * emerges downward from its own source instead of appearing above it.
   */
  y: number
  /** Seconds since the glyph left its source position. */
  age: number
  /** Stable identity for mutation and glyph choice. */
  seed: number
  /** Per-mote speed variation inside the shared foreground family. */
  speed?: number
  /** Tail rows; clamped to the shared foreground range. */
  rows?: number
  /** Seconds before the mote fades out; omitted means it never fades. */
  life?: number
  /**
   * Optional per-mote opacity multiplier. The pointer emitter uses it to fade
   * only the outer columns of its local region, so clearing the old rectangle
   * clip cannot leave a hard left/right halo edge. Omitted means 1.
   */
  alpha?: number
  /**
   * Optional entry ramp in seconds. A local emitter queues columns with this
   * value so the first paint after a press is not an instantly lit block:
   * opacity grows from 0 to 1 over the ramp while the head starts falling.
   * Omitted means the mote is fully visible at its current age.
   */
  fadeIn?: number
}

export interface RainMoteView {
  originX?: number
  originY?: number
  /** Clip (and generation limit) in destination CSS pixels. */
  clip?: { x: number; y: number; width: number; height: number }
  /** Container-level opacity/fade; each mote keeps its own life fade. */
  alpha?: number
  /**
   * Additive-only destination for the head bloom. Pointer feedback supplies a
   * second canvas that the host composites with CSS `screen`, so a theme tint
   * can only add light to the page. When omitted the bloom is skipped: painting
   * it source-over on the glyph canvas is what produced a gray band around the
   * rain on light backgrounds. Scene/bar/HUD `paint()` keeps its own halo.
   */
  glow?: CanvasRenderingContext2D
}

export interface RainPaintView {
  originX?: number
  originY?: number
  /** Clip (and generation limit) in destination CSS pixels. */
  clip?: { x: number; y: number; width: number; height: number }
  /** Container-level opacity/fade; the glyph alpha logic itself stays shared. */
  alpha?: number
}

export interface RainField {
  paint(
    ctx: CanvasRenderingContext2D,
    t: number,
    w: number,
    h: number,
    mx?: number,
    my?: number,
    view?: RainPaintView
  ): void
  /**
   * Pure drawing extension: paint independent foreground columns that have
   * already been emitted elsewhere. It owns no timers, samples or layout reads
   * and reuses this field's single glyph atlas and halo.
   */
  paintMotes(ctx: CanvasRenderingContext2D, motes: readonly RainMote[], view?: RainMoteView): void
  layout(host?: HTMLElement, accepts?: (el: Element | null) => boolean): void
}

interface RainColumn {
  depth: number
  position: number
  phase: number
  speed: number
  rows: number
}

/**
 * Columns across the motion-perpendicular axis. The foreground presets cap the
 * count by their own glyph cell so a short HUD or a local pointer patch clips
 * the stream by range instead of shrinking the glyphs.
 */
export function rainColumnCount(density: number, perpendicular: number, layers: RainLayers): number {
  const base = Math.min(50, Math.max(8, Math.round(Math.max(0, density) * 1.45)))
  if (layers === 'depths') return base
  return Math.max(1, Math.min(base, Math.floor(Math.max(0, perpendicular) / RAIN_FRONT_BOX)))
}

/**
 * Depth assignment preserves the scene's 9/8/3 proportions for the full field.
 * Small foreground counts use a deterministic permutation so the closest,
 * clearest layer is still present in a narrow bar or pointer patch.
 */
function rainDepth(i: number, count: number, seed: number): number {
  const slot = count >= 20 ? (i + seed) % 20 : ((i + seed) * 9) % 20
  return slot < 9 ? 0 : slot < 17 ? 1 : 2
}

function rainStamp(id: number): number {
  const seed = noise(id)
  if (seed < 0.65) return Math.floor((seed / 0.65) * 16)
  if (seed < 0.85) return 16 + Math.floor((seed - 0.65) * 50)
  return 26 + Math.min(9, Math.floor((seed - 0.85) * 66))
}

/**
 * One canonical painter for every code-rain surface.
 *
 * Full-scene ambiance uses `layers: 'depths'` and falls downward. Pointer
 * feedback, the game bar and the HUD use `layers: 'front'` and the same
 * 11 CSS px foreground glyphs, speeds, colours, head/tail fade, mutation and
 * head halo. Only the motion axis and the destination clip differ.
 */
export function createRainField(recipe: RainRecipe): RainField {
  const direction = recipe.direction ?? 'down'
  const layers = recipe.layers ?? 'depths'
  const density = Math.max(0, recipe.density)
  const seed = recipe.seed ?? 0
  const streamCount = Math.max(1, Math.min(4, Math.round(recipe.streamsPerColumn ?? 1)))
  const columnOverride =
    recipe.columns === undefined
      ? undefined
      : Math.max(1, Math.min(200, Math.round(recipe.columns)))
  const scatter = Math.max(0, Math.min(1, recipe.scatter ?? 0))
  const speedMultiplier = Math.max(0.1, Math.min(8, recipe.speedMultiplier ?? 1))
  const [r, g, b] = parseHexRgb(recipe.color)
  const [hue, sat, lit] = rgbToHsl(r, g, b)
  const core = hslToCss(hue, Math.min(1, sat * 1.05), Math.min(0.68, Math.max(0.46, lit)))
  const glow = hslToCss(hue - 20, Math.min(1, Math.max(0.65, sat * 1.12)), Math.min(0.76, lit + 0.14))
  const hyper = `rgb(${Math.round(r * 0.24 + 255 * 0.76)}, ${Math.round(g * 0.24 + 255 * 0.76)}, ${Math.round(b * 0.24 + 255 * 0.76)})`
  const inks = [core, glow, hyper]

  // Rasterize the glyphs once per field at 2x their largest draw size. Sampling
  // this atlas keeps the restored glyph shapes crisp without measuring text per
  // frame, and the head halo is rasterized once for the same reason.
  const atlas = document.createElement('canvas')
  atlas.width = RAIN_GLYPHS.length * RAIN_ATLAS_CELL
  atlas.height = RAIN_ATLAS_CELL * 3
  const glyph = atlas.getContext('2d')
  if (glyph) {
    glyph.font = `600 ${RAIN_ATLAS_FONT}px "JetBrains Mono", "Cascadia Mono", Consolas, monospace`
    glyph.textBaseline = 'middle'
    glyph.textAlign = 'center'
    inks.forEach((ink, row) => {
      glyph.fillStyle = ink
      for (let i = 0; i < RAIN_GLYPHS.length; i++) {
        glyph.fillText(RAIN_GLYPHS[i], i * RAIN_ATLAS_CELL + RAIN_ATLAS_CELL * 0.5, row * RAIN_ATLAS_CELL + RAIN_ATLAS_CELL * 0.5)
      }
    })
  }
  const halo = document.createElement('canvas')
  halo.width = halo.height = 64
  const haloBrush = halo.getContext('2d')
  if (haloBrush) {
    const bloom = haloBrush.createRadialGradient(32, 32, 0, 32, 32, 32)
    bloom.addColorStop(0, hslToCss(hue - 16, 1, 0.78, 0.5))
    bloom.addColorStop(0.45, hslToCss(hue - 16, 1, 0.68, 0.2))
    bloom.addColorStop(1, 'transparent')
    haloBrush.fillStyle = bloom
    haloBrush.fillRect(0, 0, 64, 64)
  }

  const columnsByCount = new Map<number, RainColumn[]>()
  function columnsFor(count: number): RainColumn[] {
    const cached = columnsByCount.get(count)
    if (cached) return cached
    const columns = Array.from({ length: count }, (_, i) => {
      const depth = layers === 'front' ? RAIN_FRONT_LAYER : rainDepth(i, count, seed)
      const position =
        layers === 'front'
          ? Math.min(
              1,
              Math.max(
                0,
                (i + 0.5 + (noise(seed + i + 17) - 0.5) * scatter * 2) / count
              )
            )
          : depth === RAIN_FRONT_LAYER
            ? i % 2
              ? 0.88 + 0.11 * noise(seed + i + 3)
              : 0.01 + 0.1 * noise(seed + i + 3)
            : 0.02 + noise(seed + i + 17) * 0.96
      return {
        depth,
        position,
        phase: noise(seed + i + 71),
        speed: 0.84 + noise(seed + i + 31) * 0.34,
        rows: 9 + Math.floor(noise(seed + i + 9) * 8)
      }
    })
    columnsByCount.set(count, columns)
    return columns
  }

  function drawChar(
    ctx: CanvasRenderingContext2D,
    id: number,
    row: number,
    x: number,
    y: number,
    box: number
  ) {
    ctx.drawImage(
      atlas,
      id * RAIN_ATLAS_CELL,
      row * RAIN_ATLAS_CELL,
      RAIN_ATLAS_CELL,
      RAIN_ATLAS_CELL,
      Math.round(x),
      Math.round(y),
      box,
      box
    )
  }

  function layout(_host?: HTMLElement, _accepts?: (el: Element | null) => boolean) {
    // The field is continuous rather than a per-panel section. Each entry owns
    // its own destination clip and never mutates another surface's geometry.
  }

  /**
   * Paint already-sampled falling columns without allocating a second atlas or
   * measuring text. This is intentionally state-free: the pointer gesture owns
   * birth times, sample caps and lifetime; the painter owns the shared glyph,
   * 11 CSS px cell, colour, head/tail fade, mutation and halo.
   */
  function paintMotes(
    ctx: CanvasRenderingContext2D,
    motes: readonly RainMote[],
    view: RainMoteView = {}
  ) {
    if (!motes.length) return
    const overall = Math.max(0, Math.min(1, view.alpha ?? 1))
    if (overall === 0) return
    const originX = view.originX ?? 0
    const originY = view.originY ?? 0
    const clip = view.clip
    const glow = view.glow
    const box = RAIN_FRONT_BOX
    ctx.save()
    if (clip) {
      ctx.beginPath()
      ctx.rect(clip.x, clip.y, clip.width, clip.height)
      ctx.clip()
    }
    ctx.textAlign = 'left'
    ctx.textBaseline = 'top'
    for (let m = 0; m < motes.length; m++) {
      const mote = motes[m]
      const age = Math.max(0, mote.age)
      const life = mote.life !== undefined && mote.life > 0 ? mote.life : Number.POSITIVE_INFINITY
      const remain = 1 - age / life
      if (remain <= 0) continue
      const moteAlpha = Math.max(0, Math.min(1, mote.alpha ?? 1))
      if (moteAlpha <= 0) continue
      // Fade only in the last quarter of the life, so an expired trail never
      // disappears as a hard edge while it is still above the viewport.
      const fadeIn = mote.fadeIn !== undefined && mote.fadeIn > 0 ? mote.fadeIn : 0
      const entry = fadeIn > 0 ? Math.min(1, age / fadeIn) : 1
      const entryFade = entry * entry * (3 - 2 * entry)
      const lifeFade =
        Math.min(1, Math.max(0, remain / 0.25)) * moteAlpha * entryFade
      if (lifeFade <= 0.004) continue
      const speed = Math.max(0.1, mote.speed ?? 1) * speedMultiplier
      const rows = Math.max(1, Math.min(12, Math.round(mote.rows ?? 6)))
      const headY = mote.y + age * RAIN_SPEEDS[RAIN_FRONT_LAYER] * speed
      const mutateRate = 0.14 + 0.34 * noise(mote.seed * 0.37 + 5)
      for (let j = 0; j < rows; j++) {
        const localY = headY - j * (box + 2)
        // A pointer column only exists from its own local generation top.
        // Tail rows above `mote.y` stay hidden until the falling head has
        // carried them down past that edge. The head halo is drawn separately
        // and may keep its intentional sub-pixel/radius overflow.
        if (localY < mote.y) continue
        const canvasX = Math.round(originX + mote.x)
        const canvasY = Math.round(originY + localY)
        if (
          clip &&
          (canvasX < clip.x ||
            canvasX + box > clip.x + clip.width ||
            canvasY < clip.y ||
            canvasY + box > clip.y + clip.height)
        )
          continue
        const tailFade = (1 - j / rows) ** 1.85
        const mutatePhase = Math.floor(age / mutateRate + noise(mote.seed + j * 3))
        const flash = noise(mutatePhase * 17 + mote.seed + j * 11) < 0.14 ? 0.28 : 0
        const inkAlpha = Math.min(0.92, (RAIN_ALPHAS[RAIN_FRONT_LAYER] + flash) * tailFade * (j === 0 ? 1.55 : 1))
        if (j === 0 && inkAlpha > 0.12 && haloBrush && glow) {
          // The bloom lives only on the additive glow canvas. Overlaps remain
          // source-over *inside* that layer, so a dense press accumulates at
          // most the authored light theme tint instead of clipping to white;
          // the layer itself is what the host blends with CSS `screen`.
          const radius = box * 2.3
          glow.save()
          glow.globalAlpha = Math.min(0.26, inkAlpha * 0.35) * overall * lifeFade
          glow.drawImage(
            halo,
            canvasX + box * 0.5 - radius,
            canvasY + box * 0.5 - radius,
            radius * 2,
            radius * 2
          )
          glow.restore()
        }
        // Prism keeps its authored scan-line glitch; other styles stay still.
        const glitch =
          recipe.style === 'prism' && (age * 10 + noise(mote.seed) * 3) % 5.1 < 0.085
            ? mote.seed % 2
              ? 4
              : -4
            : 0
        const seedValue =
          mote.seed * 7919 +
          j * 71 +
          (j === 0 ? Math.floor((headY - mote.y) / (box + 2)) : mutatePhase)
        ctx.globalAlpha = Math.min(1, inkAlpha * overall * lifeFade)
        drawChar(ctx, rainStamp(seedValue), j === 0 ? 2 : flash > 0 ? 1 : 0, canvasX + glitch, canvasY, box)
      }
    }
    ctx.restore()
  }

  function paint(
    ctx: CanvasRenderingContext2D,
    t: number,
    w: number,
    h: number,
    mx = Number.NEGATIVE_INFINITY,
    my = Number.NEGATIVE_INFINITY,
    view: RainPaintView = {}
  ) {
    if (w <= 0 || h <= 0) return
    const count =
      columnOverride ?? rainColumnCount(density, direction === 'down' || direction === 'up' ? w : h, layers)
    if (!count) return
    const columns = columnsFor(count)
    const vertical = direction === 'down' || direction === 'up'
    const reverse = direction === 'left' || direction === 'up'
    const originX = view.originX ?? 0
    const originY = view.originY ?? 0
    const overall = Math.max(0, Math.min(1, view.alpha ?? 1))
    if (overall === 0) return
    const clip = view.clip
    ctx.save()
    if (clip) {
      ctx.beginPath()
      ctx.rect(clip.x, clip.y, clip.width, clip.height)
      ctx.clip()
    }
    ctx.textAlign = 'left'
    ctx.textBaseline = 'top'
    for (let i = 0; i < columns.length; i++) {
      const c = columns[i]
      const box = layers === 'front' ? RAIN_FRONT_BOX : RAIN_BOXES[c.depth]
      const along = vertical ? h : w
      const travel = along + c.rows * (box + 2) + 40
      const lane = c.position * (vertical ? w : h)
      // Horizontal entries must keep the shared 16 px glyph inside a short HUD
      // or bar. Clamp the lane, never the glyph size.
      const laneCenter = vertical
        ? lane
        : Math.min(h - box * 0.5, Math.max(box * 0.5, lane))
      // Several independent streams may share one track/column. Their heads and
      // speeds are phase-scattered, so a dense HUD/game-bar/launch field never
      // becomes one neat row of aligned heads.
      for (let stream = 0; stream < streamCount; stream++) {
        const streamPhase =
          streamCount === 1
            ? c.phase
            : frac(
                c.phase +
                  (stream + 0.5 + (noise(seed + i * 53 + stream * 19) - 0.5) * 0.7) /
                    streamCount
              )
        const streamSpeed =
          streamCount === 1 ? 1 : 0.74 + noise(seed + i * 67 + stream * 23) * 0.52
        const distance =
          (streamPhase * travel +
            t * RAIN_SPEEDS[c.depth] * c.speed * streamSpeed * speedMultiplier) %
          travel
        // `left` and `up` are the reverse axes of `right` and `down`: both draw
        // the same glyph stream, but the leading head and its tail travel
        // toward the opposite edge. For `up` the head starts below the surface
        // and its tail follows below the head, so neither edge is clipped by the
        // old top-edge generation limit.
        const head = reverse ? along + 14 - box - distance : distance - 14
        for (let j = 0; j < c.rows; j++) {
          const alongPos = reverse ? head + j * (box + 2) : head - j * (box + 2)
          const canvasX = Math.round(originX + (vertical ? lane : alongPos))
          const canvasY = Math.round(
            originY + (vertical ? alongPos : laneCenter - box * 0.5)
          )
          if (
            clip &&
            (canvasX < clip.x ||
              canvasX + box > clip.x + clip.width ||
              canvasY < clip.y ||
              canvasY + box > clip.y + clip.height)
          )
            continue
          if (vertical && (canvasY < -box || canvasY > h)) continue
          if (!vertical && (canvasX < -box || canvasX > w)) continue
          const near = recipe.spotlight
            ? Math.max(0, 1 - Math.hypot(mx - (canvasX + box * 0.5), my - (canvasY + box * 0.5)) / 128)
            : 0
          const tailFade = (1 - j / c.rows) ** 1.85
          const mutateInterval = 0.14 + 0.34 * noise(i * 13 + j * 5 + stream * 7)
          const mutatePhase = Math.floor(t / mutateInterval + noise(i * 7 + j + stream * 3))
          const mutatingFlash = noise(mutatePhase * 17 + i + stream * 11) < 0.14 ? 0.28 : 0
          const inkAlpha = Math.min(
            0.92,
            (RAIN_ALPHAS[c.depth] + 0.48 * near + mutatingFlash) * tailFade * (j === 0 ? 1.55 : 1)
          )
          if (j === 0 && inkAlpha > 0.12 && haloBrush) {
            const radius = box * 2.3
            ctx.globalAlpha = Math.min(0.55, inkAlpha * 0.5) * overall
            ctx.drawImage(
              halo,
              canvasX + box * 0.5 - radius,
              canvasY + box * 0.5 - radius,
              radius * 2,
              radius * 2
            )
          }
          const glitch =
            recipe.style === 'prism' && (t + c.phase * 0.37) % 5.1 < 0.085 ? (i % 2 ? 4 : -4) : 0
          const seedValue =
            seed * 7919 +
            i * 199 +
            j * 71 +
            stream * 1319 +
            (j === 0 ? Math.floor(distance / (box + 2)) : mutatePhase)
          ctx.globalAlpha = Math.min(1, inkAlpha * overall)
          drawChar(
            ctx,
            rainStamp(seedValue),
            j === 0 ? 2 : near > 0.25 || mutatingFlash > 0 ? 1 : 0,
            canvasX + (vertical ? glitch : 0),
            canvasY + (vertical ? 0 : glitch),
            box
          )
        }
      }
    }
    ctx.restore()
  }

  return { paint, paintMotes, layout }
}

/**
 * Signal Deck ambience: the original multi-glyph falling data rain in the
 * theme colour. This wrapper keeps the existing scene call site unchanged while
 * all four entry points use the same painter above.
 */
export function signalField(style: Style, color: string, spotlight: boolean, density: number) {
  return createRainField({
    style,
    color,
    spotlight,
    density,
    direction: 'down',
    layers: 'depths'
  })
}
