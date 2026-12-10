import { readFileSync } from 'node:fs'
import { createElement, type FunctionComponent } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
  buildRainSweepField,
  drawRainSweep
} from '../src/renderer/src/theme/rainSweep'
import { KEVIN_HUD_CLOSE_DELAY_MS } from '../src/shared/kevinHudMotion'
import { DEFAULT_KEVIN_HUD, type KevinHudFrame } from '../src/shared/kevinHud'
import { OFFICIAL_SIGNAL_DECK } from '../src/shared/officialExtensions'
import {
  HUD_SWEEP_DURATION_MS,
  createHudSweepController,
  hudSweepDirection,
  hudSweepEdgeFraction,
  hudSweepEdgePx,
  hudSweepExitFromEnter,
  hudSweepProgress,
  hudSweepRecipe,
  usesHudRainSweep,
  nextHudSweepRun,
  type HudSweepRun,
  type HudSweepScheduler,
  type HudSweepSurfacePort
} from '../src/renderer/src/components/hudSweep'
import {
  KevinHudOverlay,
  type KevinHudOverlayProps
} from '../src/renderer/src/components/KevinHudOverlay'

type Skin = NonNullable<KevinHudFrame['themeSkin']>

const rainSkin: Skin = {
  id: OFFICIAL_SIGNAL_DECK,
  visibilityMotion: 'rain-sweep',
  cssPath: 'hud/rain.css',
  glyphFlow: 'rain',
  direction: 'right',
  edge: 'top',
  accent: '#E7395C',
  rainDensity: 30,
  rainStyle: 'filament',
  cut: 0,
  snow: false,
  accumulation: 'off',
  thickness: 0,
  seconds: 30,
  rim: 0,
  shimmer: false,
  ripple: false
}

const glowSkin: Skin = {
  ...rainSkin,
  cssPath: 'hud/glow.css',
  direction: 'left',
  edge: 'right'
}

const otherSkin: Skin = {
  ...rainSkin,
  id: 'studio.other-hud',
  visibilityMotion: undefined
}

function run(overrides: Partial<HudSweepRun> = {}): HudSweepRun {
  return { mode: 'enter', token: 1, from: 0, done: false, ...overrides }
}

function state(
  overrides: Partial<Parameters<typeof nextHudSweepRun>[0]> = {}
): ReturnType<typeof nextHudSweepRun> {
  return nextHudSweepRun({
    skin: rainSkin,
    phase: 'announce',
    previousPhase: null,
    reducedMotion: false,
    current: null,
    progress: 0,
    ...overrides
  })
}

