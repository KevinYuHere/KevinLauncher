import { effectiveHudSkinId, resolveHudSkinConfig, type KevinHudFrame } from '@shared/kevinHud'
import { crystalOptics, hudSnowClip } from '@shared/hudOptics'
import { boundThemeValues,effectiveThemeAmbience,effectiveThemeParameterValue,nativeThemeParameters } from '@shared/themeParameters'
import { emptyModuleData, type ModuleData } from '@shared/themeModules'
import { hudSkinExtensions, hudSkinParameters, type RegisteredHudSkin } from '@shared/hudSkinExtensions'
import { classicCatalog, effectiveClassicGlass, effectiveClassicMaterial } from '@shared/classicAppearance'
import { OFFICIAL_CLASSICS } from '@shared/officialExtensions'
import { updateModuleContributions, moduleMetricFrame } from './moduleContributions'
import {
  DEFAULT_HUD_SKIN_ID,
  EMPTY_THEME_CHOICE,
  themeAsset,
  type ThemePack,
  type ThemeRegistrySnapshot
} from '@shared/themePack'

type PhaseArt = NonNullable<KevinHudFrame['themeSkin']>['phases']
const phaseArtwork = new WeakMap<ThemePack, PhaseArt>()
function hudPhaseArtwork(pack: ThemePack): PhaseArt {
  if (!pack.hud?.phases) return undefined
  if (!phaseArtwork.has(pack)) {
    const resolved: NonNullable<PhaseArt> = {}
    for (const phase of ['announce', 'monitor'] as const) {
      const art = pack.hud.phases[phase]
      if (art) resolved[phase] = {
        cssPath: art.css,
        css: art.css ? pack.css[art.css] : undefined,
        svg: art.svg ? themeAsset(pack.manifest.id, art.svg, pack.assetRevision) : undefined,
        decoration: art.decoration
      }
    }
    phaseArtwork.set(pack, resolved)
  }
  return phaseArtwork.get(pack)
}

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
  updateModuleContributions(activeLibrary,modules)
  const hasMetrics = activeLibrary.packs.some(p=>Object.values(p.modules ?? {}).some(m=>m.hudMetrics?.length))
  if (hasMetrics || previousMetrics) changed.add('hud.metrics')
  previousMetrics = hasMetrics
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

let previousMetrics = false
export function themedHudFrame(frame: KevinHudFrame): KevinHudFrame {
  const wanted = effectiveHudSkinId(frame.config)
  const registered = skins.get(wanted)
  const pack = registered?.pack
  const id = pack?.manifest.id ?? (wanted === 'off' ? 'off' : DEFAULT_HUD_SKIN_ID)
  let config = resolveHudSkinConfig(frame.config, id)
  frame = moduleMetricFrame(frame,config)
  if (frame.metricLabels) config = frame.config
  const material = effectiveClassicMaterial(config.material, activeLibrary)
  if (config.material !== material) config = {...config, material}
  if (frame.appGlass && effectiveClassicMaterial(frame.appGlass.material, activeLibrary) !== frame.appGlass.material)
    frame = {...frame, appGlass: effectiveClassicGlass(frame.appGlass, activeLibrary)}
  if (!pack?.hud || !registered)
    return config === frame.config ? frame : { ...frame, config }
  const choice = activeLibrary?.choice ?? EMPTY_THEME_CHOICE
  const params = hudSkinParameters(pack, config, nativeThemeParameters([pack], choice.params, frame.nativeBrand, frame.appParams))
  const settings = boundThemeValues(pack, 'hud', 'hud', params)
  const uniforms = boundThemeValues(pack, 'theme', 'uniform', params)
  const optics = crystalOptics(uniforms)
  if (typeof settings.opacity === 'number') config.foregroundOpacity *= settings.opacity
  if (typeof settings.backgroundOpacity === 'number') config.backgroundOpacity *= settings.backgroundOpacity
  const skin = { ...pack.hud, ...settings }
  // HUD code rain is the same scene field; only its density/style are read from
  // the package ambience. Colour stays the app's current theme colour.
  const decoration = skin.decoration ?? skin.glyphFlow
  const needsRain = decoration === 'rain' || skin.visibilityMotion === 'rain-sweep' ||
    skin.phases?.announce?.decoration === 'rain' || skin.phases?.monitor?.decoration === 'rain'
  const rain = needsRain && pack.ambience
    ? effectiveThemeAmbience(
        pack,
        {...choice, params},
        frame.nativeBrand
      )
    : undefined
  const profile = config.skinSettings?.[id]?.settings ?? {}
  const boundColor = typeof settings.color === 'string' ? settings.color : undefined
  const brandParameter = pack.parameters.find(parameter =>
    parameter.scope === 'theme' && parameter.kind === 'color' &&
    parameter.bindings.some(binding => binding.to === 'palette' && binding.property === 'brand'))
  const themedBrand = brandParameter ? String(effectiveThemeParameterValue(pack, brandParameter, params)) : null
  const nativeBrand = frame.nativeBrand && /^#[\da-f]{6}$/i.test(frame.nativeBrand) ? frame.nativeBrand : null
  // A skin may own an authored accent; otherwise the current application's
  // theme colour (including the launcher fallback) paints the HUD decoration.
  const inherited = themedBrand ?? nativeBrand
  const accent = boundColor ?? (pack.manifest.accentSource === 'app' ? inherited : undefined) ??
    skin.color ?? inherited ?? '#3778e5'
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
      decoration,
      phases: hudPhaseArtwork(pack),
      cornerStyle: skin.cornerStyle,
      visibilityMotion: skin.visibilityMotion,
      handoverMotion: skin.handoverMotion,
      glyphFlow: decoration === 'rain' ? 'rain' : undefined,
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
