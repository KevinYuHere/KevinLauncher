import type { SceneAtmosphereOption } from '@shared/sceneAtmosphere'
import { OFFICIAL_SIGNAL_DECK } from '@shared/officialExtensions'
import { ambienceSurface } from './ambient'

const BRAND_COLOR = /^#[\da-f]{6}$/i
const validBrand = (value: string | null | undefined): value is string =>
  typeof value === 'string' && BRAND_COLOR.test(value)

/** Signal Deck's digital rain is the only scene contribution that is brand-driven. */
export function isBrandDrivenScene(option: SceneAtmosphereOption): boolean {
  return option.id === OFFICIAL_SIGNAL_DECK && option.recipe?.kind === 'digital'
}

/**
 * The application's explicit or wallpaper-extracted theme colour owns the
 * Signal Deck scene rain. Other contributions keep their authored colour, and
 * host snow is never retinted.
 */
export function sceneAtmosphereBrandColor(
  option: SceneAtmosphereOption,
  brand: string | null | undefined
): string | undefined {
  if (!isBrandDrivenScene(option) || !validBrand(brand)) return undefined
  return brand
}

/**
 * The brand already painted by the host for the current theme. Prefer the app
 * host (`.app`), where the theme palette scopes `--brand`, and fall back to the
 * document root. The stylesheet owns the native default (#3778e5), so this does
 * not hard-code a package fallback. Mirrors packRuntime's hostBrandColor while
 * retaining the palette-scoped brand.
 */
export function hostSceneBrand(): string | undefined {
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return undefined
  const host = document.querySelector?.('.app') ?? document.documentElement
  const value = getComputedStyle(host).getPropertyValue('--brand').trim()
  return validBrand(value) ? value : undefined
}

/**
 * Resolve one mounted scene colour: an explicit/auto app colour wins, otherwise
 * the current host brand (global theme palette or the centralized CSS default).
 * Both candidates are validated and only Signal Deck's digital rain is touched.
 */
export function resolveSceneAtmosphereColor(
  option: SceneAtmosphereOption,
  appBrand: string | null | undefined,
  hostBrand: string | null | undefined
): string | undefined {
  return sceneAtmosphereBrandColor(option, appBrand) ?? sceneAtmosphereBrandColor(option, hostBrand)
}

/**
 * Mount the one scene layer for a resolved contribution and return its
 * idempotent teardown. Kept separate from the React effect so the pause/resume
 * sequence can be exercised offline: pausing destroys the canvas and every
 * listener, and resuming creates exactly one fresh layer.
 */
export function mountSceneAtmosphere(
  option: SceneAtmosphereOption,
  color?: string | null
): () => void {
  if (!option.recipe) return () => undefined
  const brand = sceneAtmosphereBrandColor(option, color)
  const recipe = brand ? { ...option.recipe, color: brand } : option.recipe
  const root = document.documentElement
  root.dataset.sceneAtmosphere = option.id
  // The mounted recipe colour is observable so an offline regression can prove
  // that a scene switch did not silently fall back to the package's static ink.
  if (recipe.color) root.dataset.sceneAtmosphereColor = recipe.color
  else delete root.dataset.sceneAtmosphereColor
  const stop = ambienceSurface(document.body, recipe, undefined, true, option.spriteUrl)
  return () => {
    stop()
    if (root.dataset.sceneAtmosphere === option.id) {
      delete root.dataset.sceneAtmosphere
      delete root.dataset.sceneAtmosphereColor
    }
  }
}
