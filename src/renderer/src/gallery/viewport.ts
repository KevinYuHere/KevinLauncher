/** Coordinates are relative to the centre of a preview or logical crop frame. */
export interface Size { w: number; h: number }
export interface ImageView { zoom: number; x: number; y: number }

export const FIT_VIEW: ImageView = { zoom: 1, x: 0, y: 0 }

export function fitScale(image: Size, stage: Size): number {
  return Math.min(stage.w / image.w, stage.h / image.h)
}

/** Preserve the existing relative zoom range and include the native size,
 * even for panoramas or a tiny icon in a maximized viewer. */
export function zoomLimits(fit: number): { min: number; max: number } {
  const original = 1 / fit
  return { min: Math.min(0.1, original), max: Math.max(12, original) }
}

export function zoomAt(view: ImageView, next: number, fit: number, x = 0, y = 0): ImageView {
  const { min, max } = zoomLimits(fit)
  return scaleAt(view, Math.min(max, Math.max(min, next)), x, y)
}

export function scaleAt(view: ImageView, zoom: number, x = 0, y = 0): ImageView {
  if (zoom === view.zoom) return view
  const k = zoom / view.zoom
  return { zoom, x: x - (x - view.x) * k, y: y - (y - view.y) * k }
}

/** The preview and the exported bitmap share exactly the same rectangle. */
export function imageRect(view: ImageView, image: Size, stage: Size) {
  const scale = fitScale(image, stage) * view.zoom
  const width = image.w * scale, height = image.h * scale
  return {
    left: (stage.w - width) / 2 + view.x,
    top: (stage.h - height) / 2 + view.y,
    width, height
  }
}

/** Centre a letterboxed dimension and never pan past a filled edge. */
export function cropView(view: ImageView, image: Size, frame: Size): ImageView {
  const scale = fitScale(image, frame) * view.zoom
  return bounded(view, (image.w * scale - frame.w) / 2, (image.h * scale - frame.h) / 2)
}

function bounded(view: ImageView, dx: number, dy: number): ImageView {
  const x = dx > 0 ? Math.max(-dx, Math.min(dx, view.x)) : 0
  const y = dy > 0 ? Math.max(-dy, Math.min(dy, view.y)) : 0
  return x === view.x && y === view.y ? view : { ...view, x, y }
}

/** Leave a grabbable strip visible after a long drag or a window resize. */
export function visibleView(view: ImageView, image: Size, stage: Size): ImageView {
  const scale = fitScale(image, stage) * view.zoom
  const limit = (pixels: number, viewport: number): number =>
    (pixels + viewport) / 2 - Math.min(pixels / 2, viewport / 2, 36)
  return bounded(view, limit(image.w * scale, stage.w), limit(image.h * scale, stage.h))
}

export function zoomLabel(scale: number): string {
  return (scale * 100).toFixed(scale < .1 ? 1 : 0) + '%'
}
