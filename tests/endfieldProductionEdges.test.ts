import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { crc32 } from 'node:zlib'
import type { UpdateStatus } from '@shared/types'
import { getEndfieldUpdateInfo, runEndfieldUpdate } from '../src/main/update/endfieldUpdate'
import {
  createEndfieldCommit,
  endfieldRecoveryPending,
  endfieldStageDir,
  finishEndfieldCommit
} from '../src/main/update/endfieldCommit'
import { endfieldPath, readEndfieldVersionAt } from '../src/main/update/endfieldPaths'
import { ensureEndfieldPackageDirectory } from '../src/main/update/endfieldPackages'
import { ENDFIELD_API_URL } from '../src/main/update/endfieldApi'

vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => process.cwd() } }))

const KEY = Buffer.from([
  0xc0, 0xf3, 0x0e, 0x1c, 0xe7, 0x63, 0xbb, 0xc2, 0x1c, 0xc3, 0x55, 0xa3, 0x43, 0x03, 0xac, 0x50,
  0x39, 0x94, 0x44, 0xbf, 0xf6, 0x8c, 0x4a, 0x22, 0xaf, 0x39, 0x8c, 0x0a, 0x16, 0x6e, 0xe1, 0x43
])
const IV = Buffer.from([
  0x33, 0x46, 0x78, 0x61, 0x19, 0x27, 0x50, 0x64, 0x95, 0x01, 0x93, 0x72, 0x64, 0x60, 0x84, 0x00
])
const md5 = (data: Buffer): string => createHash('md5').update(data).digest('hex')
const tempDirs: string[] = []
const servers: FixtureServer[] = []

afterEach(async () => {
  vi.unstubAllGlobals()
  for (const server of servers.splice(0)) await server.close()
  for (const dir of tempDirs.splice(0)) await fs.rm(dir, { recursive: true, force: true })
})

function configText(version: string): string {
  return `[Game]\nversion=${version}\n`
}

function encryptedConfig(version: string): Buffer {
  const cipher = createCipheriv('aes-256-cbc', KEY, IV)
  return Buffer.concat([cipher.update(configText(version), 'utf8'), cipher.final()])
}

async function makeGame(version = '1.6.4'): Promise<string> {
  const dir = await fs.mkdtemp(join(tmpdir(), 'kl-endfield-edge-'))
  tempDirs.push(dir)
  await fs.writeFile(join(dir, 'Endfield.exe'), Buffer.from('MZ old fixture'))
  await fs.mkdir(join(dir, 'Endfield_Data'), { recursive: true })
  await fs.writeFile(join(dir, 'config.ini'), encryptedConfig(version))
  await fs.writeFile(join(dir, 'hgsdk.dll'), Buffer.from('official'))
  return dir
}

interface TestPart {
  url: string
  name: string
  size: number
  md5: string
}

interface FixtureServer {
  base: string
  requests: string[]
  close: () => Promise<void>
}

async function startServer(files: Record<string, Buffer>): Promise<FixtureServer> {
  const map = new Map(Object.entries(files))
  const requests: string[] = []
  const server: Server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
    requests.push(path)
    const data = map.get(path)
    if (!data) {
      response.statusCode = 404
      response.end()
      return
    }
    let start = 0
    const range = /^bytes=(\d+)-$/.exec(request.headers.range ?? '')
    if (range) start = Number(range[1])
    if (!Number.isSafeInteger(start) || start < 0 || start >= data.length) {
      response.statusCode = 416
      response.setHeader('Content-Range', `bytes */${data.length}`)
      response.end()
      return
    }
    const body = data.subarray(start)
    response.setHeader('Accept-Ranges', 'bytes')
    response.setHeader('Content-Length', String(body.length))
    if (start > 0) response.setHeader('Content-Range', `bytes ${start}-${data.length - 1}/${data.length}`)
    response.writeHead(start > 0 ? 206 : 200)
    response.end(body)
  })
  await new Promise<void>((ready, fail) => {
    server.once('error', fail)
    server.listen(0, '127.0.0.1', () => ready())
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('fixture server did not bind')
  const fixture: FixtureServer = {
    base: `http://127.0.0.1:${address.port}`,
    requests,
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>((done) => server.close(() => done()))
    }
  }
  servers.push(fixture)
  return fixture
}

function releaseResponse(version: string, full: TestPart[]): Record<string, unknown> {
  return {
    proxy_rsps: [{
      kind: 'get_latest_game',
      get_latest_game_rsp: {
        action: 1,
        version,
        pkg: {
          packs: full.map((part) => ({
            url: part.url,
            package_size: String(part.size),
            md5: part.md5
          }))
        },
        patch: null,
        pre_patch: null
      }
    }]
  }
}

