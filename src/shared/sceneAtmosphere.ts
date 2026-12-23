import { extensionEnabled } from './officialExtensions'
import { themeId } from './themeChoice'
import {
  offersThemeWork,
  themeAsset,
  type ThemeAmbience,
  type ThemePack,
  type ThemeRegistrySnapshot
} from './themePack'

/** Built-in launcher-level scene ambience. Never persisted as a theme choice. */
export const SCENE_ATMOSPHERE_NONE = 'none'
export const SCENE_ATMOSPHERE_SNOW = 'snow'

/** One selectable scene ambience. `snow` and `none` are host-owned. */
export interface SceneAtmosphereOption {
  id: string
  label: string
  description?: string
  recipe?: ThemeAmbience
  /** Resolved image URL for the falling particle sprite. */
  spriteUrl?: string
  pack?: ThemePack
}

const SNOWFLAKE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><defs><radialGradient id="fg" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#FFFFFF"/><stop offset="0.6" stop-color="#C8EEFF"/><stop offset="1" stop-color="#7ED8FF00"/></radialGradient></defs><circle cx="16" cy="16" r="6" fill="url(#fg)" opacity="0.45"/><g fill="none" stroke="#EAF8FF" stroke-width="1.05" stroke-linecap="round"><path transform="rotate(0 16 16)" d="M16 14V3 M16 10.5L13 8 M16 10.5L19 8 M16 6.8L14 5 M16 6.8L18 5"/><path transform="rotate(60 16 16)" d="M16 14V3 M16 10.5L13 8 M16 10.5L19 8 M16 6.8L14 5 M16 6.8L18 5"/><path transform="rotate(120 16 16)" d="M16 14V3 M16 10.5L13 8 M16 10.5L19 8 M16 6.8L14 5 M16 6.8L18 5"/><path transform="rotate(180 16 16)" d="M16 14V3 M16 10.5L13 8 M16 10.5L19 8 M16 6.8L14 5 M16 6.8L18 5"/><path transform="rotate(240 16 16)" d="M16 14V3 M16 10.5L13 8 M16 10.5L19 8 M16 6.8L14 5 M16 6.8L18 5"/><path transform="rotate(300 16 16)" d="M16 14V3 M16 10.5L13 8 M16 10.5L19 8 M16 6.8L14 5 M16 6.8L18 5"/></g><circle cx="16" cy="16" r="1.4" fill="#FFF7DE"/></svg>'

/**
 * The original built-in falling snow, kept as a host-owned launcher scene. It
 * keeps its original thickness and dynamic accumulation (matching the beta.5
 * ambience recipe) without any retired theme's material, HUD skin or effects.
 */
export const BUILTIN_SNOW_SPRITE =
  'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(SNOWFLAKE_SVG)

export const BUILTIN_SNOW: ThemeAmbience = {
  kind: 'snow',
  density: 52,
  depth: [50, 35, 15],
  gravity: 1,
  rotation: 1,
  twinkle: 0.28,
  swirl: 1,
  wind: 0.45,
  mouse: true,
  attachment: 'snow',
  accumulation: 'dynamic',
  thickness: 8,
  seconds: 45
}

const KIND_LABELS: Record<ThemeAmbience['kind'], string> = {
  snow: '下雪',
  petals: '花瓣',
  rain: '雨',
  fireflies: '萤火',
  stars: '星光',
  leaves: '落叶',
  digital: '码雨'
}

export const BUILTIN_SCENE_ATMOSPHERES: readonly SceneAtmosphereOption[] = [
  { id: SCENE_ATMOSPHERE_NONE, label: '无' },
  {
    id: SCENE_ATMOSPHERE_SNOW,
    label: '下雪',
    description: '三层飘雪与动态积雪，可随指针轻微扰动；不改变主题材质或 HUD',
    recipe: BUILTIN_SNOW,
    spriteUrl: BUILTIN_SNOW_SPRITE
  }
]

