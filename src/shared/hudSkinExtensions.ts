import type { HudSkinExtension, HudSkinVariant, ModuleData } from './themeModules'
import { DEFAULT_HUD_SKIN_ID, themeParameterKey, type ThemePack, type ThemeParamValue, type ThemeRegistrySnapshot } from './themePack'
import {
  effectiveHudSkinId,
  patchHudSkin,
  selectHudSkin,
  type KevinHudConfig
} from './kevinHud'
import { effectiveThemeParameterValue, validThemeParameterValue } from './themeParameters'

export interface RegisteredHudSkin {
  pack: ThemePack
  extension: HudSkinExtension
}

/**
 * Every enabled extension contributes its HUD skin. The old per-skin module
 * switch is gone, so a stale `enabled: false` on that module must not hide the
 * contribution; only the extension master switch (library/module data) applies.
 */
export function hudSkinExtensions(
  library: Pick<ThemeRegistrySnapshot, 'packs' | 'safe'> & Partial<Pick<ThemeRegistrySnapshot, 'choice'>>,
  modules: ModuleData
): RegisteredHudSkin[] {
  if (library.safe) return []
  return library.packs.flatMap(pack => {
    if (!pack.hud || library.choice?.disabled.includes(pack.manifest.id) || modules.disabledPacks.includes(pack.manifest.id)) return []
    return Object.values(pack.modules).flatMap(module => {
      const extension = module.extension
      if (!extension) return []
      return [{pack, extension}]
    })
  })
}

/** One option of the single per-application HUD skin dropdown. */
export interface HudSkinChoice {
  /** Stable option value: the default id, a pack id, or `<pack>#<variant index>`. */
  value: string
  packId: string | null
  label: string
  variantIndex?: number
  params?: Record<string, ThemeParamValue>
  /** True for the built-in default appearance. */
  builtin?: boolean
  /** An old selection whose extension is disabled or removed. Selecting it is a no-op. */
  unavailable?: boolean
}

const DEFAULT_CHOICE: HudSkinChoice = {
  value: DEFAULT_HUD_SKIN_ID,
  packId: null,
  label: '默认皮肤',
  builtin: true
}

function variantChoices(skin: RegisteredHudSkin): HudSkinChoice[] {
  const id = skin.pack.manifest.id
  const variants = skin.extension.entry.variants ?? []
  if (!variants.length) {
    return [{value: id, packId: id, label: skin.extension.entry.label}]
  }
  return variants.map((variant, variantIndex) => ({
    value: id + '#' + variantIndex,
    packId: id,
    label: skin.pack.manifest.name + ' · ' + variant.label,
    variantIndex,
    params: variant.params
  }))
}

/** Options in extension order; the built-in default is always first. */
export function hudSkinChoices(skins: readonly RegisteredHudSkin[]): HudSkinChoice[] {
  return [DEFAULT_CHOICE, ...skins.flatMap(variantChoices)]
}

/** Profiles store local HUD ids. Binding and inheritance resolution uses fully qualified keys. */
export function hudSkinParameters(pack: ThemePack, config: KevinHudConfig, inherited: Record<string, ThemeParamValue>) {
  const profile = config.skinSettings?.[pack.manifest.id]?.params
  if (!profile) return inherited
  const params = {...inherited}
  for (const parameter of pack.parameters) {
    if (parameter.scope !== 'hud') continue
    const value = profile[parameter.id]
    if (validThemeParameterValue(parameter, value))
      params[themeParameterKey(pack.manifest.id, 'hud', parameter.id)] = value
  }
  return params
}

function variantMatches(
  pack: ThemePack,
  variant: HudSkinVariant,
  saved: Readonly<Record<string, ThemeParamValue>>
): boolean {
  for (const [key, value] of Object.entries(variant.params ?? {})) {
    const parameter = pack.parameters.find(item => item.scope === 'hud' && item.id === key)
    // Retired saved values resolve through the package default, so an old
    // selection lands on the authored variant instead of a fake "current" one.
    if (!parameter || effectiveThemeParameterValue(pack, parameter, saved) !== value) return false
  }
  return true
}

/**
 * Resolve the current app's stored selection without rewriting it. A removed or
 * disabled skin stays in the config (so re-enabling the extension restores the
 * exact same choice) but appears as an unavailable option instead of borrowing
 * another app's skin. Retired variant values resolve through the package
 * defaults; an unknown layout stays as one truthful "current" option while the
 * rest of the app's HUD settings remain untouched.
 */
export function hudSkinSelection(
  config: KevinHudConfig,
  skins: readonly RegisteredHudSkin[],
  inherited: Record<string, ThemeParamValue> = {}
): { choice: HudSkinChoice; unavailable?: string } {
  const wanted = effectiveHudSkinId(config)
  // `off` was a historical "no skin" marker and still renders the native HUD.
  if (wanted === DEFAULT_HUD_SKIN_ID || wanted === 'off') return {choice: DEFAULT_CHOICE}
  const skin = skins.find(item => item.pack.manifest.id === wanted)
  if (!skin) {
    return {
      choice: {
        value: '__unavailable__:' + wanted,
        packId: wanted,
        label: wanted + '（不可用，显示默认外观）',
        unavailable: true
      },
      unavailable: wanted
    }
  }
  const variants = skin.extension.entry.variants ?? []
  if (!variants.length) return {choice: variantChoices(skin)[0]}
  const saved = hudSkinParameters(skin.pack, config, inherited)
  for (let index = 0; index < variants.length; index++) {
    if (variantMatches(skin.pack, variants[index], saved)) {
      return {choice: variantChoices(skin)[index]}
    }
  }
  // The pack is enabled but its saved params are from an older/unknown layout.
  // Preserve them and show one truthful "current" entry rather than pretending
  // the selection is the first authored variant.
  return {
    choice: {
      value: wanted + '#current',
      packId: wanted,
      label: skin.pack.manifest.name + ' · 当前设置'
    }
  }
}

/** Apply one dropdown choice, preserving every unrelated per-app HUD setting. */
export function applyHudSkinChoice(config: KevinHudConfig, choice: HudSkinChoice): KevinHudConfig {
  if (choice.unavailable) return config
  if (choice.builtin || choice.packId === null) return selectHudSkin(config, null)
  if (choice.value.endsWith('#current')) return selectHudSkin(config, choice.packId)
  const next = selectHudSkin(config, choice.packId)
  return choice.params ? patchHudSkin(next, choice.packId, {}, choice.params) : next
}

/** The parameter ids owned by the dropdown rather than the current-skin editor. */
export function hudSkinVariantParameters(extension: HudSkinExtension): Set<string> {
  const ids = new Set<string>()
  for (const variant of extension.entry.variants ?? []) {
    for (const id of Object.keys(variant.params ?? {})) ids.add(id)
  }
  return ids
}