function stubApi(api: Record<string, unknown>): void {
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
    if (String(input) !== ENDFIELD_API_URL) throw new Error('unexpected fetch ' + String(input))
    return new Response(JSON.stringify(api), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
  }))
}

function updateContext(
  dir: string,
  signal: AbortSignal,
  progress: Partial<UpdateStatus>[]
): Parameters<typeof runEndfieldUpdate>[0] {
  return {
    directory: dir,
    userData: join(dir, 'user-data'),
    mode: 'update',
    signal,
    onProgress: (value) => progress.push(value)
  }
}

function splitArchive(name: string, archive: Buffer, count: number): { name: string; data: Buffer }[] {
  const parts: { name: string; data: Buffer }[] = []
  for (let index = 0; index < count; index++) {
    const start = Math.floor(archive.length * index / count)
    const end = index === count - 1 ? archive.length : Math.floor(archive.length * (index + 1) / count)
    parts.push({
      name: `${name}.${String(index + 1).padStart(3, '0')}`,
      data: archive.subarray(start, end)
    })
  }
  return parts
}

function sevenZip(): string {
  return resolve('node_modules/7zip-bin/win/x64/7za.exe')
}

/** Build a real 7z archive (deflate/7z container, not a ZIP) with UTF-8 names. */
async function make7z(files: Record<string, Buffer>): Promise<Buffer> {
  const root = await fs.mkdtemp(join(tmpdir(), 'kl-endfield-7z-'))
  tempDirs.push(root)
  const source = join(root, 'source')
  const archive = join(root, 'fixture.7z')
  await fs.mkdir(source, { recursive: true })
  for (const [name, content] of Object.entries(files)) {
    const target = join(source, ...name.split('/'))
    await fs.mkdir(dirname(target), { recursive: true })
    await fs.writeFile(target, content)
  }
  const topLevel = [...new Set(Object.keys(files).map((name) => name.split('/')[0]))]
  execFileSync(sevenZip(), ['a', '-t7z', '-mx=1', archive, ...topLevel], {
    cwd: source,
    windowsHide: true,
    stdio: 'ignore'
  })
  return await fs.readFile(archive)
}

interface Zip64Entry {
  name: string
  content: Buffer
}

/**
 * A valid ZIP64 archive with a 64-bit EOCD record and locator. The payload is
 * small, but the only standard way to discover its entry table is to follow
 * the ZIP64 record; the legacy 32-bit reader rejects the all-ones fields.
 */
function buildZip64(entries: Zip64Entry[]): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const crc = crc32(entry.content)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(45, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(entry.content.length, 18)
    local.writeUInt32LE(entry.content.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    locals.push(local, name, entry.content)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(45, 4)
    central.writeUInt16LE(45, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(entry.content.length, 20)
    central.writeUInt32LE(entry.content.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0x20, 36)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, name)
    offset += local.length + name.length + entry.content.length
  }
  const central = Buffer.concat(centrals)
  const zip64 = Buffer.alloc(56)
  zip64.writeUInt32LE(0x06064b50, 0)
  zip64.writeBigUInt64LE(44n, 4)
  zip64.writeUInt16LE(45, 12)
  zip64.writeUInt16LE(45, 14)
  zip64.writeUInt32LE(0, 16)
  zip64.writeUInt32LE(0, 20)
  zip64.writeBigUInt64LE(BigInt(entries.length), 24)
  zip64.writeBigUInt64LE(BigInt(entries.length), 32)
  zip64.writeBigUInt64LE(BigInt(central.length), 40)
  zip64.writeBigUInt64LE(BigInt(offset), 48)
  const locator = Buffer.alloc(20)
  locator.writeUInt32LE(0x07064b50, 0)
  locator.writeUInt32LE(0, 4)
  locator.writeBigUInt64LE(BigInt(offset + central.length), 8)
  locator.writeUInt32LE(1, 16)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0xffff, 8)
  eocd.writeUInt16LE(0xffff, 10)
  eocd.writeUInt32LE(0xffffffff, 12)
  eocd.writeUInt32LE(0xffffffff, 16)
  return Buffer.concat([...locals, central, zip64, locator, eocd])
}

async function packageParts(server: FixtureServer, split: { name: string; data: Buffer }[]): Promise<TestPart[]> {
  return split.map((part) => ({
    url: `${server.base}/${part.name}`,
    name: part.name,
    size: part.data.length,
    md5: md5(part.data)
  }))
}

