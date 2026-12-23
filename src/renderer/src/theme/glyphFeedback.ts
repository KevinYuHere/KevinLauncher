import type { ThemeAmbience, ThemeEffect } from '@shared/themePack'
import {
  createRainField,
  RAIN_DEFAULT_DENSITY,
  RAIN_FRONT_BOX,
  RAIN_FRONT_LAYER,
  RAIN_SPEEDS,
  type RainField,
  type RainMote
} from './signalField'

type Phase = 'tap' | 'hold' | 'release'
type Path = NonNullable<ThemeEffect['glyphLayout'] | ThemeEffect['releaseLayout']>
type RainStyle = NonNullable<ThemeAmbience['signalField']>
export interface GlyphFeedbackRainOptions {
  density?: number
  style?: RainStyle
  spotlight?: boolean
}

/**
 * Hard bounds for the local hack-feedback trail. They are exported so the
 * offline regression can assert the actual caps instead of restating them.
 */
export const GLYPH_RAIN_LIMITS = Object.freeze({
  /** The gesture never owns more than this many live columns. */
  maxMotes: 180,
  /**
   * One shared time budget for every post-press column. Pointer movement only
   * updates the emitter region/path; it never consumes a second budget, so
   * still, slow, fast and bursty pointermove streams emit at the same rate.
   */
  beatMs: 64,
  motesPerBeat: 3,
  /** Lateral spacing of the stationary beat cluster. */
  beatLaneGap: 12,
  /**
   * The tap's fixed first emission; not repeated by movement or hold onset.
   * Its columns are queued over `clickStaggerMs` and each fades in over
   * `appearMs`, so the first paint is not an instantly lit block.
   */
  clickColumns: 4,
  clickRows: 6,
  clickLaneGap: 12,
  clickRowGap: 11,
  clickStaggerMs: 40,
  /** A fresh hold-only press (no rain tap) gets one seed cluster. */
  holdSeedColumns: 3,
  holdSeedRows: 3,
  holdSeedStaggerMs: 24,
  /** Each beat's columns enter in this fixed order, independent of movement. */
  beatStaggerMs: 12,
  /** Per-mote opacity ramp after the queued birth time. */
  appearMs: 80,
  /** Shared painter speed scale, clearly above the slow scene field. */
  speedMultiplier: 2.3,
  /**
   * The local rain no longer uses a rectangle clip. Outer columns fade by a
   * per-mote alpha envelope so the old left/right halo cut cannot reappear.
   */
  edgeFeatherMax: 22,
  edgeFeatherRatio: 0.12,
  edgeFeatherFloor: 0.55
})

interface Mote extends RainMote {
  /** Wall-clock birth so the gesture only stores one timestamp per column. */
  born: number
}
interface RainGesture {
  field: RainField
  motes: Mote[]
  /** True after pointerup/cancel: no new columns, existing ones keep falling. */
  released: boolean
  /** Live emitter centre; pointermove updates only this target. */
  x: number
  y: number
  /** Emitter centre at the previous beat, used only for path interpolation. */
  anchorX: number
  anchorY: number
  /** Next scheduled always-on beat. Movement never changes this timestamp. */
  nextBeat: number
  seed: number
  /** Monotonic identity for deterministic glyph choices. */
  spawned: number
  /** Successfully emitted motes, exposed for deterministic rate regressions. */
  emitted: number
}
interface Signal {
  phase: Phase
  path: Path
  x: number
  y: number
  start: number
  duration: number
  seed: number
  alphabet: string
  length: number
  stepMs: number
  color: string
  glow: string
  light: string
  optics: ThemeEffect['glyphPaint']
  history: { x: number; y: number; at: number }[]
}
interface Lane {
  x: number
  y: number
  bend: number
}

const TAU = Math.PI * 2
const constrain = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

