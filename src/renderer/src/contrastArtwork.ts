import type { Box, Pixels } from './contrastBackdrop'

type LayerKind = 'curve' | 'stage'
interface Source {
  image: HTMLImageElement
  path: string
  id: number
}

const sources = new Map<LayerKind, Source>()
let revision = 0
let raster: (Pixels & { key: string }) | undefined

/** Project the page-width art into the same viewport as the wallpaper sample. */
export function artworkBox(stage: Box, aspect: number): Box {
  const height = stage.width / aspect
  return { left: stage.left, top: stage.top + stage.height - height, width: stage.width, height }
}

/** The fixed curve is a host-owned, inline vector. Only compiled artwork is
 * eligible for the separate stage slot. Never load a remote CSS URL. */
export function artworkSource(kind: LayerKind, css: string): string | undefined {
  const path = /^url\("([^"]+)"\)$/.exec(css)?.[1]
  if (kind === 'curve') return path?.startsWith('data:image/svg+xml,') ? path : undefined
  return path?.startsWith('kevin-media://theme-asset/') ? path : undefined
}

/** Compose both independent theme areas once, in the same order as the page.
 * Raster keys stay small even when the curve contains thousands of points. */
export function stageArtwork(viewport: Box, pixels: Pixels | null, refresh: () => void) {
  const layers: { source: Source; clip: Box; box: Box; opacity: number }[] = []
  const collect = (kind: LayerKind, element: HTMLElement | null): void => {
    if (!element) return
    const style = getComputedStyle(element)
    const clip = element.getBoundingClientRect()
    const opacity = Number(style.opacity)
    if (!clip.width || !clip.height || !opacity || style.visibility === 'hidden' ||
      style.backgroundRepeat !== 'no-repeat' || style.maskImage !== 'none') return
    if (kind === 'stage' && (!['100%', '100% auto'].includes(style.backgroundSize) ||
      style.backgroundPosition !== '50% 100%')) return
    const path = artworkSource(kind, style.backgroundImage)
    if (!path) return
    let source = sources.get(kind)
    if (source?.path !== path) {
      const image = new Image()
      image.crossOrigin = 'anonymous'
      image.onload = () => { if (sources.get(kind)?.image === image) refresh() }
      source = { image, path, id: ++revision }
      sources.set(kind, source)
      image.src = path
    }
    const { image } = source
    if (!image.complete || !image.naturalWidth || !image.naturalHeight) return
    const box = kind === 'curve' ? clip : artworkBox(clip, image.naturalWidth / image.naturalHeight)
    layers.push({ source, clip, box, opacity })
  }
  collect('curve', document.querySelector('.app-anim > .page-curve'))
  collect('stage', document.querySelector('.stage > .kl-ornament[data-kl-css] > .surface'))
  if (!layers.length) return
  const width = pixels?.width ?? Math.min(256, Math.ceil(viewport.width / 4))
  const height = pixels?.height ?? Math.max(2, Math.round(width * viewport.height / viewport.width))
  const key = [width, height, viewport.width, viewport.height, ...layers.flatMap(({ source, clip, opacity }) =>
    [source.id, clip.left, clip.top, clip.width, clip.height, opacity])].join('|')
  if (raster?.key === key) return raster
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return
  ctx.scale(width / viewport.width, height / viewport.height)
  for (const { source, clip, box, opacity } of layers) {
    ctx.save()
    ctx.beginPath()
    ctx.rect(clip.left, clip.top, clip.width, clip.height)
    ctx.clip()
    ctx.globalAlpha = opacity
    ctx.drawImage(source.image, box.left, box.top, box.width, box.height)
    ctx.restore()
  }
  raster = { key, width, height, data: ctx.getImageData(0, 0, width, height).data }
  return raster
}
