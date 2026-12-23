import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import { createHash } from 'node:crypto'
import { promises as fs, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import zlib from 'node:zlib'
import {
  downloadSophonBuild,
  estimateChunkTransfer,
  type SophonAsset,
  type SophonBuild,
  type SophonCategory,
  type SophonChunk
} from '../src/main/update/sophon'
import { hoyoPortBudget } from '../src/main/update/hoyoNetwork'

// The compressed fixtures need Node's zstd; skip (rather than fail) on older runtimes.
const zstdCompressSync = (zlib as unknown as { zstdCompressSync?: (data: Buffer) => Buffer }).zstdCompressSync
const hasZstd = typeof zstdCompressSync === 'function'
const zstd = (data: Buffer): Buffer => zstdCompressSync!(data)

// --- minimal proto3 writer for Sophon manifests ------------------------------

function vint(n: number): Buffer {
  const out: number[] = []
  let v = n >>> 0
  while (v > 0x7f) {
    out.push((v & 0x7f) | 0x80)
    v >>>= 7
  }
  out.push(v)
  return Buffer.from(out)
}
const tag = (field: number, wire: number): Buffer => vint((field << 3) | wire)
const fBytes = (field: number, data: Buffer): Buffer =>
  Buffer.concat([tag(field, 2), vint(data.length), data])
const fNum = (field: number, value: number): Buffer => Buffer.concat([tag(field, 0), vint(value)])

function encodeChunk(chunk: SophonChunk): Buffer {
  return Buffer.concat([
    fBytes(1, Buffer.from(chunk.name, 'utf8')),
    fBytes(2, Buffer.from(chunk.uncompressedMd5, 'utf8')),
    fNum(3, chunk.offset),
    fNum(4, chunk.size),
    fNum(5, chunk.sizeDecompressed),
    fBytes(7, Buffer.from(chunk.compressedMd5, 'utf8'))
  ])
}
function encodeAsset(asset: SophonAsset): Buffer {
  const parts = [fBytes(1, Buffer.from(asset.name, 'utf8'))]
  for (const chunk of asset.chunks) parts.push(fBytes(2, encodeChunk(chunk)))
  if (asset.directory) parts.push(fNum(3, 0x40))
  parts.push(fNum(4, asset.size))
  parts.push(fBytes(5, Buffer.from(asset.md5, 'utf8')))
  return Buffer.concat(parts)
}
const encodeManifest = (assets: SophonAsset[]): Buffer =>
  Buffer.concat(assets.map(asset => fBytes(1, encodeAsset(asset))))

// --- fixtures ---------------------------------------------------------------

const md5 = (data: Buffer): string => createHash('md5').update(data).digest('hex')
const bodies = new Map<string, Buffer>()

function chunkBody(name: string): Buffer {
  let body = bodies.get(name)
  if (!body) {
    body = Buffer.from(name.padEnd(8, '-').slice(0, 8), 'utf8')
    bodies.set(name, body)
  }
  return body
}

function makeAsset(name: string, chunkNames: string[], hashes = true): SophonAsset {
  let offset = 0
  const chunks: SophonChunk[] = []
  for (const chunkName of chunkNames) {
    const body = chunkBody(chunkName)
    const compressed = zstd(body)
    chunks.push({
      name: chunkName,
      uncompressedMd5: hashes ? md5(body) : '',
      compressedMd5: hashes ? md5(compressed) : '',
      offset,
      size: compressed.length,
      sizeDecompressed: body.length
    })
    offset += body.length
  }
  const content = Buffer.concat(chunkNames.map(chunkBody))
  return { name, size: content.length, md5: md5(content), chunks }
}

const contentOf = (asset: SophonAsset): Buffer => Buffer.concat(asset.chunks.map(chunk => chunkBody(chunk.name)))
const directoryAsset = (name: string): SophonAsset =>
  ({ directory: true, name, size: 0, md5: md5(Buffer.alloc(0)), chunks: [] })

let baseUrl = ''
let server: Server
const manifests = new Map<string, Buffer>()
const chunkRequests: string[] = []
const chunkDelays = new Map<string, number>()

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = decodeURIComponent(req.url ?? '')
    if (path.startsWith('/manifest/')) {
      const body = manifests.get(path.slice('/manifest/'.length))
      if (!body) {
        res.statusCode = 404
        res.end('missing')
      } else res.end(body)
      return
    }
    const name = path.slice('/chunk/'.length)
    chunkRequests.push(name)
    const body = bodies.has(name) ? zstd(bodies.get(name)!) : undefined
    if (!body) {
      res.statusCode = 404
      res.end('missing')
      return
    }
    const delay = chunkDelays.get(name) ?? 0
    if (delay) setTimeout(() => res.end(body), delay)
    else res.end(body)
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
  manifests.clear()
  bodies.clear()
  chunkRequests.length = 0
  chunkDelays.clear()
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

function registerBuild(id: string, assets: SophonAsset[]): SophonBuild {
  manifests.set(id, zstd(encodeManifest(assets)))
  const category: SophonCategory = {
    categoryId: id,
    categoryName: id,
    matchingField: 'game',
    manifestId: id,
    manifestUrlPrefix: `${baseUrl}/manifest`,
    manifestCompression: 1,
    manifestSuffix: '',
    chunkUrlPrefix: `${baseUrl}/chunk`,
    chunkCompression: 1,
    chunkSuffix: '',
    compressedSize: assets.reduce((sum, asset) => sum + asset.chunks.reduce((n, chunk) => n + chunk.size, 0), 0)
  }
  return { buildId: id, tag: id, categories: [category] }
}

async function writeCache(dir: string, chunk: SophonChunk): Promise<void> {
  await fs.mkdir(join(dir, 'chunk'), { recursive: true })
  await fs.writeFile(join(dir, 'chunk', chunk.name), zstd(chunkBody(chunk.name)))
}

describe.skipIf(!hasZstd)('Sophon chunk reuse planning', () => {
  it('preloads new manifest IDs even when the update can reuse a newer target file', async () => {
    const targetAsset = makeAsset('game.bin', ['a', 'b'])
    const localAsset = makeAsset('game.bin', ['x', 'y'])
    const target = registerBuild('target', [targetAsset])
    const local = registerBuild('local', [localAsset])
    const dir = await tmpDir()
    await fs.writeFile(join(dir, 'game.bin'), contentOf(targetAsset))

    expect(await estimateChunkTransfer(target, local, dir, [], false, new AbortController().signal)).toBe(0)
    expect(await estimateChunkTransfer(target, local, dir, [], true, new AbortController().signal))
      .toBe(targetAsset.chunks.reduce((sum, chunk) => sum + chunk.size, 0))

    await downloadSophonBuild(target, dir, () => {}, undefined, {
      localBuild: local, originDir: dir, cacheDir: join(dir, 'chunk'), cacheOnly: true, skipUnchanged: true
    })
    expect([...chunkRequests].sort()).toEqual(['a', 'b'])
    chunkRequests.length = 0
    await downloadSophonBuild(target, dir, () => {}, undefined, {
      localBuild: local, originDir: dir, cacheDir: join(dir, 'chunk'), skipUnchanged: true
    })
    expect(chunkRequests).toEqual([])
    expect(await fs.readFile(join(dir, 'game.bin'))).toEqual(contentOf(targetAsset))
  })

  it('uses only manifest sources and verified cache, not arbitrary matching slices at the destination', async () => {
    const targetAsset = makeAsset('game.bin', ['a', 'b'])
    const localAsset = makeAsset('game.bin', ['x', 'y'])
    const target = registerBuild('target', [targetAsset])
    const local = registerBuild('local', [localAsset])
    const dir = await tmpDir()
    await fs.writeFile(join(dir, 'game.bin'), Buffer.concat([chunkBody('a'), Buffer.from('JUNKJUNK')]))
    await writeCache(dir, targetAsset.chunks[1])

    expect(await estimateChunkTransfer(target, local, dir, [], false, new AbortController().signal)).toBe(targetAsset.chunks[0].size)
    expect(await estimateChunkTransfer(target, local, dir, [], true, new AbortController().signal)).toBe(targetAsset.chunks[0].size)

    await downloadSophonBuild(target, dir, () => {}, undefined, {
      localBuild: local, originDir: dir, cacheDir: join(dir, 'chunk'), skipUnchanged: true
    })

    expect(chunkRequests).toEqual(['a'])
    expect(await fs.readFile(join(dir, 'game.bin'))).toEqual(contentOf(targetAsset))
  })

  it.each(['missing', 'corrupt'] as const)(
    'defers an old-manifest chunk whose local slice is %s to the update', async state => {
      const targetAsset = makeAsset('game.bin', ['a', 'b'])
      const localAsset = makeAsset('old.bin', ['a', 'b'])
      const target = registerBuild('target', [targetAsset])
      const local = registerBuild('local', [localAsset])
      const dir = await tmpDir()
      if (state === 'corrupt') {
        await fs.writeFile(join(dir, 'old.bin'), Buffer.concat([Buffer.from('ZZZZZZZZ'), chunkBody('b')]))
      }

      const expected = state === 'corrupt'
        ? targetAsset.chunks[0].size
        : targetAsset.chunks.reduce((sum, chunk) => sum + chunk.size, 0)
      expect(await estimateChunkTransfer(target, local, dir, [], true, new AbortController().signal)).toBe(0)
      expect(await estimateChunkTransfer(target, local, dir, [], false, new AbortController().signal)).toBe(expected)

      await downloadSophonBuild(target, dir, () => {}, undefined, {
        localBuild: local, originDir: dir, cacheDir: join(dir, 'chunk'), cacheOnly: true, skipUnchanged: true
      })
      expect(chunkRequests).toEqual([])
      await expect(fs.stat(join(dir, 'chunk'))).rejects.toMatchObject({ code: 'ENOENT' })

      chunkRequests.length = 0
      await downloadSophonBuild(target, dir, () => {}, undefined, {
        localBuild: local, originDir: dir, cacheDir: join(dir, 'chunk'), skipUnchanged: true
      })
      expect([...chunkRequests].sort()).toEqual(state === 'corrupt' ? ['a'] : ['a', 'b'])
      expect(await fs.readFile(join(dir, 'game.bin'))).toEqual(contentOf(targetAsset))
    }
  )

  it('deduplicates predownload IDs but requests uncached chunks for each changed target', async () => {
    const one = makeAsset('one.bin', ['shared'])
    const two = makeAsset('two.bin', ['shared'])
    const target = registerBuild('target', [one, two])
    const dir = await tmpDir()
    const cacheDir = join(dir, 'chunk')

    expect(await estimateChunkTransfer(target, undefined, dir, [], false, new AbortController().signal)).toBe(2 * one.chunks[0].size)
    const size = one.chunks[0].size
    const cachedProgress: number[] = []
    await downloadSophonBuild(target, dir, p => cachedProgress.push(p.downloaded), undefined, {
      cacheDir, cacheOnly: true, skipUnchanged: true
    })
    expect(chunkRequests).toEqual(['shared'])
    expect((await fs.readdir(cacheDir)).sort()).toEqual(['shared'])
    // One shared chunk contributes its bytes once, never once per consumer.
    expect(cachedProgress.at(-1)).toBe(size)
    expect(cachedProgress.every(value => value <= size)).toBe(true)

    chunkRequests.length = 0
    await downloadSophonBuild(target, dir, () => {}, undefined, {
      cacheDir, skipUnchanged: true
    })
    expect(chunkRequests).toEqual([])
    expect(await fs.readFile(join(dir, 'one.bin'))).toEqual(contentOf(one))
    expect(await fs.readFile(join(dir, 'two.bin'))).toEqual(contentOf(two))

    // An uncached direct update runs each asset independently.
    const direct = await tmpDir()
    const directProgress: number[] = []
    await downloadSophonBuild(target, direct, p => directProgress.push(p.downloaded), undefined, { skipUnchanged: true })
    expect(chunkRequests).toEqual(['shared', 'shared'])
    expect(directProgress.at(-1)).toBe(2 * size)
    expect(directProgress.every(value => value <= 2 * size)).toBe(true)
    expect(await fs.readFile(join(direct, 'one.bin'))).toEqual(contentOf(one))
    expect(await fs.readFile(join(direct, 'two.bin'))).toEqual(contentOf(two))

    // The worker uses the same per-file sequence.
    const worked = await tmpDir()
    chunkRequests.length = 0
    await downloadSophonBuild(target, worked, () => {}, undefined, {
      skipUnchanged: true, work: 'f'.repeat(64)
    })
    expect(chunkRequests).toEqual(['shared', 'shared'])
    expect(await fs.readFile(join(worked, 'one.bin'))).toEqual(contentOf(one))
    expect(await fs.readFile(join(worked, 'two.bin'))).toEqual(contentOf(two))
  })

  it('does not skip a same-size chunk that lacks a trusted hash', async () => {
    const plain = makeAsset('game.bin', ['a'], false)
    const target = registerBuild('target', [plain])
    const dir = await tmpDir()
    // Same size as the chunk but not its content: only the hash can reject this.
    await fs.writeFile(join(dir, 'game.bin'), Buffer.alloc(plain.chunks[0].sizeDecompressed, 0x51))

    expect(await estimateChunkTransfer(target, undefined, dir, [], false, new AbortController().signal)).toBe(plain.chunks[0].size)

    await downloadSophonBuild(target, dir, () => {}, undefined, { skipUnchanged: true })
    expect(chunkRequests).toEqual(['a'])
    expect(await fs.readFile(join(dir, 'game.bin'))).toEqual(contentOf(plain))
  })

  it('re-downloads a raw cache entry whose digest is wrong', async () => {
    const targetAsset = makeAsset('game.bin', ['a'])
    const target = registerBuild('target', [targetAsset])
    const dir = await tmpDir()
    const chunk = targetAsset.chunks[0]
    await fs.mkdir(join(dir, 'chunk'), { recursive: true })
    await fs.writeFile(join(dir, 'chunk', 'a'), Buffer.alloc(chunk.size, 0x6b))

    expect(await estimateChunkTransfer(target, undefined, dir, [], true, new AbortController().signal)).toBe(chunk.size)
    await downloadSophonBuild(target, dir, () => {}, undefined, {
      cacheDir: join(dir, 'chunk'), cacheOnly: true, skipUnchanged: true
    })
    expect(chunkRequests).toEqual(['a'])
    expect(await fs.readFile(join(dir, 'chunk', 'a'))).toEqual(zstd(chunkBody('a')))

    chunkRequests.length = 0
    await downloadSophonBuild(target, dir, () => {}, undefined, {
      cacheDir: join(dir, 'chunk'), skipUnchanged: true
    })
    expect(chunkRequests).toEqual([])
    expect(await fs.readFile(join(dir, 'game.bin'))).toEqual(contentOf(targetAsset))
  })

  it('never assembles a directory manifest entry as an empty file', async () => {
    const folder = directoryAsset('folder')
    const file = makeAsset('file.bin', ['f'])
    const target = registerBuild('directory', [folder, file])
    const dir = await tmpDir()

    await downloadSophonBuild(target, dir, () => {}, undefined, { skipUnchanged: true })

    expect(chunkRequests).toEqual(['f'])
    expect(await fs.readFile(join(dir, 'file.bin'))).toEqual(contentOf(file))
    await expect(fs.stat(join(dir, 'folder'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each(['missing', 'corrupt'] as const)(
    'verifies a file the manifests call unchanged instead of trusting the old build: %s', async state => {
      const targetAsset = makeAsset('game.bin', ['a', 'b'])
      const localAsset = makeAsset('game.bin', ['a', 'b'])
      const target = registerBuild('target-same', [targetAsset])
      const local = registerBuild('local-same', [localAsset])
      const dir = await tmpDir()
      if (state === 'corrupt') {
        await fs.writeFile(join(dir, 'game.bin'), Buffer.concat([chunkBody('a'), Buffer.alloc(8, 0x58)]))
      }
      const expected = state === 'corrupt'
        ? targetAsset.chunks[1].size
        : targetAsset.chunks.reduce((sum, chunk) => sum + chunk.size, 0)

      expect(await estimateChunkTransfer(target, local, dir, [], false, new AbortController().signal)).toBe(expected)
      await downloadSophonBuild(target, dir, () => {}, undefined, {
        localBuild: local, originDir: dir, cacheDir: join(dir, 'chunk'), cacheOnly: true, skipUnchanged: true
      })
      expect(chunkRequests).toEqual([])
      await expect(fs.stat(join(dir, 'chunk'))).rejects.toMatchObject({ code: 'ENOENT' })

      chunkRequests.length = 0
      expect(await estimateChunkTransfer(target, local, dir, [], true, new AbortController().signal)).toBe(0)
      await downloadSophonBuild(target, dir, () => {}, undefined, {
        localBuild: local, originDir: dir, cacheDir: join(dir, 'chunk'), skipUnchanged: true, verifyAfterUpdate: true
      })
      expect(chunkRequests).toEqual([])
      const stages: string[] = []
      const checks: number[] = []
      await downloadSophonBuild(target, dir, () => {}, undefined, {
        repair: true, activity: {
          phase(message, phase, main) { stages.push(phase + '/' + main + '/' + message) },
          progress(done, total) { checks.push(done / total) }
        }
      })
      expect(stages).toEqual(['checking/1/正在校验更新文件…', 'downloading/1/正在补齐游戏文件…'])
      expect(checks).toEqual([1])
      // Repair reuses its temporary file, never the damaged final target.
      expect([...chunkRequests].sort()).toEqual(['a', 'b'])
      expect(await fs.readFile(join(dir, 'game.bin'))).toEqual(contentOf(targetAsset))
    }
  )

  it('retains the repair list when pausing after verification', async () => {
    const file = makeAsset('resume.bin', ['a'])
    const target = registerBuild('repair-paused', [file])
    const dir = await tmpDir()
    const stages: string[] = []
    const first = new AbortController()
    const options = {
      repair: true, finished: new Set<string>(), pendingRepair: new Set<string>(),
      activity: {
        phase(_message: string, phase: string) {
          stages.push(phase)
          if (phase === 'downloading') first.abort()
        },
        progress() {}
      }
    }
    await expect(downloadSophonBuild(target, dir, () => {}, first.signal, options)).rejects.toThrow()
    expect(chunkRequests).toEqual([])
    await downloadSophonBuild(target, dir, () => {}, undefined, options)
    expect(stages).toEqual(['checking', 'downloading', 'downloading'])
    expect(chunkRequests).toEqual(['a'])
    expect(await fs.readFile(join(dir, 'resume.bin'))).toEqual(contentOf(file))
  })

  it('checks the target again before repairing a file that appeared during verification', async () => {
    const file = makeAsset('game.bin', ['a'])
    const target = registerBuild('repair-late', [file])
    const dir = await tmpDir()
    const stages: string[] = []
    await downloadSophonBuild(target, dir, () => {}, undefined, {
      repair: true, activity: {
        phase(_message, phase) {
          stages.push(phase)
          if (phase === 'downloading') writeFileSync(join(dir, 'game.bin'), contentOf(file))
        },
        progress() {}
      }
    })
    expect(stages).toEqual(['checking', 'downloading'])
    expect(chunkRequests).toEqual([])
    expect(await fs.readFile(join(dir, 'game.bin'))).toEqual(contentOf(file))
  })

  it('reuses a verified raw cache without a separate ownership index', async () => {
    const targetAsset = makeAsset('game.bin', ['a'])
    const target = registerBuild('record', [targetAsset])
    const dir = await tmpDir()
    await writeCache(dir, targetAsset.chunks[0])


    await downloadSophonBuild(target, dir, () => {}, undefined, {
      cacheDir: join(dir, 'chunk'), cacheOnly: true, skipUnchanged: true
    })

    expect(chunkRequests).toEqual([])
    expect(await fs.readdir(dir)).toEqual(['chunk'])
  })

  it('reuses a decompressed-digest cache entry and rejects same-size wrong content', async () => {
    const targetAsset = makeAsset('game.bin', ['a'])
    targetAsset.chunks[0].compressedMd5 = ''
    const target = registerBuild('decompressed-digest', [targetAsset])
    const dir = await tmpDir()
    const chunk = targetAsset.chunks[0]
    await writeCache(dir, chunk)

    await downloadSophonBuild(target, dir, () => {}, undefined, {
      cacheDir: join(dir, 'chunk'), cacheOnly: true, skipUnchanged: true
    })
    expect(chunkRequests).toEqual([])

    // Same byte length, no valid zstd payload/plain digest: size is no proof.
    await fs.writeFile(join(dir, 'chunk', 'a'), Buffer.alloc(chunk.size, 0x51))
    chunkRequests.length = 0
    await downloadSophonBuild(target, dir, () => {}, undefined, {
      cacheDir: join(dir, 'chunk'), cacheOnly: true, skipUnchanged: true
    })
    expect(chunkRequests).toEqual(['a'])
    expect(await fs.readFile(join(dir, 'chunk', 'a'))).toEqual(zstd(chunkBody('a')))
  })

  it('does not reuse a raw cache entry that has no digest at all', async () => {
    const targetAsset = makeAsset('game.bin', ['a'], false)
    const target = registerBuild('no-cache-digest', [targetAsset])
    const dir = await tmpDir()
    await fs.mkdir(join(dir, 'chunk'), { recursive: true })
    await fs.writeFile(join(dir, 'chunk', 'a'), zstd(chunkBody('a')))

    await downloadSophonBuild(target, dir, () => {}, undefined, {
      cacheDir: join(dir, 'chunk'), cacheOnly: true, skipUnchanged: true
    })
    expect(chunkRequests).toEqual(['a'])
  })

  it('reuses chunks moved to a different offset within the same file', async () => {
    const before = makeAsset('game.bin', ['a', 'b'])
    const after = makeAsset('game.bin', ['b', 'a'])
    const local = registerBuild('local-offset', [before])
    const target = registerBuild('target-offset', [after])
    const dir = await tmpDir()
    await fs.writeFile(join(dir, 'game.bin'), contentOf(before))
    expect(await estimateChunkTransfer(target, local, dir, [], false, new AbortController().signal)).toBe(0)
    await downloadSophonBuild(target, dir, () => {}, undefined, {
      localBuild: local, originDir: dir, skipUnchanged: true, verifyAfterUpdate: true
    })
    expect(chunkRequests).toEqual([])
    expect(await fs.readFile(join(dir, 'game.bin'))).toEqual(contentOf(after))
  })

  it('publishes an independent verified file before a later file is interrupted', async () => {
    const first = makeAsset('first.bin', ['a'])
    const second = makeAsset('second.bin', ['b'])
    const target = registerBuild('per-file', [first, second])
    const dir = await tmpDir()
    const controller = new AbortController()
    const finished = new Set<string>()
    await expect(downloadSophonBuild(target, dir, p => {
      if (p.currentFile === second.name) controller.abort()
    }, controller.signal, { concurrency: 1, finished })).rejects.toThrow()
    expect([...finished]).toEqual([first.name])
    expect(await fs.readFile(join(dir, first.name))).toEqual(contentOf(first))
    await expect(fs.stat(join(dir, second.name))).rejects.toMatchObject({ code: 'ENOENT' })
    await downloadSophonBuild(target, dir, () => {}, undefined, { concurrency: 1, finished })
    expect(chunkRequests.filter(name => name === 'a')).toHaveLength(1)
    expect(await fs.readFile(join(dir, second.name))).toEqual(contentOf(second))
  })

  it('immediately replaces the first file and downloads an old chunk no longer available', async () => {
    const oldDonor = makeAsset('donor.bin', ['old'])
    const oldUser = makeAsset('user.bin', ['old', 'u'])
    const newDonor = makeAsset('donor.bin', ['fresh'])
    const newUser = makeAsset('user.bin', ['delay', 'old'])
    const local = registerBuild('local-donor', [oldDonor, oldUser])
    const target = registerBuild('target-donor', [newDonor, newUser])
    const dir = await tmpDir()
    await fs.writeFile(join(dir, 'donor.bin'), contentOf(oldDonor))
    await fs.writeFile(join(dir, 'user.bin'), contentOf(oldUser))


    await downloadSophonBuild(target, dir, () => {}, undefined, {
      localBuild: local, originDir: dir, skipUnchanged: true, concurrency: 1
    })

    expect(chunkRequests).toEqual(['fresh', 'delay', 'old'])
    expect(await fs.readFile(join(dir, 'donor.bin'))).toEqual(contentOf(newDonor))
    expect(await fs.readFile(join(dir, 'user.bin'))).toEqual(contentOf(newUser))
  })

  it('observes cancellation before creating any cache directory', async () => {
    const targetAsset = makeAsset('game.bin', ['a'])
    const target = registerBuild('cancelled', [targetAsset])
    const dir = await tmpDir()
    const controller = new AbortController()
    controller.abort()

    await expect(estimateChunkTransfer(target, undefined, dir, [], false, controller.signal))
      .rejects.toMatchObject({ name: 'AbortError' })
    expect(await fs.readdir(dir)).toEqual([])
  })
})
