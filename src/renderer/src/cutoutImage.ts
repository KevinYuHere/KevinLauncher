export type EdgeTuning = { grow: number; feather: number; smooth: number; despill: number }
export const naturalEdges: EdgeTuning = { grow: 0, feather: 0, smooth: 0, despill: 0 }

/** Preserve the source framing so saved masks can also be used at other window sizes. */
export function cutoutWorkingSize(
  w: number,
  h: number,
  viewport: { width: number; height: number; dpr: number; bleed: number }
) {
  const { width, height, dpr, bleed } = viewport
  const displayScale = Math.max(((width + bleed * 2) * dpr) / w, ((height + bleed * 2) * dpr) / h)
  const ratio = Math.min(1, displayScale, 8192 / Math.max(w, h), Math.sqrt((12 * 1024 * 1024) / (w * h)))
  return { width: Math.max(1, Math.floor(w * ratio)), height: Math.max(1, Math.floor(h * ratio)) }
}

export async function canUseCutoutGpu(device: { requestAdapter(): Promise<unknown> } | undefined) {
  try {
    return !!(await device?.requestAdapter())
  } catch {
    return false
  }
}

/** Recover high-resolution colour boundaries after enlarging a soft model matte.
 * Keep the model's alpha in low-contrast regions and on fine, unsupported strands. */
export function guideSubjectEdges(image: ImageData, mask: Uint8ClampedArray, radius: number) {
  const result = mask.slice(),
    w = image.width,
    h = image.height,
    offsets = [-1, 1, -w, w]
  for (let i = 0; i < mask.length; i++) {
    const alpha = mask[i]
    if (alpha < 5 || alpha > 250) continue
    const x = i % w,
      y = Math.floor(i / w)
    let fg = -1,
      bg = -1
    for (let n = 1; n <= radius && (fg < 0 || bg < 0); n++) {
      for (let dir = 0; dir < offsets.length; dir++) {
        if (
          (dir === 0 && x < n) ||
          (dir === 1 && x + n >= w) ||
          (dir === 2 && y < n) ||
          (dir === 3 && y + n >= h)
        )
          continue
        const sample = i + n * offsets[dir]
        if (fg < 0 && mask[sample] >= 236) fg = sample * 4
        if (bg < 0 && mask[sample] <= 19) bg = sample * 4
      }
    }
    if (fg < 0 || bg < 0) continue
    let dot = 0,
      length = 0
    for (let c = 0; c < 3; c++) {
      const delta = image.data[fg + c] - image.data[bg + c]
      dot += (image.data[i * 4 + c] - image.data[bg + c]) * delta
      length += delta * delta
    }
    if (length > 32 * 32) result[i] = alpha * 0.45 + Math.max(0, Math.min(1, dot / length)) * 255 * 0.55
  }
  return result
}

export type { CutoutMark } from './cutoutMarks'
export { resegmentMarkedSubject } from './markedSegmentation'

