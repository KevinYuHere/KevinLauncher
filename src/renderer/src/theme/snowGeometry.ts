// Snow may only settle on a horizontal, straight top edge. Rounded corners,
// capsules without a flat section and sloped/pointed clip paths own no ledge,
// so they get no cap at all. Everything here is pure geometry: the caller
// supplies the already-read layout size and CSS radius strings, which keeps the
// expensive DOM reads in one event-driven layout pass.
export interface SnowTopSpan {
  /** Left offset in CSS pixels from the element's border-box left. */
  left: number
  /** Right offset in CSS pixels from the element's border-box left. */
  right: number
  /** Vertical offset of the straight top edge from the element's top. */
  top: number
}

export interface SnowTopShape {
  width: number
  height: number
  topLeftRadius: string
  topRightRadius: string
  bottomRightRadius: string
  bottomLeftRadius: string
  /** Used border-box clip path (`none` or a plain polygon). */
  clipPath?: string
}

interface Radius {
  x: number
  y: number
}

type ClipTop =
  | { kind: 'none' }
  | { kind: 'unsupported' }
  | { kind: 'span'; left: number; right: number; top: number }

function parseLength(token: string, base: number): number | null {
  const text = token.trim()
  if (!text) return null
  if (text === '0') return 0
  if (/^calc\(/i.test(text)) {
    if (!/^calc\(.*\)$/i.test(text) || /[*/()]/.test(text.slice(5, -1))) return null
    const inner = text.slice(5, -1).trim()
    if (!inner) return null
    const terms = inner.match(/[+-]?[^+-]+/g)
    if (!terms) return null
    let total = 0
    for (const term of terms) {
      let body = term.trim()
      let sign = 1
      if (body.startsWith('+')) body = body.slice(1).trim()
      else if (body.startsWith('-')) {
        sign = -1
        body = body.slice(1).trim()
      }
      const match = /^((?:\d+\.?\d*|\.\d+))(px|%)?$/i.exec(body)
      if (!match) return null
      const value = Number(match[1])
      if (!Number.isFinite(value)) return null
      total += sign * (match[2] === '%' ? (value / 100) * base : value)
    }
    return total
  }
  const match = /^(-?(?:\d+\.?\d*|\.\d+))(px|%)?$/i.exec(text)
  if (!match) return null
  const value = Number(match[1])
  if (!Number.isFinite(value)) return null
  return match[2] === '%' ? (value / 100) * base : value
}

/** Parse one computed `border-*-radius` value (one or two lengths). */
export function parseSnowRadius(value: string, width: number, height: number): Radius | null {
  const parts = value.trim().split(/\s+/).filter(Boolean)
  if (parts.length < 1 || parts.length > 2) return null
  const x = parseLength(parts[0], width)
  const y = parseLength(parts[1] ?? parts[0], height)
  if (x === null || y === null) return null
  return { x: Math.max(0, x), y: Math.max(0, y) }
}

/** Split a CSS function body on a separator at parenthesis depth zero. */
function splitTopLevel(text: string, separator: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '(') depth++
    else if (char === ')') depth--
    else if (char === separator && depth === 0) {
      parts.push(text.slice(start, i))
      start = i + 1
    }
  }
  parts.push(text.slice(start))
  return parts
}

function splitTerms(text: string): string[] {
  const terms: string[] = []
  let depth = 0
  let token = ''
  for (const char of text) {
    if (char === '(') depth++
    else if (char === ')') depth--
    if (/\s/.test(char) && depth === 0) {
      if (token) {
        terms.push(token)
        token = ''
      }
    } else token += char
  }
  if (token) terms.push(token)
  return terms
}

