import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as taskProcess from '../src/main/services/taskProcess'
import { createServer, type Server } from 'node:http'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  estimatePatchTransfer,
  runSophonPatch,
  type PatchBuild,
  type PatchCategory
} from '../src/main/update/sophonPatch'
import { hoyoPortBudget } from '../src/main/update/hoyoNetwork'
import { temporaryGameFile } from '../src/main/update/hoyoTemp'

const md5 = (data: Buffer): string => createHash('md5').update(data).digest('hex')

// Minimal proto3 writer for the patch manifest fields read by sophonPatch.ts.

function vint(value: number): Buffer {
  const out: number[] = []
  let v = value >>> 0
  while (v > 0x7f) {
    out.push((v & 0x7f) | 0x80)
    v >>>= 7
  }
  out.push(v)
  return Buffer.from(out)
}
const tag = (field: number, wire: number): Buffer => vint((field << 3) | wire)
const fBytes = (field: number, data: Buffer | string): Buffer => {
  const value = Buffer.from(data)
  return Buffer.concat([tag(field, 2), vint(value.length), value])
}
const fNum = (field: number, value: number): Buffer => Buffer.concat([tag(field, 0), vint(value)])

interface SourceSpec {
  name: string
  content: Buffer
  md5?: string
}

interface PatchSpec {
  patchName: string
  blob: Buffer
  target: string
  content: Buffer
  offset: number
  length: number
  targetMd5?: string
  source?: SourceSpec
}

function chunkFor(spec: PatchSpec) {
  return {
    patchName: spec.patchName,
    patchFileSize: spec.blob.length,
    patchFileMd5: md5(spec.blob),
    patchOffset: spec.offset,
    patchLength: spec.length,
    originalFileName: spec.source?.name ?? '',
    originalFileLength: spec.source?.content.length ?? 0,
    originalFileMd5: spec.source ? (spec.source.md5 ?? md5(spec.source.content)) : ''
  }
}

function assetFor(spec: PatchSpec) {
  return {
    assetName: spec.target,
    size: spec.content.length,
    md5: spec.targetMd5 ?? md5(spec.content),
    infos: [{ versionTag: '1.0', chunk: chunkFor(spec) }]
  }
}

function encodeChunk(chunk: ReturnType<typeof chunkFor>): Buffer {
  const parts = [
    fBytes(1, chunk.patchName),
    fNum(4, chunk.patchFileSize),
    fBytes(5, chunk.patchFileMd5),
    fNum(6, chunk.patchOffset),
    fNum(7, chunk.patchLength)
  ]
  if (chunk.originalFileName) {
    parts.push(fBytes(8, chunk.originalFileName), fNum(9, chunk.originalFileLength), fBytes(10, chunk.originalFileMd5))
  }
  return Buffer.concat(parts)
}

function encodePatchAsset(spec: PatchSpec): Buffer {
  return Buffer.concat([
    fBytes(1, spec.target),
    fNum(2, spec.content.length),
    fBytes(3, spec.targetMd5 ?? md5(spec.content)),
    fBytes(4, Buffer.concat([fBytes(1, '1.0'), fBytes(2, encodeChunk(chunkFor(spec)))]))
  ])
}

function encodeManifest(specs: PatchSpec[], deletes: string[]): Buffer {
  const parts: Buffer[] = [fNum(3, 1)]
  for (const spec of specs) parts.push(fBytes(1, encodePatchAsset(spec)))
  for (const file of deletes) {
    const fileEntry = fBytes(1, file)
    const entry = fBytes(1, fileEntry)
    parts.push(fBytes(2, Buffer.concat([fBytes(1, '1.0'), fBytes(2, entry)])))
  }
  return Buffer.concat(parts)
}

