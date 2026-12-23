import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { unzipSync } from 'fflate'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { compileTheme } from '../src/main/services/themePackage'
import { hudSweepEdgeFraction, hudSweepEdgePx } from '../src/renderer/src/components/hudSweep'
import {
  gamesBarRainBand,
  gamesBarRainDirection,
  gamesBarRainField,
  gamesBarRainRecipe,
  gamesBarRainSpeed,
  gamesBarRevealEdge,
  gamesBarRevealFeather,
  gamesBarSignal,
  gamesBarSweepMode,
  gamesBarWipeEdge,
  paintGamesBarRain
} from '../src/renderer/src/theme/gamesBarSignal'
import {
  createRainField,
  RAIN_FRONT_BOX,
  type RainDirection,
  type RainField
} from '../src/renderer/src/theme/signalField'
import { rainSweepCoverage, rainSweepEnvelope } from '../src/renderer/src/theme/rainSweep'
import { EMPTY_THEME_CHOICE, type ThemeChoice, type ThemePack, type ThemeRegistrySnapshot } from '../src/shared/themePack'

type Draw = { atlas: boolean; sx: number; sy: number; x: number; y: number; size: number; alpha: number }
function fakeCanvas(atlasSource?: unknown) {
  const draws: Draw[] = []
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
    fillText: vi.fn(),
    fillRect: vi.fn(),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    drawImage: vi.fn((image: unknown, ...args: number[]) => {
      if (args.length === 8)
        draws.push({
          atlas: image === atlasSource,
          sx: args[0],
          sy: args[1],
          x: args[4],
          y: args[5],
          size: args[6],
          alpha: ctx.globalAlpha as number
        })
    })
  }
  return { width: 0, height: 0, getContext: () => ctx, draws }
}
function barField(
  expand: boolean,
  seed = 11,
  height = 60,
  alongSpan = 600
): { field: RainField; atlas: unknown } {
  const canvases: ReturnType<typeof fakeCanvas>[] = []
  vi.stubGlobal('document', {
    createElement: () => {
      const canvas = fakeCanvas()
      canvases.push(canvas)
      return canvas
    }
  })
  const direction: RainDirection = gamesBarRainDirection(expand)
  return {
    field: gamesBarRainField(signal.ambience!, direction, seed, height, alongSpan),
    atlas: canvases[0]
  }
}

const id = 'creators.signal-deck'
const source = resolve('theme-sdk', id)
const entries = unzipSync(readFileSync(source + '.kltheme'))
const files = new Map(Object.entries(entries).map(([name, value]) => [name, Buffer.from(value)]))
const signal: ThemePack = { ...compileTheme(files, '3.1.4-beta.2'), source: 'bundled' }
const plain: ThemePack = {
  ...signal,
  manifest: { ...signal.manifest, id: 'test.plain', name: '普通' },
  ambience: undefined,
  ambienceId: undefined,
  areas: {},
  parameters: []
}

function state(choice: Partial<ThemeChoice>, packs: ThemePack[] = [signal, plain]): ThemeRegistrySnapshot {
  return { choice: { ...EMPTY_THEME_CHOICE, ...choice }, packs, safe: false, warnings: [] }
}

