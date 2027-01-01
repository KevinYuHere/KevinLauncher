import type {
  UpgradeMigrationSingleReason,
  UpgradeMigrationTask,
  UpgradeWallpaperProcessResult
} from '@shared/upgradeMigration'
import { canUseCutoutGpu, naturalEdges } from './cutoutImage'
import { backgroundUrl } from './media'

/**
 * Renderer half of the one-time wallpaper migration.
 *
 * It reuses the existing local ONNX worker (the same code as the manual cutout
 * workbench); one worker handles exactly one wallpaper and is terminated before
 * the next task. The main process never decodes images and the renderer never
 * writes user files directly.
 *
 * Every await that can reach the GPU or the main process is bounded here. A
 * driver that never answers `requestAdapter()` or a stuck model check must not
 * leave the claimed queue item on "preparing" forever. A worker closed by one
 * of those bounds is never reused: the CPU fallback starts a fresh live worker.
 */

type WorkerResult = {
  image?: ImageData
  images?: ImageBitmap[]
  mask?: Uint8ClampedArray
  layers?: Uint8Array[]
  bottom?: boolean
  error?: string
}

export type UpgradeWallpaperResult = UpgradeWallpaperProcessResult

/** One inference step may legitimately be slow; keep the existing bound. */
export const UPGRADE_STEP_TIMEOUT_MS = 3 * 60 * 1000
/** Adapter probing is only a hint; a slow driver falls back instead of blocking. */
export const UPGRADE_GPU_PROBE_TIMEOUT_MS = 5 * 1000
/** Model checks only hash local files; this bounds a stuck IPC call, not a model run. */
export const UPGRADE_MODEL_PREPARE_TIMEOUT_MS = 60 * 1000

const CANCEL_MESSAGE = '图像处理已取消'

type Stage = (message: string) => void

class DeadlineError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DeadlineError'
  }
}

/**
 * The model produced a valid matte but it cannot be split into two useful
 * layers. This is a normal one-layer result, not a retryable technical failure.
 */
class NoCuttableSubject extends Error {
  constructor(readonly reason: UpgradeMigrationSingleReason) {
    super(reason)
    this.name = 'NoCuttableSubject'
  }
}

function cancelled(): Error {
  return new Error(CANCEL_MESSAGE)
}

function ensureActive(signal?: AbortSignal): void {
  if (signal?.aborted) throw cancelled()
}

/**
 * Reject when `work` exceeds its deadline or the caller aborts. The underlying
 * promise keeps its own rejection handler, so a late failure is never unhandled.
 */
function withDeadline<T>(
  work: Promise<T>,
  timeoutMs: number,
  message: string,
  signal?: AbortSignal
): Promise<T> {
  const guarded = Promise.resolve(work)
  return new Promise<T>((resolve, reject) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    function settle(finish: () => void): void {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      finish()
    }
    function onAbort(): void {
      settle(() => reject(cancelled()))
    }
    timer = setTimeout(() => settle(() => reject(new DeadlineError(message))), timeoutMs)
    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    guarded.then(
      (value) => settle(() => resolve(value)),
      (error) => settle(() => reject(error))
    )
  })
}

function createRunner(signal: AbortSignal | undefined) {
  const worker = new Worker(new URL('./cutoutWorker.ts', import.meta.url), { type: 'module' })
  let closed = false
  let rejectCurrent: ((error: Error) => void) | null = null

  const close = (): void => {
    if (closed) return
    closed = true
    signal?.removeEventListener('abort', abort)
    worker.terminate()
  }
  const abort = (): void => {
    if (rejectCurrent) rejectCurrent(cancelled())
    else close()
  }
  signal?.addEventListener('abort', abort, { once: true })

  function run(payload: Record<string, unknown>): Promise<WorkerResult> {
    if (closed) return Promise.reject(new Error('图像处理组件已关闭，请重试'))
    if (signal?.aborted) return Promise.reject(cancelled())
    return new Promise((resolve, reject) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const finish = (): boolean => {
        if (settled) return false
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        rejectCurrent = null
        return true
      }
      const fail = (error: unknown, terminate = true): void => {
        if (!finish()) return
        if (terminate) close()
        reject(error instanceof Error ? error : new Error(String(error)))
      }
      timer = setTimeout(
        () => fail(new Error('图片处理超时，请稍后重试')),
        UPGRADE_STEP_TIMEOUT_MS
      )
      rejectCurrent = (error) => fail(error)
      worker.onmessage = (event: MessageEvent<WorkerResult>) => {
        if (!finish()) return
        const data = event.data
        if (data?.error) reject(new Error(data.error))
        else resolve(data)
      }
      worker.onerror = (event) => fail(new Error(event.message || '图像处理组件出错'))
      worker.onmessageerror = () => fail(new Error('无法读取图像处理结果'))
      try {
        worker.postMessage(payload)
      } catch (error) {
        fail(error)
      }
    })
  }

  return {
    run,
    close,
    get closed(): boolean {
      return closed
    }
  }
}

type Runner = ReturnType<typeof createRunner>

function hasSubjectAndBackground(mask: Uint8ClampedArray): { subject: boolean; background: boolean } {
  let subject = false
  let background = false
  for (let index = 0; index < mask.length; index++) {
    if (mask[index] > 200) subject = true
    else if (mask[index] < 20) background = true
    if (subject && background) break
  }
  return { subject, background }
}

