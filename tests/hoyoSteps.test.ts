import { expect, it } from 'vitest'
import { promises as fs } from 'fs'
import { createHash } from 'crypto'
import { join, resolve } from 'path'
import { availableParallelism, tmpdir } from 'os'
import { build } from 'esbuild'
import * as zlib from 'zlib'
import { forEachResource, HoYoSteps, resourceProgress, storageConcurrency } from '../src/main/update/hoyoSchedule'
import { HoYoWorker, HoYoWorkerStopped, type SophonSetup } from '../src/main/update/hoyoWorker'
import { fields } from '../src/main/update/sophonProto'
import { hoyoPortBudget } from '../src/main/update/hoyoNetwork'
import { gameWorkKey } from '../src/main/update/hoyoTemp'
import { runTaskProcess } from '../src/main/services/taskProcess'
import { startHoyoHttpFixture } from './fixtures/hoyoHttpFixture'

const md5 = (bytes: Buffer) => createHash('md5').update(bytes).digest('hex')
const silent = { phase() {}, progress() {} }

it('replaces a temporary slice count with the output size without leaving an inflated total', () => {
  const events: number[][] = []
  const report = resourceProgress(7, (...counts) => events.push(counts))
  report('patched.bin', 28)
  report('patched.bin', 7)
  expect(events).toEqual([[28, 28], [7, 7]])
})

it('uses separate hard-disk limits for downloads and patches, and CPU parallelism otherwise', async () => {
  const cpu = availableParallelism()
  for (const penalty of [null, false]) {
    expect(storageConcurrency(penalty)).toEqual({ download: cpu, patch: cpu })
  }
  const disk = storageConcurrency(true)
  for (const [limit, wanted] of [[disk.download, 2], [disk.patch, 1]]) {
    let active = 0, peak = 0
    await forEachResource([1, 2, 3, 4], new AbortController().signal, async () => {
      peak = Math.max(peak, ++active)
      await Promise.resolve()
      active--
    }, true, limit)
    expect(peak).toBe(wanted)
  }
})

it('resumes at the interrupted step and retains completed steps until the final check', async () => {
  const calls: string[] = []
  const first = new AbortController()
  const steps = new HoYoSteps([
    async () => { calls.push('prepare') },
    async ({ signal }) => {
      calls.push('sdk')
      if (calls.filter(x => x === 'sdk').length === 1) first.abort()
      signal.throwIfAborted()
    },
    async () => { calls.push('ini') }
  ], async () => { calls.push('close') })
  await expect(steps.run({ ...silent, signal: first.signal })).rejects.toThrow()
  expect(calls).toEqual(['prepare', 'sdk'])
  await steps.run({ ...silent, signal: new AbortController().signal })
  await steps.close()
  expect(calls).toEqual(['prepare', 'sdk', 'sdk', 'ini', 'close'])
})

it('reports a fatal worker exit separately from a retryable command failure', async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'kl-worker-exit-'))
  const script = join(dir, 'crash.cjs')
  await fs.writeFile(script, [
    "const { parentPort } = require('node:worker_threads')",
    "parentPort.on('message', ({type}) => {",
    "  if (type === 'verify') process.exit(19)",
    "  parentPort.postMessage({type: 'error', message: 'fixture transfer failed'})",
    "})"
  ].join('\n'))
  const worker = new HoYoWorker(script), ctx = { ...silent, signal: new AbortController().signal }
  try {
    const retryable = await worker.run({ type: 'update' }, ctx).catch(error => error)
    expect(retryable).toBeInstanceOf(Error)
    expect(retryable.message).toBe('fixture transfer failed')
    expect(retryable).not.toBeInstanceOf(HoYoWorkerStopped)
    await expect(worker.run({ type: 'verify' }, ctx)).rejects.toBeInstanceOf(HoYoWorkerStopped)
    await expect(worker.run({ type: 'update' }, ctx)).rejects.toBeInstanceOf(HoYoWorkerStopped)
  } finally {
    await worker.close()
    await fs.rm(dir, { recursive: true, force: true })
  }
})

it('rejects truncated manifest fields while skipping unknown fixed-width metadata', () => {
  expect(() => [...fields(Buffer.from([10, 4, 1]))]).toThrow(/protobuf/)
  expect(() => [...fields(Buffer.from([0x80]))]).toThrow(/protobuf/)
  expect([...fields(Buffer.from([13, 0, 0, 0, 0, 16, 2]))]).toEqual([{ field: 2, wire: 0, num: 2n }])
})

const patchReader = resolve('out/native/KevinPatch.exe')