describe('game-bar signal ownership', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('keeps the wipe on a signal-themed bar when the ambient background is off', () => {
    const recipe = gamesBarSignal(state({ global: id, ambience: 'off' }))
    expect(recipe).toMatchObject({ signalField: 'filament', color: '#17468C' })
  })

  it('does not paint another theme bar just because a signal ambience is chosen', () => {
    expect(gamesBarSignal(state({ global: 'test.plain', ambience: id }))).toBeUndefined()
  })

  it('follows the games-bar area and scope overrides', () => {
    expect(gamesBarSignal(state({ global: 'test.plain', areas: { gamesBar: id } }))).toBeDefined()
    expect(gamesBarSignal(state({ global: id, areas: { gamesBar: 'test.plain' } }))).toBeUndefined()
    expect(gamesBarSignal(state({ global: 'test.plain', scopes: { gamesBar: { theme: id } } }))).toBeDefined()
    expect(gamesBarSignal(state({ global: 'test.plain', areas: { 'chrome.topbar': id } }),
      ['app', 'chrome.topbar', 'gamesBar'])).toBeDefined()
  })

  it('ignores a disabled theme and follows the active app theme colour', () => {
    expect(gamesBarSignal(state({ global: id, disabled: [id] }))).toBeUndefined()
    // The retired ink value must not win; the app's current theme colour owns
    // the bar, and switching apps switches the signal colour.
    const retired = { [id + '/theme/ink']: '#CA512B' }
    expect(gamesBarSignal(state({ global: id, params: retired }), ['gamesBar'], '#E7395C')?.color)
      .toBe('#E7395C')
    expect(gamesBarSignal(state({ global: id, params: retired }), ['gamesBar'], '#00BB00')?.color)
      .toBe('#00BB00')
    expect(gamesBarSignal(state({ global: id, params: retired }), ['gamesBar'], '#E7395C')?.color)
      .not.toBe('#17468C')
  })

  it('uses the HUD reveal fraction, not a second linear wipe', () => {
    expect(gamesBarSweepMode(true)).toBe('enter')
    expect(gamesBarSweepMode(false)).toBe('exit')
    const steps = [0, 0.25, 0.5, 0.75, 1]
    const enter = steps.map((value) => gamesBarWipeEdge(true, value))
    const exit = steps.map((value) => gamesBarWipeEdge(false, value))
    expect(enter).toEqual(steps.map((value) => hudSweepEdgeFraction('enter', value)))
    expect(exit).toEqual(steps.map((value) => hudSweepEdgeFraction('exit', value)))
    expect(enter[0]).toBe(0)
    expect(enter[enter.length - 1]).toBe(1)
    expect(exit[0]).toBe(1)
    expect(exit[exit.length - 1]).toBe(0)
    for (let index = 1; index < enter.length; index++) {
      expect(enter[index]).toBeGreaterThanOrEqual(enter[index - 1])
      expect(exit[index]).toBeLessThanOrEqual(exit[index - 1])
    }
    expect(gamesBarWipeEdge(true, -1)).toBe(0)
    expect(gamesBarWipeEdge(false, 2)).toBe(0)
  })

  it('exposes the HUD pixel frontier for the same retained width', () => {
    const width = 586
    for (const expand of [true, false]) {
      for (const progress of [0, 0.2, 0.5, 0.8, 1]) {
        const edge = gamesBarRevealEdge(expand, progress, width)
        expect(edge).toBe(hudSweepEdgePx(gamesBarSweepMode(expand), progress, width))
        expect(edge).toBeGreaterThanOrEqual(0)
        expect(edge).toBeLessThanOrEqual(width)
        expect(gamesBarRevealFeather(edge, width)).toBeCloseTo(
          Math.max(0, 1 - edge / width) * 20,
          6
        )
      }
    }
    expect(gamesBarRevealEdge(true, 0.5, 0)).toBe(0)
    expect(gamesBarRevealFeather(0, 0)).toBe(0)
  })

  it('keeps the painted rain and the revealed content on one shared frontier', () => {
    const width = 600
    for (const expand of [true, false]) {
      const direction = gamesBarRainDirection(expand)
      for (const progress of [0, 0.25, 0.5, 0.75, 1]) {
        const edge = gamesBarRevealEdge(expand, progress, width)
        const band = gamesBarRainBand(expand, progress, width)
        // The reveal mask stops exactly at the band's leading edge in both
        // directions; nothing reveals "outside" the travelling rain.
        expect(Math.min(width, Math.max(0, band.end))).toBeCloseTo(edge, 6)
        expect(gamesBarWipeEdge(expand, progress)).toBeCloseTo(edge / width, 6)
        const coverage = rainSweepCoverage(
          progress,
          direction as 'left' | 'right',
          width
        )
        expect(coverage).toBeCloseTo(
          Math.max(0, Math.min(width, band.end) - Math.max(0, band.start)),
          6
        )
        if (progress === 0 || progress === 1) {
          expect(rainSweepEnvelope(progress)).toBe(0)
          expect(coverage).toBe(0)
        } else {
          expect(rainSweepEnvelope(progress)).toBeGreaterThan(0)
          expect(coverage).toBeGreaterThan(0)
        }
      }
    }
  })

  it('moves the rain band itself across the bar in both directions', () => {
    const width = 600
    const steps = [0, 0.25, 0.5, 0.75, 1]
    const expand = steps.map((value) => gamesBarRainBand(true, value, width).start)
    const collapse = steps.map((value) => gamesBarRainBand(false, value, width).start)
    expect(expand[0]).toBeLessThan(0)
    expect(expand[expand.length - 1]).toBeGreaterThanOrEqual(width)
    for (let index = 1; index < expand.length; index++) expect(expand[index]).toBeGreaterThan(expand[index - 1])
    expect(collapse[0]).toBeGreaterThan(width * 0.25)
    expect(collapse[collapse.length - 1]).toBeLessThan(0)
    for (let index = 1; index < collapse.length; index++) expect(collapse[index]).toBeLessThan(collapse[index - 1])
    const band = gamesBarRainBand(true, 0.5, width)
    expect(band.end - band.start).toBeCloseTo(band.width)
    expect(gamesBarRainBand(true, -1, width).start).toBe(gamesBarRainBand(true, 0, width).start)
    expect(gamesBarRainBand(false, 2, width).start).toBe(gamesBarRainBand(false, 1, width).start)
    const source = readFileSync('src/renderer/src/theme/gamesBarSignal.ts', 'utf8')
    expect(source).toContain("canvas.style.display = 'none'")
    // The bar does not grow a second geometry: it consumes the HUD's exact
    // reveal edge, including the reverse/interrupt mapping.
    expect(source).toContain('hudSweepEdgePx')
    expect(source).toContain('hudSweepEdgeFraction')
    expect(source).toContain('hudSweepExitFromEnter')
    expect(source).toContain('collapser.style.width')
    expect(source).toContain('GAMES_BAR_RETAINED_VAR')
    expect(source).toContain('gamesBarMaskGradient')
    expect(source).toContain('translate3d')
    // The frontier is paint-only after setup: no inherited edge/feather vars.
    expect(source).not.toContain('GAMES_BAR_EDGE_VAR')
    expect(source).not.toContain('GAMES_BAR_FEATHER_VAR')
    // No React (HUD component) or second list/painter is pulled into the bar.
    expect(source).not.toContain('HudSweepCanvas')
    expect(source).not.toContain("from 'react'")
    expect(source).not.toContain('fillText')
  })

  it('paints the shared foreground glyph size inside the travelling band', () => {
    for (const expand of [true, false]) {
      const { field, atlas } = barField(expand)
      const view = fakeCanvas(atlas)
      const progress = 0.5
      paintGamesBarRain(
        view.getContext() as unknown as CanvasRenderingContext2D,
        field,
        600,
        60,
        0.12,
        progress,
        expand
      )
      const glyphs = view.draws.filter((draw) => draw.atlas)
      expect(glyphs.length, String(expand)).toBeGreaterThan(0)
      const band = gamesBarRainBand(expand, progress, 600)
      for (const draw of glyphs) {
        expect(draw.size).toBe(RAIN_FRONT_BOX)
        expect(draw.x).toBeGreaterThanOrEqual(band.start)
        expect(draw.x + draw.size).toBeLessThanOrEqual(band.end)
        expect(draw.y).toBeGreaterThanOrEqual(0)
        expect(draw.y + draw.size).toBeLessThanOrEqual(60)
      }
      const heads = glyphs.filter((draw) => draw.sy === 64)
      expect(heads.length, String(expand)).toBeGreaterThanOrEqual(18)
      const xs = [...new Set(heads.map((draw) => draw.x))].sort((a, b) => a - b)
      const gaps = xs.slice(1).map((x, index) => x - xs[index])
      expect(new Set(gaps.map((gap) => Math.round(gap))).size).toBeGreaterThan(1)
      // Dense but still scattered: more than one stream per lane and many
      // overlapping lanes rather than the old three neat rail rows.
      expect(new Set(heads.map((draw) => draw.y)).size, String(expand)).toBeGreaterThanOrEqual(8)
      expect(glyphs.length / (Math.min(600, band.width) * 60)).toBeGreaterThan(0.008)
    }
  })

  it('uses the scene axis and only reverses it for collapse', () => {
    expect(gamesBarRainDirection(true)).toBe('right')
    expect(gamesBarRainDirection(false)).toBe('left')
    const source = readFileSync('src/renderer/src/theme/gamesBarSignal.ts', 'utf8')
    expect(source).toContain('drawRainSweep')
    expect(source).toContain('rainSweepBand')
    expect(source).toContain('buildRainSweepField')
    expect(source).not.toContain('fillText')
    const shared = readFileSync('src/renderer/src/theme/rainSweep.ts', 'utf8')
    expect(shared).toContain('createRainField')
    expect(shared).toContain("layers: 'front'")
  })

  it('actually multiplies the shared stream speed instead of only declaring it', () => {
    const headMedianX = (speedMultiplier: number): number => {
      const canvases: ReturnType<typeof fakeCanvas>[] = []
      vi.stubGlobal('document', {
        createElement: () => {
          const canvas = fakeCanvas()
          canvases.push(canvas)
          return canvas
        }
      })
      const field = createRainField({
        ...gamesBarRainRecipe(signal.ambience!, 60),
        speedMultiplier,
        direction: 'right',
        seed: 11
      })
      const view = fakeCanvas(canvases[0])
      field.paint(
        view.getContext() as unknown as CanvasRenderingContext2D,
        0.15,
        1200,
        60
      )
      const xs = view.draws
        .filter((draw) => draw.atlas && draw.sy === 64)
        .map((draw) => draw.x)
        .sort((a, b) => a - b)
      expect(xs.length).toBeGreaterThan(20)
      return xs[Math.floor(xs.length / 2)]
    }
    const slow = headMedianX(1)
    const fast = headMedianX(3)
    // The authored 15% frame is the same bar/seed; doubling the speed must move
    // the shared heads materially farther, not just change a recipe field.
    expect(fast - slow).toBeGreaterThan(25)
  })

  it('passes the real bar width through the shared rain pace table', () => {
    expect(gamesBarRainSpeed(160)).toBe(1)
    expect(gamesBarRainSpeed(1600)).toBe(2.5)
    expect(gamesBarRainSpeed(586)).toBeGreaterThan(1)
    expect(gamesBarRainSpeed(586)).toBeLessThan(2.5)

    const headMedian = (alongSpan: number): number => {
      const { field, atlas } = barField(true, 11, 46, alongSpan)
      const view = fakeCanvas(atlas)
      field.paint(
        view.getContext() as unknown as CanvasRenderingContext2D,
        0.15,
        586,
        46
      )
      const xs = view.draws
        .filter((draw) => draw.atlas && draw.sy === 64)
        .map((draw) => draw.x)
        .sort((a, b) => a - b)
      expect(xs.length).toBeGreaterThan(20)
      return xs[Math.floor(xs.length / 2)]
    }

    // Same seed/frame; the shared pace table must visibly accelerate a wide bar
    // without the bar owning a second speed table.
    expect(headMedian(1600) - headMedian(160)).toBeGreaterThan(8)
  })
})