function filterLine(
  input: Uint8ClampedArray,
  w: number,
  h: number,
  radius: number,
  axis: number,
  kind: 'min' | 'max' | 'mean'
) {
  const output = new Uint8ClampedArray(input.length)
  const count = axis === 0 ? h : w,
    length = axis === 0 ? w : h
  const stride = axis === 0 ? 1 : w
  const queue = new Int32Array(length + 2 * radius)
  for (let line = 0; line < count; line++) {
    const base = axis === 0 ? line * w : line
    let head = 0,
      tail = 0,
      sum = 0
    for (let step = -radius; step < length + radius; step++) {
      const at = base + Math.min(length - 1, Math.max(0, step)) * stride
      if (kind === 'mean') {
        sum += input[at]
        if (step > radius) sum -= input[base + Math.max(0, step - 2 * radius - 1) * stride]
      } else {
        const expiry = step - 2 * radius
        if (head < tail && queue[head] < expiry) head++
        while (tail > head) {
          const last = input[base + Math.max(0, Math.min(length - 1, queue[tail - 1])) * stride]
          if (kind === 'max' ? last > input[at] : last < input[at]) break
          tail--
        }
        queue[tail++] = step
      }
      if (step >= radius)
        output[base + (step - radius) * stride] =
          kind === 'mean'
            ? sum / (2 * radius + 1)
            : input[base + Math.max(0, Math.min(length - 1, queue[head])) * stride]
    }
  }
  return output
}
function filter(mask: Uint8ClampedArray, w: number, h: number, r: number, kind: 'min' | 'max' | 'mean') {
  return r ? filterLine(filterLine(mask, w, h, r, 0, kind), w, h, r, 1, kind) : mask
}
export function refineMask(input: Uint8ClampedArray, w: number, h: number, settings: EdgeTuning) {
  let result = filter(input, w, h, Math.abs(settings.grow), settings.grow > 0 ? 'max' : 'min')
  if (settings.smooth) {
    const smooth = filter(result, w, h, Math.ceil(settings.smooth / 2), 'mean')
    result = smooth.map((n, i) => (n > 90 && n < 165 ? (n + result[i]) / 2 : n))
  }
  return filter(result, w, h, settings.feather, 'mean')
}

export function cutoutForeground(
  image: ImageData,
  alpha: Uint8ClampedArray,
  despill: number,
  back?: ImageData
) {
  const front = new ImageData(new Uint8ClampedArray(image.data), image.width, image.height)
  for (let i = 0; i < alpha.length; i++) {
    const p = i * 4,
      opacity = alpha[i] / 255
    front.data[p + 3] *= opacity
    if (back && despill && opacity > 0.01 && opacity < 0.99) {
      for (let c = 0; c < 3; c++) {
        const original = front.data[p + c]
        const clean = (original - (1 - opacity) * back.data[p + c]) / opacity
        front.data[p + c] = original + ((clean - original) * despill) / 100
      }
    }
  }
  return front
}

/** Coarse-to-fine normalized colour propagation. A dilated mask excludes
 * antialiased subject pixels from the donors, including at the image border. */
export function completeBackground(image: ImageData, alpha: Uint8ClampedArray): ImageData {
  const w = image.width,
    h = image.height
  const excluded = filter(alpha, w, h, 3, 'max')
  const base = new Uint8ClampedArray(image.data)
  for (let i = 0; i < w * h; i++) base[i * 4 + 3] = excluded[i] > 24 ? 0 : 255
  const levels = [{ w, h, data: base }]
  while (levels.at(-1)!.w > 1 || levels.at(-1)!.h > 1) {
    const src = levels.at(-1)!,
      nw = Math.ceil(src.w / 2),
      nh = Math.ceil(src.h / 2)
    const dst = new Uint8ClampedArray(nw * nh * 4)
    for (let y = 0; y < nh; y++)
      for (let x = 0; x < nw; x++) {
        let weight = 0,
          r = 0,
          g = 0,
          b = 0
        for (let j = 0; j < 2; j++)
          for (let k = 0; k < 2; k++) {
            if (2 * x + k >= src.w || 2 * y + j >= src.h) continue
            const p = ((2 * y + j) * src.w + 2 * x + k) * 4,
              a = src.data[p + 3]
            weight += a
            r += src.data[p] * a
            g += src.data[p + 1] * a
            b += src.data[p + 2] * a
          }
        const p = (y * nw + x) * 4
        if (weight) {
          dst[p] = r / weight
          dst[p + 1] = g / weight
          dst[p + 2] = b / weight
          dst[p + 3] = 255
        }
      }
    levels.push({ w: nw, h: nh, data: dst })
  }
  for (let i = levels.length - 2; i >= 0; i--) {
    const dst = levels[i],
      src = levels[i + 1]
    for (let y = 0; y < dst.h; y++)
      for (let x = 0; x < dst.w; x++) {
        const p = (y * dst.w + x) * 4
        if (dst.data[p + 3]) continue
        const sx = x / 2,
          sy = y / 2,
          ix = Math.floor(sx),
          iy = Math.floor(sy)
        const nw = (iy * src.w + ix) * 4
        const ne = ix + 1 < src.w ? nw + 4 : nw
        const sw = iy + 1 < src.h ? nw + 4 * src.w : nw
        const se = sw + ne - nw
        // Continue the surrounding local texture on each pyramid level.
        // Only original donors contribute, independent of scan direction.
        const left = x && dst.data[p - 1] === 255 ? p - 4 : -1
        const right = x + 1 < dst.w && dst.data[p + 7] === 255 ? p + 4 : -1
        const up = y && dst.data[p - 4 * dst.w + 3] === 255 ? p - 4 * dst.w : -1
        const down = y + 1 < dst.h && dst.data[p + 4 * dst.w + 3] === 255 ? p + 4 * dst.w : -1
        const donors = Number(left >= 0) + Number(right >= 0) + Number(up >= 0) + Number(down >= 0)
        for (let c = 0; c < 3; c++) {
          const smooth =
            (src.data[nw + c] * (1 - (sx - ix)) + src.data[ne + c] * (sx - ix)) * (1 - (sy - iy)) +
            (src.data[sw + c] * (1 - (sx - ix)) + src.data[se + c] * (sx - ix)) * (sy - iy)
          dst.data[p + c] =
            (smooth +
              (left < 0 ? 0 : dst.data[left + c]) +
              (right < 0 ? 0 : dst.data[right + c]) +
              (up < 0 ? 0 : dst.data[up + c]) +
              (down < 0 ? 0 : dst.data[down + c])) /
            (1 + donors)
        }
        dst.data[p + 3] = 128
      }
  }
  for (let i = 3; i < base.length; i += 4) base[i] = 255
  return new ImageData(base, w, h)
}

