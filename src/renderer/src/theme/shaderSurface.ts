import { boundThemeValues } from '@shared/themeParameters'
import { relativeLuminance, wallpaperScrimAlpha } from '../contrast'
import { themeAsset, type ScreenPass, type ThemeParamValue, type ThemeMaterial, type ThemePack } from '@shared/themePack'
import { OFFICIAL_SIGNAL_DECK } from '@shared/officialExtensions'
import { screenPassShaders } from './screenPass'

export interface ThemeBudget {
  frameMs: number
  particles: number
  shaders: number
  textureBytes: number
  paused: boolean
  errors: string[]
}
export const visualBudget: ThemeBudget = {
  frameMs: 0,
  particles: 0,
  shaders: 0,
  textureBytes: 0,
  paused: true,
  errors: []
}
export function visualError(error: string) {
  if (!visualBudget.errors.includes(error)) visualBudget.errors = [...visualBudget.errors.slice(-15), error]
}
export function shaderSurface(
  host: HTMLElement,
  pack: ThemePack,
  path: string,
  material: ThemeMaterial | undefined,
  params: Record<string, ThemeParamValue>,
  progress?: () => number,
  origin?: number[],
  scopes: string[] = [],
  captured?: {pass: ScreenPass; frame: Promise<string | null>; tint: string; failed(): void}
) {
  const source = captured ? screenPassShaders[captured.pass] : pack.shaders[path]
  const pointerTarget = host.closest<HTMLElement>('[data-kl-area]') ?? host
  const accent = getComputedStyle(pointerTarget).getPropertyValue('--kl-accent').trim()
  const hostBrand = getComputedStyle(document.documentElement).getPropertyValue('--brand').trim()
  const color = captured?.tint ??
    (/^#[\da-f]{6}$/i.test(accent) ? accent :
      pack.manifest.id === OFFICIAL_SIGNAL_DECK && /^#[\da-f]{6}$/i.test(hostBrand)
        ? hostBrand
        : (pack.dark.brand ?? '#9BE8FF'))
  const brand = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16) / 255)
  if (!source || visualBudget.shaders >= (progress ? 4 : 3) || typeof OffscreenCanvas === 'undefined') {
    if (captured) queueMicrotask(captured.failed)
    return () => {}
  }
  const continuous = !!progress || /\b(?:u_time|u_cursor)\b/.test(source)
  const canvas = document.createElement('canvas')
  canvas.className = 'kl-shader'
  canvas.ariaHidden = 'true'
  host.prepend(canvas)
  let onscreen = true
  const observer = new IntersectionObserver((entries) => {
    onscreen = entries.at(-1)?.isIntersecting ?? true
    if (onscreen && alive && !raf) raf = requestAnimationFrame(tick)
  })
  observer.observe(host)
  let alive = true,
    waiting = true,
    ready = false,
    raf = 0,
    watch = 0,
    previous = '',
    lastVideo = 0,
    capturing = false,
    hasBackdrop = false,
    bytes = 0,
    dirty = true,
    drawnWidth = 0,
    drawnHeight = 0
  let capture: OffscreenCanvas | undefined
  const sample =
    pointerTarget.dataset.klArea === 'launchButton'
      ? new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })
      : null
  const worker = new Worker(new URL('./shaderWorker.ts', import.meta.url), { type: 'module' })
  const off = canvas.transferControlToOffscreen(),
    cursor = [0.5, 0.5],
    start = performance.now()
  const materialId=Object.keys(pack.materials).find(key=>pack.materials[key]===material)
  const custom: Record<string, ThemeParamValue> = Object.assign({},...['theme',...(materialId?['material.'+materialId]:[]),...scopes].map(scope=>boundThemeValues(pack,scope,'uniform',params)))
  // A shader may read the signal colour without a package parameter supplying
  // it (Signal Deck no longer publishes one). Feed the host brand in that case
  // instead of leaving the uniform at zero.
  if (/\bu_custom_ink\b/.test(source) && custom.u_custom_ink === undefined) custom.u_custom_ink = color
  visualBudget.shaders++
  function stop() {
    if (!alive) return
    alive = false
    observer.disconnect()
    worker.terminate()
    cancelAnimationFrame(raf)
    clearTimeout(watch)
    canvas.remove()
    pointerTarget.removeEventListener('pointermove', pointer)
    visualBudget.shaders--
    visualBudget.textureBytes -= bytes
  }
  function fail(s: string) {
    if (!alive) return
    visualError(pack.manifest.name + ' · ' + path + ' · ' + s)
    stop()
    captured?.failed()
  }
  function pointer(e: PointerEvent) {
    const r = host.getBoundingClientRect()
    cursor[0] = (e.clientX - r.x) / r.width
    cursor[1] = 1 - (e.clientY - r.y) / r.height
  }
  async function texture(kind: string, img: Promise<ImageBitmap>) {
    const image = await img
    if (!alive) {
      image.close()
      return
    }
    worker.postMessage({ type: 'texture', name: kind, image }, [image])
    dirty = true
  }
  async function backdrop(r: DOMRect, now: number) {
    if (capturing || now - lastVideo < (progress ? 160 : 75)) return
    lastVideo = now
    const depth = Array.from(document.querySelectorAll<HTMLImageElement>('.wallpaper-depth img'))
    const base = document.querySelector<HTMLImageElement | HTMLVideoElement>('.app > .bg-layer')
    const layers = depth.length ? depth : base ? [base] : []
    if (!layers.length) {
      hasBackdrop = false
      previous = ''
      if (material?.normal) canvas.removeAttribute('data-kl-painted')
      return
    }
    const sources = layers.map((image) => ({
      image,
      rect: image.getBoundingClientRect(),
      filter: image.style.filter,
      iw: image instanceof HTMLVideoElement ? image.videoWidth : image.naturalWidth,
      ih: image instanceof HTMLVideoElement ? image.videoHeight : image.naturalHeight
    }))
    if (sources.some((s) => !s.iw || !s.ih || !s.rect.width || !s.rect.height)) return
    const dim = Number(document.querySelector<HTMLElement>('.bg-dim')?.style.opacity ?? 0)
    const scrim = sample ? document.querySelector<HTMLElement>('.bg-scrim') : null
    const scrimRgb = scrim ? getComputedStyle(scrim).getPropertyValue('--scrim-rgb') : ''
    const scrimRect = scrim?.getBoundingClientRect()
    const scrimAlpha = scrimRect?.width && scrimRect.height
      ? wallpaperScrimAlpha((r.x+r.width/2-scrimRect.x)/scrimRect.width,
        (r.y+r.height/2-scrimRect.y)/scrimRect.height, Number(scrim!.style.opacity)) : 0
    const key = [
      r.x | 0,
      r.y | 0,
      r.width | 0,
      r.height | 0,
      dim, scrimRgb, scrimAlpha,
      ...sources.flatMap((s) => [
        s.image.currentSrc, s.filter,
        s.rect.x | 0,
        s.rect.y | 0,
        s.rect.width | 0,
        s.rect.height | 0,
        s.image instanceof HTMLVideoElement ? Math.floor(s.image.currentTime * 8) : 0
      ])
    ].join('/')
    if (previous === key) return
    previous = key
    capturing = true
    try {
      const width = Math.max(1, Math.min(1024, Math.ceil(r.width)))
      const height = Math.max(1, Math.min(768, Math.ceil(r.height)))
      if (!capture || capture.width !== width || capture.height !== height)
        capture = new OffscreenCanvas(width, height)
      const c = capture
      const ctx = c.getContext('2d')
      if (!ctx) return
      ctx.clearRect(0, 0, c.width, c.height)
      for (const { image, rect, iw, ih, filter } of sources) {
        const scale = Math.max(rect.width / iw, rect.height / ih)
        const bleed = Math.ceil(Number(/blur\(([\d.]+)px\)/.exec(filter)?.[1] ?? 0)*3)
        const sx = (iw - rect.width / scale) / 2 + (r.x - rect.x) / scale
        const sy = (ih - rect.height / scale) / 2 + (r.y - rect.y) / scale
        ctx.filter = filter || 'none'
        ctx.drawImage(image, sx-bleed/scale, sy-bleed/scale, (r.width+2*bleed)/scale,
          (r.height+2*bleed)/scale, -bleed, -bleed, c.width+2*bleed, c.height+2*bleed)
      }
      ctx.filter = 'none'
      if (scrimAlpha && scrimRgb) {
        ctx.fillStyle = 'rgba(' + scrimRgb + ',' + scrimAlpha + ')'
        ctx.fillRect(0, 0, c.width, c.height)
      }
      if (dim > 0) {
        ctx.fillStyle = 'rgba(0,0,0,' + dim + ')'
        ctx.fillRect(0, 0, c.width, c.height)
      }
      if (sample) {
        sample.drawImage(c,c.width*.26,c.height*.26,c.width*.48,c.height*.48,0,0,1,1)
        const [r, g, b] = sample.getImageData(0, 0, 1, 1).data
        pointerTarget.style.setProperty(
          '--kl-launch-fg',
          relativeLuminance({r,g,b}) > .18 ? '#080d13' : '#f8fcff'
        )
      }
      await texture('u_backdrop', createImageBitmap(c, { imageOrientation: 'flipY' }))
      hasBackdrop = true
    } catch {
      previous = ''
    } finally {
      capturing = false
    }
  }
  function tick(now: number) {
    raf = 0
    if (!alive || !onscreen) return
    // Static refraction only needs to notice a changed wallpaper/rect. Polling
    // the source at 60 Hz meant a full layout read + canvas capture every 75 ms
    // on every shader surface, which is exactly the material stutter seen while
    // scrolling. A slow static poll (the compositor still animates the glint)
    // keeps it correct and cheap; continuous launch surfaces keep the fast path.
    const sourceInterval = continuous ? 75 : 500
    if (!waiting && ready && !document.hidden && (continuous || dirty || now - lastVideo >= sourceInterval)) {
      const r = host.getBoundingClientRect()
      if (r.width > 0 && r.height > 0) {
        if (!captured) void backdrop(r, now)
        const w = Math.max(1, Math.min(1280, Math.ceil(r.width * devicePixelRatio))),
          h = Math.max(1, Math.min(800, Math.ceil(r.height * devicePixelRatio)))
        // Static refraction follows changed source pixels, size and DPI. The
        // compositor handles the slow glint without redrawing the WebGL plate.
        if (!continuous && !dirty && w === drawnWidth && h === drawnHeight) {
          raf = requestAnimationFrame(tick)
          return
        }
        dirty = false
        drawnWidth = w
        drawnHeight = h
        waiting = true
        visualBudget.textureBytes += w * h * 8 - bytes
        bytes = w * h * 8
        worker.postMessage({
          type: 'draw',
          w,
          h,
          time: (now - start) / 1000,
          cursor,
          origin: origin ?? [0.5, 0.5],
          brand,
          progress: progress?.() ?? 0
        })
        watch = window.setTimeout(() => fail('显卡超时'), 1200)
      }
    }
    raf = requestAnimationFrame(tick)
  }
  pointerTarget.addEventListener('pointermove', pointer, { passive: true })
  worker.onmessage = (e) => {
    clearTimeout(watch)
    if (e.data.error) {
      fail(e.data.error)
      return
    }
    if (e.data.ready) {
      if (captured) {
        void captured.frame.then(async url => {
          if (!alive) return
          if (!url?.startsWith('data:image/jpeg;base64,')) throw Error('窗口截图不可用')
          const image = new Image()
          image.src = url
          await image.decode()
          if (!alive) return
          const scale = Math.min(1, 1600 / image.naturalWidth, 1000 / image.naturalHeight)
          await texture('u_backdrop', createImageBitmap(image, {imageOrientation:'flipY',
            resizeWidth:Math.max(1,Math.round(image.naturalWidth*scale)), resizeHeight:Math.max(1,Math.round(image.naturalHeight*scale))}))
          hasBackdrop = ready = true
        }).catch(() => fail('无法读取启动窗口截图'))
      } else if (material?.normal) {
        void texture(
          'u_normal',
          fetch(themeAsset(pack.manifest.id, material.normal, pack.assetRevision))
            .then((r) => r.blob())
            .then((b) => createImageBitmap(b, { imageOrientation: 'flipY' }))
        ).then(() => { ready = true }).catch(() => fail('无法读取法线图'))
      } else {
        ready = true
      }
    }
    if (typeof e.data.ms === 'number') {
      visualBudget.frameMs = e.data.ms
      if ((!material?.normal || hasBackdrop) && !canvas.hasAttribute('data-kl-painted')) canvas.dataset.klPainted = ''
    }
    waiting = false
  }
  worker.onerror = (e) => fail(e.message)
  worker.postMessage({ type: 'init', canvas: off, custom, source }, [off])
  watch = window.setTimeout(() => fail('着色器编译超时'), 3500)
  raf = requestAnimationFrame(tick)
  return stop
}