function clipTopEdge(clipPath: string | undefined, width: number, height: number): ClipTop {
  const text = (clipPath ?? '').trim()
  if (!text || text === 'none') return { kind: 'none' }
  const polygon = /^polygon\((.*)\)$/i.exec(text)
  if (polygon) {
    let body = polygon[1].trim()
    const rule = /^(?:evenodd|nonzero)\s*,\s*/i.exec(body)
    if (rule) body = body.slice(rule[0].length)
    if (!body) return { kind: 'unsupported' }
    const points: { x: number; y: number }[] = []
    for (const raw of splitTopLevel(body, ',')) {
      const pair = splitTerms(raw.trim())
      if (pair.length !== 2) return { kind: 'unsupported' }
      const x = parseLength(pair[0], width)
      const y = parseLength(pair[1], height)
      if (x === null || y === null) return { kind: 'unsupported' }
      points.push({ x, y })
    }
    if (points.length < 3) return { kind: 'unsupported' }
    const top = Math.min(...points.map((point) => point.y))
    let span: { left: number; right: number } | null = null
    for (let i = 0; i < points.length; i++) {
      const a = points[i]
      const b = points[(i + 1) % points.length]
      // A horizontal top edge has both endpoints on the top line. A rounded
      // corner or a pointed/elliptical outline has no such pair.
      if (Math.abs(a.y - top) > 0.5 || Math.abs(b.y - top) > 0.5) continue
      if (Math.abs(a.x - b.x) <= 0.5) continue
      const left = Math.min(a.x, b.x)
      const right = Math.max(a.x, b.x)
      if (right < 0 || left > width) continue
      if (!span || right - left > span.right - span.left) span = { left, right }
    }
    return span
      ? { kind: 'span', ...span, top }
      : { kind: 'span', left: 0, right: 0, top }
  }
  const inset = /^inset\((.*)\)$/i.exec(text)
  if (inset) {
    const body = inset[1].trim()
    // Rounded inset corners need the same corner maths as border-radius; an
    // unknown outline must not produce snow over the curve.
    if (/\bround\b/i.test(body)) return { kind: 'unsupported' }
    const values = splitTerms(body)
    if (values.length < 1 || values.length > 4) return { kind: 'unsupported' }
    const [top, right = top, bottom = top, left = right] = values
    const topPx = parseLength(top, height)
    const rightPx = parseLength(right, width)
    const bottomPx = parseLength(bottom, height)
    const leftPx = parseLength(left, width)
    if (topPx === null || rightPx === null || bottomPx === null || leftPx === null)
      return { kind: 'unsupported' }
    return { kind: 'span', left: leftPx, right: width - rightPx, top: topPx }
  }
  // A circle or ellipse has no horizontal straight top edge.
  if (/^(?:circle|ellipse)\(/i.test(text)) return { kind: 'span', left: 0, right: 0, top: 0 }
  return { kind: 'unsupported' }
}

/**
 * The visible horizontal straight section of an element's top edge, in layout
 * pixels. Returns null when the outline has no usable flat top:
 * - ellipse/egg/capsule narrower than its rounded caps
 * - pointed or sloped clip paths
 * - unparseable outlines (never guess into a rounded corner)
 */
export function snowTopSpan(shape: SnowTopShape): SnowTopSpan | null {
  const { width, height } = shape
  if (!(width > 0) || !(height > 0)) return null
  const tl = parseSnowRadius(shape.topLeftRadius, width, height)
  const tr = parseSnowRadius(shape.topRightRadius, width, height)
  const br = parseSnowRadius(shape.bottomRightRadius, width, height)
  const bl = parseSnowRadius(shape.bottomLeftRadius, width, height)
  if (!tl || !tr || !br || !bl) return null

  // CSS scales every corner radius by the same factor when the radii would
  // overlap a side. This is what turns `border-radius: 999px` on a short pill
  // into a true half-height arc instead of a radius wider than the box.
  let factor = 1
  const sides: [number, number][] = [
    [tl.x + tr.x, width],
    [bl.x + br.x, width],
    [tl.y + bl.y, height],
    [tr.y + br.y, height]
  ]
  for (const [sum, side] of sides) {
    if (sum > 0) factor = Math.min(factor, side / sum)
  }
  if (!(factor > 0)) return null

  let left = tl.x * factor
  let right = width - tr.x * factor
  if (right - left <= 0.5) return null

  let top = 0
  const clip = clipTopEdge(shape.clipPath, width, height)
  if (clip.kind === 'unsupported') return null
  if (clip.kind === 'span') {
    left = Math.max(left, clip.left)
    right = Math.min(right, clip.right)
    top = clip.top
  }
  left = Math.max(0, Math.min(width, left))
  right = Math.max(0, Math.min(width, right))
  // A top edge outside the box is not a ledge we can paint; such clip paths
  // are rare and guessing would put snow in the air.
  if (top < 0 || top >= height) return null
  return right - left > 1 ? { left, right, top } : null
}

/**
 * A rotation makes the projected top edge ambiguous. Translation and positive
 * axis-aligned scale are safe: the caller uses the measured rect for position
 * and width, while this helper rejects rotated/skewed boxes.
 */
export function axisAlignedTransform(transform: string, rotate: string): boolean {
  const turn = (rotate ?? '').trim().toLowerCase()
  if (turn && turn !== 'none' && turn !== '0deg') return false
  const text = (transform ?? '').trim()
  if (!text || text === 'none') return true
  const matrix = /^matrix\(([^)]+)\)$/.exec(text)
  if (!matrix) return false
  const values = matrix[1].split(',').map((value) => Number(value.trim()))
  if (values.length !== 6 || values.some((value) => !Number.isFinite(value))) return false
  const [, b, c] = values
  return Math.abs(b) < 1e-3 && Math.abs(c) < 1e-3
}
