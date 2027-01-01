import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createServer } from 'http'
import { createHash } from 'crypto'
import { promises as fs } from 'fs'
import { dirname, join } from 'path'
import { tmpdir } from 'os'
import { componentSteps, downloadPackages, estimatePackageTransfer, verifyUpdatedPackages } from '../src/main/update/hoyoPackages'
import { gameWorkKey, temporaryGameFile } from '../src/main/update/hoyoTemp'
import { hoyoPortBudget } from '../src/main/update/hoyoNetwork'
import * as hash from '../src/main/services/hash'

vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => process.cwd() } }))
vi.mock('../src/main/services/logger', () => ({ log: vi.fn() }))
vi.mock('../src/main/update/hoyoArchive', () => ({
  gameArchiveBytes: vi.fn(async () => 0),
  extractHoYoArchive: vi.fn(async () => undefined)
}))

const md5 = (bytes: Buffer): string => createHash('md5').update(bytes).digest('hex')
const roots: string[] = []
const servers: FixtureServer[] = []

type Body = Buffer | Buffer[]

interface FixtureServer {
  url: string
  requests: { path: string; range?: string }[]
  close(): Promise<void>
}

interface ServerOptions {
  /** Hold the first response after its opening chunk until the client aborts. */
  holdFirst?: { bytes: number }
  /** Reply with 200 and the whole body even when the request asked for a range. */
  ignoreRange?: boolean
}

async function startServer(bodies: Map<string, Body>, options: ServerOptions = {}): Promise<FixtureServer> {
  const requests: { path: string; range?: string }[] = []
  const counts = new Map<string, number>()
  let held = false
  const server = createServer((req, res) => {
    res.on('error', () => undefined)
    const path = new URL(req.url ?? '/', 'http://fixture').pathname
    const range = req.headers.range
    requests.push({ path, range })
    const value = bodies.get(path)
    if (!value) { res.writeHead(404).end(); return }
    const index = counts.get(path) ?? 0
    counts.set(path, index + 1)
    const content = Array.isArray(value) ? value[Math.min(index, value.length - 1)] : value
    let start = 0
    if (range && !options.ignoreRange) {
      const match = /^bytes=(\d+)-/.exec(range)
      if (!match) { res.writeHead(400).end(); return }
      start = Number(match[1])
      if (start >= content.length) {
        res.writeHead(416, { 'Content-Range': `bytes */${content.length}` }).end()
        return
      }
    }
    const body = options.ignoreRange ? content : content.subarray(start)
    if (!held && options.holdFirst && !range) {
      held = true
      const opening = body.subarray(0, options.holdFirst.bytes)
      res.writeHead(200, { 'Content-Length': body.length })
      res.write(opening)
      return
    }
    if (range && !options.ignoreRange) {
      res.writeHead(206, {
        'Content-Length': body.length,
        'Content-Range': `bytes ${start}-${content.length - 1}/${content.length}`
      }).end(body)
      return
    }
    res.writeHead(200, { 'Content-Length': body.length }).end(body)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const fixture: FixtureServer = {
    url: 'http://127.0.0.1:' + (server.address() as { port: number }).port,
    requests,
    close: () => new Promise<void>(resolve => {
      server.closeAllConnections()
      server.close(() => resolve())
    })
  }
  servers.push(fixture)
  return fixture
}

async function makeGame(): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'kl-file-reuse-')))
  roots.push(root)
  const dir = join(root, 'game')
  await fs.mkdir(dir)
  return dir
}

function packageFile(server: FixtureServer, name: string, content: Buffer) {
  return { url: server.url + '/' + name, name, size: content.length, md5: md5(content) }
}

/** Mirrors the content-addressed public archive staging key. */
function sharedTemporary(dir: string, name: string, content: Buffer): string {
  const key = createHash('sha256')
    .update(JSON.stringify(['file-archive-v1', name, content.length, md5(content)]))
    .digest('hex')
  return temporaryGameFile(dir, key, 'downloads', join(dir, name))
}

