import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const test = vi.hoisted(() => ({ data: '', version: '3.1.0-beta.4', apps: [] as unknown[] }))
const scan = vi.hoisted(() => vi.fn<typeof import('../src/main/services/installedGameScan').scanInstalledGames>())
const writes = vi.hoisted(() => ({
  before: null as null | ((file: string, data: string | Uint8Array) => Promise<void> | void)
}))

vi.mock('../src/main/services/atomicFile', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/main/services/atomicFile')>()
  return {
    ...actual,
    writeFileAtomic: (file: string, data: string | Uint8Array) =>
      Promise.resolve(writes.before?.(file, data)).then(() => actual.writeFileAtomic(file, data))
  }
})
vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getPath: () => test.data,
    getVersion: () => test.version
  }
}))
vi.mock('../src/main/services/appVersion', () => ({ currentAppVersion: () => test.version }))
vi.mock('../src/main/services/appStore', () => ({
  AppStore: { load: async () => ({ apps: test.apps }) }
}))
vi.mock('../src/main/services/installedGameScan', () => ({ scanInstalledGames: scan }))
vi.mock('../src/main/services/gameScreenshots', () => ({ knownPicturesDirectories: () => [] }))

const candidate = {
  game:'genshin' as const,
  name:'原神',
  source:'registry' as const,
  alreadyAdded:false,
  installDirectory:'C:\\Games\\原神',
  executablePath:'C:\\Games\\原神\\YuanShen.exe',
  executableName:'YuanShen.exe',
  marker:'YuanShen_Data'
}
const result = {
  mode:'quick' as const,
  candidates:[candidate],
  warnings:[],
  scannedAt:'2026-12-03T00:00:00.000Z'
}

let root: string
let service: typeof import('../src/main/services/bootDiscovery')

async function load() {
  vi.resetModules()
  return import('../src/main/services/bootDiscovery')
}

async function status() {
  return service.bootDiscoveryStatus()
}

async function waitForPhase(phase: string) {
  await vi.waitFor(async () => expect((await status()).phase).toBe(phase))
}

async function receipt(): Promise<any> {
  return JSON.parse(await fs.readFile(join(test.data, 'first-use-discovery.json'), 'utf8'))
}

function holdReceiptPhase(phase: 'ready' | 'failed'): {
  entered: Promise<void>
  release: () => void
} {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let entered!: () => void
  const enteredPromise = new Promise<void>(resolve => { entered = resolve })
  writes.before = async (file, data) => {
    if (typeof data !== 'string' || !file.endsWith('first-use-discovery.json')) return
    if ((JSON.parse(data) as { phase?: string }).phase !== phase) return
    entered()
    await gate
  }
  return { entered: enteredPromise, release }
}

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'kl-boot-discovery-'))
  test.data = join(root, 'data')
  test.version = '3.1.0-beta.4'
  test.apps = []
  writes.before = null
  await fs.mkdir(test.data, { recursive: true })
  scan.mockReset()
  scan.mockResolvedValue(result)
  service = await load()
})

afterEach(async () => {
  writes.before = null
  vi.restoreAllMocks()
  await fs.rm(root, { recursive: true, force: true })
})

