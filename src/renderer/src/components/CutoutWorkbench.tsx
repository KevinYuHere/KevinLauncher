import Row, { RangeRow } from './KevinHudRow'
import Checkbox from './Checkbox'
import Switch from './Switch'
import Icon from './Icon'
import ScrollText from './ScrollText'
import { FIT_VIEW as FIT, scaleAt, visibleView, zoomLabel, type ImageView } from '../gallery/viewport'
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import type { AppEntry, Wallpaper, WallpaperModelTask } from '@shared/types'
import { backgroundUrl } from '../media'
import { foregroundPlacement, parallaxBleed, parallaxOffsets, type ParallaxSettings } from '@shared/parallax'
import {
  canUseCutoutGpu,
  cleanMask,
  naturalEdges,
  paintMask,
  type CutoutMark,
  type EdgeTuning
} from '../cutoutImage'
import { confirm } from './confirm'
import { showToast } from './toast'
import Select from './Select'
import Segmented from './Segmented'
import Collapse from './Collapse'
import type { MarkPoint } from '../cutoutMarks'
import { useDialogFocus } from './useDialogFocus'
import './cutoutWorkbench.css'

type Result = {
  image?: ImageData
  images?: ImageBitmap[]
  mask?: Uint8ClampedArray
  layers?: Uint8Array<ArrayBuffer>[]
  bottom?: boolean
  error?: string
}
type Tool = 'preview' | 'points' | 'keep' | 'erase' | 'markKeep' | 'markRemove'