async function detectGpu(onStage: Stage, signal?: AbortSignal): Promise<boolean> {
  onStage('正在检测显卡…')
  const device = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu
  if (!device) return false
  try {
    return await withDeadline(
      canUseCutoutGpu(device),
      UPGRADE_GPU_PROBE_TIMEOUT_MS,
      '显卡检测超时',
      signal
    )
  } catch (error) {
    if (signal?.aborted) throw cancelled()
    if (error instanceof DeadlineError) {
      // A lost probe means "no confirmed adapter", not a failed wallpaper.
      onStage('显卡检测超时，正在改用处理器…')
      return false
    }
    return false
  }
}

async function prepareModel(
  task: 'subject' | 'fill',
  gpu: boolean,
  signal?: AbortSignal
): Promise<void> {
  try {
    await withDeadline(
      window.api.prepareWallpaperModel(task, gpu),
      UPGRADE_MODEL_PREPARE_TIMEOUT_MS,
      '模型准备超时',
      signal
    )
  } catch (error) {
    if (signal?.aborted) throw cancelled()
    if (error instanceof DeadlineError) throw new Error('壁纸模型准备超时，可稍后重试')
    throw error
  }
}

export async function processUpgradeWallpaper(
  task: UpgradeMigrationTask,
  onStage: Stage,
  signal?: AbortSignal
): Promise<UpgradeWallpaperProcessResult> {
  if (task.kind !== 'image') throw new Error('这个壁纸不需要生成图层')
  const source = backgroundUrl(task.file)
  if (!source) throw new Error('壁纸文件地址无效')
  ensureActive(signal)

  // Probe before creating the worker: a stuck adapter must not hold a live
  // worker (or the queue's "preparing" stage) open.
  const gpu = await detectGpu(onStage, signal)
  ensureActive(signal)
  const backends = gpu ? [true, false] : [false]

  let runner = createRunner(signal)
  const liveRunner = (): Runner => {
    ensureActive(signal)
    // A timed-out step terminates its worker. Reusing it would silently wait
    // for another full timeout, so the CPU fallback always gets a live worker.
    if (runner.closed) runner = createRunner(signal)
    return runner
  }

  try {
    onStage('正在读取壁纸…')
    const read = await liveRunner().run({
      task: 'read',
      source,
      savedMask: null,
      viewport: {
        width: Math.max(320, window.innerWidth),
        height: Math.max(240, window.innerHeight),
        dpr: 1,
        bleed: 64
      }
    })
    if (!read.image) throw new Error('无法读取壁纸图像')
    read.images?.forEach((bitmap) => bitmap.close())
    const image = read.image

    let mask: Uint8ClampedArray | null = null
    let lastSubjectError: unknown
    for (const useGpu of backends) {
      ensureActive(signal)
      onStage(useGpu ? '正在准备主体模型（显卡）…' : '正在准备主体模型（处理器）…')
      try {
        await prepareModel('subject', useGpu, signal)
        ensureActive(signal)
        onStage(useGpu ? '正在识别主体（显卡）…' : '正在识别主体（处理器）…')
        const result = await liveRunner().run({ task: 'subject', image, gpu: useGpu })
        if (!result.mask) throw new Error('主体识别没有返回蒙版')
        const coverage = hasSubjectAndBackground(result.mask)
        if (!coverage.subject) throw new NoCuttableSubject('no-subject')
        if (!coverage.background) throw new NoCuttableSubject('subject-fills-frame')
        mask = result.mask
        break
      } catch (error) {
        if (signal?.aborted) throw cancelled()
        // A GPU matte is only a hint: confirm "no subject" with the CPU model
        // before persisting a one-layer result. Confirmed CPU output is final.
        if (error instanceof NoCuttableSubject && !useGpu) {
          onStage(error.reason === 'no-subject'
            ? '没有可分离的主体，正在使用单层景深…'
            : '壁纸主体占满画面，正在使用单层景深…')
          return { kind: 'single', reason: error.reason }
        }
        lastSubjectError = error
        if (!useGpu) throw error
        onStage('显卡处理未完成，正在改用处理器…')
      }
    }
    if (!mask) throw lastSubjectError instanceof Error ? lastSubjectError : new Error('主体识别失败')

    let rendered: WorkerResult | null = null
    let lastFillError: unknown
    for (const useGpu of backends) {
      ensureActive(signal)
      onStage(useGpu ? '正在准备背景模型（显卡）…' : '正在准备背景模型（处理器）…')
      try {
        await prepareModel('fill', useGpu, signal)
        ensureActive(signal)
        onStage(useGpu ? '正在补全背景（显卡）…' : '正在补全背景（处理器）…')
        const result = await liveRunner().run({
          task: 'render',
          image,
          mask,
          edges: naturalEdges,
          fine: true,
          gpu: useGpu
        })
        if (!result.layers || result.layers.length !== 3) throw new Error('背景补全没有返回完整图层')
        rendered = result
        break
      } catch (error) {
        lastFillError = error
        if (!useGpu) throw error
        if (signal?.aborted) throw cancelled()
        onStage('显卡处理未完成，正在改用处理器…')
      }
    }
    if (!rendered?.layers) {
      throw lastFillError instanceof Error ? lastFillError : new Error('背景补全失败')
    }

    onStage('正在生成前景与蒙版…')
    return { kind: 'layers', layers: rendered.layers, bottom: !!rendered.bottom }
  } finally {
    runner.close()
  }
}