describe('Signal Deck HUD sweep selection and geometry', () => {
  it('opts in both declared rain and glow HUD modes', () => {
    expect(usesHudRainSweep(rainSkin)).toBe(true)
    expect(usesHudRainSweep(glowSkin)).toBe(true)
    expect(usesHudRainSweep(otherSkin)).toBe(false)
    expect(usesHudRainSweep(undefined)).toBe(false)
    expect(usesHudRainSweep({ ...rainSkin, visibilityMotion: undefined })).toBe(false)
    expect(hudSweepDirection('enter')).toBe('right')
    expect(hudSweepDirection('exit')).toBe('left')
  })

  it('keeps the shared recipe tied to the resolved skin, never the stable dashes', () => {
    expect(hudSweepRecipe(rainSkin)).toEqual({
      color: '#E7395C',
      density: 30,
      style: 'filament',
      seed: 0
    })
    expect(hudSweepRecipe(glowSkin)).toMatchObject({
      color: '#E7395C',
      density: 30,
      style: 'filament'
    })
  })

  it('reveals left→right on entrance and right→left on exit on the same band', () => {
    expect(hudSweepEdgeFraction('enter', 0)).toBe(0)
    expect(hudSweepEdgeFraction('exit', 0)).toBe(1)
    expect(hudSweepEdgeFraction('enter', 1)).toBe(1)
    expect(hudSweepEdgeFraction('exit', 1)).toBe(0)
    let previous = -1
    for (let step = 0; step <= 20; step += 1) {
      const value = hudSweepEdgeFraction('enter', step / 20)
      expect(value).toBeGreaterThanOrEqual(previous)
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThanOrEqual(1)
      previous = value
    }
    previous = 2
    for (let step = 0; step <= 20; step += 1) {
      const value = hudSweepEdgeFraction('exit', step / 20)
      expect(value).toBeLessThanOrEqual(previous)
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThanOrEqual(1)
      previous = value
    }
    // The close travels on the same band, from fully revealed back to hidden.
    // The band is wider than the HUD, so both ends stay clamped until the
    // curtain has actually entered the surface.
    for (const progress of [0.5, 0.75, 0.9]) {
      expect(hudSweepEdgeFraction('exit', progress)).toBeGreaterThan(0)
      expect(hudSweepEdgeFraction('exit', progress)).toBeLessThan(1)
    }
  })

  it('uses CSS pixels clamped to the live HUD width', () => {
    expect(hudSweepEdgePx('enter', 0, 640)).toBe(0)
    expect(hudSweepEdgePx('exit', 0, 640)).toBe(640)
    expect(hudSweepEdgePx('enter', 1, 640)).toBe(640)
    expect(hudSweepEdgePx('exit', 1, 640)).toBeCloseTo(0, 6)
    expect(hudSweepEdgePx('enter', 0.5, 640)).toBeCloseTo(
      hudSweepEdgeFraction('enter', 0.5) * 640,
      3
    )
    expect(hudSweepEdgePx('enter', 0.5, 0)).toBe(0)
    expect(hudSweepEdgePx('exit', 0.5, Number.NaN)).toBe(0)
  })

  it('keeps quick closes on the current reveal edge instead of jumping', () => {
    for (const progress of [0, 0.2, 0.45, 0.7, 0.95]) {
      const from = hudSweepExitFromEnter(progress)
      expect(from).toBeGreaterThanOrEqual(0)
      expect(from).toBeLessThanOrEqual(1)
      expect(hudSweepEdgeFraction('exit', from)).toBeCloseTo(
        hudSweepEdgeFraction('enter', progress),
        5
      )
    }
    expect(hudSweepExitFromEnter(1)).toBe(0)
    expect(hudSweepExitFromEnter(0)).toBeGreaterThan(0.9)
  })
})

function fakeSweepCanvas() {
  let drawn = 0
  const gradient = { addColorStop: vi.fn() }
  const ctx: Record<string, unknown> = {
    font: '',
    textBaseline: '',
    textAlign: '',
    fillStyle: '',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    clearRect: vi.fn(),
    fillText: vi.fn(),
    fillRect: vi.fn(),
    createRadialGradient: vi.fn(() => gradient),
    createLinearGradient: vi.fn(() => gradient),
    drawImage: vi.fn(() => {
      drawn += 1
    })
  }
  return {
    canvas: { width: 0, height: 0, getContext: () => ctx },
    ctx: ctx as unknown as CanvasRenderingContext2D,
    drawn: () => drawn
  }
}