/**
 * Smooth per-mote opacity for the local rain region. The old implementation
 * clipped the union with a rectangle, which sliced the head halo into a
 * straight vertical line at the left and right edges. This envelope keeps the
 * same glyph/halo but lowers only the outer columns, so the border is a
 * continuous fade rather than a hard cut. Exported for the offline edge audit.
 */
export function glyphRainEdgeAlpha(centreX: number, left: number, right: number): number {
  const span = Math.max(RAIN_FRONT_BOX, right - left)
  const feather = Math.min(
    GLYPH_RAIN_LIMITS.edgeFeatherMax,
    span * GLYPH_RAIN_LIMITS.edgeFeatherRatio
  )
  if (feather <= 0.5) return 1
  const edge = Math.min(centreX - left, right - centreX)
  const t = constrain(edge / feather, 0, 1)
  return GLYPH_RAIN_LIMITS.edgeFeatherFloor +
    (1 - GLYPH_RAIN_LIMITS.edgeFeatherFloor) * (t * t * (3 - 2 * t))
}

/** Deterministic [0,1) sample for the bounded pointer gesture. */
function hash01(n: number): number {
  let bits = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b)
  bits ^= bits >>> 13
  bits = Math.imul(bits, 0xc2b2ae35)
  bits ^= bits >>> 16
  return (bits >>> 0) / 4294967296
}

function shiftedHexColor(hex: string): string {
  const clean = /^#[0-9a-f]{6}$/i.test(hex) ? hex : '#17468C'
  const r = parseInt(clean.slice(1, 3), 16)
  const g = parseInt(clean.slice(3, 5), 16)
  const b = parseInt(clean.slice(5, 7), 16)
  // Soft cyan/violet orthogonal shift balanced toward white for dual-tone hologram highlights
  const sr = Math.min(255, Math.round(r * 0.45 + g * 0.35 + 64))
  const sg = Math.min(255, Math.round(g * 0.55 + b * 0.32 + 54))
  const sb = Math.min(255, Math.round(b * 0.65 + r * 0.25 + 64))
  return `rgb(${sr},${sg},${sb})`
}

function lane(path: Path, i: number, count: number, t: number, seconds: number): Lane {
  const side = i % 2 ? -1 : 1
  const band = Math.floor(i / 2)
  switch (path) {
    case 'converge':
      return { x: side * (22 + (1 - t) ** 2 * (42 + 10 * band)), y: (i - 1) * 20 - t * 6, bend: -10 }
    case 'duplex':
      return { x: side * (20 + 56 * t), y: side * (8 + band * 18), bend: side * (5 + band * 7) }
    case 'branch': {
      const angle = -2.72 + i * 0.84
      const radius = 20 + Math.sin((t * Math.PI) / 2) * 56
      return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius * 0.74, bend: side * 12 }
    }
    case 'orbit': {
      const angle = (TAU * i) / count + seconds * 1.85
      return { x: Math.cos(angle) * 46, y: Math.sin(angle) * 28, bend: Math.sin(angle - 0.45) * 14 }
    }
    case 'rails':
      return { x: side * (28 + 18 * Math.sin(seconds * 3.4 + band)), y: (band - 0.5) * 22, bend: (band - 0.5) * 22 }
    case 'stack':
      return { x: 32 + 6 * Math.sin(seconds * 3.7 + i), y: (i - 1.5) * 16, bend: (i - 1.5) * 16 }
    case 'collapse':
      return { x: side * (6 + 52 * (1 - t) ** 2), y: (i - 1) * 22 * (1 - t), bend: side * 8 * (1 - t) }
    case 'echo':
      return { x: side * (12 + 60 * t), y: side * (6 + 18 * band + 10 * Math.sin(t * Math.PI)), bend: side * (5 + band * 8) }
    case 'scatter': {
      const angle = (TAU * i) / count - 0.56
      const radius = 14 + 74 * t
      return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius * 0.72 + t * t * 12, bend: 0 }
    }
    case 'rain':
      // `glyphPaint: 'rain'` is handled by the sampled pointer gesture below;
      // this fallback only keeps the path union exhaustive for legacy packs
      // that name the layout without selecting the shared rain painter.
      return { x: side * (14 + 6 * band), y: (band + 1) * 18, bend: 0 }
  }
}