async function stageCommitFixture(dir: string, files: Record<string, string>): Promise<void> {
  const stage = await endfieldStageDir(dir)
  for (const [name, content] of Object.entries(files)) {
    const target = join(stage, ...name.split('/'))
    await fs.mkdir(dirname(target), { recursive: true })
    await fs.writeFile(target, content)
  }
}

describe.skipIf(process.platform !== 'win32')('Endfield production archive edges', () => {
  it('extracts a real multi-volume 7z package with Chinese names through the native reader', async () => {
    const dir = await makeGame('1.6.4')
    const payload = randomBytes(250_000)
    const archive = await make7z({
      'Endfield.exe': Buffer.from('MZ native 7z'),
      'config.ini': encryptedConfig('2.0.0'),
      'Endfield_Data/StreamingAssets/中文 资源.bin': payload,
      'Endfield_Data/StreamingAssets/另一个 文件.txt': Buffer.from('native reader')
    })
    const split = splitArchive('full.zip', archive, 3)
    const server = await startServer(Object.fromEntries(split.map((part) => ['/' + part.name, part.data])))
    const parts = await packageParts(server, split)
    stubApi(releaseResponse('2.0.0', parts))

    const progress: Partial<UpdateStatus>[] = []
    await runEndfieldUpdate(updateContext(dir, new AbortController().signal, progress))

    expect(await readEndfieldVersionAt(dir, 'config.ini')).toBe('2.0.0')
    expect(await fs.readFile(join(dir, 'Endfield.exe'), 'utf8')).toBe('MZ native 7z')
    expect(await fs.readFile(join(dir, 'Endfield_Data', 'StreamingAssets', '中文 资源.bin'))).toEqual(payload)
    expect(await fs.readFile(join(dir, 'Endfield_Data', 'StreamingAssets', '另一个 文件.txt'), 'utf8'))
      .toBe('native reader')
    expect(server.requests.filter((path) => path.startsWith('/full.zip.'))).toHaveLength(3)
    expect(progress.at(-1)?.phase).toBe('done')
    // The native path never creates a joined multi-gigabyte ZIP in the work area.
    await expect(fs.stat(join(dir, '_kl_endfield', 'work'))).rejects.toThrow()
    await expect(fs.stat(join(dir, '_kl_endfield', 'commit.json'))).rejects.toThrow()
  })

  it('reads a synthetic ZIP64 archive without a 32-bit central-directory assumption', async () => {
    const dir = await makeGame('1.6.4')
    const payload = randomBytes(180_000)
    const archive = buildZip64([
      { name: 'Endfield.exe', content: Buffer.from('MZ zip64 full') },
      { name: 'config.ini', content: encryptedConfig('2.0.0') },
      { name: 'Endfield_Data/StreamingAssets/中文 zip64.bin', content: payload }
    ])
    const server = await startServer({ '/full.zip': archive })
    const parts: TestPart[] = [{
      url: `${server.base}/full.zip`,
      name: 'full.zip',
      size: archive.length,
      md5: md5(archive)
    }]
    stubApi(releaseResponse('2.0.0', parts))

    await runEndfieldUpdate(updateContext(dir, new AbortController().signal, []))
    expect(await readEndfieldVersionAt(dir, 'config.ini')).toBe('2.0.0')
    expect(await fs.readFile(join(dir, 'Endfield_Data', 'StreamingAssets', '中文 zip64.bin'))).toEqual(payload)
  })

  it('passes split volumes to the native reader in manifest volume order', async () => {
    const dir = await makeGame('1.6.4')
    const names = ['patch.zip.001', 'patch.zip.002', 'patch.zip.003']
    // Deliberately shuffle the API array. The official suffixes own the byte
    // order, so the extractor must not follow the array order or a disk listing.
    const manifestOrder = [names[2], names[0], names[1]]
    const contents = manifestOrder.map((_name, index) => Buffer.alloc(index + 1, index))
    const parts: TestPart[] = manifestOrder.map((name, index) => ({
      url: `https://cdn.example/${name}`,
      name,
      size: contents[index].length,
      md5: md5(contents[index])
    }))
    const packageDir = await ensureEndfieldPackageDirectory(dir, '2.0.0', 'full', parts)
    for (const [index, part] of parts.entries()) {
      await fs.writeFile(join(packageDir, part.name), contents[index])
    }
    stubApi(releaseResponse('2.0.0', parts))
    const seen: string[][] = []
    await runEndfieldUpdate(updateContext(dir, new AbortController().signal, []), {
      archive: {
        measure: async () => 0,
        extract: async (paths, target) => {
          seen.push([...paths])
          await fs.mkdir(join(target, 'Endfield_Data'), { recursive: true })
          await fs.writeFile(join(target, 'Endfield.exe'), 'MZ ordered')
          await fs.writeFile(join(target, 'config.ini'), encryptedConfig('2.0.0'))
        }
      }
    })
    expect(seen).toHaveLength(1)
    expect(seen[0].map((path) => basename(path))).toEqual(names)
    expect(await readEndfieldVersionAt(dir, 'config.ini')).toBe('2.0.0')
  })
})

