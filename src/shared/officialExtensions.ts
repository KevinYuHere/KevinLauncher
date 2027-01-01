import type { ThemePack, ThemeRegistrySnapshot } from './themePack'

export const OFFICIAL_CLASSICS = 'official.classics'
export const OFFICIAL_KEVIN_HUD = 'official.kevinhud'
export const OFFICIAL_SIGNAL_DECK = 'creators.signal-deck'
export const OFFICIAL_QINGLAN = 'official.qinglan'

/**
 * Exact legacy IDs that are no longer distributed. They stay reserved so an
 * older installed file cannot impersonate a bundled pack, and every cleanup
 * rule compares the whole owner ID rather than a prefix.
 */
export const RETIRED_OFFICIAL_PACK_IDS = ['official.frostcrown'] as const
export function isRetiredOfficialPack(id: unknown): boolean {
  return typeof id === 'string' && (RETIRED_OFFICIAL_PACK_IDS as readonly string[]).includes(id)
}

/** Signal Deck retains its original ID so existing work selections and settings keep resolving. */
export function isReservedPackId(id: string): boolean {
  return id.startsWith('official.') || id === OFFICIAL_SIGNAL_DECK
}

/**
 * Signal Deck's old launch `trajectory` selector was retired when its launch
 * transition became the fixed vertical rain sweep. Saved values stay in the
 * choice file for round-trip/downgrade compatibility, but they are accepted
 * without a declaration and can never select a screen pass again.
 */
export const RETIRED_SIGNAL_DECK_PARAMETERS: ReadonlySet<string> = new Set([
  OFFICIAL_SIGNAL_DECK + '/transition.launch/trajectory'
])

export function isOfficialPack(pack: ThemePack): boolean {
  return pack.source === 'bundled'
}

export function extensionEnabled(library: ThemeRegistrySnapshot | null | undefined, id: string): boolean {
  return !!library && !library.safe && !library.choice.disabled.includes(id) &&
    library.packs.some(pack => pack.manifest.id === id && (!isReservedPackId(id) || isOfficialPack(pack)) &&
      (id !== OFFICIAL_KEVIN_HUD || pack.manifest.hostModule === 'kevinHud'))
}
