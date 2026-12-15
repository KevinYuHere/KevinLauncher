import { readFileSync } from 'node:fs'
import { createElement, type FunctionComponent } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  HUD_HANDOVER_DURATION_MS,
  HUD_HANDOVER_SETTLE_MS,
  HUD_MONITOR_READY_TIMEOUT_MS,
  advanceHudHandover,
  createHudHandoverState,
  expireHudHandover,
  hudHandoverFront,
  hudMonitorValuesReady,
  type HudHandoverEvent,
  type HudHandoverState
} from '../src/renderer/src/components/hudHandover'
import {
  HUD_SWEEP_DURATION_MS,
  usesHudRainSweep
} from '../src/renderer/src/components/hudSweep'
import {
  KevinHudOverlay,
  type KevinHudOverlayProps
} from '../src/renderer/src/components/KevinHudOverlay'
import { KEVIN_HUD_CLOSE_DELAY_MS } from '../src/shared/kevinHudMotion'
import { DEFAULT_KEVIN_HUD, type KevinHudFrame } from '../src/shared/kevinHud'

let sequence = 0

beforeEach(() => {
  sequence = 0
})

function event(overrides: Partial<HudHandoverEvent> = {}): HudHandoverEvent {
  sequence += 1
  return {
    phase: 'monitor',
    session: 0,
    token: sequence,
    reducedMotion: false,
    configDirection: 'center',
    ...overrides
  }
}

function step(
  state: HudHandoverState,
  phase: KevinHudFrame['phase'] | null,
  overrides: Partial<HudHandoverEvent> = {}
): HudHandoverState {
  return advanceHudHandover(state, event({ phase, ...overrides }))
}

function settledMonitor(): HudHandoverState {
  return step(step(createHudHandoverState(), 'announce'), 'monitor')
}