async function writeTemporary(path: string, content: Buffer): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true })
  await fs.writeFile(path, content)
}

beforeEach(() => {
  // The fixture server uses a loopback port. Exhaust the shared resend window
  // so each observed request is the actual download attempt.
  Atomics.store(new BigUint64Array(hoyoPortBudget), 0, (BigInt(Date.now() + 1_800_000) << 4n) + 10n)
})

afterEach(async () => {
  for (const server of servers.splice(0).reverse()) await server.close().catch(() => undefined)
  for (const root of roots.splice(0).reverse()) await fs.rm(root, { recursive: true, force: true })
})

describe('FILE archive reuse', () => {
  it('credits an existing archive without a network request', async () => {
    const dir = await makeGame()
    const content = Buffer.from('complete archive payload')
    const server = await startServer(new Map([['/game.zip', content]]))
    const file = packageFile(server, 'game.zip', content)
    const work = gameWorkKey('starrail', '1.0', '2.0', 'update')
    await fs.writeFile(join(dir, 'game.zip'), content)

    expect(await estimatePackageTransfer(dir, [file], work)).toBe(0)
    const progress: [number, number][] = []
    await downloadPackages(dir, [file], new AbortController().signal, (done, total) => progress.push([done, total]), work)

    expect(server.requests).toEqual([])
    expect(progress.at(-1)).toEqual([content.length, content.length])
    expect(await fs.readFile(join(dir, 'game.zip'))).toEqual(content)
    await expect(fs.stat(join(dir, '.kevin-launcher-update'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects a redirected update directory before estimating or writing', async () => {
    const dir = await makeGame()
    const outside = join(dirname(dir), 'outside')
    await fs.mkdir(outside)
    const nested = join(dir, 'nested')
    try {
      await fs.symlink(outside, nested, process.platform === 'win32' ? 'junction' : 'dir')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') return
      throw error
    }
    try {
      const content = Buffer.from('redirected archive')
      const server = await startServer(new Map([['/nested/game.zip', content]]))
      const file = packageFile(server, 'nested/game.zip', content)
      const work = gameWorkKey('starrail', '1.0', '2.0', 'update')

      await expect(estimatePackageTransfer(dir, [file], work)).rejects.toThrow(/重解析点/)
      await expect(downloadPackages(dir, [file], new AbortController().signal, () => {}, work))
        .rejects.toThrow(/重解析点/)
      expect(server.requests).toEqual([])
    } finally {
      // Remove the link itself, never its target, before the fixture cleanup.
      await (process.platform === 'win32' ? fs.rmdir(nested) : fs.unlink(nested)).catch(() => undefined)
    }
  })

  it('hashes an intact completed temporary archive once before publishing it', async () => {
    const dir = await makeGame()
    const content = Buffer.from('previously completed')
    const server = await startServer(new Map([['/game.zip', content]]))
    const file = packageFile(server, 'game.zip', content)
    const path = join(dir, 'game.zip.tmp')
    await fs.writeFile(path, content)
    const read = vi.spyOn(hash, 'md5File')
    try {
      await downloadPackages(dir, [file], new AbortController().signal, () => {},
        gameWorkKey('starrail', '1.0', '2.0', 'update'))
      expect(read.mock.calls.filter(([file]) => file === path)).toHaveLength(1)
      expect(server.requests).toEqual([])
      expect(await fs.readFile(join(dir, 'game.zip'))).toEqual(content)
    } finally { read.mockRestore() }
  })

  it.each(['preDownload', 'update'])('skips all existing game and voice packages by name in %s', async operation => {
    const dir = await makeGame()
    const content = Buffer.from('fresh archive payload')
    const existing = new Map([
      ['game.001', Buffer.alloc(content.length, 1)], ['game.002', Buffer.from('short')],
      ['game.003', Buffer.concat([content, content])], ['audio.zip', Buffer.alloc(0)]
    ])
    const server = await startServer(new Map())
    const files = [...existing.keys()].map(name => ({
      ...packageFile(server, name, content), language: name === 'audio.zip' ? 'zh-cn' : undefined
    }))
    const work = gameWorkKey('starrail', '1.0', '2.0', operation)
    for (const [name, bytes] of existing) await fs.writeFile(join(dir, name), bytes)
    await fs.writeFile(join(dir, 'game.001.tmp'), content)
    const read = vi.spyOn(hash, 'md5File')
    const progress: [number, number][] = []
    try {
      expect(await estimatePackageTransfer(dir, files, work)).toBe(0)
      await downloadPackages(dir, files, new AbortController().signal, (done, total) => progress.push([done, total]), work)
      expect(read).not.toHaveBeenCalled()
    } finally { read.mockRestore() }
    expect(server.requests).toEqual([])
    const total = content.length * files.length
    expect(progress.at(-1)).toEqual([total, total])
    for (const [name, bytes] of existing) expect(await fs.readFile(join(dir, name))).toEqual(bytes)
    expect(await fs.readFile(join(dir, 'game.001.tmp'))).toEqual(content)
  })

  it('resumes this work’s old private breakpoint without creating a sidecar', async () => {
    const dir = await makeGame()
    const content = Buffer.from('resumable archive payload')
    const server = await startServer(new Map([['/game.zip', content]]))
    const file = packageFile(server, 'game.zip', content)
    const work = gameWorkKey('starrail', '1.0', '2.0', 'update')
    const temporary = temporaryGameFile(dir, work, 'downloads', join(dir, 'game.zip'))
    await writeTemporary(temporary, content.subarray(0, 7))

    expect(await estimatePackageTransfer(dir, [file], work)).toBe(content.length - 7)
    const progress: [number, number][] = []
    await downloadPackages(dir, [file], new AbortController().signal, (done, total) => progress.push([done, total]), work)

    expect(server.requests).toEqual([{ path: '/game.zip', range: 'bytes=7-' }])
    expect(progress).toContainEqual([7, content.length])
    expect(progress.at(-1)).toEqual([content.length, content.length])
    expect(await fs.readFile(join(dir, 'game.zip'))).toEqual(content)
    await expect(fs.stat(temporary)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(fs.stat(join(dir, '.kevin-launcher-update', work, 'identities')))
      .rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each(['adjacent', 'shared'])('trims an oversized %s temporary package and verifies its prefix', async kind => {
    const dir = await makeGame()
    const content = Buffer.from('complete prefix')
    const server = await startServer(new Map())
    const file = packageFile(server, 'game.zip', content)
    const work = gameWorkKey('starrail', '1.0', '2.0', 'update')
    const temporary = kind === 'shared' ? sharedTemporary(dir, 'game.zip', content) : join(dir, 'game.zip.tmp')
    await writeTemporary(temporary, Buffer.concat([content, Buffer.from('extra')]))
    await downloadPackages(dir, [file], new AbortController().signal, () => {}, work)
    expect(server.requests).toEqual([])
    expect(await fs.readFile(join(dir, file.name))).toEqual(content)
    await expect(fs.stat(temporary)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each(['adjacent', 'shared'])('rejects a full-length corrupt %s temporary archive and retries', async kind => {
    const dir = await makeGame()
    const content = Buffer.from('archive bytes to refetch')
    const server = await startServer(new Map([['/game.zip', content]]))
    const file = packageFile(server, 'game.zip', content)
    const work = gameWorkKey('starrail', '1.0', '2.0', 'update')
    const temporary = kind === 'shared' ? sharedTemporary(dir, 'game.zip', content) : join(dir, 'game.zip.tmp')
    await writeTemporary(temporary, Buffer.alloc(content.length, 2))

    expect(await estimatePackageTransfer(dir, [file], work)).toBe(content.length)
    await downloadPackages(dir, [file], new AbortController().signal, () => {}, work)

    expect(server.requests).toEqual([{ path: '/game.zip', range: undefined }])
    expect(await fs.readFile(join(dir, 'game.zip'))).toEqual(content)
    await expect(fs.stat(temporary)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('carries an interrupted .tmp predownload prefix into the formal update', async () => {
    const dir = await makeGame()
    const content = Buffer.from('0123456789abcdef'.repeat(512))
    const split = 4096
    const server = await startServer(new Map([['/game.zip', content]]), { holdFirst: { bytes: split } })
    const file = packageFile(server, 'game.zip', content)
    const preWork = gameWorkKey('starrail', '1.0', '2.0', 'preDownload')
    const updateWork = gameWorkKey('starrail', '1.0', '2.0', 'update')
    const temporary = join(dir, 'game.zip.tmp')

    const controller = new AbortController()
    await expect(downloadPackages(dir, [file], controller.signal, done => {
      if (done > 0) controller.abort()
    }, preWork)).rejects.toThrow()

    const partial = (await fs.stat(temporary)).size
    expect(partial).toBeGreaterThan(0)
    expect(partial).toBeLessThan(content.length)
    expect((await fs.readdir(dirname(temporary))).some(name => name.startsWith('game.zip'))).toBe(true)
    await expect(fs.stat(join(dir, '.kevin-launcher-update', preWork, 'identities')))
      .rejects.toMatchObject({ code: 'ENOENT' })

    expect(await estimatePackageTransfer(dir, [file], updateWork)).toBe(content.length - partial)
    const progress: [number, number][] = []
    await downloadPackages(dir, [file], new AbortController().signal, (done, total) => progress.push([done, total]), updateWork)

    expect(server.requests.at(-1)?.range).toBe(`bytes=${partial}-`)
    expect(progress).toContainEqual([partial, content.length])
    expect(progress.at(-1)).toEqual([content.length, content.length])
    expect(await fs.readFile(join(dir, 'game.zip'))).toEqual(content)
    await expect(fs.stat(temporary)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await fs.readdir(dir)).toContain('game.zip')
  })

  it('resumes a 3.1.5 public archive prefix without requesting the first bytes again', async () => {
    const dir = await makeGame()
    const content = Buffer.from('legacy public archive')
    const server = await startServer(new Map([['/game.zip', content]]))
    const file = packageFile(server, 'game.zip', content)
    const work = gameWorkKey('starrail', '1.0', '2.0', 'update')
    const legacy = sharedTemporary(dir, file.name, content)
    await writeTemporary(legacy, content.subarray(0, 5))
    await downloadPackages(dir, [file], new AbortController().signal, () => {}, work)
    expect(server.requests).toEqual([{ path: '/game.zip', range: 'bytes=5-' }])
    expect(await fs.readFile(join(dir, file.name))).toEqual(content)
    await expect(fs.stat(dirname(legacy))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('does not consume or delete a private breakpoint owned by another operation', async () => {
    const dir = await makeGame()
    const content = Buffer.from('private breakpoint payload')
    const server = await startServer(new Map([['/game.zip', content]]))
    const file = packageFile(server, 'game.zip', content)
    const preWork = gameWorkKey('starrail', '1.0', '2.0', 'preDownload')
    const updateWork = gameWorkKey('starrail', '1.0', '2.0', 'update')
    const preTemporary = temporaryGameFile(dir, preWork, 'downloads', join(dir, 'game.zip'))
    const prefix = content.subarray(0, 8)
    await writeTemporary(preTemporary, prefix)

    expect(await estimatePackageTransfer(dir, [file], updateWork)).toBe(content.length)
    await downloadPackages(dir, [file], new AbortController().signal, () => {}, updateWork)

    expect(server.requests).toEqual([{ path: '/game.zip', range: undefined }])
    expect(await fs.readFile(join(dir, 'game.zip'))).toEqual(content)
    expect(await fs.readFile(preTemporary)).toEqual(prefix)
  })

  it('keeps same-named archives with different content identities separate', async () => {
    const dir = await makeGame()
    const first = Buffer.from('first archive payload')
    const second = Buffer.from('second archive payload')
    const server = await startServer(new Map([['/game.zip', second]]))
    const file = packageFile(server, 'game.zip', second)
    const work = gameWorkKey('starrail', '1.0', '2.0', 'update')
    const firstTemporary = sharedTemporary(dir, 'game.zip', first)
    await writeTemporary(firstTemporary, first.subarray(0, 5))

    expect(await estimatePackageTransfer(dir, [file], work)).toBe(second.length)
    await downloadPackages(dir, [file], new AbortController().signal, () => {}, work)

    expect(server.requests).toEqual([{ path: '/game.zip', range: undefined }])
    expect(await fs.readFile(join(dir, 'game.zip'))).toEqual(second)
    expect(await fs.readFile(firstTemporary)).toEqual(first.subarray(0, 5))
  })

  it('reports full remaining bytes and progress when the server ignores Range', async () => {
    const dir = await makeGame()
    const content = Buffer.from('0123456789abcdef'.repeat(256))
    const split = 37
    const server = await startServer(new Map([['/game.zip', content]]), { ignoreRange: true })
    const file = packageFile(server, 'game.zip', content)
    const work = gameWorkKey('starrail', '1.0', '2.0', 'update')
    const temporary = temporaryGameFile(dir, work, 'downloads', join(dir, 'game.zip'))
    await writeTemporary(temporary, content.subarray(0, split))

    expect(await estimatePackageTransfer(dir, [file], work)).toBe(content.length - split)
    const progress: [number, number][] = []
    await downloadPackages(dir, [file], new AbortController().signal, (done, total) => progress.push([done, total]), work)

    expect(server.requests).toEqual([{ path: '/game.zip', range: `bytes=${split}-` }])
    expect(progress.at(-1)).toEqual([content.length, content.length])
    expect(await fs.readFile(join(dir, 'game.zip'))).toEqual(content)
  })

  it('clears progress and re-downloads the whole archive after a hash failure', async () => {
    const dir = await makeGame()
    const content = Buffer.from('0123456789abcdef'.repeat(256))
    const split = 41
    const wrong = Buffer.alloc(content.length, 9)
    const server = await startServer(new Map([['/game.zip', [wrong, content]]]))
    const file = packageFile(server, 'game.zip', content)
    const work = gameWorkKey('starrail', '1.0', '2.0', 'update')
    const temporary = temporaryGameFile(dir, work, 'downloads', join(dir, 'game.zip'))
    await writeTemporary(temporary, content.subarray(0, split))

    const progress: [number, number][] = []
    await downloadPackages(dir, [file], new AbortController().signal, (done, total) => progress.push([done, total]), work)

    expect(server.requests[0]).toEqual({ path: '/game.zip', range: `bytes=${split}-` })
    expect(server.requests[1]).toEqual({ path: '/game.zip', range: undefined })
    expect(progress.some(([done, total]) => done === 0 && total === content.length)).toBe(true)
    expect(progress.at(-1)).toEqual([content.length, content.length])
    expect(await fs.readFile(join(dir, 'game.zip'))).toEqual(content)
  }, 15_000)

  it('still re-downloads only the files that final verification finds missing', async () => {
    const dir = await makeGame()
    const present = Buffer.from('already valid')
    const missing = Buffer.from('verification fallback')
    const server = await startServer(new Map([['/missing.bin', missing]]))
    const files = [
      { ...packageFile(server, 'present.bin', present), name: 'present.bin' },
      { ...packageFile(server, 'missing.bin', missing), name: 'missing.bin' }
    ]
    await fs.writeFile(join(dir, 'present.bin'), present)
    const work = gameWorkKey('starrail', '1.0', '2.0', 'update')
    const progress: [number, number][] = []

    await verifyUpdatedPackages(dir, files, new AbortController().signal, (done, total) => progress.push([done, total]), work)

    expect(server.requests).toEqual([{ path: '/missing.bin', range: undefined }])
    expect(progress.at(-1)).toEqual([missing.length, missing.length])
    expect(await fs.readFile(join(dir, 'missing.bin'))).toEqual(missing)
  })

  it('resumes FILE repair without restarting verification after parking the manifest', async () => {
    const dir = await makeGame()
    const present = Buffer.from('valid')
    const missing = Buffer.from('0123456789abcdef'.repeat(512))
    const server = await startServer(new Map([['/missing.bin', missing]]), { holdFirst: { bytes: 4096 } })
    const files = [packageFile(server, 'present.bin', present), packageFile(server, 'missing.bin', missing)]
    const work = gameWorkKey('starrail', '1.0', '2.0', 'update')
    await fs.writeFile(join(dir, 'present.bin'), present)
    const phases: string[] = []
    const activity = { phase(_message: string, phase: string) { phases.push(phase) }, progress() {} }
    const state = { verified: new Set<string>() }
    const controller = new AbortController()
    await expect(verifyUpdatedPackages(dir, files, controller.signal, done => {
      if (done > 0) controller.abort()
    }, work, activity, 1, state)).rejects.toThrow()

    // Reloaded manifest objects have new identities, potentially in a different order.
    await verifyUpdatedPackages(dir, structuredClone(files).reverse(), new AbortController().signal,
      () => {}, work, activity, 1, state)
    expect(phases).toEqual(['checking', 'downloading', 'downloading'])
    expect(server.requests).toEqual([
      { path: '/missing.bin', range: undefined }, { path: '/missing.bin', range: 'bytes=4096-' }
    ])
    expect(await fs.readFile(join(dir, 'missing.bin'))).toEqual(missing)
  })

  it('keeps final loose-file verification out of the shared package staging', async () => {
    const dir = await makeGame()
    const content = Buffer.from('loose file bytes')
    const server = await startServer(new Map([['/missing.bin', content]]))
    const file = { ...packageFile(server, 'missing.bin', content), name: 'missing.bin' }
    const work = gameWorkKey('starrail', '1.0', '2.0', 'update')
    const shared = sharedTemporary(dir, 'missing.bin', content)
    await writeTemporary(shared, content)

    const progress: [number, number][] = []
    await verifyUpdatedPackages(dir, [file], new AbortController().signal, (done, total) => progress.push([done, total]), work)

    expect(server.requests).toEqual([{ path: '/missing.bin', range: undefined }])
    expect(progress.at(-1)).toEqual([content.length, content.length])
    expect(await fs.readFile(join(dir, 'missing.bin'))).toEqual(content)
    expect(await fs.readFile(shared)).toEqual(content)
  })

  it.each([0, 5])('resumes components at byte %i of the named archive and ignores shared staging', async start => {
    const dir = await makeGame()
    const content = Buffer.from('wpf package bytes')
    const server = await startServer(new Map([['/wpf.zip', content]]))
    const shared = sharedTemporary(dir, 'wpf.zip', content)
    if (start) await fs.writeFile(join(dir, 'wpf.zip'), content.subarray(0, start))
    await writeTemporary(shared, content)
    const wpf = { ...packageFile(server, 'wpf.zip', content), version: '7' }
    const ini = new Map<string, string>()

    const steps = componentSteps(dir, ini, { wpf, sdk: null, plugins: [], deprecated: [] })
    expect(steps).toHaveLength(1)
    await steps[0]({ signal: new AbortController().signal, progress: () => {}, phase: () => {} })

    expect(server.requests).toEqual([{ path: '/wpf.zip', range: start ? `bytes=${start}-` : undefined }])
    await expect(fs.stat(join(dir, 'wpf.zip'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(ini.get('wpf_version')).toBe('7')
    expect(await fs.readFile(shared)).toEqual(content)
    expect(componentSteps(dir, new Map(), { wpf: null, sdk: null, plugins: [], deprecated: [] })).toEqual([])
  })

  it('accepts an optional cancellation signal for estimates', async () => {
    const dir = await makeGame()
    const content = Buffer.from('estimate only')
    const server = await startServer(new Map([['/game.zip', content]]))
    const file = packageFile(server, 'game.zip', content)
    const work = gameWorkKey('starrail', '1.0', '2.0', 'update')
    const controller = new AbortController()
    controller.abort()

    await expect(estimatePackageTransfer(dir, [file], work, controller.signal)).rejects.toThrow()
    expect(server.requests).toEqual([])
  })
})