describe('first-use quick lookup', () => {
  it('scans a genuinely fresh profile once, shows verified candidates, and never imports', async () => {
    const started = await service.prepareBootDiscovery(true)
    expect(started).toMatchObject({ active: true, phase: 'scanning' })
    await waitForPhase('ready')
    const ready = await status()
    expect(ready).toMatchObject({
      active: true,
      phase: 'ready',
      result: { candidates: [candidate] }
    })
    expect(scan).toHaveBeenCalledTimes(1)
    expect(scan).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'quick',
      existingApps: []
    }))
    expect((await receipt()).reviewed).toBe(false)
    // Discovery is read-only: no app was created by the service.
    expect(test.apps).toEqual([])
  })

  it('publishes ready only after the terminal receipt is durable', async () => {
    const held = holdReceiptPhase('ready')
    await service.prepareBootDiscovery(true)
    await held.entered

    // The scan has finished, but the UI must keep showing the durable
    // "scanning" state until the ready receipt is atomically in place.
    expect((await status()).phase).toBe('scanning')
    expect(await receipt()).toMatchObject({ phase: 'scanning', result: null })

    held.release()
    await waitForPhase('ready')
    expect(await receipt()).toMatchObject({ phase: 'ready', result: { candidates: [candidate] } })
  })

  it('publishes a failed scan only after its terminal receipt is durable', async () => {
    scan.mockRejectedValueOnce(new Error('注册表读取失败'))
    const held = holdReceiptPhase('failed')
    await service.prepareBootDiscovery(true)
    await held.entered

    expect((await status()).phase).toBe('scanning')
    expect((await receipt()).phase).toBe('scanning')

    held.release()
    await waitForPhase('failed')
    expect(await receipt()).toMatchObject({ phase: 'failed', error: '注册表读取失败' })
  })

  it('keeps the durable scanning receipt when the failed terminal write cannot be saved', async () => {
    scan.mockRejectedValueOnce(new Error('注册表读取失败'))
    let failedWriteAttempted!: () => void
    const attempted = new Promise<void>(resolve => { failedWriteAttempted = resolve })
    writes.before = (file, data) => {
      if (typeof data !== 'string' || !file.endsWith('first-use-discovery.json')) return
      if ((JSON.parse(data) as { phase?: string }).phase !== 'failed') return
      failedWriteAttempted()
      throw new Error('磁盘写入失败')
    }

    await service.prepareBootDiscovery(true)
    await attempted

    // The failure was never durable, so it must not be published in memory.
    expect((await status()).phase).toBe('scanning')
    expect((await receipt()).phase).toBe('scanning')
  })

  it('keeps the result across a restart until the user reviews it', async () => {
    await service.prepareBootDiscovery(true)
    await waitForPhase('ready')
    service = await load()
    const resumed = await service.prepareBootDiscovery(false)
    expect(resumed).toMatchObject({ active: true, phase: 'ready' })
    expect(resumed.result?.candidates).toHaveLength(1)
    expect(scan).toHaveBeenCalledTimes(1)

    const reviewed = await service.bootDiscoveryReview()
    expect(reviewed).toMatchObject({ active: false, phase: 'inactive' })
    expect((await receipt()).reviewed).toBe(true)
    expect((await receipt()).phase).toBe('done')

    service = await load()
    expect(await service.prepareBootDiscovery(true)).toMatchObject({ active: false })
    expect(scan).toHaveBeenCalledTimes(1)
  })

  it('treats a persisted empty app list as legitimate and does not start a first-use scan', async () => {
    await fs.writeFile(join(test.data, 'config.json'), JSON.stringify({ version:14, apps:[] }))
    expect(await service.prepareBootDiscovery(false)).toMatchObject({ active:false })
    expect(scan).not.toHaveBeenCalled()
  })

  it('shows an empty result once and lets the user continue explicitly', async () => {
    scan.mockResolvedValue({ ...result, candidates: [] })
    await service.prepareBootDiscovery(true)
    await waitForPhase('ready')
    const ready = await status()
    expect(ready).toMatchObject({
      active:true,
      phase:'ready',
      result:{ candidates:[] },
      message: expect.stringContaining('没有发现')
    })
    expect((await service.bootDiscoveryReview()).active).toBe(false)
    service = await load()
    expect(await service.prepareBootDiscovery(true)).toMatchObject({active:false})
    expect(scan).toHaveBeenCalledTimes(1)
  })

  it('allows skipping while the scan is still running without resurrecting the result', async () => {
    let release!: (value: typeof result) => void
    scan.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    await service.prepareBootDiscovery(true)
    expect((await status()).phase).toBe('scanning')
    expect(await service.bootDiscoverySkip()).toMatchObject({active:false})
    release(result)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(await status()).toMatchObject({active:false})
    expect((await receipt()).phase).toBe('skipped')
    service = await load()
    expect(await service.prepareBootDiscovery(true)).toMatchObject({active:false})
    expect(scan).toHaveBeenCalledTimes(1)
  })

  it('records a failed scan, retries only on request, and offers a working result afterwards', async () => {
    scan.mockRejectedValueOnce(new Error('注册表读取失败')).mockResolvedValue(result)
    await service.prepareBootDiscovery(true)
    await waitForPhase('failed')
    const failed = await status()
    expect(failed).toMatchObject({active:true,error:'注册表读取失败'})
    expect(scan).toHaveBeenCalledTimes(1)

    // A restart shows the same failure; it does not silently rescan.
    service = await load()
    expect(await service.prepareBootDiscovery(false)).toMatchObject({active:true,phase:'failed'})
    expect(scan).toHaveBeenCalledTimes(1)

    const retried = await service.bootDiscoveryRetry()
    expect(retried.phase).toBe('scanning')
    await waitForPhase('ready')
    expect(scan).toHaveBeenCalledTimes(2)
    expect(scan.mock.calls[1][0]).toMatchObject({mode:'quick',refresh:true})
  })

  it('resumes an interrupted scan from its durable receipt', async () => {
    const at = '2026-12-03T00:00:00.000Z'
    await fs.writeFile(join(test.data, 'first-use-discovery.json'), JSON.stringify({
      schema:1,
      version:test.version,
      phase:'scanning',
      message:'正在核对 Windows 安装记录和常见安装路径…',
      result:null,
      error:null,
      reviewed:false,
      createdAt:at,
      updatedAt:at
    }))
    const resumed = await service.prepareBootDiscovery(false)
    expect(resumed).toMatchObject({active:true,phase:'scanning'})
    await waitForPhase('ready')
    expect(scan).toHaveBeenCalledTimes(1)
    expect((await receipt()).reviewed).toBe(false)
  })

  it('preserves an unreadable receipt instead of starting a new automatic scan', async () => {
    const file = join(test.data, 'first-use-discovery.json')
    await fs.writeFile(file, '{not-json')
    expect(await service.prepareBootDiscovery(true)).toMatchObject({active:false})
    expect(scan).not.toHaveBeenCalled()
    expect(await fs.readFile(file, 'utf8')).toBe('{not-json')
  })
})