let baseUrl = ''
let server: Server
let manifest: Buffer = Buffer.alloc(0)
let blobs = new Map<string, Buffer>()
let requests: { name: string; range?: string }[] = []
let failures = new Map<string, number>()
let manifestRequests = 0

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = decodeURIComponent(req.url ?? '')
    if (url.startsWith('/manifest/')) {
      manifestRequests++
      res.end(manifest)
      return
    }
    if (url.startsWith('/diff/')) {
      const name = url.slice('/diff/'.length)
      requests.push({ name, range: req.headers.range })
      const remaining = failures.get(name) ?? 0
      if (remaining > 0) {
        failures.set(name, remaining - 1)
        res.statusCode = 500
        res.end('temporary failure')
        return
      }
      const body = blobs.get(name)
      if (!body) {
        res.statusCode = 404
        res.end('missing')
        return
      }
      const range = req.headers.range
      if (range) {
        const match = /^bytes=(\d+)-(\d+)$/.exec(range)
        if (!match) {
          res.statusCode = 416
          res.end()
          return
        }
        const start = Number(match[1])
        const end = Number(match[2])
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${body.length}`,
          'Content-Length': end - start + 1
        })
        res.end(body.subarray(start, end + 1))
        return
      }
      res.end(body)
      return
    }
    res.statusCode = 404
    res.end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (typeof address === 'object' && address) baseUrl = `http://127.0.0.1:${address.port}`
})

afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()))
})

beforeEach(() => {
  Atomics.store(new BigUint64Array(hoyoPortBudget), 0, (BigInt(Date.now() + 60_000) << 4n) + 10n)
  manifest = Buffer.alloc(0)
  blobs = new Map()
  requests = []
  failures = new Map()
  manifestRequests = 0
})

const temporaryDirs = new Set<string>()
afterEach(async () => {
  await Promise.all([...temporaryDirs].map(dir => fs.rm(dir, { recursive: true, force: true })))
  temporaryDirs.clear()
})

async function tmpDir(): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'sophon-reuse-')))
  temporaryDirs.add(dir)
  return dir
}

/**
 * These assertions describe Windows' case-insensitive view of one file. A
 * case-sensitive host cannot write `zenlesszonezero_data/...` when the tree was
 * created as `ZenlessZoneZero_Data`, so create the parent chain for the exact
 * recorded name. The normalization checks then still exercise the same logical
 * paths on both hosts instead of requiring the host to alias case variants.
 */
async function writeGameFixture(dir: string, name: string, content: Buffer | string): Promise<void> {
  const path = join(dir, name)
  await fs.mkdir(dirname(path), { recursive: true })
  await fs.writeFile(path, content)
}

function setup(specs: PatchSpec[], deletes: string[] = []) {
  manifest = encodeManifest(specs, deletes)
  for (const spec of specs) {
    const known = blobs.get(spec.patchName)
    if (known && !known.equals(spec.blob)) throw new Error('test fixture reuses one patch name for different blobs')
    blobs.set(spec.patchName, spec.blob)
  }
  const category: PatchCategory = {
    categoryId: 'game',
    matchingField: 'game',
    manifestId: `manifest-${Math.random()}`,
    manifestUrlPrefix: `${baseUrl}/manifest`,
    manifestCompression: 0,
    manifestSuffix: '',
    manifestMd5: md5(manifest),
    manifestSize: manifest.length,
    diffUrlPrefix: `${baseUrl}/diff`,
    diffCompression: 0,
    diffSuffix: '',
    versions: {}
  }
  const build: PatchBuild = { patchId: 'patch', tag: '2.0', categories: [category] }
  const prepared = {
    tasks: specs.map(spec => ({ category, asset: assetFor(spec), chunk: chunkFor(spec), mode: 1 })),
    deletes
  }
  return { build, prepared }
}

const signal = new AbortController().signal
const noop = (): void => {}

