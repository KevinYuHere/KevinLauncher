import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { LAUNCHER_FONT_FACE_STYLE_ID } from '@shared/launcherFonts'
import type { LaunchFxRun, LaunchFxOutcome } from '../useKevinHudLaunch'
import type { LaunchEffect } from '@shared/types'
import { availableSelection, nativeLaunchWork, surfaceWorks } from '@shared/classicAppearance'
import { resolveThemeSlot, semanticTarget } from '@shared/themeChoice'
import {
  boundThemeValues,
  effectiveThemeAmbience,
  effectiveThemeParameters,
  nativeThemeParameters
} from '@shared/themeParameters'
import type { ThemeParamValue, ThemeSlot, ThemeAreaRecipe, ThemeChoice } from '@shared/themePack'
import {
  themeAsset,
  isScreenPass,
  isThemeSweepDirection,
  SCREEN_PASS_MS,
  type ThemePack,
  type ThemeRegistrySnapshot,
  type ThemeSweepDirection
} from '@shared/themePack'
import { launchTransitionAllowed } from '@shared/launchTransition'
import { OFFICIAL_SIGNAL_DECK } from '@shared/officialExtensions'
import { burstMitiaMolecules, burstThemeTriangles, startMitiaHoldStar } from '../themeParticles'
import { sweepPageText } from '../themeTextSweep'
import { ambienceSurface } from './ambient'
import { gamesBarSignal, startGamesBarSignal } from './gamesBarSignal'
import { startLaunchRain, startLaunchSweep } from './launchRain'
import { mountRainSweep, rainSweepRecipeFromAmbience, type RainSweepRecipe } from './rainSweep'
import { shaderSurface, visualBudget, visualError } from './shaderSurface'
import { effectiveFreezeTransition, startFreezeShatter, type FreezeShatterLaunch } from './freezeLaunch'
import { paletteHostTokens, resolvePackPalette } from './paletteTokens'
import './themePacks.css'
import { presentArea, presentKeyboardFocus } from './areaPresentation'
import { innerCornerRadii, parseRadiusPx, radiusCss } from './cornerRadius'
import './areaPresentation.css'

export const AREA_SELECTORS: Record<string, string> = {
  titlebar: '.topbar',
  focusRing: ':focus-visible',
  textAccent: '.page-title,a',
  toast: '.toast,.gacha-toast',
  transition: '.stage',
  sidebar: '.rail',
  navSelected: '.rail .active,.nav-item.active',
  updateIndicator: '.rail-update',
  cards: '.home-info,.stat-card,.pool-col,.panel,.card,.glass-card,.playtime-pill,.wp-btn',
  launchButton: '.start-btn',
  gamesBar: '.games-wrap',
  avatars: '.game-chip,.avatar,.game-avatar,.linked-launch-pill',
  emptyState: '.empty:not(.hm-cell),.empty-state,.settings-empty,.pool-empty',
  updatePage: '.update-page,.update-card',
  downloadOverlay: '.dl-pop-glass,.rail-pop',
  downloadRing: '.rail-ring',
  dialogs: '.modal',
  forms: '.settings,.settings-section',
  toolbar: '.page-actions,.pools-bar',
  dropdowns: '.select-menu,.dropdown-menu',
  drawer: '.launch-drawer,.method-drawer',
  segmented: '.segmented',
  slider: 'input[type="range"]',
  switch: '.switch,.checkbox-box',
  tabs: '.tabs,.tab-pill',
  inputs:
    '.settings input:not([type="range"]):not([type="checkbox"]),.field input,.field textarea,.text-input,.inline-edit-input,.input:not([type="range"])',
  clickEffect: '.kl-weather',
  gallery: '.gallery-grid,.gallery-thumb',
  skeleton: '.thumb-skeleton,.skeleton'
}
const selector = ['[data-appearance-target]', ...Object.values(AREA_SELECTORS)].join(',')
const ownedDecoration =
  '[data-kl-ornament],.kl-weather,.kl-weather-feedback,.kl-shader,.kl-snow-cap,.kl-transition,.kl-page-mist'
function ancestry(el: Element | null, native?: string, slot?: ThemeSlot) {
  const path: string[] = []
  for (let n: Element | null = el; n; n = n.parentElement) {
    const id = n.getAttribute('data-appearance-target')
    if (semanticTarget(id)) path.unshift(id)
  }
  if (native === 'launchButton' && slot === 'launchTransition') path.push('transition')
  if (native && !path.includes(native)) path.push(native)
  return path
}
export function eventThemeSelection(el: Element | null, slot: ThemeSlot, alias?: string) {
  if (!library || library.safe) return null
  const state = library
  return resolveThemeSlot(state.choice, ancestry(el, alias, slot), slot, key => availableSelection(key, state))
}
export function resolveNativeLaunchEffect(el: Element | null, base: LaunchEffect, appChoice?: string | null): LaunchEffect {
  const chosen = appChoice ?? eventThemeSelection(el, 'launchTransition', 'launchButton')
  if (chosen == null || chosen === 'default') return nativeLaunchWork(base, library)
  const pack = library?.packs.find(p => p.manifest.id === chosen)
  if (!appChoice && pack && !pack.launchTransition) return nativeLaunchWork(base, library)
  return nativeLaunchWork(chosen, library)
}
/** The brand currently painted by the host (app colour or the global theme). */
function hostBrandColor(): string {
  return typeof document === 'undefined'
    ? ''
    : getComputedStyle(document.documentElement).getPropertyValue('--brand').trim()
}
/**
 * Resolve the shared sweep ink for a transition. Signal Deck deliberately has
 * no editable sweep colour: its page and launch sweep follow the active app's
 * theme colour exactly like its game-bar rain and HUD.
 */