describe('HUD sweep against the shared painter', () => {
  it('paints the shared field across the gesture and clears both endpoints', () => {
    const fake = fakeSweepCanvas()
    vi.stubGlobal('document', { createElement: () => fake.canvas })
    try {
      const field = buildRainSweepField(
        { color: '#E7395C', density: 30, style: 'filament' },
        'right',
        48
      )
      const draws = (progress: number) => {
        const before = fake.drawn()
        drawRainSweep(fake.ctx, field, 640, 48, progress * 0.52, progress, 'right')
        return fake.drawn() - before
      }
      expect(draws(0)).toBe(0)
      expect(draws(0.5)).toBeGreaterThan(0)
      expect(draws(0.75)).toBeGreaterThan(0)
      expect(draws(1)).toBe(0)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('Signal Deck HUD sweep phase state', () => {
  it('starts one entrance on the first visible frame and never on a live update', () => {
    const first = state()
    expect(first).toMatchObject({ mode: 'enter', token: 1, from: 0, done: false })
    expect(
      nextHudSweepRun({
        skin: rainSkin,
        phase: 'monitor',
        previousPhase: 'monitor',
        reducedMotion: false,
        current: null,
        progress: 0
      })
    ).toBeNull()
    // Same show and same run: no second entrance.
    expect(state({ current: first, progress: 0.3 })).toEqual(first)
  })

  it('closes with a reverse run that starts from the live edge', () => {
    const enter = run()
    const exit = state({ phase: 'exit', previousPhase: 'monitor', current: enter, progress: 0.5 })
    expect(exit).toMatchObject({ mode: 'exit', token: enter.token + 1, done: false })
    expect(exit!.from).toBeCloseTo(hudSweepExitFromEnter(0.5), 6)
    // A settled entrance closes from the full plate.
    const full = state({ phase: 'exit', previousPhase: 'monitor', current: run(), progress: 1 })
    expect(full).toMatchObject({ mode: 'exit', from: 0 })
    // A second exit frame keeps the same run.
    expect(
      state({ phase: 'exit', previousPhase: 'exit', current: exit, progress: 0.6 })
    ).toEqual(exit)
  })

  it('starts a fresh entrance when the HUD really re-enters, but not on skin edits', () => {
    const closed = run({ mode: 'exit', token: 3, from: 0, done: true })
    const reentry = state({ phase: 'announce', previousPhase: 'exit', current: closed })
    expect(reentry).toMatchObject({ mode: 'enter', token: 4, from: 0, done: false })
    expect(
      nextHudSweepRun({
        skin: glowSkin,
        phase: 'monitor',
        previousPhase: 'monitor',
        reducedMotion: false,
        current: reentry,
        progress: 0.2
      })
    ).toEqual(reentry)
  })

  it('never runs for another skin, a disabled extension or reduced motion', () => {
    expect(state({ skin: otherSkin })).toBeNull()
    expect(state({ skin: undefined })).toBeNull()
    expect(state({ reducedMotion: true })).toBeNull()
    expect(state({ phase: 'monitor', previousPhase: 'monitor' })).toBeNull()
    expect(state({ phase: null })).toBeNull()
  })

  it('keeps the reveal inside the real native close delay', () => {
    expect(HUD_SWEEP_DURATION_MS).toBe(520)
    expect(HUD_SWEEP_DURATION_MS).toBeLessThan(KEVIN_HUD_CLOSE_DELAY_MS)
    expect(hudSweepProgress(260, 0)).toBeCloseTo(0.5, 6)
    expect(hudSweepProgress(999, 0.5)).toBe(1)
    expect(hudSweepProgress(0, 0.5)).toBe(0.5)
    expect(hudSweepProgress(100, Number.NaN)).toBeCloseTo(100 / HUD_SWEEP_DURATION_MS, 6)
  })
})

interface FakeScheduler extends HudSweepScheduler {
  pending(): number
  advance(ms: number): void
}

function fakeScheduler(): FakeScheduler {
  let now = 0
  let id = 0
  const queue = new Map<number, (now: number) => void>()
  return {
    now: () => now,
    request(callback) {
      id += 1
      queue.set(id, callback)
      return id
    },
    cancel(handle) {
      queue.delete(handle)
    },
    pending: () => queue.size,
    advance(ms) {
      now += ms
      const callbacks = [...queue.values()]
      queue.clear()
      for (const callback of callbacks) callback(now)
    }
  }
}

function fakeSurface() {
  const reveals: number[] = []
  const paints: number[] = []
  const surface: HudSweepSurfacePort = {
    measure: () => ({ width: 600, height: 48 }),
    reveal: (progress) => reveals.push(progress),
    paint: (progress) => paints.push(progress)
  }
  return { surface, reveals, paints }
}

describe('HUD sweep controller mount/unmount', () => {
  it('advances one clock from 0 to 1 and completes once', () => {
    const scheduler = fakeScheduler()
    const { surface, reveals, paints } = fakeSurface()
    const done = vi.fn()
    const controller = createHudSweepController({
      mode: 'enter',
      surface,
      scheduler,
      onDone: done
    })
    expect(scheduler.pending()).toBe(1)
    scheduler.advance(260)
    expect(paints.at(-1)).toBeCloseTo(0.5, 6)
    expect(reveals.at(-1)).toBeCloseTo(0.5, 6)
    scheduler.advance(260)
    expect(paints.at(-1)).toBe(1)
    expect(done).toHaveBeenCalledTimes(1)
    expect(done).toHaveBeenCalledWith('enter')
    expect(controller.done()).toBe(true)
    expect(scheduler.pending()).toBe(0)
  })

  it('cancels on unmount without completing or painting again', () => {
    const scheduler = fakeScheduler()
    const { surface, paints } = fakeSurface()
    const done = vi.fn()
    const controller = createHudSweepController({ mode: 'enter', surface, scheduler, onDone: done })
    scheduler.advance(100)
    const painted = paints.length
    controller.dispose()
    scheduler.advance(1000)
    expect(paints).toHaveLength(painted)
    expect(done).not.toHaveBeenCalled()
    expect(scheduler.pending()).toBe(0)
  })

  it('pauses without losing elapsed time and resumes the same run', () => {
    const scheduler = fakeScheduler()
    const { surface, paints } = fakeSurface()
    const controller = createHudSweepController({ mode: 'enter', surface, scheduler })
    scheduler.advance(260)
    const before = paints.at(-1)!
    controller.pause()
    scheduler.advance(500)
    expect(paints.at(-1)).toBe(before)
    controller.resume()
    scheduler.advance(100)
    expect(paints.at(-1)).toBeGreaterThan(before)
    expect(paints.at(-1)).toBeLessThan(1)
  })

  it('stays asleep while the window reports paused and resumes on demand', () => {
    const scheduler = fakeScheduler()
    const { surface, paints } = fakeSurface()
    let paused = false
    const controller = createHudSweepController({
      mode: 'enter',
      surface,
      scheduler,
      isPaused: () => paused
    })
    paused = true
    scheduler.advance(16)
    expect(paints).toHaveLength(0)
    expect(scheduler.pending()).toBe(0)
    paused = false
    controller.resume()
    scheduler.advance(260)
    expect(paints.at(-1)).toBeGreaterThan(0)
  })

  it('starts a quick reverse from the requested edge', () => {
    const scheduler = fakeScheduler()
    const { surface, reveals } = fakeSurface()
    const from = hudSweepExitFromEnter(0.5)
    createHudSweepController({ mode: 'exit', from, surface, scheduler })
    scheduler.advance(16)
    expect(reveals[0]).toBeGreaterThanOrEqual(from)
    expect(reveals[0]).toBeLessThanOrEqual(1)
  })

  it('completes immediately for reduced motion or a dead end', () => {
    const scheduler = fakeScheduler()
    const { surface, reveals } = fakeSurface()
    const done = vi.fn()
    const controller = createHudSweepController({
      mode: 'exit',
      from: 1,
      surface,
      scheduler,
      onDone: done
    })
    expect(reveals).toEqual([1])
    expect(done).toHaveBeenCalledWith('exit')
    expect(controller.done()).toBe(true)
    expect(scheduler.pending()).toBe(0)
  })
})

describe('HUD sweep integration', () => {
  const render = (frame: KevinHudFrame) =>
    renderToStaticMarkup(
      createElement(KevinHudOverlay as FunctionComponent<KevinHudOverlayProps>, { frame })
    )

  const frame = (skin?: Skin, phase: KevinHudFrame['phase'] = 'announce'): KevinHudFrame => ({
    config: {
      ...DEFAULT_KEVIN_HUD,
      skin: skin?.id,
      ...(skin?.id === OFFICIAL_SIGNAL_DECK
        ? { skinSettings: { [skin.id]: { params: { pattern: 'rain' } } } }
        : {})
    },
    themeSkin: skin,
    phase,
    appName: '游戏',
    iconUrl: null,
    fontFamily: null,
    appGlass: null,
    nativeBrand: '#E7395C',
    values: {}
  })

  it('marks only the declared skins for the sweep and keeps other HUDs on their entrance', () => {
    const rain = render(frame(rainSkin))
    expect(rain).toContain('data-motion="sweep"')
    expect(render(frame(glowSkin))).toContain('data-motion="sweep"')
    expect(render(frame(otherSkin))).toContain('data-motion="enter"')
    expect(render(frame(undefined))).toContain('data-motion="enter"')
  })

  it('does not mistake the settled metrics or persistent rain skin for the transition', () => {
    for (const skin of [rainSkin, glowSkin]) {
      const settled = render(frame(skin, 'monitor'))
      expect(settled).toContain('data-kl-hud-rain="true"')
      expect(settled).toContain(`data-pack-css="${skin.cssPath}"`)
      expect(settled).not.toContain('data-hud-sweep=')
      expect(settled).not.toContain('kevin-hud-sweep')
    }
    const announce = render(frame(rainSkin, 'announce'))
    // The transient layer is state-driven (client only); SSR must not leak it
    // into a settled frame or paint a permanent sweep canvas.
    expect(announce).not.toContain('data-kl-hud-sweep="true"')
  })

  it('reuses the shared rainSweep painter instead of growing a second one', () => {
    const canvas = readFileSync('src/renderer/src/components/HudSweepCanvas.tsx', 'utf8')
    expect(canvas).toContain("from '../theme/rainSweep'")
    expect(canvas).toContain('buildRainSweepField')
    expect(canvas).toContain('drawRainSweep')
    expect(canvas).not.toContain('createRainField')
    expect(canvas).not.toContain('drawImage')
    expect(canvas).toContain('data-kl-hud-sweep')
    expect(canvas).toContain("'(prefers-reduced-motion: reduce)'")
    expect(canvas).toContain('data-visual-paused')
    expect(canvas).toContain("addEventListener('visibilitychange'")
    expect(canvas).toContain('MutationObserver')
    // The sweep speed follows the real HUD width; the 520 ms clock and the
    // native 600 ms close budget are untouched.
    expect(canvas).toContain('rainPaceSpeedMultiplier')
    expect(canvas).toContain('size.width')
    expect(canvas).toContain('klHudSweepSpeed')
    const overlay = readFileSync('src/renderer/src/components/KevinHudOverlay.tsx', 'utf8')
    expect(overlay).toContain('HudSweepCanvas')
    expect(overlay).toContain(
      "sweepSkin ? 'sweep' : sweepReplaySuppressed ? 'idle' : motionMode"
    )
    expect(overlay).toContain('data-hud-sweep={')
    expect(overlay).toContain('HudRainCanvas')
    expect(overlay).toContain('sweepReplaySuppressed')
    expect(overlay).not.toContain('paintGamesBarRain')
  })

  it('scopes the mask to the sweep and keeps the stable skin untouched', () => {
    const css = readFileSync('src/renderer/src/theme/hudPackSkins.css', 'utf8')
    expect(css).toContain('.kevin-hud-sweep')
    expect(css).toContain('.kevin-hud-surface[data-hud-sweep]')
    expect(css).toContain('mask-image: linear-gradient(')
    expect(css).toContain('-webkit-mask-image: linear-gradient(')
    expect(css).toContain("prefers-reduced-motion: reduce")
    // No old pop/scale is reintroduced for the sweep path.
    expect(css).not.toMatch(/data-hud-sweep[^}]*scale\(/)
    expect(css).not.toMatch(/data-hud-sweep[^}]*translate3d/)
  })
})