describe('LDIFF reconvergence plan', () => {
  it('passes a shared archive to the decoder without writing even a transient patch copy', async () => {
    const dir = await tmpDir()
    const blob = Buffer.from('oneTWOTHREE')
    const archive = join(dir, 'ldiff', 'bundle')
    const work = 'a'.repeat(64)
    await fs.mkdir(dirname(archive), { recursive: true })
    await fs.writeFile(archive, blob)
    const specs = [0, 3, 6].map((offset, i) => ({
      patchName: 'bundle', blob, offset, length: i === 2 ? 5 : 3,
      target: 'target-' + i, content: Buffer.from('data-' + i),
      source: { name: 'base-' + i, content: Buffer.from('old-' + i) }
    }))
    for (const { source } of specs) await fs.writeFile(join(dir, source.name), source.content)
    const { build, prepared } = setup(specs)
    const patch = vi.spyOn(taskProcess, 'runTaskProcess').mockImplementation(async (exe, args) => {
      const item = specs.find(s => join(dir, s.source.name) === args[0])!
      expect(exe).toBe('reader')
      expect(args).toEqual([join(dir, item.source.name), archive, join(dir, item.target + '.tmp'),
        String(item.offset), String(item.length)])
      await expect(fs.stat(join(dir, '.kevin-launcher-update', work, 'patch-slices')))
        .rejects.toMatchObject({ code: 'ENOENT' })
      expect(await fs.readdir(dirname(archive))).toEqual(['bundle'])
      await fs.writeFile(args[2], item.content)
    })
    try {
      await runSophonPatch(build, '1.0', dir, false, 'reader', [], noop, signal, undefined, prepared, new Set(), work)
      expect(patch).toHaveBeenCalledTimes(3)
      expect(await fs.readFile(archive)).toEqual(blob)
      expect(requests).toEqual([])
      for (const item of specs) expect(await fs.readFile(join(dir, item.target))).toEqual(item.content)
    } finally {
      patch.mockRestore()
    }
  })

  it('reports only numeric byte counts, weighting completed patch targets by output size', async () => {
    const dir = await tmpDir()
    const blob = Buffer.from('AB')
    const first = { patchName: 'bundle', blob, target: 'one.bin', content: Buffer.from('12'), offset: 0, length: 1 }
    const second = { ...first, target: 'two.bin', content: Buffer.from('345678'), offset: 1 }
    const { build, prepared } = setup([first, second])
    const progress = vi.fn()
    await runSophonPatch(build, '1.0', dir, false, '', [], progress, signal, undefined, prepared,
      new Set([first.target, second.target]), undefined, 1)
    expect(progress.mock.calls).toEqual([[2, 8], [8, 8]])
  })

  it('uses patch bytes when all output files are empty', async () => {
    const dir = await tmpDir()
    const blob = Buffer.from('patch')
    const asset = { patchName: 'empty', blob, target: 'empty.bin', content: Buffer.alloc(0), offset: 0, length: blob.length }
    const { build, prepared } = setup([asset])
    const progress = vi.fn()
    await runSophonPatch(build, '1.0', dir, false, '', [], progress, signal, undefined, prepared, new Set([asset.target]))
    expect(progress.mock.calls).toEqual([[blob.length, blob.length]])
  })

  it('preloads a listed archive once without checking installed target contents', async () => {
    const blob = Buffer.from('AAAABBBB')
    const dir = await tmpDir()
    const asset = { patchName: 'shared', blob, target: 'a.bin', content: blob.subarray(0, 4), offset: 0, length: 4 }
    const { build, prepared } = setup([asset, { ...asset, target: 'b.bin' }])
    await fs.writeFile(join(dir, 'a.bin'), asset.content)
    await fs.writeFile(join(dir, 'b.bin'), asset.content)
    expect(await estimatePatchTransfer(build, '1.0', dir, [], true, signal)).toBe(blob.length)
    const progress = vi.fn()
    await runSophonPatch(build, '1.0', dir, true, '', [], progress, signal, undefined, prepared)
    expect(progress).toHaveBeenLastCalledWith(blob.length, blob.length)
    expect(requests).toEqual([{ name: 'shared', range: undefined }])
    expect(await fs.readFile(join(dir, 'ldiff', 'shared'))).toEqual(blob)
  })

  it('estimates one shared blob and only the needed update range', async () => {
    const blob = Buffer.from('AAAABBBBCCCC')
    const a: PatchSpec = { patchName: 'shared', blob, target: 'a.bin', content: blob.subarray(0, 4), offset: 0, length: 4 }
    const b: PatchSpec = { patchName: 'shared', blob, target: 'b.bin', content: blob.subarray(4, 8), offset: 4, length: 4 }
    const dir = await tmpDir()
    await fs.writeFile(join(dir, 'a.bin'), a.content)
    const { build, prepared } = setup([a, b])

    expect(await estimatePatchTransfer(build, '1.0', dir, [], true, signal)).toBe(blob.length)
    expect(await estimatePatchTransfer(build, '1.0', dir, [], false, signal)).toBe(4)
    await expect(fs.stat(join(dir, 'ldiff'))).rejects.toMatchObject({ code: 'ENOENT' })

    await runSophonPatch(build, '1.0', dir, false, '', [], noop, signal, undefined, prepared)
    expect(await fs.readFile(join(dir, 'b.bin'))).toEqual(b.content)
    expect(requests).toEqual([{ name: 'shared', range: 'bytes=4-7' }])
  })

  it('caches a shared blob once when only one served target is cold, then updates from that cache', async () => {
    const blob = Buffer.from('AAAABBBBCCCC')
    const a: PatchSpec = { patchName: 'shared', blob, target: 'a.bin', content: blob.subarray(0, 4), offset: 0, length: 4 }
    const b: PatchSpec = { patchName: 'shared', blob, target: 'b.bin', content: blob.subarray(4, 8), offset: 4, length: 4 }
    const dir = await tmpDir()
    await fs.writeFile(join(dir, 'a.bin'), a.content)
    const { build, prepared } = setup([a, b])

    await runSophonPatch(build, '1.0', dir, true, '', [], noop, signal, undefined, prepared)
    expect(await fs.readFile(join(dir, 'ldiff', 'shared'))).toEqual(blob)
    expect(requests).toEqual([{ name: 'shared', range: undefined }])
    await expect(fs.stat(join(dir, 'b.bin'))).rejects.toMatchObject({ code: 'ENOENT' })

    expect(await estimatePatchTransfer(build, '1.0', dir, [], true, signal)).toBe(0)
    expect(await estimatePatchTransfer(build, '1.0', dir, [], false, signal)).toBe(0)
    await runSophonPatch(build, '1.0', dir, false, '', [], noop, signal, undefined, prepared)
    expect(await fs.readFile(join(dir, 'b.bin'))).toEqual(b.content)
    expect(requests).toHaveLength(1)
  })

  it('does not reuse a same-length corrupt ldiff cache', async () => {
    const blob = Buffer.from('AAAABBBBCCCC')
    const a: PatchSpec = { patchName: 'shared', blob, target: 'a.bin', content: blob.subarray(0, 4), offset: 0, length: 4 }
    const b: PatchSpec = { patchName: 'shared', blob, target: 'b.bin', content: blob.subarray(4, 8), offset: 4, length: 4 }
    const dir = await tmpDir()
    await fs.writeFile(join(dir, 'a.bin'), a.content)
    await fs.mkdir(join(dir, 'ldiff'))
    await fs.writeFile(join(dir, 'ldiff', 'shared'), Buffer.alloc(blob.length, 0x58))
    const { build, prepared } = setup([a, b])

    expect(await estimatePatchTransfer(build, '1.0', dir, [], true, signal)).toBe(blob.length)
    expect(await estimatePatchTransfer(build, '1.0', dir, [], false, signal)).toBe(4)
    await runSophonPatch(build, '1.0', dir, false, '', [], noop, signal, undefined, prepared)
    expect(await fs.readFile(join(dir, 'b.bin'))).toEqual(b.content)
    expect(requests).toEqual([{ name: 'shared', range: 'bytes=4-7' }])
  })

  it('repairs a same-length corrupt ldiff cache during predownload', async () => {
    const blob = Buffer.from('AAAABBBB')
    const b: PatchSpec = { patchName: 'shared', blob, target: 'b.bin', content: blob.subarray(0, 4), offset: 0, length: 4 }
    const dir = await tmpDir()
    await fs.mkdir(join(dir, 'ldiff'))
    await fs.writeFile(join(dir, 'ldiff', 'shared'), Buffer.alloc(blob.length, 0x58))
    const { build, prepared } = setup([b])

    expect(await estimatePatchTransfer(build, '1.0', dir, [], true, signal)).toBe(blob.length)
    await runSophonPatch(build, '1.0', dir, true, '', [], noop, signal, undefined, prepared)
    expect(await fs.readFile(join(dir, 'ldiff', 'shared'))).toEqual(blob)
    expect(requests).toEqual([{ name: 'shared', range: undefined }])
  })

  it('does not commit a same-length patch result without a target MD5', async () => {
    const blob = Buffer.from('AAAABBBB')
    const target: PatchSpec = {
      patchName: 'shared', blob, target: 'b.bin', content: blob.subarray(0, 4), offset: 0, length: 4, targetMd5: ''
    }
    const dir = await tmpDir()
    await fs.writeFile(join(dir, 'b.bin'), Buffer.alloc(4, 0x58))
    const { build, prepared } = setup([target])

    expect(await estimatePatchTransfer(build, '1.0', dir, [], false, signal)).toBe(4)
    await runSophonPatch(build, '1.0', dir, false, '', [], noop, signal, undefined, prepared)
    expect(await fs.readFile(join(dir, 'b.bin'))).toEqual(Buffer.alloc(4, 0x58))
    expect(requests).toEqual([{ name: 'shared', range: 'bytes=0-3' }])
  })

  it('resumes a cached slice and does not count its bytes as traffic', async () => {
    const blob = Buffer.from('AAAABBBBCCCC')
    const b: PatchSpec = { patchName: 'shared', blob, target: 'b.bin', content: blob.subarray(4, 8), offset: 4, length: 4 }
    const dir = await tmpDir()
    await fs.mkdir(join(dir, 'ldiff'))
    await fs.writeFile(join(dir, 'ldiff', 'shared_4'), blob.subarray(4, 6))
    const { build, prepared } = setup([b])

    expect(await estimatePatchTransfer(build, '1.0', dir, [], false, signal)).toBe(2)
    await runSophonPatch(build, '1.0', dir, false, '', [], noop, signal, undefined, prepared)
    expect(await fs.readFile(join(dir, 'b.bin'))).toEqual(b.content)
    expect(requests).toEqual([{ name: 'shared', range: 'bytes=6-7' }])
    expect(await fs.readFile(join(dir, 'ldiff', 'shared_4'))).toEqual(blob.subarray(4, 8))
  })

  it('keeps the base on a target MD5 hit, then removes only listed obsolete files', async () => {
    const blob = Buffer.from('AAAABBBB')
    const asset: PatchSpec = {
      patchName: 'shared', blob, target: 'ready.bin', content: blob.subarray(0, 4), offset: 0, length: 4,
      source: { name: 'old.bin', content: Buffer.from('base') }
    }
    const dir = await tmpDir()
    await writeGameFixture(dir, asset.target, asset.content)
    await writeGameFixture(dir, 'old.bin', 'base')
    await writeGameFixture(dir, 'obsolete.bin', 'old')
    const { build, prepared } = setup([asset], ['obsolete.bin'])
    await runSophonPatch(build, '1.0', dir, false, '', [], noop, signal, undefined, prepared)
    expect(await fs.readFile(join(dir, asset.target))).toEqual(asset.content)
    expect(await fs.readFile(join(dir, 'old.bin'), 'utf8')).toBe('base')
    await expect(fs.stat(join(dir, 'obsolete.bin'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(requests).toEqual([])
  })


  it('estimates without creating game files and observes cancellation', async () => {
    const blob = Buffer.from('AAAABBBB')
    const b: PatchSpec = { patchName: 'shared', blob, target: 'b.bin', content: blob.subarray(0, 4), offset: 0, length: 4 }
    const dir = await tmpDir()
    const { build } = setup([b])

    expect(await estimatePatchTransfer(build, '1.0', dir, [], true, signal)).toBe(blob.length)
    expect((await fs.readdir(dir)).includes('ldiff')).toBe(false)
    await expect(estimatePatchTransfer(build, '1.0', dir, [], false, AbortSignal.abort()))
      .rejects.toMatchObject({ name: 'AbortError' })
    expect((await fs.readdir(dir)).includes('ldiff')).toBe(false)
  })

  it('retries the target after the range exhausts its own retries', async () => {
    const blob = Buffer.from('AAAABBBB')
    const b: PatchSpec = { patchName: 'shared', blob, target: 'b.bin', content: blob.subarray(0, 4), offset: 0, length: 4 }
    const dir = await tmpDir()
    const { build, prepared } = setup([b])
    failures.set('shared', 3)

    await runSophonPatch(build, '1.0', dir, false, '', [], noop, signal, undefined, prepared)
    expect(await fs.readFile(join(dir, 'b.bin'))).toEqual(b.content)
    expect(requests.map(request => request.range)).toEqual(Array(4).fill('bytes=0-3'))
  }, 25_000)

  it('leaves a corrupt complete slice to final repair without changing hard-link donors', async () => {
    const blob = Buffer.from('AAAABBBBCCCC')
    const b: PatchSpec = { patchName: 'shared', blob, target: 'b.bin', content: blob.subarray(4, 8), offset: 4, length: 4 }
    const dir = await tmpDir()
    await fs.mkdir(join(dir, 'ldiff'))
    const donor = join(dir, 'third-party-donor')
    await fs.writeFile(donor, 'ZZZZ')
    await fs.link(donor, join(dir, 'ldiff', 'shared_4'))
    const tempDonor = join(dir, 'temporary-donor')
    await fs.writeFile(tempDonor, 'tmp!')
    await fs.link(tempDonor, join(dir, 'b.bin.tmp'))
    const work = 'a'.repeat(64)
    const { build, prepared } = setup([b])

    // A complete legacy slice has no digest: it must not make the estimate zero.
    expect(await estimatePatchTransfer(build, '1.0', dir, [], false, signal, { work })).toBe(4)
    await runSophonPatch(build, '1.0', dir, false, '', [], noop, signal, undefined, prepared, new Set(), work)

    await expect(fs.stat(join(dir, 'b.bin'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(requests).toEqual([])
    expect(await fs.readFile(join(dir, 'ldiff', 'shared_4'), 'utf8')).toBe('ZZZZ')
    expect(await fs.readFile(donor, 'utf8')).toBe('ZZZZ')
    await expect(fs.stat(join(dir, 'b.bin.tmp'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await fs.readFile(tempDonor, 'utf8')).toBe('tmp!')
  })

  it('trusts only the supplied predownload work prefix', async () => {
    const blob = Buffer.from('AAAABBBB')
    const b: PatchSpec = { patchName: 'shared', blob, target: 'b.bin', content: blob.subarray(0, 4), offset: 0, length: 4 }
    const dir = await tmpDir()
    const work = 'b'.repeat(64)
    const { build } = setup([b])
    const temporary = temporaryGameFile(dir, work, 'cache-downloads', join(dir, 'ldiff', 'shared'))
    await fs.mkdir(dirname(temporary), { recursive: true })
    await fs.writeFile(temporary, blob.subarray(0, 3))

    expect(await estimatePatchTransfer(build, '1.0', dir, [], true, signal)).toBe(blob.length)
    expect(await estimatePatchTransfer(build, '1.0', dir, [], true, signal, { work })).toBe(blob.length - 3)
    expect(await estimatePatchTransfer(build, '1.0', dir, [], true, signal, work)).toBe(blob.length - 3)

    await fs.writeFile(temporary, blob)
    expect(await estimatePatchTransfer(build, '1.0', dir, [], true, signal, { work })).toBe(0)
    expect(await estimatePatchTransfer(build, '1.0', dir, [], true, signal)).toBe(blob.length)
  })

  it('never reports a corrupt base as zero and can delegate repair estimation', async () => {
    const blob = Buffer.from('AAAABBBB')
    const b: PatchSpec = {
      patchName: 'shared', blob, target: 'b.bin', content: blob.subarray(0, 4), offset: 0, length: 4,
      source: { name: 'old.bin', content: Buffer.from('good') }
    }
    const dir = await tmpDir()
    await fs.writeFile(join(dir, 'old.bin'), Buffer.from('bad!'))
    const { build } = setup([b])
    const names: string[] = []

    expect(await estimatePatchTransfer(build, '1.0', dir, [], false, signal, {
      onNeedsVerification: targets => names.push(...targets)
    })).toBe(Math.max(1, b.content.length, b.length))
    expect(names).toEqual(['b.bin'])
    expect(await estimatePatchTransfer(build, '1.0', dir, [], false, signal, {
      repair: async () => 3
    })).toBe(3)
  })

  it('removes a bad different-path base without requesting the patch and continues cleanup', async () => {
    const blob = Buffer.from('AAAABBBB')
    const b: PatchSpec = {
      patchName: 'shared', blob, target: 'b.bin', content: blob.subarray(0, 4), offset: 0, length: 4,
      source: { name: 'old.bin', content: Buffer.from('good') }
    }
    const dir = await tmpDir()
    await fs.writeFile(join(dir, 'old.bin'), Buffer.from('bad!'))
    await fs.writeFile(join(dir, 'stale.bin'), 'stale')
    const { build, prepared } = setup([b], ['stale.bin'])

    await runSophonPatch(build, '1.0', dir, false, '', [], noop, signal, undefined, prepared)

    await expect(fs.stat(join(dir, 'b.bin'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(fs.stat(join(dir, 'old.bin'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(fs.stat(join(dir, 'stale.bin'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(requests).toEqual([])
  })

  it('keeps a bad same-path base until final repair', async () => {
    const blob = Buffer.from('AAAABBBB')
    const dir = await tmpDir()
    const { build, prepared } = setup([{
      patchName: 'shared', blob, target: 'same.bin', content: blob.subarray(0, 4), offset: 0, length: 4,
      source: { name: 'same.bin', content: Buffer.from('good') }
    }])
    await fs.writeFile(join(dir, 'same.bin'), 'bad!')
    await runSophonPatch(build, '1.0', dir, false, '', [], noop, signal, undefined, prepared)
    expect(await fs.readFile(join(dir, 'same.bin'), 'utf8')).toBe('bad!')
    expect(requests).toEqual([])
  })

  it('deduplicates normalized targets and rejects contradictory content', async () => {
    const blob = Buffer.from('AAAABBBBCCCC')
    const first: PatchSpec = { patchName: 'shared', blob, target: 'dir/Game.bin', content: blob.subarray(0, 4), offset: 0, length: 4 }
    const duplicate: PatchSpec = { ...first, target: 'DIR/game.BIN' }
    const dir = await tmpDir()
    const { build, prepared } = setup([first, duplicate])

    await runSophonPatch(build, '1.0', dir, false, '', [], noop, signal, undefined, prepared, new Set())
    expect(await fs.readFile(join(dir, first.target))).toEqual(first.content)
    expect(requests).toHaveLength(1)

    const one: PatchSpec = { patchName: 'one', blob: Buffer.from('AAAABBBB'), target: 'same.bin', content: Buffer.from('AAAA'), offset: 0, length: 4 }
    const two: PatchSpec = { patchName: 'two', blob: Buffer.from('CCCCDDDD'), target: 'SAME.BIN', content: Buffer.from('CCCC'), offset: 0, length: 4 }
    const conflict = await tmpDir()
    const other = setup([one, two])
    await expect(runSophonPatch(other.build, '1.0', conflict, false, '', [], noop, signal, undefined, other.prepared, new Set()))
      .rejects.toThrow('补丁目标元数据不一致')
  })

  it('reuses a complete on-disk range when the next target starts', async () => {
    const blob = Buffer.from('AAAABBBB')
    const a: PatchSpec = { patchName: 'shared', blob, target: 'a.bin', content: blob.subarray(0, 4), offset: 0, length: 4 }
    const b: PatchSpec = { ...a, target: 'b.bin' }
    const dir = await tmpDir()
    const { build, prepared } = setup([a, b])

    await runSophonPatch(build, '1.0', dir, false, '', [], noop, signal, undefined, prepared, new Set(), undefined, 1)

    expect(requests).toEqual([{ name: 'shared', range: 'bytes=0-3' }])
    expect(await fs.readFile(join(dir, 'a.bin'))).toEqual(a.content)
    expect(await fs.readFile(join(dir, 'b.bin'))).toEqual(b.content)
  })

  it('leaves a checksum mismatch to final verification without fetching the range again', async () => {
    const blob = Buffer.from('AAAABBBB')
    const b: PatchSpec = { patchName: 'shared', blob, target: 'b.bin', content: Buffer.from('BBBB'), offset: 0, length: 4 }
    const dir = await tmpDir()
    const { build, prepared } = setup([b])
    await runSophonPatch(build, '1.0', dir, false, '', [], noop, signal, undefined, prepared)
    await expect(fs.stat(join(dir, 'b.bin'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(requests.map(request => request.range)).toEqual(['bytes=0-3'])
  })

  it('retries patch execution errors with the same range and preserves the source on failure', async () => {
    const blob = Buffer.from('AAAABBBB')
    const b: PatchSpec = {
      patchName: 'shared', blob, target: 'b.bin', content: blob.subarray(0, 4), offset: 0, length: 4,
      source: { name: 'old.bin', content: Buffer.from('good') }
    }
    const dir = await tmpDir()
    await fs.writeFile(join(dir, 'old.bin'), b.source!.content)
    const { build, prepared } = setup([b])

    const patch = vi.spyOn(taskProcess, 'runTaskProcess').mockRejectedValue(new Error('patch execution failed'))
    try {
      await expect(runSophonPatch(build, '1.0', dir, false, '', [], noop, signal, undefined, prepared))
        .rejects.toThrow('patch execution failed')
      expect(patch).toHaveBeenCalledTimes(3)
      await expect(fs.stat(join(dir, 'b.bin'))).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await fs.readFile(join(dir, 'old.bin'))).toEqual(b.source!.content)
      expect(requests.map(request => request.range)).toEqual(['bytes=0-3'])
    } finally {
      patch.mockRestore()
    }
  }, 20_000)
})
