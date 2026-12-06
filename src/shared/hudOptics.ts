import type { RefractionFacet } from './themePack'

/** The launch shader and the HUD recipe share these defaults. */
export const DEFAULT_CRYSTAL_FROST = 0.18
export const DEFAULT_CRYSTAL_REFRACTION = 0.6
const MAX_NATIVE_OFFSET = 8

function bounded(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : fallback
}

/**
 * Build the native lens payload from the same facet planes the launch shader
 * uses. The native helper samples the real desktop/game pixels through the
 * OS Magnification API; this function only scales the declared displacement by
 * the shared refraction parameter and clamps it to the helper's contract.
 */
export function hudLensGeometry(
  facets: readonly RefractionFacet[] | undefined,
  refraction: number = DEFAULT_CRYSTAL_REFRACTION
): string {
  const scale = bounded(refraction, DEFAULT_CRYSTAL_REFRACTION) / DEFAULT_CRYSTAL_REFRACTION
  return (facets ?? [])
    .map((face) => {
      const offset = face.offset.map((value) =>
        Number(Math.max(-MAX_NATIVE_OFFSET, Math.min(MAX_NATIVE_OFFSET, value * scale)).toFixed(3))
      )
      const points = face.points.flatMap(([x, y]) => [Number(x.toFixed(4)), Number(y.toFixed(4))])
      return [...offset, ...points].join(',')
    })
    .join(';')
}

/**
 * A deterministic, uneven accumulation lip for the HUD's CSS snow. It is a
 * shape, not a bitmap: the same skin keeps the same lip while the user changes
 * its thickness, and the HUD never needs a baked illustration.
 */
export function hudSnowClip(id: string, _thickness: number): string {
  let state = 2166136261 >>> 0
  // Thickness changes the strip height, not the deterministic lip silhouette.
  const text = id
  for (let i = 0; i < text.length; i++) {
    state ^= text.charCodeAt(i)
    state = Math.imul(state, 16777619)
  }
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const points = ['0 0', '100% 0', '100% 12%']
  const samples = 16
  for (let i = samples - 1; i >= 1; i--) {
    const x = ((i / samples) * 100).toFixed(2)
    const lip = 18 + next() * 66
    const local = next() < 0.22 ? lip + 10 + next() * 10 : lip
    points.push(`${x}% ${Math.min(98, local).toFixed(1)}%`)
  }
  points.push('0 10%')
  return `polygon(${points.join(',')})`
}

export function crystalOptics(
  uniforms: Record<string, number | string | boolean>
): { frost: number; refraction: number } {
  const frost = typeof uniforms.u_custom_frost === 'number'
    ? bounded(uniforms.u_custom_frost, DEFAULT_CRYSTAL_FROST)
    : DEFAULT_CRYSTAL_FROST
  const refraction = typeof uniforms.u_custom_refraction === 'number'
    ? bounded(uniforms.u_custom_refraction, DEFAULT_CRYSTAL_REFRACTION)
    : DEFAULT_CRYSTAL_REFRACTION
  return { frost, refraction }
}