describe('Endfield commit edges', () => {
  it('finishes applying a frozen journal even when cancellation fires mid-commit', async () => {
    const dir = await makeGame('1.6.4')
    await fs.writeFile(join(dir, 'Endfield_Data', 'old.bin'), 'old')
    await stageCommitFixture(dir, {
      'Endfield.exe': 'MZ new commit',
      'config.ini': configText('2.0.0'),
      'Endfield_Data/StreamingAssets/a.bin': 'A',
      'Endfield_Data/StreamingAssets/sub/b.bin': 'B'
    })
    await createEndfieldCommit(dir, {
      version: '2.0.0',
      config: 'config.ini',
      deletions: ['Endfield_Data/old.bin']
    })
    expect(await readEndfieldVersionAt(dir, 'config.ini')).toBe('1.6.4')

    const controller = new AbortController()
    const progress: number[] = []
    const finished = await finishEndfieldCommit(dir, controller.signal, (completed) => {
      progress.push(completed)
      if (completed === 1) controller.abort(new Error('cancel during commit'))
    })

    expect(finished).toBe(true)
    expect(controller.signal.aborted).toBe(true)
    expect(progress.length).toBeGreaterThan(1)
    expect(await readEndfieldVersionAt(dir, 'config.ini')).toBe('2.0.0')
    expect(await fs.readFile(join(dir, 'Endfield.exe'), 'utf8')).toBe('MZ new commit')
    expect(await fs.readFile(join(dir, 'Endfield_Data', 'StreamingAssets', 'a.bin'), 'utf8')).toBe('A')
    expect(await fs.readFile(join(dir, 'Endfield_Data', 'StreamingAssets', 'sub', 'b.bin'), 'utf8')).toBe('B')
    await expect(fs.stat(join(dir, 'Endfield_Data', 'old.bin'))).rejects.toThrow()
    expect(await endfieldRecoveryPending(dir)).toBe(false)
  })

  it('rebuilds a commit after a crash between rename and checkpoint', async () => {
    const dir = await makeGame('1.6.4')
    await fs.writeFile(join(dir, 'Endfield_Data', 'old.bin'), 'old')
    await stageCommitFixture(dir, {
      'Endfield.exe': 'MZ recovered',
      'config.ini': configText('2.0.0'),
      'Endfield_Data/StreamingAssets/first.bin': 'first',
      'Endfield_Data/StreamingAssets/second.bin': 'second'
    })
    await createEndfieldCommit(dir, {
      version: '2.0.0',
      config: 'config.ini',
      deletions: ['Endfield_Data/old.bin']
    })
    const journalPath = await endfieldPath(dir, '_kl_endfield/commit.json')
    const journal = JSON.parse(await fs.readFile(journalPath, 'utf8')) as {
      id: string
      actions: { kind: string; path: string }[]
    }
    const first = journal.actions.find((action) => action.kind === 'install' &&
      action.path !== 'config.ini' && action.path !== 'Endfield.exe')!
    const stage = await endfieldStageDir(dir)
    const destination = await endfieldPath(dir, first.path)
    await fs.mkdir(dirname(destination), { recursive: true })
    await fs.rename(await endfieldPath(stage, first.path), destination)
    // Simulate a torn progress file. Replaying from zero is safe because every
    // action is idempotent and the live file is verified against its hash.
    await fs.writeFile(await endfieldPath(dir, '_kl_endfield/work/progress.json'), '{"id":')

    expect(await readEndfieldVersionAt(dir, 'config.ini')).toBe('1.6.4')
    const controller = new AbortController()
    controller.abort(new Error('recovery after death'))
    const finished = await finishEndfieldCommit(dir, controller.signal)
    expect(finished).toBe(true)
    expect(await readEndfieldVersionAt(dir, 'config.ini')).toBe('2.0.0')
    expect(await fs.readFile(join(dir, first.path), 'utf8')).toBe('first')
    expect(await fs.readFile(join(dir, 'Endfield_Data', 'StreamingAssets', 'second.bin'), 'utf8')).toBe('second')
    expect(await fs.readFile(join(dir, 'Endfield.exe'), 'utf8')).toBe('MZ recovered')
    await expect(fs.stat(join(dir, 'Endfield_Data', 'old.bin'))).rejects.toThrow()
    expect(await endfieldRecoveryPending(dir)).toBe(false)
  })

  it('never declares done from the version marker while a live file is missing', async () => {
    const dir = await makeGame('1.6.4')
    await fs.writeFile(join(dir, 'Endfield_Data', 'old.bin'), 'old')
    await stageCommitFixture(dir, {
      'Endfield.exe': 'MZ verified',
      'config.ini': configText('2.0.0'),
      'Endfield_Data/a.bin': 'A'
    })
    await createEndfieldCommit(dir, {
      version: '2.0.0',
      config: 'config.ini',
      deletions: ['Endfield_Data/old.bin']
    })
    const journalPath = await endfieldPath(dir, '_kl_endfield/commit.json')
    const journal = JSON.parse(await fs.readFile(journalPath, 'utf8')) as {
      actions: { kind: string; path: string }[]
    }
    const stage = await endfieldStageDir(dir)
    for (const action of journal.actions) {
      const destination = await endfieldPath(dir, action.path)
      if (action.kind === 'remove') {
        await fs.rm(destination, { force: true })
        continue
      }
      await fs.mkdir(dirname(destination), { recursive: true })
      await fs.rename(await endfieldPath(stage, action.path), destination)
    }
    // The work tree is gone (as after a cleanup crash); only the durable journal
    // and the live files remain. The marker already says 2.0.0.
    await fs.rm(join(dir, '_kl_endfield', 'work'), { recursive: true, force: true })
    expect(await readEndfieldVersionAt(dir, 'config.ini')).toBe('2.0.0')
    await fs.rm(join(dir, 'Endfield_Data', 'a.bin'))

    const controller = new AbortController()
    controller.abort(new Error('recovery after death'))
    await expect(finishEndfieldCommit(dir, controller.signal)).rejects.toThrow(/最终校验/)
    expect(await endfieldRecoveryPending(dir)).toBe(true)
    expect(await readEndfieldVersionAt(dir, 'config.ini')).toBe('2.0.0')

    await fs.writeFile(join(dir, 'Endfield_Data', 'a.bin'), 'A')
    expect(await finishEndfieldCommit(dir, controller.signal)).toBe(true)
    expect(await endfieldRecoveryPending(dir)).toBe(false)
    expect(await fs.readFile(join(dir, 'Endfield_Data', 'a.bin'), 'utf8')).toBe('A')
  })

  it('reports cancellation only after the update transaction is complete', async () => {
    const dir = await makeGame('1.6.4')
    const content = Buffer.from('single volume full package')
    const part: TestPart = {
      url: 'https://cdn.example/full.zip',
      name: 'full.zip',
      size: content.length,
      md5: md5(content)
    }
    const packageDir = await ensureEndfieldPackageDirectory(dir, '2.0.0', 'full', [part])
    await fs.writeFile(join(packageDir, part.name), content)
    stubApi(releaseResponse('2.0.0', [part]))

    const controller = new AbortController()
    const progress: Partial<UpdateStatus>[] = []
    const context = updateContext(dir, controller.signal, progress)
    // Abort when the commit phase starts, not before: this is the window that
    // used to leave the installation half swapped.
    context.onProgress = (value) => {
      progress.push(value)
      if (value.message === '正在提交已验证的游戏文件…') {
        controller.abort(new Error('cancel during commit'))
      }
    }
    const run = runEndfieldUpdate(context, {
      archive: {
        measure: async () => 0,
        extract: async (_paths, target) => {
          await fs.mkdir(join(target, 'Endfield_Data'), { recursive: true })
          await fs.writeFile(join(target, 'Endfield.exe'), 'MZ aborted commit')
          await fs.writeFile(join(target, 'config.ini'), encryptedConfig('2.0.0'))
        }
      }
    })
    await expect(run).rejects.toThrow()

    expect(controller.signal.aborted).toBe(true)
    expect(await readEndfieldVersionAt(dir, 'config.ini')).toBe('2.0.0')
    expect(await fs.readFile(join(dir, 'Endfield.exe'), 'utf8')).toBe('MZ aborted commit')
    expect(await endfieldRecoveryPending(dir)).toBe(false)
    expect((await getEndfieldUpdateInfo(dir)).message).not.toBe('上次更新中断，继续更新后可启动游戏')
  })
})