/** Any saved value that is not a built-in or a legal extension id is rejected. */
export function isSceneAtmosphereId(value: unknown): value is string {
  return value === SCENE_ATMOSPHERE_NONE || value === SCENE_ATMOSPHERE_SNOW || themeId(value)
}

/** A missing or unknown saved value always falls back to the host default. */
export function savedSceneAtmosphere(value: unknown): string {
  return isSceneAtmosphereId(value) ? value : SCENE_ATMOSPHERE_NONE
}

export function ambienceKindLabel(kind: ThemeAmbience['kind']): string {
  return KIND_LABELS[kind] ?? '氛围'
}

function packSceneAtmosphere(
  pack: ThemePack,
  state: ThemeRegistrySnapshot
): SceneAtmosphereOption | undefined {
  const recipe = pack.ambience
  if (!recipe || !extensionEnabled(state, pack.manifest.id) || !offersThemeWork(pack, 'ambience'))
    return undefined
  return {
    id: pack.manifest.id,
    // A package declares its public contribution name in ambience/<file>.json.
    // The generic kind fallback keeps older packages selectable.
    label: recipe.name?.trim() || ambienceKindLabel(recipe.kind),
    description: pack.manifest.name,
    recipe,
    spriteUrl: recipe.sprite
      ? themeAsset(pack.manifest.id, recipe.sprite, pack.assetRevision)
      : undefined,
    pack
  }
}

/**
 * The launcher's scene atmosphere list. Third-party and bundled extensions use
 * the same declaration path; there is no package-specific branch here.
 */
export function sceneAtmosphereOptions(
  state: ThemeRegistrySnapshot | null | undefined
): SceneAtmosphereOption[] {
  const options = [...BUILTIN_SCENE_ATMOSPHERES]
  if (!state || state.safe) return options
  for (const pack of state.packs) {
    const option = packSceneAtmosphere(pack, state)
    if (option) options.push(option)
  }
  return options
}

export function sceneAtmosphereOption(
  state: ThemeRegistrySnapshot | null | undefined,
  id: string | null | undefined
): SceneAtmosphereOption | undefined {
  if (!isSceneAtmosphereId(id)) return undefined
  return sceneAtmosphereOptions(state).find(option => option.id === id)
}

/**
 * The value the settings dropdown may display. An unavailable extension value
 * is not rewritten on disk; the effective selection is simply `none` until the
 * user picks something or the extension is enabled again.
 */
export function effectiveSceneAtmosphere(
  state: ThemeRegistrySnapshot | null | undefined,
  id: string | null | undefined
): string {
  return sceneAtmosphereOption(state, id)?.id ?? SCENE_ATMOSPHERE_NONE
}

/**
 * The single atmosphere layer to mount. Returning the `none` entry means the
 * caller must not create a canvas at all.
 */
export function resolveSceneAtmosphere(
  state: ThemeRegistrySnapshot | null | undefined,
  id: string | null | undefined
): SceneAtmosphereOption {
  return (
    sceneAtmosphereOption(state, id) ??
    BUILTIN_SCENE_ATMOSPHERES[0]
  )
}

/** A stable key for one mounted layer; changes only when the contribution changes. */
export function sceneAtmosphereKey(option: SceneAtmosphereOption): string {
  return [
    option.id,
    option.recipe?.kind ?? '',
    option.spriteUrl ? 'sprite' : 'plain'
  ].join('/')
}

/**
 * Lifecycle gate shared by the layer and its regression test. Only an active,
 * motion-allowed, non-empty selection may own a scene layer; everything else
 * must have torn the previous layer down.
 */
export function shouldMountSceneAtmosphere(
  active: boolean,
  reducedMotion: boolean,
  option: SceneAtmosphereOption
): boolean {
  return active && !reducedMotion && !!option.recipe
}

/** True for the host-owned entries, which are valid without any installed extension. */
export function isBuiltinSceneAtmosphere(id: string): boolean {
  return id === SCENE_ATMOSPHERE_NONE || id === SCENE_ATMOSPHERE_SNOW
}
