import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { UpgradeMigrationTask } from '../src/shared/upgradeMigration'
import {
  processUpgradeWallpaper,
  UPGRADE_GPU_PROBE_TIMEOUT_MS,
  UPGRADE_MODEL_PREPARE_TIMEOUT_MS,
  UPGRADE_STEP_TIMEOUT_MS
} from '../src/renderer/src/upgradeWallpaper'

type PostedJob = { task: string; gpu?: boolean }

/**
 * Controlled worker. Replies synchronously (except for the deliberately hung
 * jobs) so the test clock only has to advance the module's own deadlines.
 * A terminated worker ignores later messages exactly like a real one.
 */
class FakeWorker {
  static instances: FakeWorker[] = []
  static hangGpuSubject = false
  static readError: string | null = null
  static maskFor: (gpu: boolean) => Uint8ClampedArray =
    () => Uint8ClampedArray.from([0, 255])
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  onmessageerror: ((event: MessageEvent) => void) | null = null
  terminated = false
  posted: PostedJob[] = []

  constructor() {
    FakeWorker.instances.push(this)
  }

  postMessage(payload: PostedJob): void {
    if (this.terminated) return
    this.posted.push(payload)
    const reply = (data: unknown): void =>
      this.onmessage?.({ data } as MessageEvent)
    if (payload.task === 'read') {
      if (FakeWorker.readError) reply({ error: FakeWorker.readError })
      else reply({ image: { data: new Uint8ClampedArray(4), width: 1, height: 1 } })
    } else if (payload.task === 'subject') {
      if (FakeWorker.hangGpuSubject && payload.gpu) return
      reply({ mask: FakeWorker.maskFor(!!payload.gpu) })
    } else if (payload.task === 'render') {
      reply({
        layers: [new Uint8Array([1]), new Uint8Array([2]), new Uint8Array([3])],
        bottom: false
      })
    }
  }

  terminate(): void {
    this.terminated = true
  }
}

const task: UpgradeMigrationTask = {
  id: 'task-1',
  appId: 'app-1',
  appName: '测试游戏',
  wallpaperId: 'wallpaper-1',
  wallpaperName: '测试壁纸',
  file: 'wallpaper.png',
  kind: 'image',
  local: false,
  outcome: 'running',
  attempts: 1,
  error: null,
  completedAt: null
}

let prepareModel: ReturnType<typeof vi.fn>

