import { describe, expect, it } from 'vitest'
import { FIT_VIEW, cropView, imageRect, scaleAt, fitScale, visibleView, zoomAt, zoomLabel, zoomLimits } from '../src/renderer/src/gallery/viewport'

const frame = { w: 1000, h: 640 }
const photo = { w: 2000, h: 960 }

describe('gallery viewer geometry', () => {
  it('contains both portrait and landscape images without clamping upscales', () => {
    expect(fitScale(photo, frame)).toBe(.5)
    expect(fitScale({ w: 480, h: 1920 }, frame)).toBeCloseTo(1 / 3)
    expect(fitScale({ w: 200, h: 60 }, frame)).toBe(5)
    expect(zoomLabel(.3149)).toBe('31%')
    expect(zoomLabel(.004)).toBe('0.4%')
  })

  it('keeps the same image coordinate under an off-centre pointer after panning', () => {
    const old = { zoom: 1.25, x: 80, y: -120 }
    const next = zoomAt(old, 2.75, .5, 192, -202)
    expect((192 - next.x) / next.zoom).toBeCloseTo((192 - old.x) / old.zoom)
    expect((-202 - next.y) / next.zoom).toBeCloseTo((-202 - old.y) / old.zoom)
    const returned = zoomAt(next, old.zoom, .5, 192, -202)
    expect(returned.x).toBeCloseTo(old.x)
    expect(returned.y).toBeCloseTo(old.y)
  })

  it('keeps fit and actual size reachable, even beyond the standard zoom stops', () => {
    expect(zoomLimits(1)).toEqual({ min: .1, max: 12 })
    for (const fit of [.008, .15, 1, 200]) {
      const actual = zoomAt(FIT_VIEW, 1 / fit, fit)
      expect(actual.zoom * fit).toBeCloseTo(1)
      expect(zoomAt(actual, 1, fit)).toEqual(FIT_VIEW)
    }
    const end = zoomAt(FIT_VIEW, Infinity, .5)
    expect(end.zoom).toBe(12)
    expect(zoomAt(end, 15, .5, 10, 25)).toBe(end)
    expect(zoomAt(end, 0, .5).zoom).toBe(.1)
  })

  it('keeps enough of the media on screen to drag it back', () => {
    expect(visibleView(FIT_VIEW, photo, frame)).toBe(FIT_VIEW)
    const dragged = { zoom: 2, x: 5000, y: -9000 }
    expect(visibleView(dragged, photo, frame)).toEqual({zoom: 2, x: 1464, y: -764})
    expect(visibleView({ ...dragged, zoom: .01 }, photo, frame)).toEqual({zoom:.01, x:500, y:-320})
  })
})

describe('icon crop preview and export', () => {
  const square = { w: 260, h: 260 }

  it('keeps an entire image centred with transparent letterboxing at rest', () => {
    expect(imageRect(FIT_VIEW, { w: 600, h: 400 }, { w: 240, h: 240 })).toEqual({
      left: 0, top: 40, width: 240, height: 160
    })
    const portrait = { w: 128, h: 512 }
    expect(cropView({ zoom: 1, x: 40, y: -12 }, portrait, square)).toEqual(FIT_VIEW)
    expect(imageRect(FIT_VIEW, portrait, square)).toEqual({ left: 97.5, top: 0, width: 65, height: 260 })
  })

  it('retains the point under the pointer when possible and clamps both edges', () => {
    const image = { w: 12, h: 12 }
    const anchored = cropView(scaleAt(FIT_VIEW, 3, 60, -40), image, square)
    expect(anchored).toEqual({ zoom: 3, x: -120, y: 80 })
    const end = cropView({ ...anchored, x: 1000, y: -1000 }, image, square)
    expect(imageRect(end, image, square)).toEqual({ left: 0, top: -520, width: 780, height: 780 })
    expect(cropView(scaleAt(end, 1), image, square)).toEqual(FIT_VIEW)
  })

  it('keeps panoramic images proportional without imposing a one-pixel minimum', () => {
    const line = { w: 8192, h: 1 }
    const rect = imageRect(FIT_VIEW, line, square)
    expect(rect.width / rect.height).toBe(8192)
    expect(rect.top + rect.height / 2).toBe(130)
  })
})
