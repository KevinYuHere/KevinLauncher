import {
  SPECIAL_AREAS,
  resolveAreaTheme,
  type SpecialThemeDefinition,
  type ThemeAssignments
} from '@shared/specialTheme'
import type { SpecialThemeId } from '@shared/types'

const TOKEN_PROPERTIES = new Set<string>()

/**
 * Write one `data-special-<area>="<themeId>"` attribute per themed surface, plus
 * the active theme's tokens / motion families on `<html>`. CSS (and only CSS)
 * decides what each area looks like, so adding a theme or an area never needs a
 * component change.
 */
export function applySpecialTheme(assignments: ThemeAssignments | undefined, definitions: SpecialThemeDefinition[] = []): void {
  const root = document.documentElement
  const active = new Set<SpecialThemeId>()
  for (const area of SPECIAL_AREAS) {
    const themeId = resolveAreaTheme(assignments, area.id)
    const key = area.id.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())
    if (themeId !== 'default') {
      root.setAttribute('data-special-' + key, themeId)
      active.add(themeId)
    } else {
      root.removeAttribute('data-special-' + key)
    }
  }

  // Tokens / motion hooks are only meaningful while a theme is in use. Applying
  // them to `<html>` is safe: every themed rule is namespaced under its area,
  // so untouched areas keep using the ordinary glass tokens.
  const ids = [...active]
  if (ids.length > 0) root.dataset.specialTheme = ids.join(' ')
  else delete root.dataset.specialTheme

  for (const id of [...TOKEN_PROPERTIES]) root.style.removeProperty(id)
  TOKEN_PROPERTIES.clear()
  const motionKeys = ['jelly', 'dialogIn', 'dialogOut', 'popupIn', 'popupOut', 'page', 'toast']
  for (const key of motionKeys) delete root.dataset[`motion${key[0].toUpperCase()}${key.slice(1)}`]

  const definition = definitions.find(theme => active.has(theme.id))
  // A classic click or launch work can run over any theme. Its drawing tokens
  // must be available even if none of the page areas uses its theme.
  for (const theme of definitions) {
    for (const [property, value] of Object.entries(theme.tokens)) {
      root.style.setProperty(property, value)
      TOKEN_PROPERTIES.add(property)
    }
  }
  if (!definition) return
  for (const [key, value] of Object.entries(definition.motion)) {
    root.dataset[`motion${key[0].toUpperCase()}${key.slice(1)}`] = value
  }
}