function stubEnvironment(adapter: (() => Promise<unknown>) | undefined, prepare = prepareModel): void {
  vi.stubGlobal('navigator', { gpu: adapter ? { requestAdapter: adapter } : undefined })
  vi.stubGlobal('window', {
    innerWidth: 1280,
    innerHeight: 720,
    api: { prepareWallpaperModel: prepare }
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  FakeWorker.instances = []
  FakeWorker.hangGpuSubject = false
  FakeWorker.readError = null
  FakeWorker.maskFor = () => Uint8ClampedArray.from([0, 255])
  prepareModel = vi.fn(async () => undefined)
  vi.stubGlobal('Worker', FakeWorker)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function expectLayers(result: Awaited<ReturnType<typeof processUpgradeWallpaper>>): Uint8Array[] {
  expect(result.kind).toBe('layers')
  return result.kind === 'layers' ? result.layers : []
}

it('falls back to the CPU when adapter probing never settles', async () => {
  stubEnvironment(() => new Promise(() => undefined))
  const stages: string[] = []
  const pending = processUpgradeWallpaper(task, (stage) => stages.push(stage))
  await vi.advanceTimersByTimeAsync(UPGRADE_GPU_PROBE_TIMEOUT_MS)
  const result = await pending

  expect(expectLayers(result)).toHaveLength(3)
  expect(prepareModel).toHaveBeenCalledWith('subject', false)
  expect(prepareModel).toHaveBeenCalledWith('fill', false)
  // The claimed item must report activity immediately, not sit on "preparing".
  expect(stages[0]).toBe('正在检测显卡…')
  expect(stages).toContain('显卡检测超时，正在改用处理器…')
  expect(stages).toContain('正在识别主体（处理器）…')
  expect(FakeWorker.instances).toHaveLength(1)
})

it('starts a fresh live worker for the CPU after the GPU worker timed out', async () => {
  FakeWorker.hangGpuSubject = true
  stubEnvironment(async () => ({}))
  const pending = processUpgradeWallpaper(task, () => undefined)
  await vi.advanceTimersByTimeAsync(UPGRADE_STEP_TIMEOUT_MS)
  const result = await pending

  expect(expectLayers(result)).toHaveLength(3)
  expect(FakeWorker.instances.length).toBeGreaterThanOrEqual(2)
  const gpuWorker = FakeWorker.instances[0]
  expect(gpuWorker.terminated).toBe(true)
  // The dead worker must never receive the CPU retry.
  expect(gpuWorker.posted.some((job) => job.task === 'subject' && !job.gpu)).toBe(false)
  const cpuWorker = FakeWorker.instances[1]
  expect(cpuWorker).not.toBe(gpuWorker)
  expect(cpuWorker.posted).toContainEqual(expect.objectContaining({ task: 'subject', gpu: false }))
  expect(cpuWorker.posted).toContainEqual(expect.objectContaining({ task: 'render' }))
})

it('retries on the CPU when GPU model preparation fails before running', async () => {
  stubEnvironment(async () => ({}))
  prepareModel.mockImplementation(async (_task: string, gpu: boolean) => {
    if (gpu) throw new Error('显卡模型不可用')
  })
  const stages: string[] = []
  const result = await processUpgradeWallpaper(task, (stage) => stages.push(stage))

  expect(expectLayers(result)).toHaveLength(3)
  expect(prepareModel).toHaveBeenCalledWith('subject', true)
  expect(prepareModel).toHaveBeenCalledWith('subject', false)
  expect(stages).toContain('显卡处理未完成，正在改用处理器…')
  expect(FakeWorker.instances).toHaveLength(1)
})

it('cancels a stuck GPU probe without creating a worker', async () => {
  stubEnvironment(() => new Promise(() => undefined))
  const controller = new AbortController()
  const pending = processUpgradeWallpaper(task, () => undefined, controller.signal)
  controller.abort()

  await expect(pending).rejects.toThrow('图像处理已取消')
  expect(FakeWorker.instances).toHaveLength(0)
})

it('bounds a stuck model check, closes its worker and leaves the item retryable', async () => {
  stubEnvironment(undefined)
  prepareModel.mockImplementation(
    async (model: string) =>
      model === 'subject' ? new Promise(() => undefined) : Promise.resolve()
  )
  const pending = processUpgradeWallpaper(task, () => undefined)
  const rejection = expect(pending).rejects.toThrow('壁纸模型准备超时，可稍后重试')
  await vi.advanceTimersByTimeAsync(UPGRADE_MODEL_PREPARE_TIMEOUT_MS)
  await rejection

  expect(FakeWorker.instances[0].terminated).toBe(true)
  expect(FakeWorker.instances[0].posted.some((job) => job.task === 'render')).toBe(false)
})

it('returns one-layer depth when the CPU model finds no subject', async () => {
  FakeWorker.maskFor = () => Uint8ClampedArray.from([0, 0])
  stubEnvironment(undefined)
  const stages: string[] = []
  const result = await processUpgradeWallpaper(task, (stage) => stages.push(stage))

  expect(result).toEqual({ kind: 'single', reason: 'no-subject' })
  expect(prepareModel).toHaveBeenCalledTimes(1)
  expect(prepareModel).toHaveBeenCalledWith('subject', false)
  expect(prepareModel).not.toHaveBeenCalledWith('fill', false)
  expect(FakeWorker.instances[0].posted.some((job) => job.task === 'render')).toBe(false)
  expect(FakeWorker.instances[0].terminated).toBe(true)
  expect(stages).toContain('没有可分离的主体，正在使用单层景深…')
})

it('returns one-layer depth when the subject fills the whole frame', async () => {
  FakeWorker.maskFor = () => Uint8ClampedArray.from([255, 255])
  stubEnvironment(undefined)
  const result = await processUpgradeWallpaper(task, () => undefined)

  expect(result).toEqual({ kind: 'single', reason: 'subject-fills-frame' })
  expect(prepareModel).not.toHaveBeenCalledWith('fill', false)
})

it('confirms a GPU no-subject hint with the CPU before using one layer', async () => {
  FakeWorker.maskFor = (gpu) => gpu
    ? Uint8ClampedArray.from([0, 0])
    : Uint8ClampedArray.from([0, 255])
  stubEnvironment(async () => ({}))
  const result = await processUpgradeWallpaper(task, () => undefined)

  expect(expectLayers(result)).toHaveLength(3)
  expect(prepareModel).toHaveBeenCalledWith('subject', true)
  expect(prepareModel).toHaveBeenCalledWith('subject', false)
  expect(FakeWorker.instances[0].posted).toContainEqual(
    expect.objectContaining({ task: 'render' })
  )
})

it('keeps a corrupted file as a retryable error instead of a one-layer result', async () => {
  FakeWorker.readError = '壁纸文件损坏，无法读取'
  stubEnvironment(undefined)
  await expect(processUpgradeWallpaper(task, () => undefined))
    .rejects.toThrow('壁纸文件损坏，无法读取')
  expect(prepareModel).not.toHaveBeenCalled()
})