export function paintMask(
  image: ImageData,
  mask: Uint8ClampedArray,
  x: number,
  y: number,
  radius: number,
  keep: boolean,
  hardness: number,
  magnetic: boolean,
  point: boolean
) {
  const w = image.width,
    h = image.height,
    r = point ? Math.max(32, radius * 3) : radius
  const seed =
    (Math.min(h - 1, Math.max(0, Math.round(y))) * w + Math.min(w - 1, Math.max(0, Math.round(x)))) * 4
  for (let py = Math.max(0, Math.floor(y - r)); py <= Math.min(h - 1, Math.ceil(y + r)); py++)
    for (let px = Math.max(0, Math.floor(x - r)); px <= Math.min(w - 1, Math.ceil(x + r)); px++) {
      const d = Math.hypot(px - x, py - y) / r
      if (d > 1) continue
      const i = py * w + px,
        p = i * 4,
        data = image.data
      const color =
        Math.abs(data[p] - data[seed]) +
        Math.abs(data[p + 1] - data[seed + 1]) +
        Math.abs(data[p + 2] - data[seed + 2])
      const influence =
        (magnetic || point ? Math.max(0, 1 - color / (point ? 165 : 330)) : 1) *
        Math.min(1, (1 - d) / Math.max(0.001, 1 - hardness))
      mask[i] += ((keep ? 255 : 0) - mask[i]) * influence
    }
}
export function cleanMask(mask: Uint8ClampedArray, w: number, h: number) {
  const seen = new Uint8Array(mask.length),
    queue = new Int32Array(mask.length)
  const threshold = Math.max(8, Math.round(mask.length / 30000))
  for (let i = 0; i < mask.length; i++) {
    if (seen[i] || mask[i] < 16) continue
    let count = 1
    queue[0] = i
    seen[i] = 1
    for (let j = 0; j < count; j++) {
      const p = queue[j]
      for (const q of [p % w ? p - 1 : -1, p % w < w - 1 ? p + 1 : -1, p - w, p + w])
        if (q >= 0 && q < w * h && !seen[q] && mask[q] >= 16) {
          seen[q] = 1
          queue[count++] = q
        }
    }
    if (count < threshold) for (let j = 0; j < count; j++) mask[queue[j]] = 0
  }
}