type EditSnapshot = { mask: Uint8ClampedArray; maskReady: boolean; marks: CutoutMark[] }
type View = '试滑' | '透明棋盘' | '红色蒙版' | '黑底' | '白底' | '补全背景'
export default function CutoutWorkbench({
  entry,
  wallpaper,
  settings,
  bottomOverride,
  onSaved,
  onClose
}: {
  entry: AppEntry
  wallpaper: Wallpaper
  settings: ParallaxSettings
  bottomOverride?: boolean
  onSaved: (settings: ParallaxSettings) => void
  onClose: () => void
}) {
  const dialog = useRef<HTMLDivElement>(null),
    area = useRef<HTMLDivElement>(null),
    canvas = useRef<HTMLCanvasElement>(null)
  const original = useRef<ImageData | null>(null),
    mask = useRef<Uint8ClampedArray>(new Uint8ClampedArray()),
    maskReady = useRef(false),
    modelPrior = useRef<Uint8ClampedArray | null>(null)
  const marks = useRef<CutoutMark[]>([]),
    recognizingMarks = useRef(false)
  const undos = useRef<EditSnapshot[]>([]),
    redos = useRef<EditSnapshot[]>([])
  const workers = useRef(new Map<Worker, () => void>()),
    alive = useRef(true),
    revision = useRef(0)
  const generated = useRef<{ revision: number; result: Result; images: ImageBitmap[] } | null>(null)
  const [edgePreview, setEdgePreview] = useState<{ revision: number; image: ImageData } | null>(null)
  const [loaded, setLoaded] = useState(false),
    [dirty, setDirty] = useState(0),
    [busy, setBusy] = useState('')
  const [view, setView] = useState<View>('试滑'),
    [tool, setTool] = useState<Tool>('markKeep')
  const [size, setSize] = useState(32),
    [hardness, setHardness] = useState(0.8),
    [snap, setSnap] = useState(true)
  const [edges, setEdges] = useState<EdgeTuning>(naturalEdges),
    [fine, setFine] = useState(false)
  const [composition, setComposition] = useState(settings)
  const [manualBottom, setManualBottom] = useState(
    bottomOverride ?? (wallpaper.depth?.layers?.mask ? settings.locks.bottom : undefined)
  )
  const editing = useRef(false)
  const saving = useRef(false)
  const closing = useRef(false)
  const hasEdits = useRef(false)
  const initialSettings = useRef(settings)
  const [toolsOpen, setToolsOpen] = useState(true)
  const [advanced, setAdvanced] = useState(false)
  const [markShape, setMarkShape] = useState('lasso')
  const outline = useRef<SVGPathElement>(null)
  const lasso = useRef<{id: number; points: MarkPoint[]; keep: boolean} | null>(null)
  const [camera, setCamera] = useState(FIT)
  const [compare, setCompare] = useState(false)
  const space = useRef(false),
    drag = useRef<{ pan: boolean; x: number; y: number; px: number; py: number; keep: boolean } | null>(null)
  const previousBrush = useRef<MarkPoint | null>(null)
  const lastView = useRef('')
  const region = useRef<{ x: number; y: number; right: number; bottom: number } | null>(null)
  const marker = useRef<{ x: number; y: number; keep: boolean } | null>(null)
  const cursor = useRef({ x: 0, y: 0 }),
    renderFrame = useRef(0)
  async function dismiss() {
    if (saving.current || closing.current) return
    closing.current = true
    if (!hasEdits.current || (await confirm('放弃这次未保存的壁纸微调吗？'))) onClose()
    closing.current = false
  }
  useDialogFocus(dialog, true, () => void dismiss())
  const redraw = () => {
    hasEdits.current = true
    revision.current++
    setDirty(revision.current)
  }
  const checkpoint = () => {
    undos.current.push({ mask: mask.current.slice(), maskReady: maskReady.current, marks: marks.current.slice() })
    if (
      undos.current.length > Math.max(2, Math.min(30, Math.floor((48 * 1024 * 1024) / mask.current.length)))
    )
      undos.current.shift()
    redos.current = []
  }
  function history(redo: boolean) {
    if (editing.current) return
    const from = redo ? redos.current : undos.current,
      to = redo ? undos.current : redos.current
    const next = from.pop()
    if (next) {
      to.push({ mask: mask.current, maskReady: maskReady.current, marks: marks.current })
      mask.current = next.mask
      maskReady.current = next.maskReady
      marks.current = next.marks
      redraw()
    }
  }
  useEffect(() => {
    alive.current = true
    let cancelled = false
    const viewport = {
      width: innerWidth,
      height: innerHeight,
      dpr: devicePixelRatio,
      bleed: parallaxBleed(innerWidth, innerHeight, initialSettings.current)
    }
    void run({
      task: 'read',
      source: backgroundUrl(wallpaper.file),
      savedFront: backgroundUrl(wallpaper.depth?.layers?.front ?? null),
      savedBack: backgroundUrl(wallpaper.depth?.layers?.back ?? null),
      savedMask: backgroundUrl(wallpaper.depth?.layers?.mask ?? null),
      viewport
    })
      .then((result) => {
        if (!cancelled && result.image && result.mask) {
          original.current = result.image
          mask.current = result.mask
          maskReady.current = !!wallpaper.depth?.layers?.mask
          if (result.images?.length === 2)
            generated.current = {
              revision: 0,
              result: { bottom: initialSettings.current.locks.bottom },
              images: result.images
            }
          setLoaded(true)
        } else result.images?.forEach((bitmap) => bitmap.close())
      })
      .catch((error) => {
        if (!cancelled) showToast(String(error))
      })
    return () => {
      alive.current = false
      modelPrior.current = null
      cancelled = true
      cancelAnimationFrame(renderFrame.current)
      for (const cancel of workers.current.values()) cancel()
      workers.current.clear()
      generated.current?.images.forEach((i) => i.close())
      generated.current = null
    }
  }, [wallpaper.id, wallpaper.file])
  // The bitmap and the lasso share a camera. Keep enough of the image
  // reachable when the editor is resized or its tool panel is opened.
  function shiftView(change: (current: ImageView) => ImageView): void {
    const image = original.current
    const box = area.current
    if (!image || !box) return
    const stage = { w: box.clientWidth, h: box.clientHeight }
    if (!stage.w || !stage.h) return
    const size = { w: image.width, h: image.height }
    setCamera(current => visibleView(change(current), size, stage))
  }
  const zoomBy = (factor: number, x = 0, y = 0): void => {
    shiftView(current => scaleAt(current, Math.max(.25, Math.min(8, current.zoom * factor)), x, y))
  }
  useEffect(() => {
    const box = area.current
    if (!box || !loaded) return
    const resize = new ResizeObserver(() => shiftView(current => current))
    resize.observe(box)
    return () => resize.disconnect()
  }, [loaded])
  useEffect(() => {
    function key(e: KeyboardEvent, down: boolean) {
      if (dialog.current?.closest('[inert]') || document.querySelector('[role="alertdialog"]')) return
      const target = e.target
      if (e.isComposing || (target instanceof Element && target.matches('input,textarea,select'))) return
      if (e.code === 'Space') {
        if (down && target instanceof Element && target.closest('button:focus-visible,summary:focus-visible')) return
        e.preventDefault()
        space.current = down
      }
      if (e.key === 'Alt') {
        e.preventDefault()
        setCompare(down)
      }
      if (down && (e.ctrlKey || e.metaKey) && ['z', 'y'].includes(e.key.toLowerCase())) {
        e.preventDefault()
        history(e.key.toLowerCase() === 'y' || e.shiftKey)
      }
    }
    const reset = () => {
      space.current = false
      drag.current = null
      lasso.current = null
      outline.current?.removeAttribute('d')
      setCompare(false)
    }
    const down = (e: KeyboardEvent) => key(e, true),
      up = (e: KeyboardEvent) => key(e, false)
    window.addEventListener('blur', reset)
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => {
      window.removeEventListener('blur', reset)
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
    }
  }, [])
  function run(payload: object, signal?: AbortSignal): Promise<Result> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason)
        return
      }
      const worker = new Worker(new URL('../cutoutWorker.ts', import.meta.url), { type: 'module' })
      const close = () => {
        signal?.removeEventListener('abort', cancel)
        worker.terminate()
        workers.current.delete(worker)
      }
      const cancel = () => {
        close()
        reject(Error('图像处理已取消'))
      }
      workers.current.set(worker, cancel)
      signal?.addEventListener('abort', cancel, { once: true })
      worker.onmessage = (e) => {
        close()
        if (e.data.error) reject(Error(e.data.error))
        else resolve(e.data)
      }
      worker.onerror = (e) => {
        close()
        reject(Error(e.message))
      }
      worker.onmessageerror = () => {
        close()
        reject(Error('无法读取图像处理结果'))
      }
      try {
        worker.postMessage({ ...payload, image: original.current })
      } catch (error) {
        close()
        reject(error)
      }
    })
  }
  useEffect(() => {
    if (!loaded || view === '试滑' || view === '补全背景' || !Object.values(edges).some(Boolean)) {
      setEdgePreview(null)
      return
    }
    const start = revision.current,
      controller = new AbortController()
    const timer = setTimeout(() => {
      void run({ task: 'edges', mask: mask.current, edges }, controller.signal)
        .then((result) => {
          if (result.image && alive.current && !controller.signal.aborted && start === revision.current)
            setEdgePreview({ revision: start, image: result.image })
        })
        .catch((error) => {
          if (alive.current && !controller.signal.aborted) showToast(String(error))
        })
    }, 120)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [loaded, dirty, view, edges])
  async function inference(task: WallpaperModelTask, payload: object) {
    const possibleGpu = await canUseCutoutGpu(
      (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu
    )
    for (const gpu of possibleGpu ? [true, false] : [false]) {
      if (!alive.current) return null
      setBusy('正在读取本地' + (task === 'subject' ? '主体识别' : '背景补全') + '模型…')
      try {
        await window.api.prepareWallpaperModel(task, gpu)
        if (!alive.current) return null
        setBusy((task === 'subject' ? '正在识别主体' : '正在补全背景') + (gpu ? '（显卡）…' : '（处理器）…'))
        return await run({ ...payload, gpu })
      } catch (error) {
        if (!alive.current) return null
        if (!gpu)
          throw Error(
            '本地' + (task === 'subject' ? '主体识别' : '背景补全') + '模型无法使用：' + String(error)
          )
      }
    }
    return null
  }
  async function generate(save: boolean, nextView: View = '试滑') {
    if (!original.current || editing.current) return
    editing.current = true
    const startedRevision = revision.current
    setBusy('正在准备图层…')
    try {
      let result = generated.current?.revision === revision.current ? generated.current.result : null
      if (!result) {
        const payload = { task: 'render', mask: mask.current, edges, fine }
        result = fine ? await inference('fill', payload) : await run(payload)
        if (!result?.layers || !alive.current) return
        const images = await Promise.all(
          result.layers.slice(0, 2).map((data) => createImageBitmap(new Blob([data], { type: 'image/png' })))
        )
        if (!alive.current || revision.current !== startedRevision) {
          images.forEach((i) => i.close())
          return
        }
        generated.current?.images.forEach((i) => i.close())
        generated.current = { revision: revision.current, result, images }
      }
      const bottom = manualBottom ?? !!result.bottom
      const config: ParallaxSettings = {
        ...composition,
        mode: 'smart',
        locks: { ...composition.locks, bottom }
      }
      if (save) {
        saving.current = true
        setBusy('正在保存双层壁纸…')
        if (result.layers)
          await window.api.saveWallpaperCutout(entry.id, wallpaper.id, result.layers, bottom, config)
        else await window.api.setWallpaperDepth(entry.id, wallpaper.id, config)
        if (alive.current) onSaved(config)
      } else {
        setComposition(config)
        setView(nextView)
        setTool('preview')
        draw()
      }
    } catch (error) {
      if (alive.current) showToast(String(error))
    } finally {
      editing.current = saving.current = false
      if (alive.current) setBusy('')
    }
  }
  async function segment(guided = false): Promise<boolean> {
    const image = original.current
    if (!image || editing.current) return false
    if (guided && !marks.current.length) {
      setTool('markKeep')
      setView('红色蒙版')
      showToast('先粗略标记要保留或移除的区域，再重新识别')
      return false
    }
    const started = revision.current,
      hints = marks.current.slice()
    editing.current = true
    recognizingMarks.current = guided
    setBusy(guided ? '正在根据标记重新识别…' : '正在准备抠图…')
    try {
      let alpha = guided && mask.current.some((v) => v > 0) ? mask.current : modelPrior.current
      if (!alpha) {
        const predicted = (await inference('subject', { task: 'subject' }))?.mask
        if (!alive.current || image !== original.current || !predicted) return false
        // This prediction depends only on the original pixels, so later scribbles can reuse it.
        modelPrior.current = predicted
        alpha = predicted
      }
      if (!alive.current || image !== original.current) return false
      if (guided) {
        setBusy('正在沿图像边界细化标记…')
        const refined = (await run({ task: 'guided', mask: alpha, marks: hints })).mask
        if (!refined) throw Error('未收到重识别蒙版')
        alpha = refined
      }
      if (!alive.current || image !== original.current || !alpha) return false
      if (started !== revision.current || lasso.current) {
        showToast('标记已改变，请使用最新标记重新识别')
        return false
      }
      checkpoint()
      mask.current = alpha.slice()
      maskReady.current = true
      marks.current = []
      redraw()
      if (guided) {
        setTool('preview')
        setView('透明棋盘')
      } else {
        setTool('markKeep')
        setView('透明棋盘')
      }
      return true
    } catch (error) {
      if (alive.current) showToast(String(error))
      return false
    } finally {
      recognizingMarks.current = false
      editing.current = false
      if (alive.current) setBusy('')
    }
  }
  async function previewOrSave(save: boolean, next: View = '试滑') {
    if (editing.current || lasso.current) return
    if (marks.current.length) {
      if (!(await segment(true))) return
    } else if (!maskReady.current) {
      if (!(await segment())) return
    }
    if (alive.current) await generate(save, next)
  }
  function draw() {
    const stamp = view + '/' + compare
    const changed = lastView.current === stamp ? region.current : null
    lastView.current = stamp
    region.current = null
    const image = original.current,
      el = canvas.current
    if (!image || !el) return
    const w = image.width,
      h = image.height
    if (el.width !== w || el.height !== h) {
      el.width = w
      el.height = h
    }
    const ctx = el.getContext('2d')!
    if (compare) {
      ctx.putImageData(image, 0, 0)
      return
    }
    const layers = generated.current
    if ((view === '试滑' || view === '补全背景') && layers && layers.revision === revision.current) {
      ctx.clearRect(0, 0, w, h)
      if (view === '补全背景') {
        ctx.drawImage(layers.images[1], 0, 0, w, h)
        return
      }
      const unit = w / Math.max(1, el.clientWidth)
      const viewport = { w: w / unit, h: h / unit }
      const lock = manualBottom ?? !!layers.result.bottom
      const config = { ...composition, locks: { ...composition.locks, bottom: lock } }
      const bleed = parallaxBleed(viewport.w, viewport.h, config)
      const position = foregroundPlacement(config, viewport.w, viewport.h, bleed)
      const rest =
        matchMedia('(prefers-reduced-motion: reduce)').matches ||
        document.documentElement.hasAttribute('data-visual-paused')
      const x = rest ? 0 : cursor.current.x,
        y = rest ? 0 : cursor.current.y
      const shift = parallaxOffsets(config, x, y)
      const fw = viewport.w + 2 * bleed,
        fh = viewport.h + 2 * bleed
      const yaw = (x * config.tilt * Math.PI) / 180,
        pitch = (-y * config.tilt * Math.PI) / 180
      function layer(bitmap: ImageBitmap, dx: number, dy: number, scale: number, foreground: boolean) {
        ctx.save()
        ctx.translate(w / 2 + dx * unit, h / 2 + dy * unit)
        ctx.transform(Math.cos(yaw), Math.sin(pitch) * Math.sin(yaw), 0, Math.cos(pitch), 0, 0)
        if (foreground) ctx.translate(position.x * unit, position.y * unit)
        ctx.scale(unit * scale, unit * scale)
        if (!foreground && config.blur) ctx.filter = `blur(${config.blur * unit}px)`
        if (foreground && config.shadow) ctx.filter = `drop-shadow(0 ${3 * unit}px ${7 * unit}px #0004)`
        // Match object-fit: cover on the live wallpaper.
        const ratio = Math.max(fw / bitmap.width, fh / bitmap.height)
        const sw = fw / ratio,
          sh = fh / ratio
        ctx.drawImage(
          bitmap,
          (bitmap.width - sw) / 2,
          (bitmap.height - sh) / 2,
          sw,
          sh,
          -fw / 2,
          -fh / 2,
          fw,
          fh
        )
        ctx.restore()
      }
      layer(layers.images[1], shift.backX, shift.backY, 1, false)
      layer(layers.images[0], shift.frontX, shift.frontY, position.scale, true)
      return
    }
    if (view === '试滑' || view === '补全背景') {
      ctx.putImageData(image, 0, 0)
      return
    }
    const left = changed?.x ?? 0,
      top = changed?.y ?? 0,
      right = changed?.right ?? w,
      bottom = changed?.bottom ?? h
    if (right <= left || bottom <= top) return
    const output = new ImageData(right - left, bottom - top)
    const tuned = edgePreview?.revision === revision.current ? edgePreview.image.data : null
    for (let y = top; y < bottom; y++)
      for (let x = left; x < right; x++) {
        const i = y * w + x,
          a = tuned ? tuned[i * 4 + 3] / 255 : ((mask.current[i] / 255) * image.data[i * 4 + 3]) / 255,
          p = ((y - top) * (right - left) + x - left) * 4
        for (let c = 0; c < 4; c++) output.data[p + c] = image.data[i * 4 + c]
        if (view === '红色蒙版') {
          output.data[p] += 80 * (1 - a)
          output.data[p + 1] *= 0.5 + 0.5 * a
          output.data[p + 2] *= 0.5 + 0.5 * a
        } else if (view === '透明棋盘' || view === '黑底' || view === '白底') {
          const bg =
            view === '白底'
              ? 255
              : view === '黑底'
                ? 0
                : (Math.floor((i % w) / 18) + Math.floor(i / w / 18)) % 2
                  ? 150
                  : 200
          for (let c = 0; c < 3; c++) output.data[p + c] = (tuned ?? image.data)[i * 4 + c] * a + bg * (1 - a)
          output.data[p + 3] = 255
        }
      }
    ctx.putImageData(output, left, top)
    if (tool === 'markKeep' || tool === 'markRemove') {
      ctx.save()
      ctx.beginPath()
      ctx.rect(left, top, right - left, bottom - top)
      ctx.clip()
      for (const hint of marks.current) {
        if (hint.polygon) {
          ctx.beginPath()
          hint.polygon.forEach((p, index) => index ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))
          ctx.closePath()
          ctx.fillStyle = hint.keep ? 'rgba(20,185,120,0.42)' : 'rgba(245,65,93,0.42)'
          ctx.fill('evenodd')
          continue
        }
        if (
          hint.x + hint.radius < left ||
          hint.x - hint.radius > right ||
          hint.y + hint.radius < top ||
          hint.y - hint.radius > bottom
        )
          continue
        ctx.beginPath()
        ctx.arc(hint.x, hint.y, hint.radius, 0, Math.PI * 2)
        ctx.fillStyle = hint.keep ? 'rgba(20,185,120,0.45)' : 'rgba(245,65,93,0.45)'
        ctx.fill()
      }
      ctx.restore()
    }
    if (marker.current && tool === 'points') {
      const point = marker.current
      ctx.beginPath()
      ctx.arc(point.x, point.y, 4, 0, Math.PI * 2)
      ctx.fillStyle = point.keep ? '#45d987' : '#ef6666'
      ctx.fill()
      ctx.strokeStyle = '#253042'
      ctx.stroke()
    }
  }
  useEffect(draw, [loaded, dirty, view, tool, compare, composition, manualBottom, edgePreview, toolsOpen])
  useEffect(() => {
    const reduced = matchMedia('(prefers-reduced-motion: reduce)')
    const reset = () => {
      cursor.current = { x: 0, y: 0 }
      cancelAnimationFrame(renderFrame.current)
      draw()
    }
    reduced.addEventListener('change', reset)
    window.addEventListener('blur', reset)
    const observer = new MutationObserver(reset)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-visual-paused'] })
    return () => {
      observer.disconnect()
      reduced.removeEventListener('change', reset)
      window.removeEventListener('blur', reset)
    }
  }, [loaded, dirty, view, tool, compare, composition, manualBottom, edgePreview, toolsOpen])
  function point(e: ReactPointerEvent<HTMLCanvasElement>) {
    const b = e.currentTarget.getBoundingClientRect(),
      image = original.current!
    return {
      x: Math.max(0, Math.min(image.width - 1, ((e.clientX - b.left) / b.width) * image.width)),
      y: Math.max(0, Math.min(image.height - 1, ((e.clientY - b.top) / b.height) * image.height))
    }
  }
  function trace(e: ReactPointerEvent<HTMLCanvasElement>, last = false) {
    const stroke = lasso.current
    if (!stroke || stroke.id !== e.pointerId) return
    const p = point(e), previous = stroke.points.at(-1)
    const unit = original.current!.width / Math.max(1,e.currentTarget.getBoundingClientRect().width)
    if (!previous || Math.hypot(previous.x-p.x, previous.y-p.y) > (last ? 0 : unit * 1.3)) stroke.points.push(p)
    outline.current?.setAttribute('d', 'M' + stroke.points.map(pos => pos.x.toFixed(1) + ',' + pos.y.toFixed(1)).join('L') + 'Z')
    if (!last) return
    lasso.current = null
    outline.current?.removeAttribute('d')
    const points = stroke.points
    const start = points[0], next = points.find(pos => Math.hypot(pos.x-start.x, pos.y-start.y) > 2*unit)
    const enclosesArea = next && points.some(pos => Math.abs((next.x-start.x)*(pos.y-start.y) -
      (next.y-start.y)*(pos.x-start.x)) > 2*unit*Math.hypot(next.x-start.x,next.y-start.y))
    checkpoint()
    if (enclosesArea) marks.current.push({...start, radius: 0, keep: stroke.keep, polygon: points})
    else for (const pos of points) marks.current.push({...pos, radius: size, keep: stroke.keep})
    region.current = null
    redraw()
  }
  function selectTool(value: Tool) {
    setTool(value)
    region.current = null
    if (value !== 'preview') setView('红色蒙版')
    else setView('透明棋盘')
  }
  const guidedTool = tool === 'markKeep' || tool === 'markRemove'
  const mode = guidedTool ? 'guided' : tool === 'preview' ? 'preview' : 'manual'
  const boardStyle = {
    width: loaded && original.current ? 'min(100cqw, calc(100cqh * ' + original.current.width / original.current.height + '))' : undefined,
    transform: `translate(${camera.x}px,${camera.y}px) scale(${camera.zoom})`
  }
  function mark(e: ReactPointerEvent<HTMLCanvasElement>, keep: boolean) {
    const p = point(e),
      image = original.current!,
      hint = tool === 'points'
    const guide = tool === 'markKeep' || tool === 'markRemove'
    const from = previousBrush.current ?? p
    const length = Math.hypot(p.x-from.x,p.y-from.y)
    if (!hint && previousBrush.current && length < Math.max(1,size/5)) return
    const steps = hint ? 1 : Math.max(1,Math.ceil(length / Math.max(1,size/2)))
    for (let j=1; j<=steps; j++) {
      const x = from.x + (p.x-from.x)*j/steps, y = from.y + (p.y-from.y)*j/steps
      if (guide) marks.current.push({ x, y, radius:size, keep })
      else {
        paintMask(image, mask.current, x, y, size, keep, hardness, snap, hint)
        maskReady.current = true
      }
    }
    previousBrush.current = p
    hasEdits.current = true
    const radius = hint ? Math.max(32, size * 3) : size
    const previous = region.current
    region.current = {
      x: Math.max(0, Math.min(previous?.x ?? image.width, Math.floor(Math.min(from.x,p.x) - radius))),
      y: Math.max(0, Math.min(previous?.y ?? image.height, Math.floor(Math.min(from.y,p.y) - radius))),
      right: Math.min(image.width, Math.max(previous?.right ?? 0, Math.ceil(Math.max(from.x,p.x) + radius) + 1)),
      bottom: Math.min(image.height, Math.max(previous?.bottom ?? 0, Math.ceil(Math.max(from.y,p.y) + radius) + 1))
    }
    if (hint) {
      marker.current = { ...p, keep }
      region.current = null
    }
    revision.current++
    cancelAnimationFrame(renderFrame.current)
    renderFrame.current = requestAnimationFrame(() => setDirty(revision.current))
  }
  return createPortal(
    <div
      ref={dialog}
      tabIndex={-1}
      className="cutout-workbench wallpaper-region"
      role="dialog"
      aria-modal="true"
      aria-label="壁纸抠图工作台"
    >
      <span className="wp-region-layer" aria-hidden="true" />
      <header>
        <div className="cutout-title">
          <h2>抠图工作台</h2>
          <ScrollText text={wallpaper.name} revealOnFocus />
        </div>
        <div className="cutout-actions page-actions">
          <button className="btn primary" disabled={!!busy || !loaded}
            onClick={() => void previewOrSave(true)}>保存双层壁纸</button>
          <button className="btn ghost" onClick={() => setCamera(FIT)}>适应画布</button>
          <button className="btn" aria-controls="cutout-tool-panel" aria-expanded={toolsOpen}
            onClick={() => setToolsOpen(open => !open)}>
            {toolsOpen ? '收起工具' : '展开工具'}
          </button>
          <button className="btn" disabled={saving.current} onClick={() => void dismiss()}>关闭</button>
        </div>
      </header>
      {busy && (
        <div className="cutout-status" role="status">
          {busy}
        </div>
      )}
      <div className="cutout-content" data-tools-open={toolsOpen}>
        <div className="cutout-view">
          <div
            ref={area}
            className="cutout-area"
            onContextMenu={(e) => e.preventDefault()}
            onWheel={(e) => {
              const b = e.currentTarget.getBoundingClientRect()
              const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? b.height : 1
              zoomBy(Math.exp(-e.deltaY * unit / 600), e.clientX - b.left - b.width / 2, e.clientY - b.top - b.height / 2)
            }}
          >
            <canvas
              ref={canvas}
              aria-label="壁纸选区画布"
              aria-describedby="cutout-shortcuts"
              tabIndex={0}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return
                const step = event.shiftKey ? 72 : 24
                const key = event.key
                if (key === '0') setCamera(FIT)
                else if (key === '+' || key === '=') zoomBy(1.2)
                else if (key === '-') zoomBy(1 / 1.2)
                else if (['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(key)) {
                  shiftView(view => ({
                    ...view,
                    x: view.x + (key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0),
                    y: view.y + (key === 'ArrowUp' ? -step : key === 'ArrowDown' ? step : 0)
                  }))
                } else return
                event.preventDefault()
                event.stopPropagation()
              }}
              style={boardStyle}
              onPointerDown={(e) => {
                if (
                  !loaded ||
                  (busy && !(recognizingMarks.current && (tool === 'markKeep' || tool === 'markRemove')))
                )
                  return
                const panning = space.current || e.button === 1
                if (!e.isPrimary || (e.button !== 0 && !panning && tool !== 'points')) return
                previousBrush.current = null
                drag.current = {
                  pan: panning,
                  x: e.clientX,
                  y: e.clientY,
                  px: camera.x,
                  py: camera.y,
                  keep: tool === 'keep' || tool === 'markKeep' || (tool === 'points' && e.button !== 2)
                }
                e.currentTarget.setPointerCapture(e.pointerId)
                if (!panning && tool !== 'preview') {
                  if (view === '试滑' || view === '补全背景') setView('红色蒙版')
                  if (guidedTool && markShape === 'lasso') {
                    lasso.current = {id:e.pointerId,points:[],keep:drag.current.keep}
                    trace(e)
                    return
                  }
                  checkpoint()
                  mark(e, drag.current.keep)
                }
              }}
              onPointerMove={(e) => {
                if (
                  !loaded ||
                  (busy && !(recognizingMarks.current && (tool === 'markKeep' || tool === 'markRemove')))
                )
                  return
                const d = drag.current
                if (lasso.current) { trace(e); return }
                if (d?.pan) {
                  const x = d.px + e.clientX - d.x, y = d.py + e.clientY - d.y
                  shiftView(current => ({ ...current, x, y }))
                  return
                }
                if (d && tool !== 'preview' && tool !== 'points') {
                  mark(e, d.keep)
                  return
                }
                if (
                  tool === 'preview' &&
                  view === '试滑' &&
                  generated.current &&
                  !matchMedia('(prefers-reduced-motion: reduce)').matches &&
                  !document.documentElement.hasAttribute('data-visual-paused')
                ) {
                  const p = point(e)
                  cursor.current = {
                    x: (2 * p.x) / original.current!.width - 1,
                    y: (2 * p.y) / original.current!.height - 1
                  }
                  cancelAnimationFrame(renderFrame.current)
                  renderFrame.current = requestAnimationFrame(draw)
                }
              }}
              onPointerUp={e => {
                if (lasso.current) trace(e, true)
                drag.current = null
              }}
              onPointerCancel={() => {
                lasso.current = null
                outline.current?.removeAttribute('d')
                drag.current = null
              }}
            />
            {loaded && original.current && <svg aria-hidden="true" className="cutout-lasso" style={boardStyle}
              width={original.current.width} height={original.current.height}
              viewBox={'0 0 ' + original.current.width + ' ' + original.current.height}>
              <path ref={outline} fillRule="evenodd" fillOpacity=".30" vectorEffect="non-scaling-stroke" strokeWidth="1.5"
                fill={tool === 'markRemove' ? '#f5415d' : '#14b978'} stroke={tool === 'markRemove' ? '#f5415d' : '#14b978'}/>
            </svg>}
          </div>
          <div className="cutout-readout">
            <span id="cutout-shortcuts">滚轮缩放 · 空格拖动 · Alt 对照原图</span>
            <span title="相对适应画布的缩放比例。选中画布后可用方向键平移、加减键缩放、0 复位。">
              {loaded && original.current && <span className="cutout-resolution">{original.current.width} × {original.current.height}</span>}
              <b>{zoomLabel(camera.zoom)}</b>
            </span>
          </div>
        </div>
        <aside id="cutout-tool-panel" aria-label="抠图工具" className="settings" hidden={!toolsOpen}>
          <fieldset disabled={!!busy} className="cutout-tools">
            <button className="btn primary" disabled={!loaded} onClick={() => void segment()}>智能识别主体</button>
            <Segmented title="编辑方式" value={mode} options={[
              {value:'guided',label:'智能标记'},{value:'manual',label:'直接修补'},{value:'preview',label:'看效果'}
            ]} onChange={choice => selectTool(choice === 'guided' ? 'markKeep' : choice === 'manual' ? 'keep' : 'preview')} />
            {mode === 'guided' && <>
              <Row name="标记"><Segmented title="保留或移除" value={tool} onChange={v => selectTool(v as Tool)}
                options={[{value:'markKeep',label:'保留'},{value:'markRemove',label:'移除'}]}/></Row>
              <Row name="标记方式"><Segmented title="标记方式" value={markShape} onChange={setMarkShape}
                options={[{value:'lasso',label:'圈选'},{value:'brush',label:'画笔'}]}/></Row>
              <p>{markShape === 'lasso' ? '沿区域拖一圈，松开会自动闭合并填满。绿色保留，红色移除。' :
                '在希望保留或移除的地方涂几笔，再重新识别。'}</p>
              <div className="media-row">
                <button className="btn" disabled={!loaded || !marks.current.length} onClick={() => void segment(true)}>按标记重新识别</button>
                <button className="btn sm ghost" disabled={!marks.current.length} onClick={() => {
                  checkpoint(); marks.current = []; region.current = null; redraw()
                }}>清除标记</button>
              </div>
            </>}
            {mode === 'manual' && <>
              <Row name="修补工具"><Select ariaLabel="修补工具" value={tool} onChange={v => selectTool(v as Tool)}
                options={[{value:'keep',label:'保留画笔'},{value:'erase',label:'擦除画笔'},{value:'points',label:'点选相近颜色'}]}/></Row>
              <p>{tool === 'points' ? '左键保留相近颜色，右键移除。' : '在画布上涂抹，直接修改抠图结果。'}</p>
            </>}
            {(mode === 'manual' || (guidedTool && markShape === 'brush')) && <RangeRow name="画笔大小" min={2}
              max={180} value={size} display={v => v+' px'} onChange={setSize}/>}
            {mode === 'manual' && tool !== 'points' && <>
              <RangeRow name="硬度" min={0} max={1} step={0.05} value={hardness} display={v=>Math.round(v*100)+'%'} onChange={setHardness}/>
              <Row name="让画笔贴合颜色边缘"><Switch title="让画笔贴合颜色边缘" checked={snap} onChange={setSnap}/></Row>
            </>}
            <div className="media-row">
              <button className="btn sm ghost" disabled={!undos.current.length} onClick={()=>history(false)}>撤销</button>
              <button className="btn sm ghost" disabled={!redos.current.length} onClick={()=>history(true)}>重做</button>
            </div>
            <Row name="查看">
              <Select
                ariaLabel="查看"
                value={view}
                options={(['试滑', '透明棋盘', '红色蒙版', '黑底', '白底', '补全背景'] as View[]).map(
                  (v) => ({ value: v, label: v })
                )}
                onChange={(v) => {
                  if ((v === '补全背景' || v === '试滑') && generated.current?.revision !== revision.current)
                    void previewOrSave(false, v)
                  else setView(v as View)
                }}
              />
            </Row>
            <button className="btn" disabled={!loaded} onClick={() => void previewOrSave(false)}>生成试滑预览</button>
            <Row name="使用离线模型精修背景">
              <Switch
                title="使用离线模型精修背景"
                disabled={!!busy}
                checked={fine}
                onChange={(value) => {
                  setFine(value)
                  redraw()
                }}
              />
            </Row>
            <Collapse open={advanced} header={
              <button className="btn sm ghost cutout-advanced" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>
                边缘与构图<Icon name="chevronDown" size={16} />
              </button>
            }>
              {advanced && <>
                {(Object.keys(naturalEdges) as (keyof EdgeTuning)[]).map((key, i) => (
                  <RangeRow
                    key={key}
                    name={['边缘收缩 / 扩张', '羽化', '平滑', '去除边缘杂色'][i]}
                    min={key === 'grow' ? -6 : 0}
                    max={key === 'despill' ? 100 : 6}
                    value={edges[key]}
                    onChange={(value) => {
                      setEdges({ ...edges, [key]: value })
                      redraw()
                    }}
                  />
                ))}
                <button className="btn sm" disabled={!loaded} onClick={() => {
                  checkpoint(); cleanMask(mask.current,original.current!.width,original.current!.height); redraw()
                }}>清理碎点</button>
                <Row name="贴边保护">
                  <div className="media-row">
                    {(['top', 'bottom', 'left', 'right'] as const).map((key, i) => (
                      <Checkbox
                        key={key}
                        disabled={!!busy}
                        label={['上', '下', '左', '右'][i]}
                        checked={
                          key === 'bottom' ? (manualBottom ?? composition.locks.bottom) : composition.locks[key]
                        }
                        onChange={(value) => {
                          hasEdits.current = true
                          if (key === 'bottom') setManualBottom(value)
                          setComposition({ ...composition, locks: { ...composition.locks, [key]: value } })
                        }}
                      />
                    ))}
                  </div>
                </Row>
                {(['scale', 'anchorX', 'anchorY'] as const).map((key, i) => (
                  <RangeRow
                    key={key}
                    name={['前景缩放', '水平构图（%）', '垂直构图（%）'][i]}
                    min={key === 'scale' ? 0.5 : -50}
                    max={key === 'scale' ? 2 : 50}
                    step={key === 'scale' ? 0.01 : 1}
                    value={composition[key]}
                    onChange={(value) => {
                      hasEdits.current = true
                      setComposition({ ...composition, [key]: value })
                    }}
                  />
                ))}
              </>}
            </Collapse>
          </fieldset>
        </aside>
      </div>
    </div>,
    document.querySelector('.app') ?? document.body
  )
}