describe('HUD announce → monitor content handover state', () => {
  it('maps the skin/app direction to one travelling frontier', () => {
    // A skin's direction is its rain flow and owns the frontier when present.
    expect(hudHandoverFront('right', 'left')).toBe('right')
    expect(hudHandoverFront('left', 'right')).toBe('left')
    // The app direction is the plate entrance side: left enters from the left,
    // so the frontier travels right (and the exact mirror for right).
    expect(hudHandoverFront(undefined, 'left')).toBe('right')
    expect(hudHandoverFront(undefined, 'right')).toBe('left')
    expect(hudHandoverFront(undefined, 'top')).toBe('down')
    expect(hudHandoverFront(undefined, 'bottom')).toBe('up')
    expect(hudHandoverFront(undefined, 'center')).toBe('center')
    expect(hudHandoverFront(null, null)).toBe('center')
  })

  it('starts exactly one run for the real announce → monitor entry', () => {
    let state = step(createHudHandoverState(), 'announce')
    expect(state.run).toBeNull()

    state = step(state, 'monitor')
    expect(state.run).toMatchObject({
      direction: 'center',
      durationMs: HUD_HANDOVER_DURATION_MS,
      from: 'announce',
      to: 'monitor'
    })
    const first = state.run

    // Ordinary realtime monitor refreshes keep the same run; they must neither
    // replay the whole stage nor mint another token.
    state = step(state, 'monitor')
    expect(state.run).toBe(first)
    state = step(state, 'monitor', { token: 99 })
    expect(state.run).toBe(first)
  })

  it('reuses the existing HUD sweep clock and stays inside the close delay', () => {
    expect(HUD_HANDOVER_DURATION_MS).toBe(HUD_SWEEP_DURATION_MS)
    expect(HUD_HANDOVER_DURATION_MS).toBeLessThan(KEVIN_HUD_CLOSE_DELAY_MS)
    expect(HUD_HANDOVER_SETTLE_MS).toBeGreaterThanOrEqual(0)
    const state = settledMonitor()
    expect(state.run?.durationMs).toBe(HUD_HANDOVER_DURATION_MS)
  })

  it('snapshots the skin direction and keeps it across later monitor samples', () => {
    let state = step(createHudHandoverState(), 'announce', {
      skinDirection: 'left',
      configDirection: 'right'
    })
    state = step(state, 'monitor', {
      skinDirection: 'left',
      configDirection: 'right'
    })
    expect(state.run?.direction).toBe('left')
    const first = state.run
    // A skin edit or a sample update while the monitor is visible does not
    // restart or re-aim the running handover.
    state = step(state, 'monitor', {
      skinDirection: 'right',
      configDirection: 'left'
    })
    expect(state.run).toBe(first)
  })

  it('never runs for a first direct monitor frame', () => {
    const direct = step(createHudHandoverState(), 'monitor')
    expect(direct.run).toBeNull()
    expect(direct.phase).toBe('monitor')
  })

  it('clears on exit/hide and cannot be resurrected by a late monitor frame', () => {
    let state = settledMonitor()
    expect(state.run).not.toBeNull()

    state = step(state, 'exit')
    expect(state.run).toBeNull()
    const late = step(state, 'monitor')
    expect(late.run).toBeNull()
    expect(late.phase).toBe('monitor')

    // A hidden/unmounted surface behaves the same as an exit.
    state = step(settledMonitor(), null)
    expect(state.run).toBeNull()
    expect(step(state, 'monitor').run).toBeNull()
  })

  it('starts one new run only for a genuinely new shown session', () => {
    let state = settledMonitor()
    const first = state.run
    state = step(state, 'exit')
    state = step(state, 'announce', { session: 1 })
    expect(state.run).toBeNull()

    state = step(state, 'monitor', { session: 1 })
    expect(state.run).not.toBeNull()
    expect(state.run?.token).not.toBe(first?.token)
    expect(state.session).toBe(1)
  })

  it('never runs with reduced motion, including when it turns on mid-run', () => {
    let state = step(createHudHandoverState(), 'announce')
    state = step(state, 'monitor', { reducedMotion: true })
    expect(state.run).toBeNull()

    state = settledMonitor()
    expect(state.run).not.toBeNull()
    state = step(state, 'monitor', { reducedMotion: true })
    expect(state.run).toBeNull()
  })

  it('expires only its own token and then stays settled', () => {
    const state = settledMonitor()
    const run = state.run!
    expect(expireHudHandover(state, run.token + 100)).toBe(state)
    const expired = expireHudHandover(state, run.token)
    expect(expired.run).toBeNull()
    // Later samples after the finite run are ordinary monitor updates.
    expect(step(expired, 'monitor').run).toBeNull()
  })

  it('does not depend on sampled values (confirmed/first-sample race)', () => {
    // The event contract carries only the phase stream and theme direction, so
    // a monitor frame with no FPS/CPU/GPU yet and a later populated sample are
    // indistinguishable here: one announcement owns exactly one handover.
    const state = settledMonitor()
    const run = state.run
    expect(run).toMatchObject({ from: 'announce', to: 'monitor' })
    // An empty first sample followed by a populated one keeps the very same run
    // object; neither update may restart the whole text stage.
    expect(step(state, 'monitor').run).toBe(run)
    expect(step(step(state, 'monitor'), 'monitor').run).toBe(run)
    expect(Object.keys(event())).not.toContain('values')
  })
})

describe('monitor content readiness', () => {
  it('waits for one real sampled metric, not the phase deadline', () => {
    expect(hudMonitorValuesReady({}, ['fps', 'cpu', 'gpu'])).toBe(false)
    expect(hudMonitorValuesReady({ fps: null, cpu: null, gpu: null }, ['fps', 'cpu', 'gpu'])).toBe(false)
    expect(hudMonitorValuesReady({ fps: '--', cpu: '--' }, ['fps', 'cpu'])).toBe(false)
    expect(hudMonitorValuesReady({ fps: '144' }, ['fps', 'cpu', 'gpu'])).toBe(true)
    expect(hudMonitorValuesReady({ cpu: '31%' }, ['fps', 'cpu'])).toBe(true)
    expect(hudMonitorValuesReady({ memory: '9.7 / 31.3 GB · 31%' }, ['memory'])).toBe(true)
  })

  it('treats identity and clock-like metrics as already resolved', () => {
    expect(hudMonitorValuesReady({}, ['clock'])).toBe(true)
    expect(hudMonitorValuesReady({}, ['appName', 'sessionTime', 'totalTime'])).toBe(true)
    expect(hudMonitorValuesReady({}, [])).toBe(true)
    expect(hudMonitorValuesReady({ clock: '23:08' }, ['clock', 'fps'])).toBe(false)
    expect(hudMonitorValuesReady({ clock: '23:08', fps: '60' }, ['clock', 'fps'])).toBe(true)
  })

  it('keeps the bounded fallback shorter than the announcement itself', () => {
    expect(HUD_MONITOR_READY_TIMEOUT_MS).toBeGreaterThan(0)
    expect(HUD_MONITOR_READY_TIMEOUT_MS).toBeLessThanOrEqual(1_500)
  })
})

