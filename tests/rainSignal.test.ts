import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createRainField,
  RAIN_ATLAS_CELL,
  RAIN_ATLAS_FONT,
  RAIN_FRONT_BOX,
  RAIN_FRONT_CSS_PX,
  RAIN_FRONT_LAYER,
  RAIN_GLYPHS,
  RAIN_SPEEDS,
  signalField,
  type RainDirection,
  type RainField
} from '../src/renderer/src/theme/signalField'

type GlyphDraw = {
  atlas: boolean
  sx: number
  sy: number
  x: number
  y: number
  size: number
  alpha: number
}

function fakeCanvas(atlasSource?: unknown) {
  const draws: GlyphDraw[] = []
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
      if (args.length === 8) {
        draws.push({
          atlas: image === atlasSource,
          sx: args[0],
          sy: args[1],
          x: args[4],
          y: args[5],
          size: args[6],
          alpha: ctx.globalAlpha as number
        })
      } else {
        draws.push({
          atlas: false,
          sx: 0,
          sy: 0,
          x: args[0],
          y: args[1],
          size: args[2],
          alpha: ctx.globalAlpha as number
        })
      }
    })
  }
  const canvas = { width: 0, height: 0, getContext: () => ctx, draws }
  return canvas
}

function installFakeDocument() {
  const canvases: ReturnType<typeof fakeCanvas>[] = []
  vi.stubGlobal('document', {
    createElement: () => {
      const canvas = fakeCanvas()
      canvases.push(canvas)
      return canvas
    }
  })
  return canvases
}

const round = (value: number) => Math.round(value * 1e6) / 1e6

function signature(draws: GlyphDraw[]) {
  return draws
    .filter((draw) => draw.atlas)
    .map((draw) => `${draw.sx}:${draw.sy}:${draw.size}:${round(draw.alpha)}`)
    .sort()
}

function mirroredSignature(draws: GlyphDraw[], width: number) {
  return draws
    .filter((draw) => draw.atlas)
    .map((draw) => `${draw.sx}:${draw.sy}:${draw.size}:${round(draw.alpha)}:${round(width - draw.x - draw.size)}`)
    .sort()
}

