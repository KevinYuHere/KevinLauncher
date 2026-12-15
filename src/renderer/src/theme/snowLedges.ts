// Only the top lip of the outer panel is exposed. Rows and their expanded
// content share that panel, while the individual controls have their own lips.
const cards = '.settings,.settings-section,.panel,.card,.glass-card,.ll-card,.stat-card,.pool-col,.update-card,.modal'
const modules = '.home-module'
export const snowControls = 'button,input:not([type="hidden"]):not([type="range"]):not([type="checkbox"]):not([type="radio"]),textarea,.checkbox-box,[role="switch"]'
const controls = snowControls
export const snowLedgeSelector = [cards, modules, controls].join(',')

export function snowLedge(element: HTMLElement): boolean {
  if (element.closest('[hidden],[inert],[aria-hidden="true"],.critical-blocker,.is-critical,.theme-rescue,[role="alertdialog"]')) return false
  if (element.matches(controls)) {
    return !element.matches('.collapse-head,.gallery-thumb,.settings-row,.panel,.modal-mask') &&
      !element.querySelector(controls)
  }
  if (element.matches(modules)) {
    // The game start/linked/wallpaper/time modules are themselves buttons.
    // Mount only their individual ledges so a second sheet never spans a gap.
    return !!element.querySelector(':scope > .home-info,:scope > .dynamic-module') || !element.querySelector('button')
  }
  return element.matches(cards) && !element.parentElement?.closest([cards, modules].join(','))
}

// State classes change while a control is hovered, pressed or updated. They
// must never become part of a semantic ledge identity, otherwise the same
// ledge would grow a different snow profile after every state change.
const transientClass =
  /^(?:active|selected|has-circle|has-progress|stop|update|pre|paused|open|closed|open-menu|dragging|dragged|disabled|loading|error|visible|hidden|expanded|collapsed|is-|focus|hover|current|on|off)/i

function stableClasses(element: HTMLElement): string {
  const names = [...element.classList].filter((name) => name && !transientClass.test(name))
  return names.slice(0, 3).join('.')
}

function identity(element: HTMLElement): string {
  return [
    element.tagName,
    stableClasses(element),
    element.id,
    element.getAttribute('data-appearance-target') ?? '',
    element.getAttribute('data-texture-id') ?? '',
    element.getAttribute('aria-label') ?? element.getAttribute('title') ?? '',
    element.getAttribute('role') ?? '',
    element.getAttribute('name') ?? '',
    element.getAttribute('type') ?? ''
  ].join('|')
}

const keys = new WeakMap<HTMLElement, string>()

function region(element: HTMLElement): string {
  return element.closest('[data-appearance-target]')?.getAttribute('data-appearance-target') ?? ''
}

/**
 * Stable identity for one snow ledge. It stays the same across a React
 * remount, a page switch, a window drag and a canvas repaint. Repeated
 * controls inside the same semantic region are disambiguated by their ordinal
 * among equal siblings, not by an absolute DOM index.
 */
export function snowLedgeKey(element: HTMLElement): string {
  const cached = keys.get(element)
  if (cached) return cached
  const own = identity(element)
  let ordinal = 0
  for (let sibling = element.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
    if (typeof (sibling as HTMLElement).getAttribute !== 'function') continue
    if (identity(sibling as HTMLElement) === own) ordinal++
  }
  const key = [region(element), own, ordinal].join('~').slice(0, 320)
  keys.set(element, key)
  return key
}