function frame(overrides: Partial<KevinHudFrame> = {}): KevinHudFrame {
  return {
    phase: 'monitor',
    config: { ...DEFAULT_KEVIN_HUD, metrics: ['fps', 'cpu', 'gpu'] },
    appName: '测试游戏',
    iconUrl: null,
    fontFamily: null,
    appGlass: null,
    values: { fps: '144', cpu: '31%', gpu: '72%' },
    ...overrides
  }
}

const render = (value: KevinHudFrame): string =>
  renderToStaticMarkup(
    createElement(KevinHudOverlay as FunctionComponent<KevinHudOverlayProps>, {
      frame: value
    })
  )

describe('HUD handover renderer entry and preserved stages', () => {
  it('renders a direct monitor frame without a stale handover layer', () => {
    const html = render(frame())
    expect(html).toContain('kevin-hud-bank')
    expect(html).toContain('data-phase="monitor"')
    expect(html).not.toContain('data-khud-handover')
    expect(html).not.toContain('kevin-hud-handover-out')
  })

  it('keeps the announcement identity as the only real content before monitor', () => {
    const html = render(frame({ phase: 'announce', values: {} }))
    expect(html).toContain('kevin-hud-identity')
    expect(html).toContain('kevin-hud-launching')
    expect(html).toContain('启动中')
    expect(html).not.toContain('kevin-hud-handover-out')
    expect(html).not.toContain('data-khud-handover')
    expect(html).not.toContain('kevin-hud-bank')
  })

  function overlaySources(): string {
    return ['KevinHudOverlay.tsx', 'useHudFrame.ts', 'useHudMotion.ts', 'useHudMeasurements.ts']
      .map((file) => readFileSync('src/renderer/src/components/' + file, 'utf8')).join('\n')
  }

  it('keeps the existing HUD entrance/exit sweep, not a second window or stage', () => {
    const overlay = overlaySources()
    expect(overlay).toContain('HudSweepCanvas')
    expect(overlay).toContain('HudRainCanvas')
    expect(overlay).toContain('data-hud-sweep=')
    expect(overlay).toContain('nextHudSweepRun')
    expect(overlay).not.toContain('new BrowserWindow')
    expect(overlay).not.toContain('kevinHud.open')
    expect(overlay).not.toContain('new MutationObserver')
  })

  it('drives the handover from the phase stream only and clears it on exit', () => {
    const overlay = overlaySources()
    expect(overlay).toContain("from './hudHandover'")
    expect(overlay).toContain('advanceHudHandover')
    expect(overlay).toContain('expireHudHandover')
    expect(overlay).toContain('handoverMachine')
    expect(overlay).toContain('renderIdentity(true)')
    expect(overlay).toContain(
      '{handoverActive ? renderIdentity(true) : null}'
    )
    // The transient copy is excluded from the reveal measurement and from the
    // accessibility tree; the bank remains the only measured content.
    expect(overlay).toContain("data-khud-reveal={outgoing ? undefined : 'identity'}")
    expect(overlay).toContain('aria-hidden={outgoing ? true : undefined}')
    expect(overlay).toContain(
      "data-khud-handover={handoverActive ? 'announce-monitor' : undefined}"
    )
    expect(overlay).toContain('data-khud-handover-direction')
    // The effect only observes a real phase/show change or the first real
    // sample; a telemetry sample while ready cannot replay the transition.
    expect(overlay).toMatch(/\}, \[entryEpoch, phase, monitorPreparing\]\)/)
    expect(overlay).toContain('hudMonitorValuesReady')
    expect(overlay).toContain('HUD_MONITOR_READY_TIMEOUT_MS')
    expect(overlay).toContain("phase: monitorPreparing ? 'announce' : phase")
    // The handover replaces the generic item reveal for this show. If the
    // transient attribute is later removed, the surface must still be idle so
    // the settled bank can never start a second entrance.
    expect(overlay).toContain("setMotionMode('idle')")
  })

  it('keeps the transient layer out of layout and out of the close clock', () => {
    const css = readFileSync(
      'src/renderer/src/assets/kevinHudOverlay.css',
      'utf8'
    )
    expect(css).toContain('@property --khud-handover-front')
    expect(css).toContain('syntax: \'<percentage>\'')
    // A readable mid-point: the old sweep easing passes ~93% of the frontier at
    // half time, so the outgoing content is gone before the eye can follow it.
    expect(css).toContain('--khud-handover-ease: cubic-bezier(0.4, 0, 0.6, 1)')
    expect(css).not.toMatch(
      /data-khud-handover='announce-monitor'[^}]*animation-timing-function:\s*cubic-bezier\(0\.2, 0\.72, 0\.2, 1\)/s
    )
    expect(css).toContain('.kevin-hud-handover-out {')
    // The transient copy carries both `kevin-hud-identity` and
    // `kevin-hud-handover-out` on the same element. A descendant selector here
    // silently leaves the outgoing identity unmasked, so the old content stays
    // fully painted over the incoming bank until the run is removed: the
    // reported freeze-then-jump. Guard both the selector and its mask.
    expect(css).not.toContain('.kevin-hud-handover-out .kevin-hud-identity')
    const outgoingMasks = [
      ...css.matchAll(
        /\[data-khud-handover-direction='(?:right|left|down|up)'\] \.kevin-hud-handover-out \{([^}]*)\}/g
      )
    ]
    expect(outgoingMasks).toHaveLength(4)
    for (const [, body] of outgoingMasks) {
      expect(body).toContain('mask-image: linear-gradient(')
      expect(body).toContain('var(--khud-handover-front')
    }
    expect(css).toMatch(
      /\.kevin-hud-content\[data-memory-only='true'\] \.kevin-hud-handover-out \{[^}]*mask-image: none/s
    )
    expect(css).toMatch(
      /\.kevin-hud-handover-out\s*\{[^}]*position:\s*absolute/s
    )
    expect(css).toMatch(/\.kevin-hud-handover-out\s*\{[^}]*pointer-events:\s*none/s)
    expect(css).toContain("[data-khud-handover='announce-monitor']")
    for (const direction of ['right', 'left', 'down', 'up', 'center']) {
      expect(css).toContain(`[data-khud-handover-direction='${direction}']`)
    }
    expect(css).toContain('mask-image: linear-gradient(')
    expect(css).toContain('-webkit-mask-image: linear-gradient(')
    expect(css).toContain('var(--khud-handover-front')
    // The settled bank must never be re-animated by removing the transient
    // attribute: only the outgoing copy suppresses descendant animations.
    expect(css).not.toContain('.kevin-hud-bank [data-khud-reveal]')
    // The memory-only composition has a flush content box; it must not stretch
    // one mask across two different geometries.
    expect(css).toContain(
      ".kevin-hud-content[data-memory-only='true'] .kevin-hud-bank"
    )
    expect(css).toContain('kevin-hud-handover-in-fade')

    // The content clock only moves the shared frontier token. No run may grow
    // or move the measured plate/host.
    const frontStart = css.indexOf('@keyframes kevin-hud-handover-front')
    const nextKeyframes = css.indexOf('@keyframes', frontStart + 1)
    const front = css.slice(
      frontStart,
      nextKeyframes > frontStart ? nextKeyframes : undefined
    )
    expect(frontStart).toBeGreaterThanOrEqual(0)
    expect(front).toContain('--khud-handover-front: -20%')
    expect(front).toContain('--khud-handover-front: 120%')
    expect(front).not.toMatch(
      /\b(?:width|height|top|right|left|bottom|transform|inset|margin|padding)\s*:/
    )

    const reduced = css.slice(css.indexOf('prefers-reduced-motion: reduce'))
    expect(reduced).toContain('mask-image: none !important')
    expect(reduced).toContain('display: none')
  })

  it('still recognizes the official Signal Deck skin as the same one HUD', () => {
    expect(usesHudRainSweep({
      id: 'creators.signal-deck',
      visibilityMotion: 'rain-sweep',
      cut: 0,
      accent: '#E7395C',
      snow: false,
      accumulation: 'off',
      thickness: 0,
      seconds: 30,
      shimmer: false,
      ripple: false
    })).toBe(true)
  })
})