function rainSweepFor(
  pack: ThemePack,
  choice: ThemeChoice,
  brand: string | null
): RainSweepRecipe {
  const recipe = rainSweepRecipeFromAmbience(effectiveThemeAmbience(pack, choice, brand), brand)
  if (pack.manifest.id === OFFICIAL_SIGNAL_DECK && brand && /^#[\da-f]{6}$/i.test(brand))
    recipe.color = brand
  return recipe
}
/**
 * The parameter binding is the only runtime authority for a sweep axis. A stale
 * or package-authored value that predates the four-axis contract falls back to
 * the package effect's own default instead of leaking into the canvas painter.
 */
function sweepDirection(value: unknown, fallback: ThemeSweepDirection): ThemeSweepDirection {
  return isThemeSweepDirection(value) ? value : fallback
}
function pointerEffect(
  pack: ThemePack,
  slot: 'click' | 'hold',
  params: Record<string, ThemeParamValue>,
  brand: string | null = activeNativeBrand,
  appValues: Record<string, ThemeParamValue> | undefined = activeAppAppearance?.params
) {
  if (!pack[slot]) return undefined
  // The generic app colour wins over launcher defaults, but an explicit
  // application-level extension colour wins over that generic colour.
  params = nativeThemeParameters([pack], params, brand, appValues)
  const themeValues = boundThemeValues(pack, 'theme', 'effect', params)
  const slotValues = boundThemeValues(pack, 'effect.' + slot, 'effect', params)
  const effect = { ...pack[slot], ...themeValues, ...slotValues }
  // Signal Deck deliberately has no editable effect colour: its pointer effect
  // follows the app's current theme colour, falling back to the global brand.
  if (pack.manifest.id === OFFICIAL_SIGNAL_DECK && themeValues.color === undefined && slotValues.color === undefined) {
    const fallback = brand ?? hostBrandColor()
    if (/^#[\da-f]{6}$/i.test(fallback)) effect.color = fallback
  }
  return {
    effect,
    url: effect.svg ? themeAsset(pack.manifest.id, effect.svg, pack.assetRevision) : undefined
  }
}
export function previewThemeEffect(
  slot: 'click' | 'hold' | 'pageTransition',
  host: HTMLElement,
  id: string,
  state: ThemeRegistrySnapshot
): () => void {
  if (state.safe || matchMedia('(prefers-reduced-motion: reduce)').matches || !availableSelection(id, state)) return () => {}
  const box = host.getBoundingClientRect()
  const x = box.left + box.width / 2,
    y = box.top + box.height / 2
  if (id === 'mitia' || id === 'starsnow') {
    if (slot === 'pageTransition') {
      host.dataset.previewPage = id
      const finish = (event: AnimationEvent) => {
        if (event.target === host && !event.pseudoElement && ['sn-page-in', 'mt-page-in'].includes(event.animationName))
          sweepPageText(host)
      }
      host.addEventListener('animationend', finish)
      return () => {
        host.removeEventListener('animationend', finish)
        delete host.dataset.previewPage
      }
    }
    let interval = 0
    const star = id === 'mitia' ? startMitiaHoldStar(x, y) : null
    if (id === 'mitia') burstMitiaMolecules(x, y, {count: 1, distance: 70})
    else {
      burstThemeTriangles(x, y, {count: 12})
      if (slot === 'hold') interval = window.setInterval(() => burstThemeTriangles(x, y, {count: 5, size: 9}), 160)
    }
    const stop = () => { clearInterval(interval); star?.stop() }
    const timer = window.setTimeout(stop, slot === 'hold' ? 850 : 50)
    return () => { clearTimeout(timer); stop() }
  }
  const p = state.packs.find(p => p.manifest.id === id)
  if (!p?.[slot]) return () => {}
  const previewParams = effectiveThemeParameters(state.packs, state.choice.params, activeAppAppearance?.params)
  let stop: () => void,
    duration = 900
  if (slot === 'click' || slot === 'hold') {
    const {effect: fx, url} = pointerEffect(p, slot, state.choice.params)!
    duration = Math.max(slot === 'hold' ? (fx.kind === 'glyphs' ? 1500 : 900) : 560, Number(fx.sweepMs ?? 560))
    stop = ambienceSurface(
      document.body,
      undefined,
      fx,
      true,
      undefined,
      url,
      undefined,
      undefined,
      { host, kind: slot }
    )
  } else {
    const effect = p[slot]!, scope = 'transition.page'
    const tuning = boundThemeValues(p, scope, 'effect', previewParams)
    duration = Number(tuning.sweepMs ?? effect.sweepMs)
    if (effect.runtime === 'rain-sweep') {
      const recipe = rainSweepFor(
        p,
        { ...state.choice, params: previewParams },
        hostBrandColor() || null
      )
      return mountRainSweep({
        host,
        ...recipe,
        direction: sweepDirection(tuning.direction, effect.direction ?? 'right'),
        duration,
        className: 'kl-preview-sweep',
        zIndex: 1
      })
    }
    const path = effect.shader
    if (!path) return () => {}
    const layer = document.createElement('span')
    layer.className = 'kl-preview-shader'
    layer.setAttribute('aria-hidden', 'true')
    host.append(layer)
    let start: number | undefined
    let timer = window.setTimeout(() => stop(), 4000)
    const end = shaderSurface(
      layer, p, path, undefined, previewParams,
      () => {
        const now = performance.now()
        if (start === undefined) {
          start = now
          clearTimeout(timer)
          timer = window.setTimeout(() => stop(), duration + 40)
        }
        return Math.min(1, (now - start) / duration)
      },
      [0.5, 0.5], [scope]
    )
    stop = () => {
      clearTimeout(timer)
      end()
      layer.remove()
    }
    return stop
  }
  const timer = window.setTimeout(stop, duration + 40)
  return () => {
    clearTimeout(timer)
    stop()
  }
}
const protectedArea =
  '.critical-blocker,.is-critical,[role="alertdialog"],.win-controls,.window-controls,.theme-rescue'
interface ThemeLaunchRun extends LaunchFxRun {
  prepareHud(): void
}
let stopTransition = () => {}
export function playThemeLaunch(point: number[], el?: Element | null, appChoice?: string | null,
  workParams?: Record<string, ThemeParamValue>): ThemeLaunchRun | null {
  const state = library
  if (!state || state.safe || !launchTransitionAllowed(
    matchMedia('(prefers-reduced-motion: reduce)').matches,
    document.hidden
  )) return null
  const id = appChoice ?? eventThemeSelection(el ?? null, 'launchTransition', 'launchButton')
  const intro = id && availableSelection(id, state) ? state.packs.find(pack => pack.manifest.id === id) : undefined
  if (!intro?.launchTransition) return null
  const params = nativeThemeParameters([intro], state.choice.params, activeNativeBrand, workParams)
  const tuning = boundThemeValues(intro, 'transition.launch', 'effect', params)
  if (intro.launchTransition.runtime === 'freeze-shatter')
    return playFreezeShatterLaunch(intro, point, el ?? null, params, tuning)
  if (intro.launchTransition.runtime === 'rain-sweep') {
    stopTransition()
    const duration = Math.max(100, Number(tuning.sweepMs ?? intro.launchTransition.sweepMs))
    const direction = sweepDirection(
      tuning.direction,
      intro.launchTransition.direction ?? 'down'
    )
    const layer = document.createElement('div')
    layer.className = 'kl-transition'
    layer.ariaHidden = 'true'
    layer.dataset.klLaunchRuntime = 'rain-sweep'
    layer.dataset.klLaunchDirection = direction
    document.body.append(layer)
    const motion = matchMedia('(prefers-reduced-motion: reduce)')
    const endIfHidden = () => {
      if (!launchTransitionAllowed(motion.matches, document.hidden)) run.complete()
    }
    let stop = () => {}
    const run = themeLaunchTimeline(() => {
      motion.removeEventListener('change', endIfHidden)
      document.removeEventListener('visibilitychange', endIfHidden)
      stop()
      layer.remove()
    }, delay => startHudAbsorb(layer, delay), duration, Math.max(0, duration - 430))
    motion.addEventListener('change', endIfHidden)
    document.addEventListener('visibilitychange', endIfHidden)
    const recipe = rainSweepFor(
      intro,
      { ...state.choice, params },
      (activeNativeBrand ?? hostBrandColor()) || null
    )
    if (typeof tuning.color === 'string' && /^#[\da-f]{6}$/i.test(tuning.color))
      recipe.color = tuning.color
    const start = performance.now()
    try {
      stop = startLaunchSweep(layer, {
        ...recipe,
        direction,
        duration,
        startedAt: start
      })
    } catch {
      run.complete()
    }
    stopTransition = run.cancel
    return run
  }
  if (intro.launchTransition.runtime === 'screen-pass') {
    const selected = boundThemeValues(intro, 'transition.launch', 'transition', params).screenPass
    const pass = isScreenPass(selected) ? selected : intro.launchTransition.screenPass
    if (!pass) return null
    stopTransition()
    // The rain pass paints its own shared field: capturing the launcher frame
    // is only needed by the shader passes and is skipped here.
    const frame = pass === 'rain' ? null : captureOwnLaunchFrame()
    const layer = document.createElement('div')
    layer.className = 'kl-transition'
    layer.ariaHidden = 'true'
    layer.dataset.klLaunchRuntime = 'screen-pass'
    layer.dataset.klScreenPass = pass
    document.body.append(layer)
    const motion = matchMedia('(prefers-reduced-motion: reduce)')
    const endIfHidden = () => { if (!launchTransitionAllowed(motion.matches, document.hidden)) run.complete() }
    let stop = () => {}
    const duration = SCREEN_PASS_MS[pass]
    const run = themeLaunchTimeline(() => {
      motion.removeEventListener('change', endIfHidden)
      document.removeEventListener('visibilitychange', endIfHidden)
      stop()
      layer.remove()
    }, delay => startHudAbsorb(layer, delay), duration, duration - 430)
    const start = performance.now()
    const palette = boundThemeValues(intro, 'theme', 'palette', params).brand
    const host = activeNativeBrand ?? hostBrandColor()
    const hostTint = intro.manifest.id === OFFICIAL_SIGNAL_DECK && /^#[\da-f]{6}$/i.test(host)
      ? host
      : undefined
    const tint = String(tuning.color ?? hostTint ?? palette ?? intro.launchTransition.tint ?? intro.dark.brand ?? '#17468C')
    motion.addEventListener('change', endIfHidden)
    document.addEventListener('visibilitychange', endIfHidden)
    try {
      stop = pass === 'rain'
        ? startLaunchRain(layer, {
            color: tint,
            density: intro.ambience?.density,
            duration,
            startedAt: start
          })
        : shaderSurface(layer, intro, pass, undefined, params,
            () => Math.min(1,(performance.now()-start)/duration),
            point, [], {pass, frame: frame!, tint, failed:run.complete})
    } catch { run.complete() }
    stopTransition = run.cancel
    return run
  }
  if (!intro.launchTransition.shader) return null
  const duration = Math.max(100, Number(tuning.sweepMs ?? intro.launchTransition.sweepMs))
  stopTransition()
  const layer = document.createElement('div')
  layer.className = 'kl-transition'
  layer.ariaHidden = 'true'
  document.body.append(layer)
  const start = performance.now()
  const stop = shaderSurface(
    layer,
    intro,
    intro.launchTransition.shader,
    undefined,
    params,
    () => Math.min(1, (performance.now() - start) / duration),
    point,
    ['transition.launch']
  )
  const run = themeLaunchTimeline(
    () => {
      stop()
      layer.remove()
    },
    (delay) => startHudAbsorb(layer, delay),
    duration
  )
  stopTransition = run.cancel
  return run
}

/** Capture only the calling window, before adding any transition layer. */
function captureOwnLaunchFrame(): Promise<string | null> {
  try { return Promise.resolve(window.api.captureLaunchFrame()).catch(() => null) }
  catch { return Promise.resolve(null) }
}

function playFreezeShatterLaunch(
  intro: ThemePack,
  point: number[],
  source: Element | null,
  params: Record<string, ThemeParamValue>,
  tuning: Record<string, ThemeParamValue>
): ThemeLaunchRun {
  stopTransition()
  // Request the one-time frame before the overlay exists. This keeps the
  // frozen plate free of the transition's own frost layer and still runs in
  // parallel with the actual launch IPC.
  const captured = captureOwnLaunchFrame()
  const layer = document.createElement('div')
  layer.className = 'kl-transition kl-freeze-transition'
  layer.ariaHidden = 'true'
  document.body.append(layer)
  const transition = effectiveFreezeTransition(intro, intro.launchTransition!, params)
  const freezeMs = Math.max(120, Number(transition.freezeMs ?? 680))
  const shatterMs = Math.max(160, Number(transition.shatterMs ?? 970))
  const duration = Math.max(
    freezeMs + shatterMs,
    100,
    Number(tuning.sweepMs ?? transition.sweepMs)
  )
  // HUD absorption is intentionally close to the end of the shatter. The
  // transition then resolves after both the visual and the absorption finish.
  const absorbAt = Math.max(0, duration - 380)
  let visual: FreezeShatterLaunch | null = null
  let complete: () => void = () => {}
  const run = themeLaunchTimeline(
    () => {
      visual?.stop()
      layer.remove()
    },
    (delay) => startHudAbsorb(layer, delay),
    duration,
    absorbAt
  )
  complete = () => run.complete()
  try {
    visual = startFreezeShatter({
      layer,
      pack: intro,
      transition,
      params,
      source,
      fallbackPoint: [point[0] ?? 0.5, point[1] ?? 0.5],
      captureFrame: () => captured,
      onPhase: (phase) => {
        layer.dataset.klLaunchPhase = phase
      },
      onFailure: () => complete()
    })
  } catch {
    complete()
  }
  run.done.finally(() => {
    if (layer.isConnected) layer.remove()
  })
  stopTransition = run.cancel
  return run
}

function startHudAbsorb(layer: HTMLElement, delay: number): () => void {
  layer.classList.add('kl-hud-absorb')
  layer.style.setProperty('--kl-absorb-delay', delay + 'ms')
  if (!layer.isConnected) document.body.append(layer)
  const scene = document.querySelector<HTMLElement>('.app-anim')
  const frames: Keyframe[] = [
      { transform: 'none', opacity: 1, filter: 'blur(0)' },
      {
        transform: 'translateY(-28%) scale(.66,.56)',
        opacity: 0.48,
        filter: 'blur(2px)',
        offset: 0.66
      },
      { transform: 'translateY(-48%) scale(.08,.025)', opacity: 0, filter: 'blur(4px)' }
    ]
  const timing: KeyframeAnimationOptions = { delay, duration: 430, easing: 'cubic-bezier(.58,.05,.85,.48)', fill: 'both' }
  const absorb = scene?.animate(frames, timing)
  const plate = layer.querySelector('.kl-freeze-canvas') ||
    ['screen-pass', 'rain-sweep'].includes(layer.dataset.klLaunchRuntime ?? '')
    ? layer.animate(frames, timing) : null
  return () => {
    absorb?.cancel()
    plate?.cancel()
    layer.remove()
  }
}
export function themeLaunchTimeline(
  finishBloom: () => void,
  startAbsorb?: (delay: number) => () => void,
  duration = 1000,
  absorbAt = 410
) {
  const start = performance.now()
  let cancelAbsorb: (() => void) | undefined
  let bloomActive = true
  let absorbStarted = false
  let completedEarly = false
  let cancelled = false
  let resolve!: (value: LaunchFxOutcome) => void
  const completion = () =>
    new Promise<LaunchFxOutcome>((done) => {
      resolve = done
    })
  let done = completion()
  let timer = window.setTimeout(finish, duration)
  function finish() {
    window.clearTimeout(timer)
    if (bloomActive) {
      bloomActive = false
      finishBloom()
    }
    cancelAbsorb?.()
    cancelAbsorb = undefined
    resolve(cancelled ? 'cancelled' : 'done')
  }
  return {
    get done() {
      return done
    },
    prepareHud() {
      if (cancelled || completedEarly || absorbStarted || !startAbsorb) return
      absorbStarted = true
      window.clearTimeout(timer)
      const delay = Math.max(0, absorbAt - (performance.now() - start))
      cancelAbsorb = startAbsorb(delay)
      const beforeAbsorb = resolve
      done = completion()
      const afterAbsorb = resolve
      resolve = (outcome) => {
        beforeAbsorb(outcome)
        afterAbsorb(outcome)
      }
      timer = window.setTimeout(finish, delay + 450)
    },
    /** Finish now without marking the effect cancelled (runtime failure/background). */
    complete() {
      completedEarly = true
      if (!cancelled) finish()
    },
    cancel() {
      cancelled = true
      finish()
    }
  }
}
let activeNativeBrand:string|null=null
let library: ThemeRegistrySnapshot | null = null,
  version = 0,
  unsubscribe: (() => void) | undefined
const consumers = new Set<() => void>()
function subscribeLibrary(listener: () => void) {
  consumers.add(listener)
  if (!unsubscribe && window.api?.themeRegistry) {
    const refresh = () => {
      const seq = ++version
      void window.api
        .themeRegistry()
        .then((next) => {
          if (seq !== version) return
          library = next
          consumers.forEach((update) => update())
        })
        .catch((e) => visualError(String(e)))
    }
    unsubscribe = window.api.onThemesChanged(refresh)
    refresh()
  }
  return () => {
    consumers.delete(listener)
    if (!consumers.size) {
      unsubscribe?.()
      unsubscribe = undefined
      version++
      library = null
    }
  }
}
const readLibrary = () => library
export function useThemeLibrary() {
  return useSyncExternalStore(subscribeLibrary, readLibrary, readLibrary)
}

export interface ActiveAppAppearance {
  id: string
  params: Record<string, ThemeParamValue>
}
let activeAppAppearance: ActiveAppAppearance | null = null
let activeAppKey = 'null'
const appConsumers = new Set<() => void>()
function subscribeActiveApp(listener: () => void) {
  appConsumers.add(listener)
  return () => appConsumers.delete(listener)
}
/**
 * Publish the active app snapshot once. A value-by-value key prevents setting
 * the store from every parent render (and therefore avoids an update loop)
 * while still treating an A → B switch as a distinct snapshot.
 */
export function setActiveAppAppearance(
  id: string | null | undefined,
  params: Record<string, ThemeParamValue> | null | undefined
) {
  const next: ActiveAppAppearance | null = id ? { id, params: params ?? {} } : null
  const key = next ? JSON.stringify([next.id, next.params]) : 'null'
  if (key === activeAppKey) return
  activeAppKey = key
  activeAppAppearance = next
  appConsumers.forEach(update => update())
}
export function activeAppThemeParams(): Record<string, ThemeParamValue> | undefined {
  return activeAppAppearance?.params
}
export function useActiveAppAppearance() {
  return useSyncExternalStore(
    subscribeActiveApp,
    () => activeAppAppearance,
    () => null
  )
}
/** Launcher defaults overlaid with the active app's declared app-level values. */
export function useEffectiveThemeParams(): Record<string, ThemeParamValue> {
  const state = useThemeLibrary()
  const active = useActiveAppAppearance()
  return state ? effectiveThemeParameters(state.packs, state.choice.params, active?.params) : {}
}
export function ThemeRuntime({
  active,
  manualBrand,
  nativeBrand,
  appId,
  appParams,
  manualMaterial,
  materialWork
}: {
  active: boolean
  manualBrand: boolean
  nativeBrand?: string|null
  /** Active app identity and its persisted app-level parameter overrides. */
  appId?: string | null
  appParams?: Record<string, ThemeParamValue> | null
  manualMaterial: boolean
  materialWork?: string | null
}) {
  const state = useThemeLibrary()
  const appParamsKey = JSON.stringify([appId ?? null, appParams ?? null])
  const appValues = appId ? appParams ?? undefined : undefined
  useLayoutEffect(() => {
    setActiveAppAppearance(appId ?? null, appParams ?? null)
  }, [appParamsKey])
  useEffect(()=>{activeNativeBrand=nativeBrand ?? null;return ()=>{activeNativeBrand=null}},[nativeBrand])
  const [reduced, setReduced] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  useEffect(() => {
    const q = matchMedia('(prefers-reduced-motion: reduce)'),
      f = () => setReduced(q.matches)
    q.addEventListener('change', f)
    return () => q.removeEventListener('change', f)
  }, [])
  useEffect(() => () => stopTransition(), [state, active, reduced])
  useEffect(() => {
    if (!state || state.safe || !active || reduced) return
    const pack = state.packs.find(item => item.manifest.id === state.choice.click && !state.choice.disabled.includes(item.manifest.id))
    if (!pack || (!pack.click && !pack.hold)) return
    const clickParams = effectiveThemeParameters(state.packs, state.choice.params, appValues)
    const effects = {
      click: pointerEffect(pack,'click',clickParams,nativeBrand ?? null,appValues),
      hold: pointerEffect(pack,'hold',clickParams,nativeBrand ?? null,appValues)
    }
    return ambienceSurface(document.body, undefined, undefined, true, undefined, undefined, (target, kind) =>
      target instanceof Element && target.closest('.appearance-effect-preview,[aria-label^="预览"]') ? undefined : effects[kind])
  }, [state, active, reduced,nativeBrand,appParamsKey])
  useEffect(() => {
    if (!state || state.safe) return
    const css = state.packs.filter(pack => !state.choice.disabled.includes(pack.manifest.id))
      .flatMap(pack => Object.entries(pack.css).map(([path, text]) => {
        const scope = '[data-theme-pkg="' + pack.manifest.id + '"]'
        return text.replaceAll(scope, scope + '[data-kl-css="' + path + '"]')
      })).join('\n')
    if (!css) return
    const style = document.createElement('style')
    style.dataset.klStyle = 'pack'
    style.textContent = css
    document.head.append(style)
    return () => style.remove()
  }, [state])
  useEffect(() => {
    if (!state || state.safe) return
    const { packs } = state
    const choice={...state.choice,params:nativeThemeParameters(packs,state.choice.params,nativeBrand,appValues)}
    // An explicit app-level extension colour outranks the app's generic manual
    // theme colour for the pack that declares it; other packs keep the manual
    // brand priority. This is what makes the Signal Deck `ink` visibly change
    // when a game also has its own theme colour.
    const appBrandPacks = new Set<string>()
    for (const key of Object.keys(effectiveThemeParameters(packs, {}, appValues))) {
      const [owner, scope, id] = key.split('/')
      const parameter = packs.find(pack => pack.manifest.id === owner)?.parameters
        .find(p => p.scope === scope && p.id === id)
      if (parameter?.bindings.some(b => b.to === 'palette' && b.property === 'brand'))
        appBrandPacks.add(owner)
    }
    const materialId = materialWork && surfaceWorks('materials', state).find(w => w.value === materialWork)?.value
    if (
      !materialId && !choice.global &&
      !Object.keys(choice.areas).length &&
      !Object.keys(choice.scopes).length
    )
      return
    const byId = new Map(
      packs.filter((p) => !choice.disabled.includes(p.manifest.id)).map((p) => [p.manifest.id, p])
    )
    const get = (id?: string | null) => byId.get(id?.split('/')[0] ?? '')
    const pick = (targets: string[], slot: ThemeSlot) => {
      if (slot === 'materials' && materialId) return materialId
      return resolveThemeSlot(choice, targets, slot, (id) => availableSelection(id, state))
    }
    const selected = get(choice.global)
    function materialAt(targets: string[], preferred?: string) {
      const id = pick(targets, 'materials')
      const pack = get(id)
      const name = id?.split('/')[1] ?? preferred ?? (pack && Object.keys(pack.materials)[0])
      const original = pack && name ? pack.materials[name] : undefined
      return {
        pack,
        name,
        original,
        value:
          original && pack
            ? {
                ...original,
                ...boundThemeValues(pack, 'theme', 'material', choice.params),
                ...boundThemeValues(pack, 'material.' + name, 'material', choice.params)
              }
            : undefined
      }
    }
    const material = materialAt([]).value
    const moving = active && !reduced,
      root = document.documentElement
    visualBudget.paused = !moving
    const style = document.createElement('style')
    style.dataset.klStyle = 'palette'
    document.head.append(style)
    const sheet = style.sheet!
    const paletteRule = sheet.cssRules[sheet.insertRule(':is(.app,.dynamic-float) {}', sheet.cssRules.length)] as CSSStyleRule
    const design = selected?.design
    function areaRecipe(pack:ThemePack, area:string, targets:string[]) {
      const base=pack.areas[area]
      const inherited=boundThemeValues(pack,'theme','area',choice.params)
      if (base?.inheritArtwork === false) {
        delete inherited.css
        delete inherited.svg
      }
      return {...base,...inherited,...Object.assign({},...targets.map(t=>boundThemeValues(pack,'target.'+t,'area',choice.params)))} as ThemeAreaRecipe
    }
    const focusPack = get(pick(['focusRing'], 'theme'))
    const focusRecipe = focusPack?.areas.focusRing && areaRecipe(focusPack,'focusRing',['focusRing'])
    const textPack = get(pick(['textAccent'], 'theme'))
    const textRecipe = textPack?.areas.textAccent && areaRecipe(textPack,'textAccent',['textAccent'])
    if (focusRecipe) root.style.setProperty('--kl-focus-color', focusRecipe.color ?? 'var(--brand)')
    if (textRecipe) root.style.setProperty('--kl-selection-color', textRecipe.color ?? 'var(--brand)')
    root.toggleAttribute('data-kl-focus-style', !!focusRecipe)
    const removeFocus=presentKeyboardFocus(el=>{
      const local=el.closest<HTMLElement>('[data-kl-area],[data-kl-mix-boundary]')
      const targets=ancestry(el,local?.dataset.klArea ?? local?.dataset.klMixBoundary)
      targets.push('focusRing')
      const pack=get(pick(targets,'theme'))
      return pack?.areas.focusRing && areaRecipe(pack,'focusRing',targets)
    },protectedArea)
    root.toggleAttribute('data-kl-text-style', !!textRecipe)
    if (design?.font) root.style.setProperty('--kl-font', design.font)
    if (design?.easing) root.style.setProperty('--kl-easing', design.easing)
    if (design?.shadow) root.style.setProperty('--kl-shadow', design.shadow)
    root.style.setProperty('--kl-sweep-ms', (selected?.pageTransition?.sweepMs ?? 720) + 'ms')
    root.toggleAttribute(
      'data-kl-font',
      !!design?.font && !document.getElementById(LAUNCHER_FONT_FACE_STYLE_ID)
    )
    const fonts = new MutationObserver(() =>
      root.toggleAttribute(
        'data-kl-font',
        !!design?.font && !document.getElementById(LAUNCHER_FONT_FACE_STYLE_ID)
      )
    )
    if (design?.font) fonts.observe(document.head, { childList: true })
    function tokens() {
      const rootStyle = getComputedStyle(root)
      const {colors, properties} = resolvePackPalette(
        selected, rootStyle,
        manualBrand && !appBrandPacks.has(selected?.manifest.id ?? ''),
        manualMaterial, choice.params, nativeBrand)
      paletteRule.style.cssText = ''
      for (const [key, value] of Object.entries(properties)) paletteRule.style.setProperty(key,value)
      for (const key of new Set([...Object.keys(colors), ...Object.keys(selected?.light ?? {}), ...Object.keys(selected?.dark ?? {})])) {
        if (colors[key]) root.style.setProperty('--kl-' + key, colors[key])
        else root.style.removeProperty('--kl-' + key)
      }
      root.toggleAttribute('data-kl-palette', !!colors.fg)
      if (material && !manualMaterial) {
        root.style.setProperty(
          '--kl-backdrop',
          `blur(${material.blur}px) saturate(${material.saturation}) brightness(${material.brightness})`
        )
        root.setAttribute('data-kl-material', '')
      }
    }
    tokens()
    let previousInk =
      getComputedStyle(root).getPropertyValue('--fg') +
      '/' +
      getComputedStyle(root).getPropertyValue('--chrome-fg')
    const paletteObserver = new MutationObserver(() => {
      const style = getComputedStyle(root),
        ink = style.getPropertyValue('--fg') + '/' + style.getPropertyValue('--chrome-fg')
      if (previousInk !== ink) {
        previousInk = ink
        tokens()
        sync()
      }
    })
    paletteObserver.observe(root, { attributes: true, attributeFilter: ['style'] })
    const scopedTargets = new Set([...Object.keys(choice.areas), ...Object.keys(choice.scopes)])
    const exactTargets = new Set([...scopedTargets, ...packs.flatMap((pack) => Object.keys(pack.areas))])
    const localTokens = new Map<HTMLElement, string[]>()
    function clearLocal(el: HTMLElement) {
      delete el.dataset.klMixBoundary
      for (const key of localTokens.get(el) ?? []) el.style.removeProperty(key)
      localTokens.delete(el)
    }
    function scopeTokens(el: HTMLElement, paths: string[], alias: string) {
      const id = el.dataset.appearanceTarget
      const direct = (id && choice.scopes[id]) || choice.scopes[alias]
      const theme = (direct && direct.theme) || (id && choice.areas[id]) || choice.areas[alias]
      if (!theme && !direct?.materials) {
        if (localTokens.has(el)) clearLocal(el)
        return
      }
      clearLocal(el)
      if (theme) el.dataset.klMixBoundary = alias
      const base = getComputedStyle(root)
      const properties: string[] = []
      const set = (key: string, value: string) => {
        el.style.setProperty(key, value)
        properties.push(key)
      }
      if (theme) {
        const targetPack = get(theme)
        const {properties} = resolvePackPalette(
          targetPack, base,
          manualBrand && !appBrandPacks.has(targetPack?.manifest.id ?? ''),
          manualMaterial, choice.params, nativeBrand)
        for (const name of paletteHostTokens) {
          const value = properties[name] ?? base.getPropertyValue(name)
          if (value.trim()) set(name, value)
        }
      }
      if (!manualMaterial && (theme || direct?.materials)) {
        const m = materialAt(paths).value
        const value = m
          ? 'blur(' + m.blur + 'px) saturate(' + m.saturation + ') brightness(' + m.brightness + ')'
          : base.getPropertyValue('--glass-backdrop')
        if (value.trim()) set('--glass-backdrop', value)
      }
      if (properties.length) localTokens.set(el, properties)
    }
    const skin = new Map<HTMLElement, { key: string; clean: () => void }>()
    function install(
      el: HTMLElement,
      area: string,
      targets: string[],
      pack: ThemePack,
      recipe: ThemeAreaRecipe,
      key: string
    ) {
      const local = materialAt(targets, recipe.material)
      const materialPack = local.pack,
        material = local.value
      el.dataset.klArea = area
      const removePresentation=presentArea(el,recipe,manualMaterial ? undefined : material,moving)
      el.style.setProperty('--kl-cut', (recipe.cut ?? 0) + 'px')
      el.style.setProperty('--kl-radius', (recipe.radius ?? 0) + 'px')
      if (recipe.shape === 'crystal' && area === 'launchButton') el.dataset.klFaceted = ''
      if (recipe.shape === 'crystal') el.dataset.klCrystal = ''
      if (recipe.color) el.style.setProperty('--kl-accent', recipe.color)
      if (recipe.shimmer !== undefined) el.dataset.klShimmer = String(recipe.shimmer && moving)
      const attach =
        !el.matches('input,img,textarea,select,svg,canvas,video,hr,br,option') &&
        (recipe.rim !== undefined || recipe.shimmer !== undefined || recipe.ripple !== undefined ||
          !Object.hasOwn(AREA_SELECTORS, area) ||
          [
            'launchButton',
            'cards',
            'navSelected',
            'gamesBar',
            'drawer',
            'toast',
            'dialogs',
            'downloadOverlay',
            'forms'
          ].includes(area))
      const decoration = document.createElement('span')
      decoration.dataset.klOrnament = ''
      decoration.dataset.themePkg = pack.manifest.id
      if (recipe.css) decoration.dataset.klCss = recipe.css
      decoration.ariaHidden = 'true'
      decoration.className = 'kl-ornament'
      let stop = () => {}
      let rippleAnimation: Animation | undefined
      const ripple = (event: PointerEvent) => {
        if (!event.isPrimary || event.button !== 0) return
        const surface = decoration.querySelector('.surface') ?? el
        rippleAnimation?.cancel()
        rippleAnimation = surface.animate([
          {boxShadow:'inset 0 0 0 2px var(--kl-accent)'},
          {boxShadow:'inset 0 0 0 10px transparent'}
        ], {duration:320, easing:'ease-out'})
      }
      if (recipe.ripple && moving) el.addEventListener('pointerdown', ripple)
      if (attach) {
        const hostStyle = getComputedStyle(el)
        if (hostStyle.position === 'static') el.classList.add('kl-decoration-anchor')
        // The ornament starts at the padding box, so re-using the host's outer
        // radius would leave two non-concentric arcs (background peeking out at
        // the corner). Use the real inner radius instead.
        const topLeft = parseRadiusPx(hostStyle.borderTopLeftRadius)
        const topRight = parseRadiusPx(hostStyle.borderTopRightRadius)
        const bottomRight = parseRadiusPx(hostStyle.borderBottomRightRadius)
        const bottomLeft = parseRadiusPx(hostStyle.borderBottomLeftRadius)
        if (topLeft !== null && topRight !== null && bottomRight !== null && bottomLeft !== null) {
          decoration.style.borderRadius = radiusCss(
            innerCornerRadii(
              { topLeft, topRight, bottomRight, bottomLeft },
              {
                top: Number.parseFloat(hostStyle.borderTopWidth) || 0,
                right: Number.parseFloat(hostStyle.borderRightWidth) || 0,
                bottom: Number.parseFloat(hostStyle.borderBottomWidth) || 0,
                left: Number.parseFloat(hostStyle.borderLeftWidth) || 0
              }
            )
          )
        }
        for (const role of ['surface', 'rim', 'facet']) {
          const span = document.createElement('span')
          span.className = role
          if (role === 'rim' && recipe.rim !== undefined) {
            span.classList.add('kl-sized-rim')
            span.style.borderWidth = recipe.rim + 'px'
          }
          decoration.append(span)
        }
        if (recipe.svg) {
          const img = document.createElement('img')
          img.className = 'mark'
          img.src = themeAsset(pack.manifest.id, recipe.svg, pack.assetRevision)
          decoration.append(img)
        }
        el.prepend(decoration)
        if (material && materialPack && !manualMaterial) {
          const facet = decoration.querySelector<HTMLElement>('.facet')!
          const grain = material.grain
          if (material.texture) {
            facet.style.backgroundImage =
              'url("' +
              themeAsset(materialPack.manifest.id, material.texture, materialPack.assetRevision) +
              '")'
            facet.style.opacity = String(grain)
          }
          for (const layer of material.layers ?? []) {
            const layerNode = document.createElement('span')
            layerNode.className = 'kl-texture-' + layer.placement
            layerNode.style.setProperty(
              '--kl-map',
              'url("' + themeAsset(materialPack.manifest.id, layer.texture, materialPack.assetRevision) + '")'
            )
            layerNode.style.setProperty(
              '--kl-map-scale',
              layer.placement === 'tile'
                ? 64 * layer.scale + 'px'
                : layer.scale * (layer.placement === 'corners' ? 22 : 100) + '%'
            )
            const intensity = layer.placement === 'corners' ? Math.min(1, grain * 2.5) : 1
            layerNode.style.opacity = String(layer.opacity * intensity)
            if (layer.rotate && layer.placement === 'corners') {
              for (let index = 0; index < 4; index++) {
                const corner = document.createElement('i')
                corner.style.setProperty('--kl-map-angle', Math.round(Math.random() * 46 - 23) + 'deg')
                layerNode.append(corner)
              }
            } else if (layer.rotate) {
              layerNode.style.setProperty('--kl-map-angle', Math.round(Math.random() * 40 - 20) + 'deg')
            }
            decoration.append(layerNode)
          }
        }
        // The launch key keeps its static optical plate even when motion is
        // reduced: the shader has no time uniform, so it only redraws when the
        // wallpaper or size actually changes. Other shader surfaces stay off
        // in that mode to keep the budget quiet.
        if (
          recipe.shader &&
          (area === 'launchButton' ? active : moving) &&
          (area === 'launchButton' || visualBudget.shaders < 2)
        ) {
          const owner = Object.values(pack.materials).find((m) => m.shader === recipe.shader)
          stop = shaderSurface(
            decoration,
            pack,
            recipe.shader,
            owner,
            choice.params,
            undefined,
            undefined,
            targets.map((t) => 'target.' + t)
          )
        } else if (
          area === 'cards' &&
          moving &&
          material?.shader &&
          materialPack &&
          visualBudget.shaders < 2 &&
          el.offsetWidth >= 104 &&
          el.offsetHeight >= 48 &&
          el.getBoundingClientRect().bottom > 0 &&
          el.getBoundingClientRect().top < innerHeight &&
          !manualMaterial
        )
          stop = shaderSurface(
            decoration,
            materialPack,
            material.shader,
            local.original,
            choice.params,
            undefined,
            undefined,
            targets.map((t) => 'target.' + t)
          )
      }
      skin.set(el, {
        key,
        clean: () => {
          removePresentation()
          stop()
          el.removeEventListener('pointerdown', ripple)
          rippleAnimation?.cancel()
          decoration.remove()
          delete el.dataset.klArea
          delete el.dataset.klFaceted
          delete el.dataset.klCrystal
          delete el.dataset.klShimmer
          el.classList.remove('kl-decoration-anchor')
          el.style.removeProperty('--kl-launch-fg')
          for (const key of ['--kl-accent', '--kl-cut', '--kl-radius']) el.style.removeProperty(key)
        }
      })
    }
    let scheduled = 0
    function sync() {
      scheduled = 0
      const remaining = new Set(skin.keys())
      const mapped = new Map<HTMLElement, string>()
      for (const area of [
        'launchButton',
        ...Object.keys(AREA_SELECTORS).filter(
          (a) => a !== 'launchButton' && a !== 'focusRing' && a !== 'clickEffect'
        )
      ])
        document.querySelectorAll<HTMLElement>(AREA_SELECTORS[area]).forEach((el) => {
          if (!mapped.has(el)) {
            mapped.set(el, area)
          }
        })
      document.querySelectorAll<HTMLElement>('[data-appearance-target]').forEach((el) => {
        if (!mapped.has(el) && exactTargets.has(el.dataset.appearanceTarget!))
          mapped.set(el, el.dataset.appearanceTarget!)
      })
      for (const [el, alias] of mapped) {
        if (el.closest(protectedArea + ',' + ownedDecoration)) continue
        const targets = ancestry(el, alias === el.dataset.appearanceTarget ? undefined : alias)
        if (scopedTargets.size) scopeTokens(el, targets, alias)
        const owner = get(pick(targets, 'theme'))
        const actual = el.dataset.appearanceTarget
        const area = actual && owner?.areas[actual] ? actual : alias
        const source = owner?.areas[area]
        const localMaterial = materialAt(targets, source?.material)
        const direct =
          actual && (choice.scopes[actual]?.theme || choice.areas[actual] || choice.scopes[actual]?.materials)
        const pack = source
          ? owner
          : direct
            ? (owner ?? localMaterial.pack)
            : alias === 'cards' && localMaterial.value && !manualMaterial
              ? localMaterial.pack
              : undefined
        if (!pack) continue
        const key = JSON.stringify([
          area,
          pack.manifest.id,
          localMaterial.pack?.manifest.id,
          localMaterial.name,
          targets
        ])
        remaining.delete(el)
        if (skin.get(el)?.key === key) continue
        skin.get(el)?.clean()
        skin.delete(el)
        const recipe = areaRecipe(pack,area,targets)
        install(el, area, targets, pack, recipe, key)
      }
      for (const el of remaining) {
        skin.get(el)?.clean()
        skin.delete(el)
      }
      for (const el of localTokens.keys()) if (!el.isConnected || !mapped.has(el)) clearLocal(el)
    }
    sync()
    const watcher = new MutationObserver((records) => {
      if (
        !scheduled &&
        records.some(
          (r) =>
            (r.type === 'attributes' &&
              r.target instanceof HTMLElement &&
              !r.target.closest(ownedDecoration) &&
              (r.attributeName === 'data-appearance-target'
                ? exactTargets.has(r.target.dataset.appearanceTarget ?? '') || skin.has(r.target)
                : skin.has(r.target) || r.target.matches(selector))) ||
            [...r.addedNodes, ...r.removedNodes].some(
              (n) =>
                n instanceof Element &&
                !n.hasAttribute('data-kl-ornament') &&
                !n.matches('.kl-weather,.kl-snow-cap,.kl-shader') &&
                (n.matches(selector) || !!n.querySelector(selector))
            )
        )
      )
        scheduled = requestAnimationFrame(sync)
    })
    watcher.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'data-appearance-target']
    })
    let mist: HTMLElement | undefined
    let stopPage = () => {}
    let mistTimer = 0
    let title: HTMLElement | null = null
    const clearSweep = () => {
      stopPage()
      mist?.remove()
      title?.classList.remove('kl-swept-title')
      window.clearTimeout(mistTimer)
    }
    function pageSlide(e: AnimationEvent) {
      const stage = e.target
      if (
        !moving ||
        e.animationName !== 'appIn' ||
        !(stage instanceof HTMLElement) ||
        !stage.matches('.stage')
      )
        return
      const pagePack = get(pick(ancestry(stage, 'transition'), 'pageTransition'))
      const intro = pagePack?.pageTransition
      if (!pagePack || !intro) return
      const tuning = boundThemeValues(pagePack, 'transition.page', 'effect', choice.params)
      const duration = Number(tuning.sweepMs ?? intro.sweepMs)
      clearSweep()
      const start = performance.now()
      if (intro.runtime === 'rain-sweep') {
        const recipe = rainSweepFor(pagePack, choice, nativeBrand ?? hostBrandColor())
        if (typeof tuning.color === 'string' && /^#[\da-f]{6}$/i.test(tuning.color))
          recipe.color = tuning.color
        stopPage = mountRainSweep({
          host: stage,
          ...recipe,
          direction: sweepDirection(tuning.direction, intro.direction ?? 'right'),
          duration,
          className: 'kl-page-sweep',
          zIndex: 30
        })
      } else {
        if (intro.shader) {
          mist = document.createElement('span')
          mist.className = 'kl-page-mist'
          mist.ariaHidden = 'true'
          mist.style.setProperty('--kl-sweep-ms', duration + 'ms')
          stage.prepend(mist)
          stopPage = shaderSurface(
            mist,
            pagePack,
            intro.shader,
            undefined,
            choice.params,
            () => Math.min(1, (performance.now() - start) / duration),
            undefined,
            ['transition.page']
          )
        }
        title = stage.querySelector<HTMLElement>('.page-title,.hi-title')
        title?.classList.add('kl-swept-title')
      }
      mistTimer = window.setTimeout(clearSweep, duration + 50)
    }
    document.addEventListener('animationstart', pageSlide)
    // The bar wipe follows the theme applied to the real game-bar element, not
    // the launcher scene atmosphere. Changing the scene selection cannot paint
    // this bare bar.
    const barSignal = moving
      ? gamesBarSignal(
          { ...state, choice },
          ancestry(document.querySelector('.games-wrap'), 'gamesBar'),
          nativeBrand ?? hostBrandColor()
        )
      : undefined
    const stopGameBar = barSignal ? startGamesBarSignal(document.body, barSignal) : undefined

    return () => {
      removeFocus()
      watcher.disconnect()
      for (const el of localTokens.keys()) clearLocal(el)
      fonts.disconnect()
      paletteObserver.disconnect()
      root.removeAttribute('data-kl-palette')
      document.removeEventListener('animationstart', pageSlide)
      clearSweep()
      cancelAnimationFrame(scheduled)
      stopGameBar?.()
      stopTransition()
      for (const { clean } of skin.values()) clean()
      style.remove()
      for (const name of [
        'brand',
        'fg',
        'fg2',
        'fg3',
        'chrome-fg',
        'chrome-fg2',
        'glass',
        'rim',
        'sheen',
        'backdrop',
        'font',
        'easing',
        'shadow',
        'sweep-ms'
      ])
        root.style.removeProperty('--kl-' + name)
      root.removeAttribute('data-kl-material')
      root.removeAttribute('data-kl-font')
      root.removeAttribute('data-kl-focus-style')
      root.removeAttribute('data-kl-text-style')
      root.style.removeProperty('--kl-focus-color')
      root.style.removeProperty('--kl-selection-color')
      visualBudget.paused = true
    }
  }, [state, active, reduced, manualBrand, nativeBrand, appParamsKey, manualMaterial, materialWork])
  return null
}
