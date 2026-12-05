import { useEffect, useRef, useState } from 'react'
import {
  resolveSceneAtmosphere,
  sceneAtmosphereKey,
  shouldMountSceneAtmosphere
} from '@shared/sceneAtmosphere'
import {
  hostSceneBrand,
  isBrandDrivenScene,
  mountSceneAtmosphere,
  sceneAtmosphereBrandColor
} from './sceneAtmosphereMount'
import { useThemeLibrary } from './packRuntime'

/**
 * The one launcher-wide scene atmosphere layer.
 *
 * The selected contribution is resolved against the live extension registry on
 * every render: disabling or uninstalling its package makes the effective
 * selection `none` immediately, without rewriting the saved config. Rendering
 * is gated by the presentation signal: it pauses when the launcher is not
 * frontmost, but a game still running in the background does not latch the
 * layer off, so returning to the launcher restores the selected atmosphere.
 * A changed key tears the previous layer down before the next one is mounted,
 * so at most one scene layer exists.
 */
export function SceneAtmosphereLayer({
  active,
  selection,
  brand
}: {
  active: boolean
  selection: string | null | undefined
  /** The active app's effective theme colour; null when no app is selected. */
  brand?: string | null
}) {
  const library = useThemeLibrary()
  const [reduced, setReduced] = useState(() =>
    matchMedia('(prefers-reduced-motion: reduce)').matches
  )
  useEffect(() => {
    const query = matchMedia('(prefers-reduced-motion: reduce)')
    const change = () => setReduced(query.matches)
    query.addEventListener('change', change)
    return () => query.removeEventListener('change', change)
  }, [])

  const option = resolveSceneAtmosphere(library, selection)
  const key = sceneAtmosphereKey(option)
  const recipe = option.recipe
  const spriteUrl = option.spriteUrl
  const brandDriven = isBrandDrivenScene(option)
  const appBrand = sceneAtmosphereBrandColor(option, brand)
  const [hostBrandRevision, setHostBrandRevision] = useState(0)
  const mountedColor = useRef<string | undefined>(undefined)

  // Only Signal Deck's mounted rain that falls back to the host brand needs to
  // follow a theme-palette change. Watch just the root `style` attribute while
  // no explicit app colour owns the scene; repaint only when the effective
  // `--brand` differs. The mount below writes data attributes (not `style`), so
  // this comparison cannot feed back into an observer loop.
  useEffect(() => {
    if (!active || reduced || !brandDriven || appBrand) return
    const root = document.documentElement
    const sync = () => {
      const next = hostSceneBrand()
      if (next !== mountedColor.current) setHostBrandRevision((value) => value + 1)
    }
    const observer = new MutationObserver(sync)
    observer.observe(root, { attributes: true, attributeFilter: ['style'] })
    return () => observer.disconnect()
  }, [active, reduced, brandDriven, appBrand])

  useEffect(() => {
    if (!shouldMountSceneAtmosphere(active, reduced, option)) return
    const color = sceneAtmosphereBrandColor(option, brand) ??
      (brandDriven ? hostSceneBrand() : undefined)
    mountedColor.current = color
    return mountSceneAtmosphere(option, color)
    // `key` covers id/kind/sprite; `option` is rebuilt on each registry render.
    // `brand`/`hostBrandRevision` are the state that can change the recipe.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, reduced, key, recipe, spriteUrl, brand, brandDriven, hostBrandRevision])

  return null
}
