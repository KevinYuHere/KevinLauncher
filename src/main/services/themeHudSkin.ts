import { effectiveHudSkinId, resolveHudSkinConfig, type KevinHudFrame } from '@shared/kevinHud'
import { crystalOptics, hudSnowClip } from '@shared/hudOptics'
import { boundThemeValues,effectiveThemeAmbience,effectiveThemeParameterValue,nativeThemeParameters } from '@shared/themeParameters'
import { emptyModuleData, type ModuleData } from '@shared/themeModules'
import { hudSkinExtensions, type RegisteredHudSkin } from '@shared/hudSkinExtensions'
import { classicCatalog, effectiveClassicGlass, effectiveClassicMaterial } from '@shared/classicAppearance'
import { OFFICIAL_CLASSICS } from '@shared/officialExtensions'
import {
  DEFAULT_HUD_SKIN_ID,
  EMPTY_THEME_CHOICE,
  themeAsset,
  themeParameterKey,
  type ThemeRegistrySnapshot, type ThemeParamValue
} from '@shared/themePack'

let skins = new Map<string, RegisteredHudSkin>()
let activeLibrary: ThemeRegistrySnapshot | null = null
const listeners = new Set<(ids: ReadonlySet<string>) => void>()
export function onHudSkinsChanged(listener: (ids: ReadonlySet<string>) => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export function updateHudTheme(state: Pick<ThemeRegistrySnapshot, 'packs' | 'safe'> & Partial<Pick<ThemeRegistrySnapshot, 'choice'>>, modules: ModuleData = emptyModuleData()) {
  const next = new Map(hudSkinExtensions(state, modules).map(skin => [skin.pack.manifest.id, skin]))
  const changed = new Set<string>()
  const previousClassics = classicCatalog(activeLibrary)
  const previousParams = activeLibrary?.choice.params ?? {}
  activeLibrary = { warnings: [], choice: EMPTY_THEME_CHOICE, ...state }
  if (classicCatalog(activeLibrary) !== previousClassics) changed.add(OFFICIAL_CLASSICS)
  for (const id of skins.keys()) if (!next.has(id)) changed.add(id)
  for (const [id, skin] of next) if (skin.pack !== skins.get(id)?.pack) changed.add(id)
  const params = activeLibrary.choice.params
  for (const key of new Set([...Object.keys(previousParams), ...Object.keys(params)])) {
    const owner = key.split('/',1)[0]
    if (next.has(owner) && previousParams[key] !== params[key]) changed.add(owner)
  }
  skins = next
  if (changed.size) for (const listener of listeners) listener(changed)
}

export function themedHudFrame(frame: KevinHudFrame): KevinHudFrame {
  const wanted = effectiveHudSkinId(frame.config)
  const registered = skins.get(wanted)
  const pack = registered?.pack
  const id = pack?.manifest.id ?? (wanted === 'off' ? 'off' : DEFAULT_HUD_SKIN_ID)
  let config = resolveHudSkinConfig(frame.config, id)
  const material = effectiveClassicMaterial(config.material, activeLibrary)
  if (config.material !== material) config = {...config, material}
  if (frame.appGlass && effectiveClassicMaterial(frame.appGlass.material, activeLibrary) !== frame.appGlass.material)
    frame = {...frame, appGlass: effectiveClassicGlass(frame.appGlass, activeLibrary)}
  if (!pack?.hud || !registered)
    return config === frame.config ? frame : { ...frame, config }
  const params: Record<string, ThemeParamValue> = {
    ...nativeThemeParameters([pack],activeLibrary?.choice?.params ?? {},frame.nativeBrand,frame.appParams)
  }
  for (const [key, v] of Object.entries(config.skinSettings?.[id]?.params ?? {}))
    params[themeParameterKey(id, 'hud', key)] = v
  const settings = boundThemeValues(pack, 'hud', 'hud', params)
  const uniforms = boundThemeValues(pack, 'theme', 'uniform', params)
  const optics = crystalOptics(uniforms)
  if (typeof settings.opacity === 'number') config.foregroundOpacity *= settings.opacity
  if (typeof settings.backgroundOpacity === 'number') config.backgroundOpacity *= settings.backgroundOpacity
  const skin = { ...pack.hud, ...settings }
  // HUD code rain is the same scene field; only its density/style are read from
  // the package ambience. Colour stays the app's current theme colour.
  const rain = skin.glyphFlow === 'rain' && pack.ambience
    ? effectiveThemeAmbience(
        pack,
        activeLibrary?.choice ?? EMPTY_THEME_CHOICE,
        frame.nativeBrand
      )
    : undefined
  const profile = config.skinSettings?.[id]?.settings ?? {}
  const declaredColor = typeof settings.color === 'string' ? settings.color : skin.color
  const brandParameter = pack.parameters.find(parameter =>
    parameter.scope === 'theme' && parameter.kind === 'color' &&
    parameter.bindings.some(binding => binding.to === 'palette' && binding.property === 'brand'))
  const themedBrand = brandParameter ? String(effectiveThemeParameterValue(pack, brandParameter, params)) : null
  const nativeBrand = frame.nativeBrand && /^#[\da-f]{6}$/i.test(frame.nativeBrand) ? frame.nativeBrand : null
  // A skin may own an authored accent; otherwise the current application's
  // theme colour (including the launcher fallback) paints the HUD decoration.
  const accent = declaredColor ?? nativeBrand ??
    (themedBrand && /^#[\da-f]{6}$/i.test(themedBrand) ? themedBrand : '#3778e5')
  const nativeControls = skin.standardControls?.filter((control) => {
    if (control === 'radius') return Object.hasOwn(profile, 'radius')
    const keys = control === 'background'
      ? ['backgroundMode', 'backgroundColor', 'gradient', 'material']
      : ['borderWidth', 'borderColor']
    return keys.some((key) => Object.hasOwn(profile, key))
  })
  const snow = registered.extension.render.ambience && pack.ambience ? {
    ...pack.ambience,
    ...boundThemeValues(pack, 'hud', 'ambience', params)
  } : undefined
  const skinMaterial = skin.material && pack.materials[skin.material]
  const m = skinMaterial && {
    ...skinMaterial,
    ...boundThemeValues(pack, 'hud', 'material', params)
  }
  const accumulation = snow?.accumulation ?? 'off'
  const facets = skin.facets
  return {
    ...frame,
    config,
    themeSkin: {
      id,
      opticalStyle: skin.opticalStyle,
      facets: (!skin.opticalStyle || skin.opticalStyle==='prism') && !nativeControls?.includes('background') && !nativeControls?.includes('radius') ? facets : undefined,
      nativeControls,
      shape: skin.shape ?? 'native',
      radius: skin.radius,
      cut: skin.cut ?? 0,
      accent,
      direction: skin.direction,
      edge: skin.edge,
      glyphFlow: skin.glyphFlow,
      rainDensity: rain?.density,
      rainStyle: rain?.signalField,
      snow: accumulation !== 'off',
      accumulation,
      thickness: snow?.thickness ?? 0,
      seconds: snow?.seconds ?? 30,
      rim: skin.rim,
      shimmer: skin.shimmer ?? true,
      ripple: skin.ripple ?? true,
      css: skin.css ? pack.css[skin.css] : undefined,
      cssPath: skin.css,
      svg: skin.svg ? themeAsset(id, skin.svg, pack.assetRevision) : undefined,
      backdrop: m
        ? 'blur(' + m.blur + 'px) saturate(' + m.saturation + ') brightness(' + m.brightness + ')'
        : undefined,
      optics,
      snowProfile: accumulation !== 'off' && skin.shape === 'crystal'
        ? hudSnowClip(id + ':' + (skin.material ?? ''), snow?.thickness ?? 0)
        : undefined
    }
  }
}
