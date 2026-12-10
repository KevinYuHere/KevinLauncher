import { afterEach, describe, expect, it, vi } from 'vitest'
import { hudRainField } from '../src/renderer/src/components/HudRainCanvas'
import {
  RAIN_FRONT_BOX,
  RAIN_FRONT_CSS_PX,
  RAIN_GLYPHS,
  type RainDirection,
  type RainField
} from '../src/renderer/src/theme/signalField'

type Draw = { atlas: boolean; sx: number; sy: number; x: number; y: number; size: number; alpha: number }

function fakeCanvas(atlasSource?: unknown) {
  const draws: Draw[] = []
  const ctx: Record<string, unknown> = {
    font: '',
    textBaseline: '',
    textAlign: '',
    fillStyle: '',
    globalAlpha: 1,
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    fillText: vi.fn(),
    fillRect: vi.fn(),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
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

function hudField(direction: RainDirection): { field: RainField; atlas: unknown } {
  const canvases: ReturnType<typeof fakeCanvas>[] = []
  vi.stubGlobal('document', {
    createElement: () => {
      const canvas = fakeCanvas()
      canvases.push(canvas)
      return canvas
    }
  })
  return {
    field: hudRainField({ color: '#E7395C', direction, density: 30, style: 'filament' }),
    atlas: canvases[0]
  }
}

function signature(draws: Draw[]) {
  return draws
    .filter((draw) => draw.atlas)
    .map((draw) => `${draw.sx}:${draw.size}:${Math.round(draw.alpha * 1e6)}`)
    .sort()
}

/** Median forward movement of real painted heads over `dt` seconds. */
function headMovement(
  field: RainField,
  atlas: unknown,
  dt: number,
  width = 2400,
  height = 48
): number {
  const snap = (t: number): Map<number, number[]> => {
    const view = fakeCanvas(atlas)
    field.paint(view.getContext() as unknown as CanvasRenderingContext2D, t, width, height)
    const lanes = new Map<number, number[]>()
    for (const draw of view.draws) {
      if (!draw.atlas || draw.sy !== 64) continue
      const lane = lanes.get(draw.y) ?? []
      lane.push(draw.x)
      lanes.set(draw.y, lane)
    }
    for (const lane of lanes.values()) lane.sort((a, b) => a - b)
    return lanes
  }
  const before = snap(0.37)
  const after = snap(0.37 + dt)
  const deltas: number[] = []
  for (const [y, xs] of before) {
    const next = after.get(y)
    if (!next || next.length !== xs.length) continue
    const laneDeltas = xs.map((x, index) => next[index] - x)
    if (laneDeltas.every((delta) => delta > 0)) deltas.push(...laneDeltas)
  }
  deltas.sort((a, b) => a - b)
  return deltas[Math.floor(deltas.length / 2)] ?? 0
}

describe('HUD shared foreground rain', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('paces the horizontal HUD rain by the real HUD width', () => {
    const build = (span: number) => {
      const canvases: ReturnType<typeof fakeCanvas>[] = []
      vi.stubGlobal('document', {
        createElement: () => {
          const canvas = fakeCanvas()
          canvases.push(canvas)
          return canvas
        }
      })
      return {
        field: hudRainField({
          color: '#E7395C',
          direction: 'right',
          density: 30,
          style: 'filament',
          span
        }),
        atlas: canvases[0]
      }
    }
    const short = build(300)
    const long = build(1600)
    const shortDx = headMovement(short.field, short.atlas, 0.1)
    const longDx = headMovement(long.field, long.atlas, 0.1)
    // Short HUD ≈ the calm ambience base; a wide HUD accelerates smoothly, with
    // the same random family (so the measured ratio is roughly 2.4x).
    expect(shortDx).toBeGreaterThan(0)
    expect(longDx).toBeGreaterThan(shortDx * 1.8)
    expect(longDx).toBeLessThan(shortDx * 3.2)
  })

  it('uses the scene foreground font size without scaling to the HUD height', () => {
    const { field, atlas } = hudField('right')
    const view = fakeCanvas(atlas)
    field.paint(view.getContext() as unknown as CanvasRenderingContext2D, 1.2, 600, 48)
    const glyphs = view.draws.filter((draw) => draw.atlas)
    expect(glyphs.length).toBeGreaterThan(0)
    expect(RAIN_FRONT_CSS_PX).toBe(11)
    for (const draw of glyphs) {
      expect(draw.size).toBe(RAIN_FRONT_BOX)
      expect(draw.y).toBeGreaterThanOrEqual(0)
      expect(draw.y + draw.size).toBeLessThanOrEqual(48)
      expect(RAIN_GLYPHS[Math.floor(draw.sx / 32)]).toBeTruthy()
    }
  })

  it('packs several independent streams per lane with scattered heads and real coverage', () => {
    const { field, atlas } = hudField('right')
    const view = fakeCanvas(atlas)
    field.paint(view.getContext() as unknown as CanvasRenderingContext2D, 1.2, 600, 48)
    const glyphs = view.draws.filter((draw) => draw.atlas)
    const heads = glyphs.filter((draw) => draw.sy === 64)
    expect(heads.length).toBeGreaterThanOrEqual(4)
    const xs = [...new Set(heads.map((draw) => draw.x))].sort((a, b) => a - b)
    expect(xs.length).toBeGreaterThanOrEqual(3)
    const gaps = xs.slice(1).map((x, index) => x - xs[index])
    expect(new Set(gaps.map((gap) => Math.round(gap))).size).toBeGreaterThan(1)
    expect(new Set(heads.map((draw) => draw.y)).size).toBeGreaterThanOrEqual(2)
    expect(glyphs.length / (600 * 48)).toBeGreaterThan(0.002)
  })

  it('mirrors the same glyph stream for the left direction', () => {
    const right = hudField('right')
    const left = hudField('left')
    const rightView = fakeCanvas(right.atlas)
    const leftView = fakeCanvas(left.atlas)
    right.field.paint(rightView.getContext() as unknown as CanvasRenderingContext2D, 1.2, 600, 48)
    left.field.paint(leftView.getContext() as unknown as CanvasRenderingContext2D, 1.2, 600, 48)
    expect(signature(leftView.draws)).toEqual(signature(rightView.draws))
    for (const draw of rightView.draws.filter((item) => item.atlas)) {
      expect(leftView.draws.some((item) =>
        item.atlas &&
        item.sx === draw.sx &&
        item.size === draw.size &&
        item.x === 600 - draw.x - draw.size &&
        item.y === draw.y
      )).toBe(true)
    }
  })
})
