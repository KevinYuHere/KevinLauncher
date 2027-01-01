import { extensionEnabled, OFFICIAL_CLASSICS } from './officialExtensions'
import type { SpecialThemeDefinition } from './specialTheme'
import { DEFAULT_GLASS_APPEARANCE, isNativeLaunchEffect, LAUNCH_EFFECTS, type GlassAppearance, type GlassMaterial, type LaunchEffect } from './types'
import { offersThemeWork, type ThemePack, type ThemeRegistrySnapshot } from './themePack'

export interface ClassicWork<Id extends string = string> {
  id: Id
  label: string
  description?: string
}
export interface ClassicCatalog {
  themes: SpecialThemeDefinition[]
  materials: ClassicWork<'starfrost' | 'astral'>[]
  launch: ClassicWork<'gravity' | 'shatter' | 'nova'>[]
  clicks: ClassicWork<'starsnow' | 'mitia'>[]
  stylesheet: string
}
export function classicCatalog(state: ThemeRegistrySnapshot | null | undefined) {
  if (extensionEnabled(state, OFFICIAL_CLASSICS))
    return state?.packs.find(p => p.manifest.id === OFFICIAL_CLASSICS)?.classics
  return undefined
}
export function effectiveClassicMaterial(material: GlassMaterial, state: ThemeRegistrySnapshot | null | undefined): GlassMaterial {
  if (material === 'starfrost' || material === 'astral')
    return classicCatalog(state)?.materials.some(m => m.id === material) ? material : 'blur'
  return material
}
export function effectiveClassicGlass(glass: GlassAppearance | null | undefined, state: ThemeRegistrySnapshot | null | undefined) {
  return glass && effectiveClassicMaterial(glass.material, state) === glass.material ? glass : DEFAULT_GLASS_APPEARANCE
}
export function nativeLaunchWork(id: string | null | undefined, state: ThemeRegistrySnapshot | null | undefined): LaunchEffect {
  const mapped = id === 'mitia' ? 'nova' : id === 'starsnow' ? 'shatter' : id
  if (mapped === 'gravity' || mapped === 'shatter' || mapped === 'nova')
    return classicCatalog(state)?.launch.some(w => w.id === mapped) ? mapped : 'none'
  return LAUNCH_EFFECTS.find(w => w.id === mapped)?.id ?? 'none'
}
export function availableSelection(id: string, state: ThemeRegistrySnapshot): boolean {
  if (id === 'starsnow' || id === 'mitia') return !!classicCatalog(state)?.themes.some(w => w.id === id)
  if (isNativeLaunchEffect(id)) return id === 'none' || nativeLaunchWork(id, state) !== 'none'
  return extensionEnabled(state, id.split('/')[0])
}
export function surfaceWorks(slot: 'materials' | 'ambience', state: ThemeRegistrySnapshot | null) {
  const works: {value: string; label: string; name: string; pack: ThemePack; scope: string}[] = []
  for (const pack of state?.packs ?? []) {
    const {id, name} = pack.manifest
    if (!extensionEnabled(state, id) || !offersThemeWork(pack, slot)) continue
    if (slot === 'materials') {
      for (const [key, material] of Object.entries(pack.materials))
        works.push({value: id + '/' + key, label: name + ' · ' + material.name, name: material.name, pack, scope: 'material.' + key})
    } else if (pack.ambienceId) {
      works.push({value: id, label: name, name, pack, scope: 'ambience.' + pack.ambienceId})
    }
  }
  return works
}
/** The native blur slot follows the overall theme. An explicit work is pinned
 * to the app, while a native material such as mica wins over the theme. */
export function glassEditorSelection(glass: GlassAppearance, state: ThemeRegistrySnapshot | null) {
  const native = effectiveClassicGlass(glass, state).material
  const materials = surfaceWorks('materials', state)
  const pinned = materials.find(item => item.value === glass.work)
  const inherited = materials.find(item => item.pack.manifest.id === state?.choice.global)
  const current = native === 'blur' ? pinned ?? inherited : undefined
  return { native, materials, pinned, inherited, current }
}
export function appAmbienceSelection(work: string | null | undefined, state: ThemeRegistrySnapshot) {
  if (work === 'off') return 'off'
  return work && surfaceWorks('ambience', state).some(w => w.value === work) ? work : null
}
export function effectWorks(slot: 'click' | 'launchTransition', state: ThemeRegistrySnapshot | null) {
  const classics = classicCatalog(state)
  const choices: ClassicWork[] = slot === 'click' ? [
    {id: 'off', label: '无'}, ...classics?.clicks ?? []
  ] : [
    ...LAUNCH_EFFECTS.map(v => ({...v, description:v.desc})),
    ...classics?.launch ?? []
  ]
  for (const pack of state?.packs ?? []) {
    if (extensionEnabled(state, pack.manifest.id) && offersThemeWork(pack, slot))
      choices.push({id: pack.manifest.id, label: pack.manifest.name})
  }
  return choices
}
