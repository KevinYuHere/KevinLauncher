import type { WallpaperModelTask } from '@shared/types'
import { wallpaperModelFiles } from '@shared/wallpaper'
import {
  completeBackground,
  cutoutForeground,
  cutoutWorkingSize,
  guideSubjectEdges,
  resegmentMarkedSubject,
  refineMask,
  type CutoutMark,
  type EdgeTuning
} from './cutoutImage'
import { imageHeaderSize } from './wallpaperHeader'

interface Tensor {
  data: Float32Array
  dispose(): void
}
interface Ort {
  env: { wasm: { numThreads: number; wasmPaths: string; proxy: boolean } }
  Tensor: new (type: string, data: Float32Array, shape: number[]) => Tensor
  InferenceSession: {
    create: (
      url: string,
      options: unknown
    ) => Promise<{
      inputNames: string[]
      outputNames: string[]
      run: (inputs: Record<string, Tensor>) => Promise<Record<string, Tensor>>
      release: () => Promise<void>
    }>
  }
}
type Job = {
  task: 'subject' | 'render' | 'edges' | 'guided'
  marks?: CutoutMark[]
  image: ImageData
  mask?: Uint8ClampedArray
  edges?: EdgeTuning
  gpu?: boolean
  fine?: boolean
}
type ReadJob = {
  task: 'read'
  source: string
  savedMask: string | null
  savedFront?: string | null
  savedBack?: string | null
  viewport: Parameters<typeof cutoutWorkingSize>[2]
}
const runtimeRoot = 'kevin-media://wallpaper-model/'
function surface(width: number, height: number) {
  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw Error('无法创建图像画布')
  return { canvas, ctx }
}
async function readWorkbench(job: ReadJob) {
  async function read(url: string) {
    const response = await fetch(url)
    if (!response.ok) throw Error('读取壁纸失败')
    const blob = await response.blob()
    const header = imageHeaderSize(new Uint8Array(await blob.slice(0, 128 * 1024).arrayBuffer()))
    if (!header) return createImageBitmap(blob)
    const size = cutoutWorkingSize(header.width, header.height, job.viewport)
    return createImageBitmap(blob, {
      resizeWidth: size.width,
      resizeHeight: size.height,
      resizeQuality: 'high'
    })
  }
  const bitmap = await read(job.source)
  const { width, height } = cutoutWorkingSize(bitmap.width, bitmap.height, job.viewport)
  const { ctx } = surface(width, height)
  ctx.drawImage(bitmap, 0, 0, width, height)
  bitmap.close()
  const image = ctx.getImageData(0, 0, width, height)
  const mask = new Uint8ClampedArray(width * height)
  if (job.savedMask) {
    const saved = await read(job.savedMask)
    ctx.drawImage(saved, 0, 0, width, height)
    saved.close()
    const rgba = ctx.getImageData(0, 0, width, height).data
    for (let i = 0; i < mask.length; i++) mask[i] = rgba[i * 4]
  }
  const images: ImageBitmap[] = []
  if (job.savedMask && job.savedFront && job.savedBack) {
    try {
      images.push(await read(job.savedFront))
      images.push(await read(job.savedBack))
    } catch {
      images.splice(0).forEach((bitmap) => bitmap.close())
    }
  }
  return { image, mask, images }
}
async function infer(data: Float32Array, channels: number, side: number, task: WallpaperModelTask, gpu: boolean) {
  const url = runtimeRoot + (gpu ? 'ort.webgpu.min.mjs' : 'ort.wasm.min.mjs')
  const ort = (await import(/* @vite-ignore */ url)) as Ort
  ort.env.wasm.numThreads = 1
  ort.env.wasm.proxy = false
  ort.env.wasm.wasmPaths = runtimeRoot
  const session = await ort.InferenceSession.create(runtimeRoot + wallpaperModelFiles[task], {
    executionProviders: [gpu ? 'webgpu' : 'wasm']
  })
  let inputs: Tensor | undefined, outputs: Record<string, Tensor> | undefined
  try {
    inputs = new ort.Tensor('float32', data, [1, channels, side, side])
    outputs = await session.run({ [session.inputNames[0]]: inputs })
    return Float32Array.from(outputs[session.outputNames[0]].data)
  } finally {
    inputs?.dispose()
    Object.values(outputs ?? {}).forEach((value) => value.dispose())
    await session.release()
  }
}
async function compute(job: Job) {
  const image = job.image,
    w = image.width,
    h = image.height
  if (job.task === 'guided') return { mask: resegmentMarkedSubject(image, job.mask!, job.marks ?? []) }
  if (job.task === 'edges') {
    const alpha = refineMask(job.mask!, w, h, job.edges!)
    const background = job.edges!.despill ? completeBackground(image, alpha) : undefined
    return { image: cutoutForeground(image, alpha, job.edges!.despill, background) }
  }
  const base = surface(w, h)
  base.ctx.putImageData(image, 0, 0)
  if (job.task === 'subject') {
    const s = 1024,
      scaled = surface(s, s),
      factor = Math.min(s / w, s / h)
    const width = Math.max(1, Math.floor(w * factor)),
      height = Math.max(1, Math.floor(h * factor))
    const x = Math.floor((s - width) / 2),
      y = Math.floor((s - height) / 2)
    scaled.ctx.fillStyle = 'black'
    scaled.ctx.fillRect(0, 0, s, s)
    scaled.ctx.drawImage(base.canvas, x, y, width, height)
    const rgb = scaled.ctx.getImageData(0, 0, s, s).data,
      plane = s * s,
      input = new Float32Array(plane * 3)
    for (let i = 0; i < plane; i++) for (let c = 0; c < 3; c++) input[c * plane + i] = rgb[i * 4 + c] / 255
    const values = await infer(input, 3, s, 'subject', !!job.gpu)
    const small = scaled.ctx.createImageData(s, s)
    for (let i = 0; i < plane; i++) {
      small.data[i * 4] = small.data[i * 4 + 1] = small.data[i * 4 + 2] = 255
      small.data[i * 4 + 3] = values[i] * 255
    }
    scaled.ctx.putImageData(small, 0, 0)
    base.ctx.clearRect(0, 0, w, h)
    base.ctx.drawImage(scaled.canvas, x, y, width, height, 0, 0, w, h)
    const pixels = base.ctx.getImageData(0, 0, w, h).data
    const alpha = new Uint8ClampedArray(w * h)
    for (let i = 0; i < alpha.length; i++) alpha[i] = pixels[i * 4 + 3]
    return { mask: guideSubjectEdges(image, alpha, Math.max(2, Math.min(12, Math.ceil(2 / factor)))) }
  }
  const alpha = refineMask(job.mask!, w, h, job.edges!)
  if (!alpha.some((value) => value > 0)) throw Error('先识别主体，或使用保留画笔标出前景')
  if (!alpha.some((value) => value < 25)) throw Error('请用擦除画笔为背景留出一点区域')
  let back = completeBackground(image, alpha)
  if (job.fine) {
    const s = 512,
      plane = s * s,
      small = surface(s, s)
    small.ctx.drawImage(base.canvas, 0, 0, s, s)
    const rgba = small.ctx.getImageData(0, 0, s, s),
      tensor = new Float32Array(plane * 4)
    for (let y = 0; y < s; y++)
      for (let x = 0; x < s; x++) {
        const i = y * s + x,
          fill =
            alpha[Math.min(h - 1, Math.floor((y * h) / s)) * w + Math.min(w - 1, Math.floor((x * w) / s))] >
            15
        tensor[plane * 3 + i] = Number(fill)
        for (let c = 0; c < 3; c++) tensor[c * plane + i] = fill ? 0 : rgba.data[i * 4 + c] / 255
      }
    const result = await infer(tensor, 4, s, 'fill', !!job.gpu)
    for (let i = 0; i < plane; i++)
      for (let c = 0; c < 3; c++) rgba.data[i * 4 + c] = 255 * result[c * plane + i]
    small.ctx.putImageData(rgba, 0, 0)
    base.ctx.drawImage(small.canvas, 0, 0, w, h)
    const filled = base.ctx.getImageData(0, 0, w, h)
    for (let i = 0; i < w * h; i++)
      if (alpha[i] > 15) back.data.set(filled.data.subarray(i * 4, i * 4 + 3), i * 4)
  }
  const front = cutoutForeground(image, alpha, job.edges!.despill, back),
    matte = new ImageData(w, h)
  for (let i = 0; i < w * h; i++) {
    const p = i * 4
    matte.data[p] = matte.data[p + 1] = matte.data[p + 2] = alpha[i]
    matte.data[p + 3] = 255
  }
  const layers: Uint8Array[] = []
  for (const pixels of [front, back, matte]) {
    base.ctx.putImageData(pixels, 0, 0)
    layers.push(new Uint8Array(await (await base.canvas.convertToBlob({ type: 'image/png' })).arrayBuffer()))
  }
  return { layers, bottom: alpha.subarray(Math.max(0, (h - 2) * w)).some((x) => x > 80) }
}
self.onmessage = (event: MessageEvent<Job | ReadJob>) => {
  if (event.data.task === 'read') {
    void readWorkbench(event.data)
      .then((result) =>
        self.postMessage(result, {
          transfer: [result.image.data.buffer, result.mask.buffer, ...result.images]
        })
      )
      .catch((error) => self.postMessage({ error: String(error) }))
    return
  }
  void compute(event.data)
    .then((result) => {
      const transfer = result.image
        ? [result.image.data.buffer]
        : result.mask
          ? [result.mask.buffer]
          : result.layers!.map((layer) => layer.buffer)
      self.postMessage(result, { transfer })
    })
    .catch((error) => self.postMessage({ error: String(error) }))
}
