/**
 * Shared geometry contract for launch transitions.
 *
 * A transition origin is stored in two coordinate spaces on purpose:
 * - `x`/`y` are normalised bottom-left coordinates for shader-style uniforms.
 * - `px`/`py` are CSS pixels from the top-left of the viewport for the
 *   fracture geometry and for the DOM fallback.
 *
 * The real launch button is measured when the transition starts and measured
 * again after a window resize. If the button has gone away (for example the
 * home view was replaced while the launch IPC was in flight) the last
 * normalised position is reused, so the effect still starts at the same place
 * relative to the page.
 */
export interface LaunchTransitionViewport {
  width: number
  height: number
}

export interface LaunchTransitionOrigin {
  /** Window-normalised horizontal centre, 0..1. */
  x: number
  /** Window-normalised vertical centre measured from the bottom, 0..1. */
  y: number
  /** Horizontal centre in CSS pixels from the left. */
  px: number
  /** Vertical centre in CSS pixels from the top. */
  py: number
  /** Source width in CSS pixels (0 when it came from a fallback point). */
  width: number
  /** Source height in CSS pixels (0 when it came from a fallback point). */
  height: number
}

const finite = (value: number): boolean => Number.isFinite(value)
const clamp01 = (value: number): number => Math.min(1, Math.max(0, value))

export function validLaunchViewport(viewport: LaunchTransitionViewport | null | undefined): boolean {
  return !!viewport && finite(viewport.width) && finite(viewport.height) &&
    viewport.width > 0 && viewport.height > 0
}

/**
 * One gate shared by the runtime selection and its acceptance. A hidden window
 * must not capture, spin animation frames, or delay the HUD hand-off; reduced
 * motion keeps the ordinary launch path.
 */
export function launchTransitionAllowed(reducedMotion: boolean, hidden: boolean): boolean {
  return !reducedMotion && !hidden
}

/** Convert a DOM rect (viewport CSS pixels, top-left origin) to the contract. */
export function launchOriginFromRect(
  rect: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
  viewport: LaunchTransitionViewport
): LaunchTransitionOrigin | null {
  if (!validLaunchViewport(viewport)) return null
  if (![rect.left, rect.top, rect.width, rect.height].every(finite) || rect.width <= 0 || rect.height <= 0)
    return null
  const px = rect.left + rect.width / 2
  const py = rect.top + rect.height / 2
  return {
    x: clamp01(px / viewport.width),
    y: clamp01(1 - py / viewport.height),
    px: Math.min(viewport.width, Math.max(0, px)),
    py: Math.min(viewport.height, Math.max(0, py)),
    width: rect.width,
    height: rect.height
  }
}

/** Convert the old normalised point API (bottom-left) to the full contract. */
export function launchOriginFromPoint(
  point: readonly [number, number] | null | undefined,
  viewport: LaunchTransitionViewport
): LaunchTransitionOrigin {
  const width = validLaunchViewport(viewport) ? viewport.width : 0
  const height = validLaunchViewport(viewport) ? viewport.height : 0
  const x = clamp01(finite(point?.[0] ?? NaN) ? point![0] : 0.5)
  const y = clamp01(finite(point?.[1] ?? NaN) ? point![1] : 0.5)
  return { x, y, px: x * width, py: (1 - y) * height, width: 0, height: 0 }
}

/**
 * Measure a live element. Returns `null` for detached/hidden elements so the
 * caller can keep its previous origin instead of moving the effect to (0, 0).
 */
export function launchOriginFromElement(
  element: Element | null | undefined,
  viewport: LaunchTransitionViewport
): LaunchTransitionOrigin | null {
  if (!element || !element.isConnected) return null
  try {
    return launchOriginFromRect(element.getBoundingClientRect(), viewport)
  } catch {
    return null
  }
}

/**
 * Update the shader/geometry origin after the window changes. A live source
 * element wins; otherwise the previous normalised point is scaled into the new
 * viewport. The result is always in the new coordinate space.
 */
export function reanchorLaunchOrigin(
  previous: LaunchTransitionOrigin | null | undefined,
  element: Element | null | undefined,
  viewport: LaunchTransitionViewport
): LaunchTransitionOrigin {
  const measured = launchOriginFromElement(element, viewport)
  if (measured) return measured
  if (previous && finite(previous.x) && finite(previous.y)) {
    const x = clamp01(previous.x)
    const y = clamp01(previous.y)
    return {
      x,
      y,
      px: x * viewport.width,
      py: (1 - y) * viewport.height,
      width: previous.width,
      height: previous.height
    }
  }
  return launchOriginFromPoint(null, viewport)
}

/** Pixel-space point used by the fracture geometry (top-left origin). */
export function launchOriginPixels(
  origin: LaunchTransitionOrigin,
  viewport: LaunchTransitionViewport
): { x: number; y: number } {
  return {
    x: origin.x * viewport.width,
    y: (1 - origin.y) * viewport.height
  }
}

/** Stable value for tests and trace output; never leaks DOM objects. */
export function launchOriginTrace(origin: LaunchTransitionOrigin): string {
  return [origin.x, origin.y, origin.px, origin.py].map((value) => value.toFixed(4)).join(',')
}

export interface FracturePoint {
  x: number
  y: number
}

export interface FractureShard {
  /** Convex screen-space polygon, top-left CSS pixels. */
  points: FracturePoint[]
  /** Area centroid used as the shard's rotation/perspective pivot. */
  center: FracturePoint
  /** 0..1 pseudo-depth: higher means closer to the viewer. */
  depth: number
  /** 0..1 delay used by the shatter vertex shader. */
  delay: number
  /** Radians of rotation at the end of the shatter. */
  angle: number
  /** 0..1 deterministic shade for the fractured plate. */
  shade: number
}