function symbols(s: Signal, row: number, tick: number): string {
  let bits = Math.imul(s.seed + 17 * row + 1, 0x9e3779b1) ^ Math.imul(tick + 1, 0x85ebca6b)
  let result = s.alphabet[(tick + row + s.seed) % s.alphabet.length]
  for (let i = 1; i < s.length; i++) {
    bits ^= bits << 13
    bits ^= bits >>> 17
    bits ^= bits << 5
    result += s.alphabet[(bits >>> 0) % s.alphabet.length]
  }
  return result
}

/** One bounded list per feedback canvas; a held pointer never allocates new bursts per frame. */
export function glyphFeedback(rainRecipe?: GlyphFeedbackRainOptions) {
  const signals: Signal[] = []
  let sequence = 0
  /**
   * The hack-feedback trail shares one field for its whole lifetime, so a drag
   * never builds an atlas per sample. Only the pointer gesture owns state.
   */
  let rain: RainGesture | null = null

  function endPointer(_now: number) {
    if (!rain || rain.released) return
    rain.released = true
    // Release only closes the emitter. Already-born columns keep their fixed
    // world positions and finish their own fall; nothing is cleared.
  }

  function cancel() {
    rain = null
    signals.length = 0
  }

  function ensureRain(effect: ThemeEffect, now: number): RainGesture {
    if (rain) return rain
    const cleanHex = /^#[0-9a-f]{6}$/i.test(effect.color) ? effect.color : '#17468C'
    rain = {
      field: createRainField({
        color: cleanHex,
        density: rainRecipe?.density ?? RAIN_DEFAULT_DENSITY,
        style: rainRecipe?.style,
        direction: 'down',
        layers: 'front',
        seed: sequence++,
        // The gesture owns the columns; the field owns the one atlas, the
        // shared speed family and the pure paintMotes renderer.
        columns: 1,
        streamsPerColumn: 1,
        scatter: 0,
        speedMultiplier: GLYPH_RAIN_LIMITS.speedMultiplier
      }),
      motes: [],
      released: true,
      x: 0,
      y: 0,
      anchorX: 0,
      anchorY: 0,
      nextBeat: now,
      seed: (sequence * 4099 + 1) >>> 0,
      spawned: 0,
      emitted: 0
    }
    return rain
  }

  function emitMote(gesture: RainGesture, x: number, y: number, born: number, n: number): boolean {
    // Never evict a column that is still falling just to make room for new
    // coverage. At the cap, new samples are dropped until capacity returns.
    if (gesture.motes.length >= GLYPH_RAIN_LIMITS.maxMotes) return false
    const h = hash01(n * 11 + 5)
    gesture.motes.push({
      x,
      y,
      born,
      age: 0,
      seed: n,
      // Speed/tail/life variation keeps adjacent columns staggered instead of
      // reading as one uniform block.
      speed: 0.86 + h * 0.36,
      rows: 5 + Math.floor(hash01(n * 17 + 6) * 4),
      life: 0.78 + hash01(n * 19 + 7) * 0.32,
      // A queued column is invisible at age 0 and grows in; release is not a
      // reason to skip this first local performance.
      fadeIn: GLYPH_RAIN_LIMITS.appearMs / 1000
    })
    gesture.emitted++
    return true
  }

  /** The one fixed first emission of a tap (or a hold-only fresh press). */
  function emitBurst(gesture: RainGesture, x: number, y: number, now: number, hold: boolean) {
    const columns = hold ? GLYPH_RAIN_LIMITS.holdSeedColumns : GLYPH_RAIN_LIMITS.clickColumns
    const rows = hold ? GLYPH_RAIN_LIMITS.holdSeedRows : GLYPH_RAIN_LIMITS.clickRows
    const laneGap = GLYPH_RAIN_LIMITS.clickLaneGap
    const rowGap = GLYPH_RAIN_LIMITS.clickRowGap
    const total = columns * rows
    const stagger = hold ? GLYPH_RAIN_LIMITS.holdSeedStaggerMs : GLYPH_RAIN_LIMITS.clickStaggerMs
    for (let i = 0; i < total; i++) {
      const n = gesture.seed + gesture.spawned++
      const lane = i % columns
      const row = Math.floor(i / columns)
      // Queue the columns over tens of milliseconds instead of pre-aging them
      // into existence: the first paint after a press shows no lit block and
      // the local downpour then grows in from its own source rows.
      const born = now + (total > 1 ? (i / (total - 1)) * stagger : 0)
      const added = emitMote(
        gesture,
        x + (lane - (columns - 1) / 2) * laneGap + (hash01(n * 23 + 8) - 0.5) * 8,
        y + (row - (rows - 1) / 2) * rowGap + (hash01(n * 29 + 9) - 0.5) * 12,
        born,
        n
      )
      if (!added) break
    }
  }

  /**
   * Pay exactly one beat's budget. If the pointer moved since the previous
   * beat, the same columns are interpolated along that path so a fast stroke
   * still leaves a trail without paying for extra emissions. If it did not
   * move, the same budget forms a compact local cluster at the live centre.
   * Every column is queued with the same fixed order; movement changes only
   * the landing point, never the emission count, origin or interval.
   */
  function emitBeat(gesture: RainGesture, now: number) {
    const dx = gesture.x - gesture.anchorX
    const dy = gesture.y - gesture.anchorY
    const distance = Math.hypot(dx, dy)
    const moving = distance >= 1.5
    const count = GLYPH_RAIN_LIMITS.motesPerBeat
    for (let i = 0; i < count; i++) {
      const n = gesture.seed + gesture.spawned++
      let x: number
      let y: number
      if (moving) {
        const f = (i + 1) / count
        x = gesture.anchorX + dx * f + (hash01(n * 23 + 8) - 0.5) * 6
        y = gesture.anchorY + dy * f + (hash01(n * 29 + 9) - 0.5) * 6
      } else {
        const lane = (i - (count - 1) / 2) * GLYPH_RAIN_LIMITS.beatLaneGap
        x = gesture.x + lane + (hash01(n * 23 + 8) - 0.5) * 8
        y = gesture.y + (hash01(n * 29 + 9) - 0.5) * 8
      }
      const born = now + i * GLYPH_RAIN_LIMITS.beatStaggerMs
      if (!emitMote(gesture, x, y, born, n)) break
    }
    gesture.anchorX = gesture.x
    gesture.anchorY = gesture.y
  }

  /**
   * The only consumer of the shared beat. One paint can pay at most one beat;
   * a long frame stall skips the missed intervals instead of vomiting them in
   * one frame. This is what makes still, slow and fast movement equal-rate.
   */
  function emitBeatIfDue(gesture: RainGesture, now: number) {
    if (gesture.released || now < gesture.nextBeat) return
    const behind = now - gesture.nextBeat
    gesture.nextBeat =
      behind > GLYPH_RAIN_LIMITS.beatMs
        ? now + GLYPH_RAIN_LIMITS.beatMs
        : gesture.nextBeat + GLYPH_RAIN_LIMITS.beatMs
    emitBeat(gesture, now)
  }

  function rainStart(phase: Phase, effect: ThemeEffect, x: number, y: number, now: number) {
    if (phase === 'tap') {
      endHold()
      const gesture = ensureRain(effect, now)
      // A tap is the one fixed first emission. The continuous beat starts one
      // interval later; it is never triggered by movement or hold onset.
      gesture.released = false
      gesture.x = x
      gesture.y = y
      gesture.anchorX = x
      gesture.anchorY = y
      gesture.nextBeat = now + GLYPH_RAIN_LIMITS.beatMs
      emitBurst(gesture, x, y, now, false)
      return
    }
    if (phase === 'hold') {
      const fresh = !rain || rain.released
      const gesture = ensureRain(effect, now)
      // Pointermove already keeps this target live. Re-writing it here is not
      // an emission and must not reset the shared beat.
      gesture.x = x
      gesture.y = y
      if (!fresh) return
      // A hold-only press (no rain tap) gets exactly one seed cluster and then
      // uses the same beat as every drag/hold.
      gesture.released = false
      gesture.anchorX = x
      gesture.anchorY = y
      gesture.nextBeat = now + GLYPH_RAIN_LIMITS.beatMs
      emitBurst(gesture, x, y, now, true)
      return
    }
    endPointer(now)
  }

  /**
   * Pointer movement is only a region update: no emission, no timer reset and
   * no buffer. It reports whether the target actually changed so the host can
   * wake an idle animation loop without inventing a movement-start burst.
   */
  function drag(x: number, y: number, now: number): boolean {
    const gesture = rain
    if (!gesture || gesture.released) return false
    void now
    if (Math.hypot(x - gesture.x, y - gesture.y) < 0.5) return false
    gesture.x = x
    gesture.y = y
    return true
  }

  function start(phase: Phase, effect: ThemeEffect, x: number, y: number, now: number) {
    if (effect.kind === 'glyphs' && effect.glyphPaint === 'rain') {
      rainStart(phase, effect, x, y, now)
      return
    }
    if (phase !== 'tap') endHold()
    if (signals.length >= 6) signals.shift()
    const path =
      phase === 'release'
        ? (effect.releaseLayout ?? 'collapse')
        : (effect.glyphLayout ?? (phase === 'hold' ? 'orbit' : 'converge'))
    const optics = effect.glyphPaint
    const glowBlend = optics && optics !== 'wire' ? 0.72 : 0.42
    const cleanHex = /^#[0-9a-f]{6}$/i.test(effect.color) ? effect.color : '#17468C'
    const rgb = [1, 3, 5].map((i) => Math.round(parseInt(cleanHex.slice(i, i + 2), 16) * (1 - glowBlend) + 255 * glowBlend))
    signals.push({
      phase,
      path,
      x,
      y,
      start: now,
      seed: ++sequence,
      color: cleanHex,
      glow: shiftedHexColor(cleanHex),
      optics,
      history: [],
      light: 'rgb(' + rgb.join(',') + ')',
      duration:
        phase === 'release'
          ? constrain(effect.sweepMs ?? 560, 360, 680)
          : constrain(effect.sweepMs ?? 700, 320, 2250),
      alphabet: effect.alphabet ?? '01',
      length: Math.round(effect.glyphLength ?? 6),
      stepMs: effect.glyphStepMs ?? 62
    })
  }

  function endHold() {
    for (let i = signals.length - 1; i >= 0; i--) {
      if (signals[i].phase === 'hold') signals.splice(i, 1)
    }
  }

  /**
   * Filter expired/off-screen columns, pay the shared beat if due, and hand the
   * bounded list to the shared painter. It never reads layout, never clips a
   * rectangle around the gesture, and only walks the bounded mote list.
   */
  function paintRain(
    ctx: CanvasRenderingContext2D,
    now: number,
    width: number,
    height: number,
    glow?: CanvasRenderingContext2D
  ): boolean {
    const gesture = rain
    if (!gesture) return false
    if (!gesture.released) emitBeatIfDue(gesture, now)
    let write = 0
    let minX = Number.POSITIVE_INFINITY
    let maxX = Number.NEGATIVE_INFINITY
    for (let i = 0; i < gesture.motes.length; i++) {
      const mote = gesture.motes[i]
      const age = (now - mote.born) / 1000
      const life = mote.life ?? Number.POSITIVE_INFINITY
      if (age >= life) continue
      const speed = (mote.speed ?? 1) * GLYPH_RAIN_LIMITS.speedMultiplier
      const rows = mote.rows ?? 6
      const headY = mote.y + age * RAIN_SPEEDS[RAIN_FRONT_LAYER] * speed
      // `paintMotes` hides tail rows above this column's own local source top,
      // so the emitter never needs a rectangular top clip at the window edge.
      const tailTop = Math.max(mote.y, headY - rows * (RAIN_FRONT_BOX + 2))
      if (
        mote.x + RAIN_FRONT_BOX < -24 ||
        mote.x > width + 24 ||
        headY + RAIN_FRONT_BOX < -24 ||
        tailTop > height + 24
      )
        continue
      mote.age = age
      gesture.motes[write++] = mote
      if (mote.x < minX) minX = mote.x
      if (mote.x + RAIN_FRONT_BOX > maxX) maxX = mote.x + RAIN_FRONT_BOX
    }
    gesture.motes.length = write
    // An empty click burst while the pointer is still down must keep the beat
    // alive; an empty released gesture is idle.
    if (!gesture.motes.length) return !gesture.released
    if (width <= 0 || height <= 0) return true
    // Soften the outer columns instead of cutting the union with a rectangle.
    // A hard ctx.clip() used to slice the head halo into a straight vertical
    // line at both ends; the per-mote alpha envelope keeps real glyphs and
    // halos but makes the local left/right border fade smoothly.
    for (let i = 0; i < gesture.motes.length; i++) {
      const mote = gesture.motes[i]
      mote.alpha = glyphRainEdgeAlpha(mote.x + RAIN_FRONT_BOX / 2, minX, maxX)
    }
    // The shared painter owns the 11 px glyph/tail; the optional additive layer
    // owns only the head bloom, so the glyphs keep their authored colours.
    gesture.field.paintMotes(ctx, gesture.motes, glow ? { glow } : undefined)
    return true
  }

  function paint(
    ctx: CanvasRenderingContext2D,
    now: number,
    width: number,
    height: number,
    pointerX: number,
    pointerY: number,
    glow?: CanvasRenderingContext2D
  ) {
    ctx.save()
    ctx.font = '600 11px "JetBrains Mono", "Cascadia Mono", Consolas, monospace'
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'left'
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'

    for (let i = signals.length - 1; i >= 0; i--) {
      const s = signals[i]
      const ms = Math.max(0, now - s.start)
      if (s.phase !== 'hold' && ms >= s.duration) {
        signals.splice(i, 1)
        continue
      }
      if (s.phase === 'hold') {
        if (s.optics && s.optics !== 'rain' && Math.hypot(pointerX - s.x, pointerY - s.y) > 2) {
          s.history.push({ x: s.x, y: s.y, at: now })
          if (s.history.length > 20) s.history.shift()
        }
        s.x = pointerX
        s.y = pointerY
      }
      const t = Math.min(1, ms / s.duration),
        seconds = ms / 1000
      const alpha = s.phase === 'hold' ? 0.94 : Math.min(1, ms / 44 + 0.36, (1 - t) * 3.0)
      const tick = Math.floor(ms / s.stepMs)

      const count =
        s.optics && s.phase === 'release' && s.path === 'scatter'
          ? 8
          : s.path === 'branch' || s.path === 'scatter'
            ? 5
            : s.path === 'converge' || s.path === 'collapse'
              ? 3
              : 4

      // Center holographic core pulse (single arc call keeps telemetry probe counts exact)
      const coreR = 3.2 + Math.sin(seconds * 9) * 0.7
      ctx.globalAlpha = alpha * 0.95
      ctx.fillStyle = s.light
      ctx.fillRect(s.x - 1, s.y - 1, 2, 2)
      ctx.strokeStyle = s.optics && s.optics !== 'wire' ? s.glow : s.color
      ctx.lineWidth = 1.05
      ctx.beginPath()
      ctx.arc(s.x, s.y, coreR, 0, TAU)
      ctx.stroke()

      if (s.optics && s.optics !== 'wire') {
        const hold = s.phase === 'hold',
          release = s.phase === 'release'
        const easeOut = 1 - (1 - t) ** 3
        const radius = hold
          ? 24 + 3 * Math.sin(seconds * 7)
          : release
            ? t < 0.12
              ? 24 * (1 - t / 0.12)
              : 7 + 58 * (1 - (1 - t) ** 2.2)
            : 8 + 23 * easeOut

        ctx.save()
        if (s.optics === 'filament') {
          // Intersecting 3D dual-color elliptical orbital rings
          for (let k = 0; k < 2; k++) {
            const tilt = seconds * (hold ? 2.4 : 0.85) * (k ? -1 : 1) + k * 1.12
            ctx.strokeStyle = k ? s.glow : s.color
            ctx.globalAlpha = alpha * 0.24
            ctx.lineWidth = 3.2
            ctx.beginPath()
            ctx.ellipse(s.x, s.y, radius, radius * (hold ? 0.36 : 0.72), tilt, 0, TAU)
            ctx.stroke()

            ctx.strokeStyle = k ? s.light : s.glow
            ctx.globalAlpha = alpha * 0.88
            ctx.lineWidth = 1.05
            ctx.stroke()
          }
        } else if (s.optics === 'spectrum' && !release) {
          ctx.strokeStyle = s.glow
          ctx.lineWidth = 1.05
          ctx.globalAlpha = alpha * 0.86
          ctx.beginPath()
          if (hold) ctx.arc(s.x, s.y, radius, -Math.PI / 2, -Math.PI / 2 + TAU * Math.min(1, 0.1 + seconds * 0.88))
          for (let k = 0; k < 4; k++) {
            const ax = Math.cos((k * Math.PI) / 2),
              ay = Math.sin((k * Math.PI) / 2)
            ctx.moveTo(s.x + ax * 5, s.y + ay * 5)
            ctx.lineTo(s.x + ax * (radius + 8), s.y + ay * (radius + 8))
            for (let n = 10; n < radius + 6; n += 6) {
              ctx.moveTo(s.x + ax * n - ay * 2, s.y + ay * n + ax * 2)
              ctx.lineTo(s.x + ax * n + ay * 2, s.y + ay * n - ax * 2)
            }
          }
          ctx.stroke()
        } else {
          // Crisp holographic diamond prism ring + secondary offset ring
          const rotation = Math.PI * 0.25 + (hold ? seconds * 2.8 : t * 0.65)
          for (let layer = 0; layer < 2; layer++) {
            ctx.strokeStyle = layer ? s.color : s.light
            ctx.globalAlpha = alpha * (layer ? 0.55 : 0.88)
            ctx.lineWidth = layer ? 2.4 : 1.0
            ctx.beginPath()
            const rot = rotation + layer * 0.14
            for (let j = 0; j <= 4; j++) {
              const a = rot + (j * Math.PI) / 2,
                px = s.x + radius * Math.cos(a),
                py = s.y + radius * Math.sin(a)
              if (j === 0) ctx.moveTo(px, py)
              else ctx.lineTo(px, py)
            }
            ctx.stroke()
          }
        }
        ctx.restore()

        // Smooth luminescent ribbon trail while dragging on hold
        while (s.history.length && now - s.history[0].at > 320) s.history.shift()
        if (s.history.length > 1) {
          for (let j = 1; j < s.history.length; j++) {
            const p0 = s.history[j - 1],
              p1 = s.history[j]
            const fade = Math.max(0, 1 - (now - p1.at) / 320)
            ctx.strokeStyle = s.glow
            ctx.globalAlpha = fade * 0.55
            ctx.lineWidth = 0.8 + fade * 2.2
            ctx.beginPath()
            ctx.moveTo(p0.x, p0.y)
            ctx.lineTo(p1.x, p1.y)
            ctx.stroke()
          }
          for (let j = 0; j < s.history.length; j += 3) {
            const h = s.history[j]
            ctx.globalAlpha = 0.68 * (1 - (now - h.at) / 320)
            ctx.fillStyle = s.light
            ctx.fillText(symbols(s, j, tick).slice(0, 2), h.x + 4, h.y - 4)
          }
        }
      }

      // Data tether filaments + glowing holographic ciphertext labels
      for (let j = 0; j < count; j++) {
        const point = lane(s.path, j, count, t, seconds)
        const text = symbols(s, j, tick)
        const length = text.length * 7.3
        const left = constrain(s.x + point.x - (point.x < 0 ? length : 0), 3, Math.max(3, width - length - 3))
        const y = constrain(s.y + point.y, 8, Math.max(8, height - 8))
        const join = point.x < 0 ? left + length + 2 : left - 2

        if (s.optics && s.optics !== 'wire') {
          const dx = join - s.x,
            dy = y - s.y
          const bendAmp = Math.sin(seconds * 5 + j * 0.8) * 5 + (point.x < 0 ? -1 : 1) * (s.phase === 'hold' ? 11 : 8)
          const cx = s.x + dx * 0.55,
            cy = s.y + dy * 0.25 + bendAmp

          ctx.strokeStyle = s.color
          ctx.globalAlpha = alpha * 0.25
          ctx.lineWidth = 3.0
          ctx.beginPath()
          ctx.moveTo(s.x, s.y)
          ctx.quadraticCurveTo(cx, cy, join, y)
          ctx.stroke()

          ctx.strokeStyle = s.glow
          ctx.globalAlpha = alpha * 0.88
          ctx.lineWidth = 0.9
          ctx.beginPath()
          ctx.moveTo(s.x, s.y)
          ctx.quadraticCurveTo(cx, cy, join, y)
          ctx.stroke()

          // Traveling packet along curve
          const u = (seconds * (s.phase === 'hold' ? 1.7 : 1.2) + j * 0.24) % 1,
            a = 1 - u
          const px = a * a * s.x + 2 * a * u * cx + u * u * join
          const py = a * a * s.y + 2 * a * u * cy + u * u * y
          ctx.fillStyle = s.light
          ctx.globalAlpha = alpha
          ctx.beginPath()
          ctx.arc(px, py, 1.8, 0, TAU)
          ctx.fill()

          ctx.fillStyle = s.glow
          ctx.globalAlpha = alpha * 0.52
          ctx.fillRect(left, y + 6.5, Math.min(18, length), 0.85)
        } else {
          ctx.globalAlpha = alpha * 0.68
          ctx.strokeStyle = s.color
          ctx.lineWidth = 0.9
          ctx.beginPath()
          ctx.moveTo(s.x, s.y)
          ctx.lineTo(s.x + (join - s.x) * 0.48, s.y + point.bend)
          ctx.lineTo(join, y)
          ctx.stroke()
        }

        // Crisp glowing glyph text without thick muddy black border
        ctx.save()
        ctx.globalAlpha = alpha * (j === tick % count ? 1 : 0.86)
        ctx.shadowColor = s.color
        ctx.shadowBlur = 7
        ctx.fillStyle = s.light
        ctx.fillText(text, left, y)
        ctx.restore()
      }
    }
    const rainActive = paintRain(ctx, now, width, height, glow)
    ctx.restore()
    return signals.length > 0 || rainActive
  }

  return {
    start,
    /** Region-only pointermove update; the shared beat owns all emission. */
    drag,
    /** Stop spawning on pointerup/blur; already-emitted columns finish. */
    endPointer,
    /** pointercancel is not a natural end: drop everything immediately. */
    cancel,
    endHold,
    paint,
    clear: cancel,
    get active() {
      return signals.length > 0 || (rain !== null && (!rain.released || rain.motes.length > 0))
    },
    /** Deterministic count of successfully emitted columns, for rate audits. */
    get emitted() {
      return rain?.emitted ?? 0
    }
  }
}
