export interface MarkPoint { x: number; y: number }
export interface CutoutMark extends MarkPoint {
  radius: number
  keep: boolean
  polygon?: readonly MarkPoint[]
}

/** All coordinates refer to the source bitmap, independent of zoom, pan and DPI. */
export function rasterizeMarks(width: number, height: number, marks: readonly CutoutMark[]) {
  const labels = new Int8Array(width * height)
  for (const mark of marks) {
    const value = mark.keep ? 1 : -1
    const points = mark.polygon
    if (points && points.length >= 3) {
      // Sample pixel centres and use the same even-odd fill rule as the canvas preview.
      const edges = Array.from({length: height}, (): number[] | undefined => undefined)
      let first = height, last = -1
      for (let i = 0; i < points.length; i++) {
        const a = points[i], b = points[(i + 1) % points.length]
        const top = Math.max(0, Math.ceil(Math.min(a.y,b.y) - 0.5))
        const bottom = Math.min(height, Math.ceil(Math.max(a.y,b.y) - 0.5))
        for (let y = top; y < bottom; y++) {
          const x = a.x + (y + 0.5 - a.y) * (b.x - a.x) / (b.y - a.y)
          ;(edges[y] ??= []).push(x)
        }
        first = Math.min(first, top)
        last = Math.max(last, bottom - 1)
      }
      for (let y = first; y <= last; y++) {
        const cuts = edges[y]?.sort((a,b) => a - b)
        if (!cuts) continue
        for (let i = 0; i + 1 < cuts.length; i += 2) {
          const start = Math.max(0, Math.ceil(cuts[i] - 0.5))
          const end = Math.min(width, Math.ceil(cuts[i + 1] - 0.5))
          if (end > start) labels.fill(value, y * width + start, y * width + end)
        }
      }
    } else {
      const radius = Math.max(1,mark.radius)
      for (let y = Math.max(0,Math.ceil(mark.y-radius)); y <= Math.min(height-1,Math.floor(mark.y+radius)); y++) {
        const dx = Math.sqrt(Math.max(0,radius*radius-(y-mark.y)**2))
        const start = Math.max(0,Math.ceil(mark.x-dx)), end = Math.min(width,Math.floor(mark.x+dx)+1)
        if (end > start) labels.fill(value,y*width+start,y*width+end)
      }
    }
  }
  return labels
}