it.skipIf(process.platform !== 'win32')('bounds the first, middle and last patches and rejects overreads', async () => {
  const root = await fs.mkdtemp(join(tmpdir(), 'kl-hdiff-'))
  const base = join(root, '原 文件')
  const blob = join(root, '归档')
  const output = join(root, '新 文件')
  const patch = (value: string) => Buffer.concat([Buffer.from('HDIFF13&\0'),
    Buffer.from([7, 3, 0, 0, 0, 1, 0, 0, 0, 7, 0, 6]), Buffer.from(value)])
  const labels = ['first!!', 'middle!', 'last!!!']
  const size = patch(labels[0]).length
  const archive = Buffer.concat(labels.map(patch))
  const apply = (...bounds: number[]) => runTaskProcess(patchReader, [base, blob, output, ...bounds.map(String)])
  try {
    await fs.writeFile(base, 'old')
    await fs.writeFile(blob, archive)
    for (const [i, label] of labels.entries()) {
      await apply(i * size, size)
      expect(await fs.readFile(output, 'utf8')).toBe(label)
      await fs.unlink(output)
    }
    for (const [offset, length] of [[0, size - 1], [size, size - 1], [2 * size, size + 1], [0, 0], [-1, size]]) {
      await expect(apply(offset, length)).rejects.toThrow()
      await fs.rm(output, { force: true })
    }
    expect(await fs.readFile(blob)).toEqual(archive)
    expect(await fs.readFile(base, 'utf8')).toBe('old')
    await fs.writeFile(blob, patch('single!'))
    await apply()
    expect(await fs.readFile(output, 'utf8')).toBe('single!')
    await fs.unlink(output)
    // One three-byte cover copied from the base, followed by four literal bytes.
    const delta = Buffer.concat([Buffer.from('HDIFF13&\0'),
      Buffer.from([7, 3, 1, 3, 0, 1, 0, 0, 0, 4, 0, 0, 0, 3, 6]), Buffer.from('new!')])
    await fs.writeFile(blob, Buffer.concat([archive, delta, archive]))
    await apply(archive.length, delta.length)
    expect(await fs.readFile(output, 'utf8')).toBe('oldnew!')
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

it.skipIf(process.platform !== 'win32' || typeof zlib.zstdCompressSync !== 'function').each(['original', 'empty-base-zstd'])(
  'resumes predownload and applies a real HDIFF13 in a fresh worker (%s)', async format => {
  const root = await fs.mkdtemp(join(tmpdir(), 'kl-worker-'))
  const fixture = await startHoyoHttpFixture()
  let worker: HoYoWorker | undefined
  const ports = new BigUint64Array(hoyoPortBudget)
  const old = Atomics.exchange(ports, 0, (BigInt(Date.now() + 60_000) << 4n) + 10n)
  try {
    const script = join(root, 'sophon-worker.mjs')
    await build({ entryPoints: ['src/main/workers/sophonWorker.ts'], outfile: script, format: 'esm', platform: 'node', bundle: true,
      alias: { '@shared': resolve('src/shared') }, external: ['electron', 'node:sqlite'], logLevel: 'silent' })
    // Exercise Unicode and extended-length paths in the actual native reader.
    const game = join(await fs.realpath(root),
      '中文 空格 目录 ' + '测试'.repeat(30),
      '游戏 安装 路径 ' + '长目录'.repeat(25),
      '补丁 验证 目录 ' + '深路径'.repeat(32))
    await fs.mkdir(game, { recursive: true })
    const source = Buffer.from('old'), output = Buffer.from('changed')
    // A hand-encoded literal HDIFF13. The single RLE instruction describes unmodified literal output bytes.
    const noBase = format === 'empty-base-zstd'
    const literal = noBase ? zlib.zstdCompressSync(output) : output
    const diff = Buffer.concat([Buffer.from(noBase ? 'HDIFF13&zstd\0' : 'HDIFF13&\0'),
      Buffer.from([7, noBase ? 0 : 3, 0, 0, 0, 1, 0, 0, 0, 7, noBase ? literal.length : 0, 6]), literal])
    const blob = Buffer.concat([Buffer.from([9,8]), diff, Buffer.from('unrelated next entry')])
    const uint = (n: number): Buffer => n < 128 ? Buffer.from([n]) : Buffer.concat([Buffer.from([(n & 127) | 128]), uint(n >>> 7)])
    const num = (tag: number, n: number) => Buffer.concat([uint(tag * 8), uint(n)])
    const data = (tag: number, bytes: Buffer | string) => { const b = Buffer.from(bytes); return Buffer.concat([uint(tag * 8 + 2), uint(b.length), b]) }
    const delta = Buffer.concat([data(1, 'blob'), num(4, blob.length), data(5, md5(blob)), num(6, 2), num(7, diff.length),
      ...(noBase ? [] : [data(8, 'previous.bin'), num(9, source.length), data(10, md5(source))])])
    const item = Buffer.concat([data(1, 'patched.bin'), num(2, output.length), data(3, md5(output)), data(4, Buffer.concat([data(1, '1.0'), data(2, delta)]))])
    const manifest = Buffer.concat([data(1, item), num(3, 2)])
    fixture.route('/manifest', { body: manifest })
    fixture.route('/blob', { body: blob, interrupt: { after: 9, mode: 'wait' } }, { body: blob })
    const work = gameWorkKey('test', '1.0', '2.0', 'preDownload')
    const setup: SophonSetup = {
      launcherVersion: '2.0.5', gameId: 'test', userData: join(root, 'user'), dir: game, version: '1.0', predownload: true,
      patchReader, blacklist: [], work, plan: {
        kind: 'patch', mainBuild: { buildId: 'm', tag: '2.0', categories: [] },
        patch: { patchId: 'p', tag: '2.0', categories: [{ categoryId: 'game', matchingField: 'game', manifestId: 'manifest',
          manifestMd5: md5(manifest), manifestSize: manifest.length, manifestCompression: 0, manifestSuffix: '', manifestUrlPrefix: fixture.url,
          diffUrlPrefix: fixture.url, diffCompression: 0, diffSuffix: '', versions: {} }] }
      }
    }
    const ctx = { ...silent, signal: new AbortController().signal }
    worker = new HoYoWorker(script)
    await worker.run({ type: 'prepare', setup }, ctx)
    const controller = new AbortController()
    await expect(worker.run({ type: 'update' }, { ...silent, signal: controller.signal, progress(n) { if (n >= 9) controller.abort() } })).rejects.toThrow()
    expect((await fs.stat(join(game, 'ldiff', 'blob.tmp'))).size).toBe(9)
    const resumed: [number, number, number?][] = []
    await worker.run({ type: 'update' }, {
      ...ctx, progress(done, total, _fraction, received) { resumed.push([done, total, received]) }
    })
    expect(resumed.at(-1)).toEqual([blob.length, blob.length, blob.length - 9])
    await worker.close()
    await fs.writeFile(join(game, 'previous.bin'), source)
    const donor = join(root, 'existing hard link')
    await fs.writeFile(donor, 'unrelated')
    await fs.link(donor, join(game, 'patched.bin.tmp'))
    await fs.link(donor, join(game, 'ldiff', 'blob_2'))
    const foreign = join(game, 'ldiff', 'foreign.tmp')
    const next = join(game, 'ldiff', 'next-version-blob')
    await fs.writeFile(foreign, 'third-party data')
    await fs.writeFile(next, 'next version')
    await fs.mkdir(join(game, 'chunk'), { recursive: true })
    await fs.writeFile(join(game, 'chunk', 'extra'), 'older chunk')
    expect(await fs.readFile(join(game, 'ldiff', 'blob'))).toEqual(blob)
    worker = new HoYoWorker(script)
    const update = { ...setup, predownload: false, work: gameWorkKey('test', '1.0', '2.0', 'update') }
    if (!noBase) {
      await worker.run({ type: 'prepare', setup: { ...update, patchReader: join(root, 'missing.exe') } }, ctx)
      await expect(worker.run({ type: 'update' }, ctx)).rejects.toThrow()
      await worker.close()
      expect(await fs.readFile(join(game, 'ldiff', 'blob'))).toEqual(blob)
      expect(await fs.readFile(join(game, 'chunk', 'extra'), 'utf8')).toBe('older chunk')
      expect(await fs.readFile(join(game, 'previous.bin'))).toEqual(source)
      worker = new HoYoWorker(script)
    }
    await worker.run({ type: 'prepare', setup: update }, ctx)
    const stages: string[] = []
    const applied: [number, number, number?][] = []
    const receiver = {
      ...ctx,
      phase(message: string, phase: string) { stages.push(phase + '/' + message) },
      progress(done: number, total: number, fraction?: number) { applied.push([done, total, fraction]) }
    }
    await worker.run({ type: 'update' }, receiver)
    expect(applied.at(-1)).toEqual([output.length, output.length, undefined])
    await expect(fs.stat(join(game, '.kevin-launcher-update', update.work, 'patch-slices')))
      .rejects.toMatchObject({ code: 'ENOENT' })
    // Both entire cache trees are cleared on update completion, before verification.
    for (const name of ['chunk', 'ldiff']) await expect(fs.stat(join(game, name))).rejects.toMatchObject({ code: 'ENOENT' })
    await worker.run({ type: 'verify' }, receiver)
    expect(stages).toEqual(['extracting/正在应用游戏补丁…', 'checking/正在清理旧版本文件…', 'checking/正在校验更新文件…'])
    expect(await fs.readFile(join(game, 'patched.bin'))).toEqual(output)
    expect(await fs.readFile(donor, 'utf8')).toBe('unrelated')
    if (noBase) expect(await fs.readFile(join(game, 'previous.bin'))).toEqual(source)
    else await expect(fs.stat(join(game, 'previous.bin'))).rejects.toThrow()
    expect(fixture.requests.filter(r => r.path === '/blob').map(r => r.range)).toEqual([null, 'bytes=9-'])
  } finally {
    Atomics.store(ports, 0, old)
    await worker?.close()
    await fixture.close()
    await fs.rm(root, { recursive: true, force: true })
  }
}, 20_000)
