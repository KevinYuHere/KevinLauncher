import { type Rgba, wallpaperScrimAlpha } from './contrastColors'

export type Box = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>
export interface Pixels {
  width: number
  height: number
  data: Uint8ClampedArray
}

// Consecutive Gaussian filters add their variances. A popup has separate
// wallpaper and material blurs, including a valid leading blur(0px).
export function blurRadius(filter: string): number {
  if (!filter.includes('blur(')) return 0
  let sum = 0
  for (const part of filter.matchAll(/blur\(([\d.]+)px\)/g)) sum += Number(part[1]) ** 2
  return Math.sqrt(sum)
}

export interface Tone {
  brightness: number
  saturation: number
}

/** Only material filters that change colour affect these sample values.
 * The lens and blur are spatial and are handled separately. */
export function backdropTone(filter: string): Tone | undefined {
  if (!filter || filter === 'none') return
  let brightness = 1, saturation = 1
  for (const part of filter.matchAll(/\b(brightness|saturate)\(([\d.]+)(%?)\)/g)) {
    const amount = Number(part[2]) / (part[3] ? 100 : 1)
    if (part[1] === 'brightness') brightness *= amount
    else saturation *= amount
  }
  return brightness !== 1 || saturation !== 1 ? { brightness, saturation } : undefined
}

export function combineTone(outer?: Tone, inner?: Tone): Tone | undefined {
  if (!outer || !inner) return outer ?? inner
  return { brightness: outer.brightness * inner.brightness, saturation: outer.saturation * inner.saturation }
}

export function filteredColor(color: Rgba, tone?: Tone): Rgba {
  if (!tone || !color.a) return color
  // CSS saturate() uses sRGB components, unlike WCAG luminance.
  const gray = 0.213 * color.r + 0.715 * color.g + 0.072 * color.b
  const channel = (value: number) => Math.min(255, Math.max(0,
    Math.round((gray + (value - gray) * tone.saturation) * tone.brightness)))
  return { r: channel(color.r), g: channel(color.g), b: channel(color.b), a: color.a }
}
/** The image overscans the viewport. Crop its rendered cover box, including
 * the extra margins, before converting coordinates to the small sample. */
export function coverSource(source: { width: number; height: number }, layer: Box, viewport: Box): Box {
  const scale = Math.max(layer.width / source.width, layer.height / source.height)
  return {
    left: (viewport.left - layer.left + (source.width * scale - layer.width) / 2) / scale,
    top: (viewport.top - layer.top + (source.height * scale - layer.height) / 2) / scale,
    width: viewport.width / scale,
    height: viewport.height / scale
  }
}

// Mirror the part of a blur kernel which crosses the glass edge. At radii
// greater than the surface width its contribution approaches the area mean.
function spans(center: number, half: number, start: number, end: number): number[] {
  if (half >= end - start) return [start, end]
  const lo = center - half, hi = center + half
  const result = [Math.max(start, lo), Math.min(end, hi)]
  if (lo < start) result.push(start, start + start - lo)
  if (hi > end) result.push(end + end - hi, end)
  return result
}

/** Reuse one summed-area table per wallpaper / tint. Fractional corners
 * prevent shifts of almost a whole sample when a small label moves by 1px. */
export function backdropSampler(
  sample: Pixels | null, viewport: Box, base: Rgba, scrim: Rgba, veil: Box, dim: number, art?: Pixels
): (rect: Box, blur?: number, clip?: Box) => Rgba {
  const width = sample?.width ?? art?.width ?? 96
  const height = sample?.height ?? art?.height ?? Math.max(2, Math.round(width * viewport.height / viewport.width))
  const overlay = art?.width === width && art.height === height ? art.data : null
  const stride = (width + 1) * 3
  const sums = new Float64Array((height + 1) * stride)
  const darken = 1 - dim
  const channels = [base.r, base.g, base.b]
  const tints = [scrim.r, scrim.g, scrim.b]
  for (let y = 0; y < height; y++) {
    const ny = ((y + 0.5) * viewport.height / height - veil.top) / veil.height
    for (let x = 0; x < width; x++) {
      const nx = ((x + 0.5) * viewport.width / width - veil.left) / veil.width
      const alpha = wallpaperScrimAlpha(nx, ny, scrim.a)
      const index = (y * width + x) * 4
      const coverage = sample ? sample.data[index + 3] / 255 : 0
      const opacity = overlay ? overlay[index + 3] / 255 : 0
      const pos = (y + 1) * stride + (x + 1) * 3
      for (let c = 0; c < 3; c++) {
        const pixel = (sample?.data[index + c] ?? 0) * coverage + channels[c] * (1 - coverage)
        const i = pos + c
        const wallpaper = (pixel * (1 - alpha) + tints[c] * alpha) * darken
        const visible = overlay ? wallpaper * (1 - opacity) + overlay[index + c] * opacity : wallpaper
        sums[i] = visible + sums[i - 3] + sums[i - stride] - sums[i - stride - 3]
      }
    }
  }
  const sx = width / viewport.width
  const sy = height / viewport.height
  // Bilinear interpolation of the cumulative sum is the exact integral of
  // the piecewise constant sample over a rectangle with fractional edges.
  const integral = (x: number, y: number, c: number): number => {
    const ix = Math.min(width - 1, Math.floor(x)), iy = Math.min(height - 1, Math.floor(y))
    const i = iy * stride + ix * 3 + c
    const dx = x - ix, dy = y - iy
    return (sums[i] * (1 - dx) + sums[i + 3] * dx) * (1 - dy) +
      (sums[i + stride] * (1 - dx) + sums[i + stride + 3] * dx) * dy
  }
  return (rect, blur = 0, clip?: Box) => {
    const left = Math.max(0, Math.min(width - 1, (clip?.left ?? 0) * sx))
    const top = Math.max(0, Math.min(height - 1, (clip?.top ?? 0) * sy))
    const right = Math.max(left + .001, Math.min(width, clip ? (clip.left + clip.width) * sx : width))
    const bottom = Math.max(top + .001, Math.min(height, clip ? (clip.top + clip.height) * sy : height))
    const x = Math.max(left, Math.min(right, (rect.left + rect.width * .5) * sx))
    const y = Math.max(top, Math.min(bottom, (rect.top + rect.height * .5) * sy))
    const total = [0, 0, 0]
    const addArea = (radius: number, weight: number): void => {
      const rx = Math.hypot(rect.width * .5, radius) * sx
      const ry = Math.hypot(rect.height * .5, radius) * sy
      const xs = spans(x, rx, left, right), ys = spans(y, ry, top, bottom)
      const scale = weight / ((rx >= right - left ? right - left : rx * 2) *
        (ry >= bottom - top ? bottom - top : ry * 2))
      for (let i = 0; i < xs.length; i += 2) {
        for (let j = 0; j < ys.length; j += 2) {
          const l = xs[i], r = xs[i + 1], t = ys[j], b = ys[j + 1]
          for (let c = 0; c < 3; c++) {
            total[c] += (integral(r, b, c) + integral(l, t, c) - integral(l, b, c) - integral(r, t, c)) * scale
          }
        }
      }
    }
    // Three nested boxes approximate the mass near the centre and in the
    // tails of a Gaussian. Work per label is independent of the blur radius.
    if (blur > 0) {
      addArea(blur * .5, .12)
      addArea(blur * 1.35, .47)
      addArea(blur * 2.4, .41)
    } else addArea(0, 1)
    return { r: Math.round(total[0]), g: Math.round(total[1]), b: Math.round(total[2]), a: 1 }
  }
}
