// Snow accumulation is a small deterministic field, not a rendering effect.
// A field is owned by a semantic ledge key and survives React remounts, page
// switches, window drags and repaints for the lifetime of the renderer. The
// profile is generated once per key so a ledge never reshuffles its silhouette
// when it is re-observed by the layout pass.
export type SnowFieldMode = 'static' | 'dynamic'

export interface SnowLobe {
  /** Centre as a fraction of the ledge width. */
  at: number
  /** Full width as a fraction of the ledge width. */
  width: number
  /** Hanging depth in CSS pixels before the control scale is applied. */
  depth: number
}

export interface SnowField {
  key: string
  mode: SnowFieldMode
  samples: number
  thickness: number
  /** Current visible height per sample, in CSS pixels. */
  heights: Float32Array
  /** Natural settled height per sample, in CSS pixels. */
  target: Float32Array
  /** Per-column growth multiplier keeps the accumulation uneven. */
  growth: Float32Array
  phase: number
  lobes: SnowLobe[]
}

const CACHE_LIMIT = 256
const fields = new Map<string, SnowField>()

function hash(text: string): number {
  let h = 2166136261 >>> 0
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function random(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function smoothstep(t: number): number {
  return t * t * (3 - 2 * t)
}

function clampSamples(samples: number): number {
  const n = Math.round(Number.isFinite(samples) ? samples : 32)
  return Math.max(12, Math.min(64, n))
}

function clampThickness(thickness: number): number {
  const value = Number.isFinite(thickness) ? thickness : 0
  return Math.max(0, Math.min(14, value))
}

function buildProfile(key: string, samples: number, thickness: number) {
  const next = random(hash(key))
  const phase = next() * Math.PI * 2
  // Five broad control points give each ledge its own thick side. Two small
  // waves break the interpolation into a less geometric, snow-like contour.
  const controls = Array.from({ length: 5 }, () => next())
  const target = new Float32Array(samples)
  const growth = new Float32Array(samples)
  for (let i = 0; i < samples; i++) {
    const t = samples <= 1 ? 0 : i / (samples - 1)
    const position = t * (controls.length - 1)
    const index = Math.min(controls.length - 2, Math.floor(position))
    const mix = smoothstep(position - index)
    const broad = controls[index] + (controls[index + 1] - controls[index]) * mix
    const fine =
      0.5 +
      0.5 *
        Math.sin(t * Math.PI * 2 * (2.1 + next() * 0.4) + phase) *
        Math.sin(t * Math.PI * 2 * (4.3 + next() * 0.5) + phase * 0.7)
    const drift = 0.06 * Math.sin(t * Math.PI * 2 * 0.8 + phase)
    const profile = Math.max(0, Math.min(1, broad * 0.72 + fine * 0.28 + drift))
    // The edge taper belongs to draw time (it depends on the current width),
    // so the field itself keeps a full, natural thickness across the ledge.
    target[i] = thickness * (0.56 + 0.46 * profile)
    growth[i] = 0.68 + next() * 0.64
  }
  const lobeCount = thickness > 0.6 ? (next() < 0.46 ? 2 : 1) : 0
  const lobes: SnowLobe[] = []
  for (let i = 0; i < lobeCount; i++) {
    lobes.push({
      at: 0.18 + next() * 0.64,
      width: 0.055 + next() * 0.075,
      depth: Math.min(3.6, thickness * (0.3 + next() * 0.45))
    })
  }
  return { phase, target, growth, lobes }
}

export function createSnowField(
  key: string,
  samples: number,
  thickness: number,
  mode: SnowFieldMode = 'dynamic'
): SnowField {
  const count = clampSamples(samples)
  const height = clampThickness(thickness)
  const profile = buildProfile(key, count, height)
  const heights = new Float32Array(profile.target.length)
  if (mode === 'static' || height <= 0) heights.set(profile.target)
  else {
    const next = random(hash(key + '/initial'))
    for (let i = 0; i < heights.length; i++)
      heights[i] = profile.target[i] * (0.14 + next() * 0.14)
  }
  return {
    key,
    mode,
    samples: count,
    thickness: height,
    heights,
    target: profile.target,
    growth: profile.growth,
    phase: profile.phase,
    lobes: profile.lobes
  }
}

function resample(source: Float32Array, count: number): Float32Array {
  const result = new Float32Array(count)
  if (!source.length) return result
  for (let i = 0; i < count; i++) {
    const position = count <= 1 ? 0 : (i / (count - 1)) * (source.length - 1)
    const left = Math.floor(position)
    const right = Math.min(source.length - 1, left + 1)
    const mix = position - left
    result[i] = source[left] + (source[right] - source[left]) * mix
  }
  return result
}

function trimFields() {
  while (fields.size > CACHE_LIMIT) {
    const oldest = fields.keys().next().value
    if (oldest === undefined) return
    fields.delete(oldest)
  }
}

/**
 * Acquire the persistent field for a semantic ledge. Re-acquiring the same key
 * after a remount restores the exact current heights rather than regenerating
 * a new random silhouette. Thickness changes rescale the same profile; sample
 * count changes resample it instead of replacing it.
 */
export function acquireSnowField(
  key: string,
  samples: number,
  thickness: number,
  mode: SnowFieldMode
): SnowField {
  const cached = fields.get(key)
  const count = clampSamples(samples)
  const height = clampThickness(thickness)
  if (cached && height > 0 && cached.thickness <= 0) {
    // A zero-thickness pass must not bake a permanently flat field.
    fields.delete(key)
    return acquireSnowField(key, count, height, mode)
  }
  if (cached) {
    if (cached.samples !== count) {
      cached.heights = resample(cached.heights, count)
      cached.target = resample(cached.target, count)
      cached.growth = resample(cached.growth, count)
      cached.samples = count
    }
    if (cached.thickness !== height) {
      const factor = cached.thickness > 0 ? height / cached.thickness : 0
      for (let i = 0; i < cached.heights.length; i++) {
        cached.heights[i] *= factor
        cached.target[i] *= factor
      }
      cached.thickness = height
    }
    cached.mode = mode
    if (mode === 'static') cached.heights.set(cached.target)
    // Refresh LRU order without changing identity.
    fields.delete(key)
    fields.set(key, cached)
    return cached
  }
  const field = createSnowField(key, count, height, mode)
  fields.set(key, field)
  trimFields()
  return field
}

/** Grow dynamic snow toward its natural per-column target. */
export function growSnow(field: SnowField, seconds: number, dt: number): boolean {
  if (field.mode !== 'dynamic' || field.thickness <= 0) return false
  const duration = Number.isFinite(seconds) ? seconds : 30
  const step = (field.thickness / Math.max(4, duration)) * Math.max(0, Math.min(0.3, dt))
  let changed = false
  for (let i = 0; i < field.heights.length; i++) {
    if (field.heights[i] >= field.target[i] - 0.001) continue
    field.heights[i] = Math.min(field.target[i], field.heights[i] + step * field.growth[i])
    changed = true
  }
  return changed
}

/** A flake landed on one column. Returns whether the visible profile changed. */
export function addSnowToColumn(field: SnowField, index: number, amount: number): boolean {
  const i = Math.max(0, Math.min(field.heights.length - 1, Math.round(index)))
  if (field.heights[i] >= field.thickness) return false
  field.heights[i] = Math.min(field.thickness, field.heights[i] + Math.max(0, amount))
  return true
}

/** A pointer dragged through a ledge knocks a little snow loose. */
export function shaveSnow(field: SnowField, index: number, radius = 2, retained = .35): boolean {
  let changed = false
  for (
    let i = Math.max(0, index - radius);
    i <= Math.min(field.heights.length - 1, index + radius);
    i++
  ) {
    if (field.heights[i] <= 0.01) continue
    field.heights[i] *= retained
    changed = true
  }
  return changed
}

export function snowPeak(field: SnowField): number {
  let peak = 0
  for (const height of field.heights) peak = Math.max(peak, height)
  return peak
}

/** Test/acceptance helper; production callers keep the cache for the session. */
export function clearSnowFields() {
  fields.clear()
}

export function snowFieldCacheSize(): number {
  return fields.size
}
