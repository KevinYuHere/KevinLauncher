import type { GlassMaterial } from '@shared/types'

/**
 * Session-stable material texture geometry.
 *
 * The decorative texture must not move when React remounts a page, when a home
 * card is dragged, or when the main process sends a fresh-but-equal app object
 * over IPC. Its angle and tile origin are therefore derived from semantic keys
 * (app, view, material, home module) plus one random seed chosen when the
 * renderer starts. Nothing is read from the DOM: element identity, screen
 * coordinates, list indexes, drag state, scroll offsets and changing labels are
 * all deliberately absent from the identity.
 */

export interface MaterialTextureOffset {
  x: number
  y: number
}

export interface MaterialTextureSession {
  /** The fixed seed for this renderer session. */
  readonly seed: number
  /** Stable rotation (0-359°) of one material on one logical page. */
  angle(material: GlassMaterial, pageKey: string): number
  /** Stable tile origin of one surface in the page's texture field. */
  offset(material: GlassMaterial, pageKey: string, surfaceKey?: string): MaterialTextureOffset
}

/** Tile sizes used by `--glass-size` in main.css. */
export const TEXTURE_TILE_SIZE: Readonly<Partial<Record<GlassMaterial, number>>> = {
  mica: 140,
  starfrost: 360,
  astral: 900
}

/** FNV-1a: deterministic across runs, independent of object identity. */
export function hashTextureKey(value: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/** SplitMix32 finaliser: spreads similar keys over the whole 32-bit range. */
function mixTextureSeed(value: number): number {
  let hash = value >>> 0
  hash ^= hash >>> 16
  hash = Math.imul(hash, 0x21f0aaad)
  hash ^= hash >>> 15
  hash = Math.imul(hash, 0x735a2d97)
  hash ^= hash >>> 15
  return hash >>> 0
}

function derive(seed: number, ...parts: string[]): number {
  return mixTextureSeed(hashTextureKey(`${seed >>> 0}|${parts.join('|')}`))
}

/**
 * A logical page is identified by the app and the route only. App list order,
 * a module's drag position and remounts must not alter it.
 */
export function materialTexturePageKey(
  appId: string | null | undefined,
  view: string
): string {
  const stableApp = appId && appId.trim() ? appId.trim() : 'launcher'
  return `app:${stableApp}:${view}`
}

/** Home modules use their fixed semantic id, never their current list index. */
export function homeModuleTextureKey(moduleId: string): string {
  return `home-module:${moduleId}`
}

/** Build a deterministic texture field for one launch session. */
export function createMaterialTextureSession(seed: number): MaterialTextureSession {
  const fixedSeed = Number.isFinite(seed) ? Math.trunc(seed) >>> 0 : 0
  return {
    seed: fixedSeed,
    angle(material, pageKey) {
      return derive(fixedSeed, 'angle', material, pageKey) % 360
    },
    offset(material, pageKey, surfaceKey = 'page') {
      const tile = TEXTURE_TILE_SIZE[material]
      if (!tile) return { x: 0, y: 0 }
      const value = derive(fixedSeed, 'offset', material, pageKey, surfaceKey)
      return { x: value % tile, y: (value >>> 16) % tile }
    }
  }
}

/** One random seed per renderer launch. It is intentionally never persisted. */
export function createSessionSeed(random: () => number = Math.random): number {
  const value = random()
  const clamped = Number.isFinite(value) ? Math.min(0.9999999999999999, Math.max(0, value)) : 0
  return Math.floor(clamped * 0x100000000) >>> 0
}

export const materialTextureSession = createMaterialTextureSession(createSessionSeed())