const area = (points: FracturePoint[]): number => {
  let total = 0
  for (let i = 0; i < points.length; i++) {
    const a = points[i]
    const b = points[(i + 1) % points.length]
    total += a.x * b.y - b.x * a.y
  }
  return total / 2
}

const centroid = (points: FracturePoint[]): FracturePoint => {
  let x = 0
  let y = 0
  let weight = 0
  for (let i = 0; i < points.length; i++) {
    const a = points[i]
    const b = points[(i + 1) % points.length]
    const cross = a.x * b.y - b.x * a.y
    x += (a.x + b.x) * cross
    y += (a.y + b.y) * cross
    weight += cross
  }
  if (Math.abs(weight) < 1e-6) {
    const count = Math.max(1, points.length)
    return {
      x: points.reduce((sum, point) => sum + point.x, 0) / count,
      y: points.reduce((sum, point) => sum + point.y, 0) / count
    }
  }
  return { x: x / (3 * weight), y: y / (3 * weight) }
}

/**
 * Clip a convex polygon to the half-plane `dot(p, normal) <= limit`.
 * The Voronoi construction below only ever subtracts half-planes, so keeping
 * the polygon convex is enough. This is the same algorithm used for every
 * shard, which is why the cracks are continuous instead of overlapping cards.
 */
function clipHalfPlane(
  polygon: FracturePoint[],
  nx: number,
  ny: number,
  limit: number
): FracturePoint[] {
  if (polygon.length < 3) return []
  const output: FracturePoint[] = []
  for (let i = 0; i < polygon.length; i++) {
    const current = polygon[i]
    const next = polygon[(i + 1) % polygon.length]
    const currentIn = current.x * nx + current.y * ny <= limit
    const nextIn = next.x * nx + next.y * ny <= limit
    if (currentIn) output.push(current)
    if (currentIn !== nextIn) {
      const dx = next.x - current.x
      const dy = next.y - current.y
      const denominator = dx * nx + dy * ny
      if (Math.abs(denominator) > 1e-9) {
        const t = (limit - current.x * nx - current.y * ny) / denominator
        output.push({ x: current.x + dx * t, y: current.y + dy * t })
      }
    }
  }
  return output
}

/**
 * Build a continuous Voronoi fracture that exactly tiles the viewport. Seeds
 * are denser near the source point, so cracks reach the button first and the
 * shatter travels outwards. Callers supply a deterministic random source for
 * reproducible acceptance output.
 */
export function buildFractureShards(
  viewport: LaunchTransitionViewport,
  origin: { x: number; y: number },
  count: number,
  random: () => number,
  lattice: 'voronoi' | 'hexagonal' = 'voronoi'
): FractureShard[] {
  if (!validLaunchViewport(viewport)) return []
  const target = Math.max(16, Math.min(160, Math.round(count)))
  const width = viewport.width
  const height = viewport.height
  const aspect = width / height
  const broad = target <= 42
  const columns = Math.max(3, Math.round(Math.sqrt(target * aspect)))
  const rows = Math.max(broad ? 2 : 3, broad ? Math.floor(target / columns) : Math.ceil(target / columns))
  const seeds: FracturePoint[] = []
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const cellWidth = width / columns
      const cellHeight = height / rows
      seeds.push(lattice === 'hexagonal' ? {
        x: (column + (row % 2 ? .75 : .25)) * cellWidth, y: (row + .5) * cellHeight
      } : {x: (column + 0.5) * cellWidth + (random() - 0.5) * cellWidth * 0.58,
        y: (row + 0.5) * cellHeight + (random() - 0.5) * cellHeight * 0.58})
    }
  }
  // Extra seeds around the source make small, fast-moving fragments exactly
  // where the user pressed, while the rest of the page breaks into larger panes.
  const sourceSeeds = lattice === 'hexagonal' ? 0 : broad ? Math.max(1,target-columns*rows) : 9
  for (let index = 0; index < sourceSeeds; index++) {
    const angle = random() * Math.PI * 2
    const radius = 18 + random() * Math.min(width, height) * 0.14
    seeds.push({
      x: Math.min(width, Math.max(0, origin.x + Math.cos(angle) * radius)),
      y: Math.min(height, Math.max(0, origin.y + Math.sin(angle) * radius))
    })
  }
  const viewportPolygon: FracturePoint[] = [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: height },
    { x: 0, y: height }
  ]
  const diagonal = Math.hypot(width, height) || 1
  const result: FractureShard[] = []
  for (let index = 0; index < seeds.length; index++) {
    const seed = seeds[index]
    let polygon = viewportPolygon
    for (let other = 0; other < seeds.length && polygon.length >= 3; other++) {
      if (other === index) continue
      const rival = seeds[other]
      const nx = rival.x - seed.x
      const ny = rival.y - seed.y
      if (Math.abs(nx) + Math.abs(ny) < 1e-6) continue
      polygon = clipHalfPlane(
        polygon,
        nx,
        ny,
        (rival.x * rival.x + rival.y * rival.y - seed.x * seed.x - seed.y * seed.y) / 2
      )
    }
    if (polygon.length < 3 || Math.abs(area(polygon)) < 6) continue
    const cellCenter = centroid(polygon)
    const distance = Math.hypot(cellCenter.x - origin.x, cellCenter.y - origin.y)
    result.push({
      points: polygon,
      center: cellCenter,
      depth: 0.16 + random() * 0.84,
      delay: Math.min(0.30, (distance / diagonal) * 0.24 + random() * 0.06),
      angle: (random() - 0.5) * 2.2,
      shade: random()
    })
  }
  return result
}

/** A fixed seeded generator keeps fracture acceptance deterministic. */
export function fractureRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}
