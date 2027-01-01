import type { ThemePack, ThemeParamValue } from '@shared/themePack'
import { boundThemeValues } from '@shared/themeParameters'
import { accentPalette, parseCssColor, relativeLuminance } from '../contrastColors'

const names: Record<string, string> = {
  brand: '--brand', fg: '--fg', fg2: '--fg-2', fg3: '--fg-3',
  'chrome-fg': '--chrome-fg', 'chrome-fg2': '--chrome-fg-2',
  glass: '--glass', rim: '--glass-rim', sheen: '--glass-sheen'
}
export const paletteHostTokens = [...Object.values(names), '--chrome-fg-3', '--on-brand', '--on-brand-soft', '--brand-hover', '--brand-line', '--brand-dim']

/** The launcher palette is applied to .app; standalone surfaces inherit the root palette. */
export function hostBrandColor(): string | undefined {
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return undefined
  const host = document.querySelector?.('.app') ?? document.documentElement
  const value = getComputedStyle(host).getPropertyValue('--brand').trim()
  return /^#[\da-f]{6}$/i.test(value) ? value : undefined
}

export function resolvePackPalette(pack: ThemePack | undefined, native: CSSStyleDeclaration,
  manualBrand: boolean, manualMaterial: boolean, params: Record<string, ThemeParamValue> = {},
  brand?: string | null) {
  // Native values describe the ink already selected for each backdrop.
  // A saturated cyan and a dark red can have the same first RGB channel.
  const palette = (ink: string) => {
    const color = parseCssColor(native.getPropertyValue(ink))
    return color && relativeLuminance(color) < 0.18 ? pack?.light : pack?.dark
  }
  const glass = palette('--fg'), chrome = palette('--chrome-fg')
  const overrides = pack ? boundThemeValues(pack, 'theme', 'palette', params) : {}
  // The app's own theme colour owns the brand. If the package does not publish
  // its own palette-brand parameter, expose the host brand through `--kl-brand`
  // as well (areas fall back to `var(--kl-brand, var(--brand))`) instead of
  // publishing the extension palette's fixed value.
  const authoredBrand = !!pack?.parameters.some(parameter =>
    parameter.scope === 'theme' && parameter.kind === 'color' &&
    parameter.bindings.some(binding => binding.to === 'palette' && binding.property === 'brand')
  )
  const requestedBrand = brand && /^#[\da-f]{6}$/i.test(brand) ? brand : ''
  const hostBrand = manualBrand && !authoredBrand
    ? requestedBrand || native.getPropertyValue('--brand').trim()
    : ''
  const colors: Record<string,string> = {}, properties: Record<string,string> = {}
  for (const [key, name] of Object.entries(names)) {
    let value = typeof overrides[key] === 'string' ? String(overrides[key]) : (key.startsWith('chrome-') ? chrome : glass)?.[key]
    if (!value) continue
    if (key === 'brand' && /^#[\da-f]{6}$/i.test(hostBrand)) value = hostBrand
    colors[key] = value
    if ((key === 'brand' && manualBrand) || (manualMaterial && ['glass','rim','sheen'].includes(key))) continue
    properties[name] = key === 'rim' ? 'inset 0 1px 0 ' + value :
      key === 'sheen' ? 'linear-gradient(' + value + ', transparent)' : value
  }
  const accent = properties['--brand'] && parseCssColor(properties['--brand'])
  if (accent) Object.assign(properties, accentPalette(accent))
  if (properties['--fg']) {
    properties['--fg-2'] ??= 'color-mix(in srgb, var(--fg) 80%, transparent)'
    properties['--fg-3'] ??= 'color-mix(in srgb, var(--fg) 65%, transparent)'
  }
  if (properties['--chrome-fg']) {
    properties['--chrome-fg-2'] ??= 'color-mix(in srgb, var(--chrome-fg) 80%, transparent)'
    properties['--chrome-fg-3'] = 'color-mix(in srgb, var(--chrome-fg) 65%, transparent)'
  }
  return {colors, properties}
}