describe('restored falling data rain', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function field(spotlight = false, density = 30) {
    const canvases = installFakeDocument()
    const rain = signalField('filament', '#17468C', spotlight, density)
    return { rain, atlas: canvases[0], halo: canvases[1] }
  }

  function front(direction: RainDirection, seed = 7, density = 30): { rain: RainField; atlas: unknown } {
    const canvases = installFakeDocument()
    const rain = createRainField({
      color: '#17468C',
      density,
      direction,
      layers: 'front',
      seed
    })
    return { rain, atlas: canvases[0] }
  }

  function target(atlas: unknown) {
    return fakeCanvas(atlas)
  }

  it('keeps the original multi-glyph alphabet instead of binary only', () => {
    expect(RAIN_GLYPHS.length).toBeGreaterThan(30)
    expect(RAIN_GLYPHS).toContain('ｱ')
    expect(RAIN_GLYPHS).toContain('∆')
    expect(new Set(RAIN_GLYPHS).size).toBe(RAIN_GLYPHS.length)
  })

  it('paints bright three-depth glyph columns with long fading tails', () => {
    const { rain, atlas, halo } = field()
    const view = target(atlas)
    rain.paint(view.getContext() as unknown as CanvasRenderingContext2D, 1.2, 800, 600, -9999, -9999)
    const glyphs = view.draws.filter((draw) => draw.atlas)
    expect(glyphs.length).toBeGreaterThan(200)
    expect(new Set(glyphs.map((draw) => draw.x)).size).toBeGreaterThan(20)
    expect(new Set(glyphs.map((draw) => draw.size))).toEqual(new Set([10, 13, 16]))
    const brightest = Math.max(...glyphs.map((draw) => draw.alpha))
    expect(brightest).toBeGreaterThan(0.5)
    expect(brightest).toBeLessThanOrEqual(0.92)
    for (const draw of glyphs) {
      expect(draw.x).toBeGreaterThanOrEqual(-24)
      expect(draw.x).toBeLessThanOrEqual(800)
      expect(draw.y).toBeGreaterThanOrEqual(-16)
      expect(draw.y).toBeLessThanOrEqual(616)
    }
    // A tail is longer than the previous binary rewrite's eight rows.
    const tails = new Map<number, number>()
    for (const draw of glyphs) {
      const key = Math.round(draw.x)
      tails.set(key, (tails.get(key) ?? 0) + 1)
    }
    expect(Math.max(...tails.values())).toBeGreaterThanOrEqual(9)
    // The glyph atlas and the pre-rasterized head halo are separate sources.
    expect(view.draws.some((draw) => draw.atlas)).toBe(true)
    expect(view.draws.some((draw) => !draw.atlas)).toBe(true)
    expect(halo.width).toBe(64)
  })

  it('uses the front layer actual CSS font size everywhere the foreground field is reused', () => {
    expect(RAIN_FRONT_CSS_PX).toBe(11)
    expect(RAIN_FRONT_CSS_PX).toBe((RAIN_ATLAS_FONT * RAIN_FRONT_BOX) / RAIN_ATLAS_CELL)
    const { rain, atlas } = front('down')
    const view = target(atlas)
    rain.paint(view.getContext() as unknown as CanvasRenderingContext2D, 1, 400, 400)
    const glyphs = view.draws.filter((draw) => draw.atlas)
    expect(glyphs.length).toBeGreaterThan(20)
    expect(new Set(glyphs.map((draw) => draw.size))).toEqual(new Set([RAIN_FRONT_BOX]))
    for (const draw of glyphs) expect(draw.sx % RAIN_ATLAS_CELL).toBe(0)
  })

  it('streams the same seeded field horizontally and vertically', () => {
    const down = front('down')
    const right = front('right')
    const left = front('left')
    const downView = target(down.atlas)
    const rightView = target(right.atlas)
    const leftView = target(left.atlas)
    down.rain.paint(downView.getContext() as unknown as CanvasRenderingContext2D, 1.3, 400, 400)
    right.rain.paint(rightView.getContext() as unknown as CanvasRenderingContext2D, 1.3, 400, 400)
    left.rain.paint(leftView.getContext() as unknown as CanvasRenderingContext2D, 1.3, 400, 400)
    const downSignature = signature(downView.draws)
    expect(signature(rightView.draws)).toEqual(downSignature)
    expect(signature(leftView.draws)).toEqual(downSignature)
    // Left is the exact mirror of right; the glyph stream itself does not rotate.
    expect(
      leftView.draws
        .filter((draw) => draw.atlas)
        .map((draw) => `${draw.sx}:${draw.sy}:${draw.size}:${round(draw.alpha)}:${round(draw.x)}`)
        .sort()
    ).toEqual(mirroredSignature(rightView.draws, 400))
    expect(Math.min(...rightView.draws.filter((draw) => draw.atlas).map((draw) => draw.y))).toBeGreaterThanOrEqual(0)
  })

  it('keeps the same dimensions but a new seed produces a different stream', () => {
    const first = front('down', 7)
    const second = front('down', 8)
    const firstView = target(first.atlas)
    const secondView = target(second.atlas)
    first.rain.paint(firstView.getContext() as unknown as CanvasRenderingContext2D, 1.3, 400, 400)
    second.rain.paint(secondView.getContext() as unknown as CanvasRenderingContext2D, 1.3, 400, 400)
    expect(signature(firstView.draws)).not.toEqual(signature(secondView.draws))
  })

  it('clips and generation-limits the local pointer window instead of shrinking glyphs', () => {
    const { rain, atlas } = front('down')
    const view = target(atlas)
    const clip = { x: 100, y: 80, width: 160, height: 260 }
    rain.paint(view.getContext() as unknown as CanvasRenderingContext2D, 1.3, 160, 260, -1, -1, {
      originX: clip.x,
      originY: clip.y,
      clip
    })
    const glyphs = view.draws.filter((draw) => draw.atlas)
    expect(glyphs.length).toBeGreaterThan(0)
    for (const draw of glyphs) {
      expect(draw.size).toBe(RAIN_FRONT_BOX)
      expect(draw.x).toBeGreaterThanOrEqual(clip.x)
      expect(draw.x + draw.size).toBeLessThanOrEqual(clip.x + clip.width)
      expect(draw.y).toBeGreaterThanOrEqual(clip.y)
      expect(draw.y + draw.size).toBeLessThanOrEqual(clip.y + clip.height)
    }
  })

  it('brightens the head near the pointer only when spotlight is enabled', () => {
    const plain = field()
    const base = target(plain.atlas)
    plain.rain.paint(base.getContext() as unknown as CanvasRenderingContext2D, 1, 800, 600)
    const head = base.draws
      .filter((draw) => draw.atlas)
      .sort((a, b) => b.alpha - a.alpha)[0]
    expect(head).toBeTruthy()

    const lit = field(true)
    const view = target(lit.atlas)
    lit.rain.paint(view.getContext() as unknown as CanvasRenderingContext2D, 1, 800, 600, head.x + 4, head.y + 4)
    const brightest = Math.max(...view.draws.filter((draw) => draw.atlas).map((draw) => draw.alpha))
    expect(brightest).toBeGreaterThanOrEqual(0.9)
  })

  it('moves the rain downward between frames and keeps no waveform layer', () => {
    const { rain, atlas } = field()
    const first = target(atlas)
    const second = target(atlas)
    rain.paint(first.getContext() as unknown as CanvasRenderingContext2D, 0.4, 800, 600)
    rain.paint(second.getContext() as unknown as CanvasRenderingContext2D, 0.5, 800, 600)
    const columns = (draws: GlyphDraw[]) => {
      const groups = new Map<number, GlyphDraw[]>()
      for (const draw of draws.filter((item) => item.atlas)) {
        const key = Math.round(draw.x)
        groups.set(key, [...(groups.get(key) ?? []), draw])
      }
      return groups
    }
    const before = columns(first.draws)
    const after = columns(second.draws)
    let descending = 0
    for (const [x, rows] of before) {
      const head = Math.max(...rows.map((draw) => draw.y))
      const next = after.get(x)
      if (!next || head < 50 || head > 500) continue
      const nextHead = Math.max(...next.map((draw) => draw.y))
      if (nextHead > head) descending++
    }
    expect(descending).toBeGreaterThan(0)
    const source = readFileSync('src/renderer/src/theme/signalField.ts', 'utf8')
    expect(source).not.toContain('paintRibbonBundle')
    expect(source).not.toContain('ribbonPoint')
    expect(source).not.toContain('createLinearGradient')
    // The field paints into the host canvas only: no duplicate DOM layer and no
    // timer/rAF of its own that could keep running while hidden.
    expect(source).not.toContain('requestAnimationFrame')
    expect(source).not.toContain('append(')
  })

  it('ramps a queued mote in from zero opacity over its fadeIn window',()=>{
    const { rain, atlas } = front('down', 4)
    const paint = (age: number, fadeIn?: number) => {
      const view = target(atlas)
      rain.paintMotes(
        view.getContext() as unknown as CanvasRenderingContext2D,
        [{ x: 100, y: 80, age, seed: 31, rows: 2, speed: 1, life: 1, fadeIn }],
        { clip: { x: 0, y: 0, width: 400, height: 400 } }
      )
      return view.draws.filter((draw) => draw.atlas && draw.sy === RAIN_ATLAS_CELL * 2)
    }
    // Frame 0 of a queued column is invisible: no immediately lit block.
    expect(paint(0, 0.1)).toHaveLength(0)
    const early = paint(0.05, 0.1)
    const full = paint(0.1, 0.1)
    expect(early).toHaveLength(1)
    expect(full).toHaveLength(1)
    expect(early[0].alpha).toBeGreaterThan(0)
    expect(early[0].alpha).toBeLessThan(full[0].alpha)
    expect(full[0].alpha).toBeCloseTo(paint(0.1)[0].alpha, 6)
  })

  it('applies a per-mote alpha multiplier without replacing the shared glyph painter',() => {
    const { rain, atlas } = front('down', 4)
    const paint = (alpha?: number) => {
      const view = target(atlas)
      rain.paintMotes(
        view.getContext() as unknown as CanvasRenderingContext2D,
        [{ x: 100, y: 80, age: 0, seed: 21, rows: 2, speed: 1, life: 1, alpha }],
        { clip: { x: 0, y: 0, width: 400, height: 400 } }
      )
      return view.draws.filter((draw) => draw.atlas)
    }
    const opaque = paint()
    const faded = paint(0.35)
    expect(faded).toHaveLength(opaque.length)
    expect(faded.map((draw) => draw.sx)).toEqual(opaque.map((draw) => draw.sx))
    expect(faded.map((draw) => draw.y)).toEqual(opaque.map((draw) => draw.y))
    for (let i = 0; i < opaque.length; i++) {
      expect(faded[i].alpha).toBeCloseTo(opaque[i].alpha * 0.35, 6)
    }
    // A zero-alpha mote is skipped entirely rather than drawn transparent.
    expect(paint(0)).toHaveLength(0)
  })

  it('paints sampled falling motes with the shared foreground atlas, tail and clip', () => {
    const { rain, atlas } = front('down', 4)
    const view = target(atlas)
    const clip = { x: 80, y: 0, width: 160, height: 260 }
    rain.paintMotes(
      view.getContext() as unknown as CanvasRenderingContext2D,
      [
        { x: 100, y: 80, age: 0, seed: 11, rows: 5, speed: 1, life: 1 },
        { x: 180, y: 80, age: 0.25, seed: 12, rows: 5, speed: 1, life: 1 },
        // Outside the destination clip: the painter must not widen the area.
        { x: 300, y: 80, age: 0, seed: 13, rows: 5, speed: 1, life: 1 }
      ],
      { clip }
    )
    const glyphs = view.draws.filter((draw) => draw.atlas)
    const heads = glyphs.filter((draw) => draw.sy === RAIN_ATLAS_CELL * 2)
    expect(heads).toHaveLength(2)
    // Tail rows never appear above each column's own local generation top.
    expect(glyphs.every((draw) => draw.y >= 80)).toBe(true)
    const expectedFall=0.25 * RAIN_SPEEDS[RAIN_FRONT_LAYER]
    expect(heads[1].y - heads[0].y).toBeGreaterThan(expectedFall-2)
    expect(heads[1].y - heads[0].y).toBeLessThan(expectedFall+2)
    expect(new Set(glyphs.map((draw) => draw.sx % RAIN_ATLAS_CELL))).toEqual(new Set([0]))
    expect(glyphs.some((draw) => draw.sy === 0)).toBe(true)
    for (const draw of glyphs) {
      expect(draw.size).toBe(RAIN_FRONT_BOX)
      expect(draw.x).toBeGreaterThanOrEqual(clip.x)
      expect(draw.x + draw.size).toBeLessThanOrEqual(clip.x + clip.width)
      expect(draw.y).toBeGreaterThanOrEqual(clip.y)
      expect(draw.y + draw.size).toBeLessThanOrEqual(clip.y + clip.height)
    }
  })

  it('applies the local source top after origin translation', () => {
    const { rain, atlas } = front('down', 4)
    const view = target(atlas)
    const originX = 100
    const originY = 50
    rain.paintMotes(
      view.getContext() as unknown as CanvasRenderingContext2D,
      [{ x: 20, y: 30, age: 0.2, seed: 9, rows: 5, speed: 1, life: 1 }],
      { originX, originY, clip: { x: originX, y: originY, width: 240, height: 240 } }
    )
    const glyphs = view.draws.filter((draw) => draw.atlas)
    expect(glyphs.length).toBeGreaterThan(1)
    for (const draw of glyphs) {
      // Local source is (20,30); destination translation is (100,50).
      expect(draw.x).toBeGreaterThanOrEqual(originX + 20)
      expect(draw.y).toBeGreaterThanOrEqual(originY + 30)
    }
  })

  it('defaults speedMultiplier to the authored speed and scales sampled motes when raised', () => {
    const baseCanvases = installFakeDocument()
    const base = createRainField({
      color: '#17468C',
      density: 30,
      direction: 'down',
      layers: 'front',
      seed: 4,
      columns: 1
    })
    const explicitCanvases = installFakeDocument()
    const explicit = createRainField({
      color: '#17468C',
      density: 30,
      direction: 'down',
      layers: 'front',
      seed: 4,
      columns: 1,
      speedMultiplier: 1
    })
    const fastCanvases = installFakeDocument()
    const fast = createRainField({
      color: '#17468C',
      density: 30,
      direction: 'down',
      layers: 'front',
      seed: 4,
      columns: 1,
      speedMultiplier: 2
    })
    const paint = (field: RainField, atlas: unknown) => {
      const view = target(atlas)
      field.paintMotes(
        view.getContext() as unknown as CanvasRenderingContext2D,
        [{ x: 100, y: 80, age: 0.5, seed: 7, rows: 5, speed: 1, life: 1 }],
        { clip: { x: 0, y: 0, width: 400, height: 400 } }
      )
      return view.draws.find((draw) => draw.atlas && draw.sy === RAIN_ATLAS_CELL * 2)!
    }
    const authored = paint(base, baseCanvases[0])
    const explicitOne = paint(explicit, explicitCanvases[0])
    const doubled = paint(fast, fastCanvases[0])
    expect(explicitOne.y).toBe(authored.y)
    expect(doubled.y - authored.y).toBeCloseTo(0.5 * RAIN_SPEEDS[RAIN_FRONT_LAYER], 0)
  })

  it('caps the field and scales columns from the contribution density', () => {
    const small = field(false, 8)
    const large = field(false, 300)
    const smallView = target(small.atlas)
    const largeView = target(large.atlas)
    small.rain.paint(smallView.getContext() as unknown as CanvasRenderingContext2D, 0.8, 800, 600)
    large.rain.paint(largeView.getContext() as unknown as CanvasRenderingContext2D, 0.8, 800, 600)
    const smallColumns = new Set(smallView.draws.filter((draw) => draw.atlas).map((draw) => draw.x)).size
    const largeColumns = new Set(largeView.draws.filter((draw) => draw.atlas).map((draw) => draw.x)).size
    expect(smallColumns).toBeLessThan(largeColumns)
    expect(largeColumns).toBeLessThanOrEqual(50)
  })
})
