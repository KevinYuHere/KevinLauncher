import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  launchRainColumns,
  launchRainCoverage,
  launchRainField,
  paintLaunchRainFrame
} from '../src/renderer/src/theme/launchRain'
import { RAIN_FRONT_BOX } from '../src/renderer/src/theme/signalField'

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

function launchField() {
  const canvases: ReturnType<typeof fakeCanvas>[] = []
  vi.stubGlobal('document', {
    createElement: () => {
      const canvas = fakeCanvas()
      canvases.push(canvas)
      return canvas
    }
  })
  return { field: launchRainField({ color: '#17468C', density: 30, width: 600 }), atlas: canvases[0] }
}

describe('shared launch rain flood', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('keeps the published top-to-bottom flood curve', () => {
    expect(launchRainCoverage(0, 1000)).toEqual({ bottom: 0, fade: 1 })
    const middle = launchRainCoverage(0.44, 1000)
    expect(middle.bottom).toBeGreaterThan(400)
    expect(middle.bottom).toBeLessThan(700)
    expect(launchRainCoverage(0.88, 1000).bottom).toBeCloseTo(1000, 5)
    expect(launchRainCoverage(1, 1000).fade).toBe(0)
  })

  it('raises density well above the scene field without changing the glyph size', () => {
    expect(launchRainColumns(30, 1920)).toBeGreaterThan(44)
    expect(launchRainColumns(30, 1920)).toBeLessThanOrEqual(140)
    expect(launchRainColumns(30, 600)).toBeGreaterThanOrEqual(64)
    const { field, atlas } = launchField()
    const view = fakeCanvas(atlas)
    paintLaunchRainFrame(
      view.getContext() as unknown as CanvasRenderingContext2D,
      field,
      600,
      400,
      0.7,
      0.6
    )
    const glyphs = view.draws.filter((draw) => draw.atlas)
    expect(glyphs.length / (600 * 400)).toBeGreaterThan(0.002)
    const bottom = launchRainCoverage(0.6, 400).bottom
    for (const draw of glyphs) {
      expect(draw.size).toBe(RAIN_FRONT_BOX)
      expect(draw.y + draw.size).toBeLessThanOrEqual(bottom + 0.001)
    }
  })

  it('scatters independent heads instead of a uniformly spaced ladder', () => {
    const { field, atlas } = launchField()
    const view = fakeCanvas(atlas)
    paintLaunchRainFrame(
      view.getContext() as unknown as CanvasRenderingContext2D,
      field,
      600,
      400,
      0.7,
      0.6
    )
    const heads = view.draws.filter((draw) => draw.atlas && draw.sy === 64)
    expect(heads.length).toBeGreaterThan(10)
    const xs = [...new Set(heads.map((draw) => draw.x))].sort((a, b) => a - b)
    expect(xs.length).toBeGreaterThan(10)
    const gaps = xs.slice(1).map((x, index) => x - xs[index])
    expect(new Set(gaps.map((gap) => Math.round(gap))).size).toBeGreaterThan(1)
    expect(new Set(heads.map((draw) => draw.y)).size).toBeGreaterThan(2)
  })

  it('stops its own frame loop for hidden/reduced-motion states', () => {
    const source = readFileSync('src/renderer/src/theme/launchRain.ts', 'utf8')
    expect(source).toContain('prefers-reduced-motion: reduce')
    expect(source).toContain('data-visual-paused')
    expect(source).toContain('cancelAnimationFrame')
    expect(source).not.toContain('captureOwnLaunchFrame')
    const runtime = readFileSync('src/renderer/src/theme/packRuntime.tsx', 'utf8')
    expect(runtime).toContain("import { startLaunchRain, startLaunchSweep } from './launchRain'")
    expect(runtime).toContain("pass === 'rain'")
    expect(runtime).toContain('startLaunchRain(layer')
  })
})
