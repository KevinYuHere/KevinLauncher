import { afterEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { createCipheriv, createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { crc32 } from 'node:zlib'
import type { UpdateStatus } from '@shared/types'
import {
  getEndfieldUpdateInfo,
  runEndfieldUpdate,
  type EndfieldUpdateOverrides
} from '../src/main/update/endfieldUpdate'
import {
  readEndfieldDeleteList,
  validateEndfieldPatchManifest
} from '../src/main/update/endfieldManifest'
import {
  createEndfieldCommit,
  endfieldRecoveryPending,
  endfieldStageDir
} from '../src/main/update/endfieldCommit'
import { ensureEndfieldPackageDirectory } from '../src/main/update/endfieldPackages'
import {
  readEndfieldPreDownloadState,
  writeEndfieldPreDownloadState
} from '../src/main/update/endfieldState'
import { readEndfieldVersionAt } from '../src/main/update/endfieldPaths'
import { ENDFIELD_API_URL } from '../src/main/update/endfieldApi'

// Node tests must locate the repository's built native archive helper exactly
// like the other archive suites: `<appPath>/out/native/KevinArchive.exe`.
// Windows runs the real helper; non-Windows hosts use the narrow fixture seam
// below because that PE cannot execute there.
vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => process.cwd() } }))

const KEY = Buffer.from([
  0xc0, 0xf3, 0x0e, 0x1c, 0xe7, 0x63, 0xbb, 0xc2, 0x1c, 0xc3, 0x55, 0xa3, 0x43, 0x03, 0xac, 0x50,
  0x39, 0x94, 0x44, 0xbf, 0xf6, 0x8c, 0x4a, 0x22, 0xaf, 0x39, 0x8c, 0x0a, 0x16, 0x6e, 0xe1, 0x43
])
const IV = Buffer.from([
  0x33, 0x46, 0x78, 0x61, 0x19, 0x27, 0x50, 0x64, 0x95, 0x01, 0x93, 0x72, 0x64, 0x60, 0x84, 0x00
])

const md5 = (data: Buffer | string): string => createHash('md5').update(data).digest('hex')
const tempDirs: string[] = []
const servers: FixtureServer[] = []
let savedFetch: typeof fetch | undefined

afterEach(async () => {
  vi.unstubAllGlobals()
  if (savedFetch) globalThis.fetch = savedFetch
  savedFetch = undefined
  for (const server of servers.splice(0)) await server.close()
  for (const dir of tempDirs.splice(0)) await fs.rm(dir, { recursive: true, force: true })
})

function configText(version: string, channel?: 1 | 2): string {
  return `[Game]\nversion=${version}\n${channel ? `channel=${channel}\n` : ''}`
}

function encryptedConfig(version: string, channel?: 1 | 2): Buffer {
  const cipher = createCipheriv('aes-256-cbc', KEY, IV)
  return Buffer.concat([cipher.update(configText(version, channel), 'utf8'), cipher.final()])
}

async function makeGame(version = '1.6.4', channel: 'official' | 'bilibili' = 'official', extraConfig?: string): Promise<string> {
  const dir = await fs.mkdtemp(join(tmpdir(), 'kl-endfield-'))
  tempDirs.push(dir)
  await fs.writeFile(join(dir, 'Endfield.exe'), Buffer.from('MZ fixture'))
  await fs.mkdir(join(dir, 'Endfield_Data'), { recursive: true })
  const config = extraConfig !== undefined
    ? (() => {
        const cipher = createCipheriv('aes-256-cbc', KEY, IV)
        return Buffer.concat([cipher.update(extraConfig, 'utf8'), cipher.final()])
      })()
    : encryptedConfig(version)
  await fs.writeFile(join(dir, 'config.ini'), config)
  if (channel === 'official') {
    await fs.writeFile(join(dir, 'hgsdk.dll'), Buffer.from('official'))
  } else {
    await fs.writeFile(join(dir, 'PCGameSDK.dll'), Buffer.from('bili'))
    await fs.mkdir(join(dir, 'BLPlatform64'), { recursive: true })
    await fs.writeFile(join(dir, 'BLPlatform64', 'PCGamePlatform.exe'), Buffer.from('bili'))
  }
  return dir
}

function apiPackage(part: { url: string; name: string; size: number; md5: string }): Record<string, string> {
  return { url: part.url, md5: part.md5, package_size: String(part.size) }
}

interface TestPart {
  url: string
  name: string
  size: number
  md5: string
}

function releaseResponse(options: {
  action?: number
  version?: string
  full?: TestPart[]
  patch?: TestPart[]
  pre?: TestPart[]
  preVersion?: string
  cdKey?: string
  manifestUrl?: string
  manifestMd5?: string
  manifestSize?: number
}): Record<string, unknown> {
  const patchBlock = (parts: TestPart[] | undefined, version?: string, pre = false): Record<string, unknown> | null => {
    if (!parts) return null
    const result: Record<string, unknown> = {
      package_size: String(parts.reduce((sum, part) => sum + part.size, 0)),
      total_size: String(parts.reduce((sum, part) => sum + part.size, 0) * 2),
      patches: parts.map(apiPackage)
    }
    if (pre) result.version = version
    if (options.cdKey) result.cd_key = options.cdKey
    if (options.manifestUrl) {
      result.v2_patch_info_url = options.manifestUrl
      result.v2_patch_info_md5 = options.manifestMd5
      result.v2_patch_info_size = options.manifestSize === undefined ? undefined : String(options.manifestSize)
    }
    return result
  }
  const rsp: Record<string, unknown> = {
    action: options.action ?? 1,
    version: options.version ?? '2.0.0',
    pkg: { packs: (options.full ?? []).map(apiPackage) },
    patch: patchBlock(options.patch, options.version),
    pre_patch: patchBlock(options.pre, options.preVersion, true)
  }
  return { proxy_rsps: [{ kind: 'get_latest_game', get_latest_game_rsp: rsp }] }
}

interface FetchStub {
  calls: string[]
  bodies: unknown[]
  manifest?: Buffer
}

function stubFetch(options: {
  api: Record<string, unknown> | ((body: unknown) => Record<string, unknown>)
  manifest?: Buffer
}): FetchStub {
  savedFetch = globalThis.fetch
  const calls: string[] = []
  const bodies: unknown[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: { body?: string }) => {
    const url = String(input)
    calls.push(url)
    if (url === ENDFIELD_API_URL) {
      const body = init?.body ? JSON.parse(String(init.body)) : null
      bodies.push(body)
      const api = typeof options.api === 'function' ? options.api(body) : options.api
      return new Response(JSON.stringify(api), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (options.manifest && url.includes('/manifest.json')) {
      return new Response(new Uint8Array(options.manifest), {
        status: 200,
        headers: { 'content-length': String(options.manifest.length) }
      })
    }
    throw new Error('unexpected fetch ' + url)
  }))
  return { calls, bodies, manifest: options.manifest }
}

function partFor(name: string, size: number): TestPart {
  return {
    url: `https://cdn.example/${name}`,
    name,
    size,
    md5: 'a'.repeat(32)
  }
}

interface FixtureServer {
  base: string
  files: Map<string, Buffer>
  requests: { path: string; range?: string }[]
  halfWritten: Promise<void>
  releaseSlow: () => void
  setSlow: (slow: boolean) => void
  close: () => Promise<void>
}

async function startServer(files: Record<string, Buffer>, slowFirst = false): Promise<FixtureServer> {
  const map = new Map(Object.entries(files))
  const requests: FixtureServer['requests'] = []
  let slow = slowFirst
  let releaseResolve: (() => void) | undefined
  let releasePromise = Promise.resolve()
  const resetRelease = (): void => {
    releasePromise = new Promise<void>((resolve) => { releaseResolve = resolve })
  }
  resetRelease()
  let halfResolve: (() => void) | undefined
  const halfWritten = new Promise<void>((resolve) => { halfResolve = resolve })
  const server: Server = createServer(async (request, response) => {
    response.on('error', () => undefined)
    try {
      const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
      requests.push({ path, range: request.headers.range })
      const data = map.get(path)
      if (!data) {
        response.statusCode = 404
        response.end()
        return
      }
      let start = 0
      const range = /^bytes=(\d+)-$/.exec(request.headers.range ?? '')
      if (range) {
        start = Number(range[1])
        if (!Number.isSafeInteger(start) || start >= data.length) {
          response.statusCode = 416
          response.setHeader('Content-Range', `bytes */${data.length}`)
          response.end()
          return
        }
      }
      const body = data.subarray(start)
      response.setHeader('Accept-Ranges', 'bytes')
      response.setHeader('Content-Type', 'application/octet-stream')
      response.setHeader('Content-Length', String(body.length))
      if (start > 0) response.setHeader('Content-Range', `bytes ${start}-${data.length - 1}/${data.length}`)
      response.writeHead(start > 0 ? 206 : 200)
      if (slow && start === 0) {
        const half = Math.floor(body.length / 2)
        response.write(body.subarray(0, half))
        halfResolve?.()
        await releasePromise
        if (!response.writableEnded) response.end(body.subarray(half))
      } else {
        response.end(body)
      }
    } catch {
      response.destroy()
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('fixture server did not bind')
  const fixture: FixtureServer = {
    base: `http://127.0.0.1:${address.port}`,
    files: map,
    requests,
    halfWritten,
    releaseSlow: () => releaseResolve?.(),
    setSlow: (value) => { slow = value },
    close: async () => {
      releaseResolve?.()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
  servers.push(fixture)
  return fixture
}

function aesCtr(key: Buffer, data: Buffer): Buffer {
  const ecb = createCipheriv(`aes-${key.length * 8}-ecb`, key, null)
  ecb.setAutoPadding(false)
  const out = Buffer.alloc(data.length)
  const counter = Buffer.alloc(16)
  counter[0] = 1
  for (let offset = 0; offset < data.length; offset += 16) {
    const keystream = ecb.update(counter)
    const count = Math.min(16, data.length - offset)
    for (let i = 0; i < count; i++) out[offset + i] = data[offset + i] ^ keystream[i]
    for (let i = 0; i < 16; i++) {
      if (counter[i] === 0xff) counter[i] = 0
      else {
        counter[i]++
        break
      }
    }
  }
  return out
}

interface ZipEntryFixture {
  name: string
  content: Buffer
}

function buildAesZip(entries: ZipEntryFixture[], password: string): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const strength = 3
    const salt = randomBytes(strength * 4 + 4)
    const keyLength = strength * 8 + 8
    const derived = pbkdf2Sync(Buffer.from(password, 'utf8'), salt, 1000, keyLength * 2 + 2, 'sha1')
    const encKey = derived.subarray(0, keyLength)
    const macKey = derived.subarray(keyLength, keyLength * 2)
    const verify = derived.subarray(keyLength * 2, keyLength * 2 + 2)
    const ciphertext = aesCtr(encKey, entry.content)
    const mac = createHmac('sha1', macKey).update(ciphertext).digest().subarray(0, 10)
    const data = Buffer.concat([salt, verify, ciphertext, mac])
    const extra = Buffer.alloc(11)
    extra.writeUInt16LE(0x9901, 0)
    extra.writeUInt16LE(7, 2)
    extra.writeUInt16LE(2, 4)
    extra.write('AE', 6, 'ascii')
    extra.writeUInt8(strength, 8)
    extra.writeUInt16LE(0, 9)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(51, 4)
    local.writeUInt16LE(0x0001, 6)
    local.writeUInt16LE(99, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt32LE(0, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(entry.content.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(extra.length, 28)
    locals.push(local, name, extra, data)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(51, 4)
    central.writeUInt16LE(51, 6)
    central.writeUInt16LE(0x0001, 8)
    central.writeUInt16LE(99, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0, 14)
    central.writeUInt32LE(0, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(entry.content.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(extra.length, 30)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, name, extra)
    offset += local.length + name.length + extra.length + data.length
  }
  const centralBuffer = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralBuffer.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, centralBuffer, eocd])
}

function buildPlainZip(entries: ZipEntryFixture[]): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const crc = crc32(entry.content)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(entry.content.length, 18)
    local.writeUInt32LE(entry.content.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    locals.push(local, name, entry.content)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(entry.content.length, 20)
    central.writeUInt32LE(entry.content.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, name)
    offset += local.length + name.length + entry.content.length
  }
  const centralBuffer = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralBuffer.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, centralBuffer, eocd])
}

function splitBuffer(name: string, archive: Buffer, count = 2): { name: string; data: Buffer }[] {
  const parts: { name: string; data: Buffer }[] = []
  for (let index = 0; index < count; index++) {
    const start = Math.floor(archive.length * index / count)
    const end = index === count - 1 ? archive.length : Math.floor(archive.length * (index + 1) / count)
    parts.push({ name: `${name}.${String(index + 1).padStart(3, '0')}`, data: archive.subarray(start, end) })
  }
  return parts
}

interface FixtureArchiveEntry {
  name: string
  content: Buffer
}

/**
 * Read only the stored-entry ZIP layout produced by `buildPlainZip`. Keeping the
 * parser this narrow means the Linux seam cannot silently stand in for formats
 * (deflate, encryption, ZIP64, data descriptors) that the real Windows helper
 * owns; those remain covered by the Windows run and dedicated archive suites.
 */
async function readFixtureArchive(volumes: readonly string[]): Promise<FixtureArchiveEntry[]> {
  const archive = Buffer.concat(await Promise.all(volumes.map((path) => fs.readFile(path))))
  const entries: FixtureArchiveEntry[] = []
  let offset = 0
  while (offset + 4 <= archive.length && archive.readUInt32LE(offset) === 0x04034b50) {
    if (offset + 30 > archive.length) throw new Error('fixture archive local header is truncated')
    const flags = archive.readUInt16LE(offset + 6)
    const method = archive.readUInt16LE(offset + 8)
    if (flags !== 0 || method !== 0) throw new Error('fixture archive only supports stored local entries')
    const expectedCrc = archive.readUInt32LE(offset + 14)
    const compressedSize = archive.readUInt32LE(offset + 18)
    const uncompressedSize = archive.readUInt32LE(offset + 22)
    const nameLength = archive.readUInt16LE(offset + 26)
    const extraLength = archive.readUInt16LE(offset + 28)
    if (compressedSize !== uncompressedSize) throw new Error('fixture archive entry uses compression')
    const nameStart = offset + 30
    const dataStart = nameStart + nameLength + extraLength
    const dataEnd = dataStart + compressedSize
    if (dataEnd > archive.length) throw new Error('fixture archive entry is truncated')
    const name = archive.subarray(nameStart, nameStart + nameLength).toString('utf8')
    const content = archive.subarray(dataStart, dataEnd)
    if (crc32(content) !== expectedCrc) throw new Error('fixture archive entry checksum mismatch')
    entries.push({ name, content: Buffer.from(content) })
    offset = dataEnd
  }
  if (!entries.length) throw new Error('fixture archive is empty')
  return entries
}

/**
 * Full-package tests must keep running the real `KevinArchive.exe` on Windows.
 * Linux CI cannot spawn that PE, so the non-Windows run injects an extractor for
 * the stored-entry fixture archive only. Split volumes are concatenated exactly
 * like the archives the tests download.
 */
function fullPackageOverrides(): EndfieldUpdateOverrides {
  if (process.platform === 'win32') return {}
  return {
    archive: {
      measure: async (volumes) => {
        const entries = await readFixtureArchive(volumes)
        return entries.reduce((sum, entry) => sum + entry.content.length, 0)
      },
      extract: async (volumes, destination, signal) => {
        const root = resolve(destination)
        for (const entry of await readFixtureArchive(volumes)) {
          signal.throwIfAborted()
          const target = resolve(root, entry.name)
          if (target !== root && !target.startsWith(root + sep)) {
            throw new Error('fixture archive path escapes its destination')
          }
          await fs.mkdir(dirname(target), { recursive: true })
          await fs.writeFile(target, entry.content)
        }
      }
    }
  }
}

describe('Endfield update info', () => {
  it('reports the incremental 1.6.4 -> 1.7.2 update from the official channel', async () => {
    const dir = await makeGame('1.6.4', 'official')
    const parts = Array.from({ length: 7 }, (_, index) => partFor(`patch.zip.${String(index + 1).padStart(3, '0')}`, 1000 + index))
    const stub = stubFetch({ api: releaseResponse({ version: '1.7.2', patch: parts }) })
    const info = await getEndfieldUpdateInfo(dir)
    expect(info.game).toBe('endfield')
    expect(info.currentVersion).toBe('1.6.4')
    expect(info.latestVersion).toBe('1.7.2')
    expect(info.hasUpdate).toBe(true)
    expect(info.supported).toBe(true)
    expect(info.mainSizeBytes).toBe(parts.reduce((sum, part) => sum + part.size, 0))
    expect(info.message).toBe('可更新至 1.7.2')
    expect(stub.bodies).toHaveLength(1)
    const request = stub.bodies[0] as { proxy_reqs: { get_latest_game_req: { channel: string; sub_channel: string } }[] }
    expect(request.proxy_reqs[0].get_latest_game_req).toMatchObject({ channel: '1', sub_channel: '1' })
  })

  it('uses the Bilibili channel only for a client with Bilibili markers', async () => {
    const dir = await makeGame('1.6.4', 'bilibili', undefined)
    const stub = stubFetch({ api: releaseResponse({ action: 0, version: '1.7.2' }) })
    const info = await getEndfieldUpdateInfo(dir)
    expect(info.supported).toBe(true)
    expect(info.hasUpdate).toBe(false)
    expect(info.message).toBe('已是最新版本')
    const request = stub.bodies[0] as { proxy_reqs: { get_latest_game_req: { channel: string; sub_channel: string } }[] }
    expect(request.proxy_reqs[0].get_latest_game_req).toMatchObject({ channel: '2', sub_channel: '2' })
  })

  it('does not offer an empty pre_patch and offers one with volumes', async () => {
    const dir = await makeGame('1.6.4', 'official')
    stubFetch({
      api: releaseResponse({
        action: 0,
        version: '1.6.4',
        pre: [],
        preVersion: '1.7.0'
      })
    })
    const empty = await getEndfieldUpdateInfo(dir)
    expect(empty.preDownloadVersion).toBeNull()
    expect(empty.preDownloadSizeBytes).toBe(0)

    const pre = [partFor('pre.zip.001', 4)]
    stubFetch({
      api: releaseResponse({
        action: 0,
        version: '1.6.4',
        pre,
        preVersion: '1.7.0'
      })
    })
    const offered = await getEndfieldUpdateInfo(dir)
    expect(offered.preDownloadVersion).toBe('1.7.0')
    expect(offered.preDownloadSizeBytes).toBe(4)
    expect(offered.preDownloadFinished).toBe(false)
    expect(offered.message).toBe('可预下载 1.7.0')
  })

  it('marks a pre-download finished only when its recorded files still match', async () => {
    const dir = await makeGame('1.6.4', 'official')
    const data = Buffer.from('data')
    const part: TestPart = { url: 'https://cdn.example/pre.zip.001', name: 'pre.zip.001', size: data.length, md5: md5(data) }
    const packageDir = await ensureEndfieldPackageDirectory(dir, '1.7.0', 'patch', [part])
    await fs.writeFile(join(packageDir, part.name), data)
    const relativePackageDir = relative(dir, packageDir).replace(/\\/g, '/')
    expect(relativePackageDir).toMatch(/^_kl_endfield\/packages\/[a-f0-9]{64}$/)
    await writeEndfieldPreDownloadState(dir, '1.7.0', relativePackageDir, [part])
    stubFetch({
      api: releaseResponse({
        action: 0,
        version: '1.6.4',
        pre: [part],
        preVersion: '1.7.0'
      })
    })
    const info = await getEndfieldUpdateInfo(dir)
    expect(info.preDownloadFinished).toBe(true)
    expect(await readEndfieldPreDownloadState(dir, '1.7.0')).not.toBeNull()
    await fs.rm(join(packageDir, part.name))
    const stale = await getEndfieldUpdateInfo(dir)
    expect(stale.preDownloadFinished).toBe(false)
  })

  it('rejects missing identity, unknown channel and mismatched config channel', async () => {
    const missingExe = await makeGame('1.6.4')
    await fs.rm(join(missingExe, 'Endfield.exe'))
    const missing = await getEndfieldUpdateInfo(missingExe)
    expect(missing.supported).toBe(false)
    expect(missing.message).toMatch(/Endfield\.exe/)

    const unknown = await makeGame('1.6.4')
    await fs.rm(join(unknown, 'hgsdk.dll'))
    const unknownInfo = await getEndfieldUpdateInfo(unknown)
    expect(unknownInfo.supported).toBe(false)
    expect(unknownInfo.message).toMatch(/渠道/)

    const mismatch = await makeGame('1.6.4', 'bilibili', configText('1.6.4', 1))
    const mismatchInfo = await getEndfieldUpdateInfo(mismatch)
    expect(mismatchInfo.supported).toBe(false)
    expect(mismatchInfo.message).toMatch(/渠道/)
  })

  it('reports malformed remote package data instead of inventing an update', async () => {
    const dir = await makeGame('1.6.4')
    stubFetch({
      api: releaseResponse({
        version: '1.7.2',
        patch: [{ url: 'not a url', name: 'patch.zip.001', size: 1, md5: 'a'.repeat(32) }]
      })
    })
    const info = await getEndfieldUpdateInfo(dir)
    expect(info.supported).toBe(false)
    expect(info.hasUpdate).toBe(false)
    expect(info.message).toBeTruthy()
  })

  it('short-circuits to the interrupted transaction marker', async () => {
    const dir = await makeGame('1.6.4')
    const stage = await endfieldStageDir(dir)
    await fs.mkdir(stage, { recursive: true })
    await fs.writeFile(join(stage, 'config.ini'), encryptedConfig('2.0.0'))
    await fs.mkdir(join(stage, 'Endfield_Data', 'StreamingAssets'), { recursive: true })
    await fs.writeFile(join(stage, 'Endfield_Data', 'StreamingAssets', 'new.bin'), 'new')
    await createEndfieldCommit(dir, {
      version: '2.0.0',
      config: 'config.ini'
    })
    stubFetch({ api: releaseResponse({ action: 0, version: '1.6.4' }) })
    const info = await getEndfieldUpdateInfo(dir)
    expect(info.hasUpdate).toBe(true)
    expect(info.supported).toBe(true)
    expect(info.message).toBe('上次更新中断，继续更新后可启动游戏')
  })
})

describe('Endfield manifest validation', () => {
  const validNode = {
    name: 'Endfield_Data/StreamingAssets/VFS/a.chk',
    md5: 'a'.repeat(32),
    size: 4,
    diffType: 1
  }

  it('accepts the manifest shape used by the live API', () => {
    const manifest = validateEndfieldPatchManifest({
      version: '1.7.2',
      schema_version: 1,
      vfs_base_path: '',
      files: [validNode, {
        name: 'Endfield_Data/StreamingAssets/VFS/b.chk',
        md5: 'b'.repeat(32),
        size: 10,
        diffType: 1,
        patch: [{
          base_file: 'Endfield_Data/StreamingAssets/VFS/a.chk',
          base_md5: 'c'.repeat(32),
          base_size: 4,
          patch: 'diff/a_patch',
          patch_size: 3
        }]
      }]
    }, '1.7.2')
    expect(manifest.files).toHaveLength(2)
    expect(manifest.files[1].patch?.[0].base_size).toBe(4)
  })

  it('rejects traversal, duplicates, unsupported diffType and missing whole files', () => {
    expect(() => validateEndfieldPatchManifest({
      version: '1.7.2',
      files: [{ ...validNode, name: '../evil' }]
    }, '1.7.2')).toThrow(/路径/)
    expect(() => validateEndfieldPatchManifest({
      version: '1.7.2',
      files: [validNode, { ...validNode }]
    }, '1.7.2')).toThrow(/重复/)
    expect(() => validateEndfieldPatchManifest({
      version: '1.7.2',
      files: [{ ...validNode, diffType: 2 }]
    }, '1.7.2')).toThrow(/整文件/)
    expect(() => validateEndfieldPatchManifest({
      version: '1.7.2',
      files: [{
        ...validNode,
        patch: [{ base_file: 'a', base_md5: 'c'.repeat(32), base_size: 1, patch: '../x' }]
      }]
    }, '1.7.2')).toThrow(/路径/)
    expect(() => validateEndfieldPatchManifest({
      version: '1.6.4',
      files: [validNode]
    }, '1.7.2')).toThrow(/版本/)
  })

  it('rejects a delete list that escapes the installation', async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'kl-endfield-delete-'))
    tempDirs.push(dir)
    await fs.writeFile(join(dir, 'delete_files.txt'), 'Endfield_Data/old.bin\n../escape.bin\n')
    await expect(readEndfieldDeleteList(dir)).rejects.toThrow(/路径/)
  })
})

const VFS = 'Endfield_Data/StreamingAssets/VFS'

interface DeltaFixture {
  dir: string
  server: FixtureServer
  api: Record<string, unknown>
  manifest: Buffer
  parts: TestPart[]
  password: string
  base: Buffer
  patched: Buffer
  fresh: Buffer
  unchanged: Buffer
  staticContent: Buffer
}

async function makeDeltaFixture(options: {
  includeLocalManifest?: boolean
  baseMd5Override?: string
  password?: string
  slowServer?: boolean
} = {}): Promise<DeltaFixture> {
  const dir = await makeGame('1.6.4')
  const vfsDir = join(dir, ...VFS.split('/'))
  await fs.mkdir(vfsDir, { recursive: true })
  const base = Buffer.from('base-' + randomBytes(8).toString('hex'))
  const patched = Buffer.from('patched-' + randomBytes(8).toString('hex'))
  const fresh = Buffer.from('fresh-' + randomBytes(8).toString('hex'))
  const unchanged = Buffer.from('unchanged-' + randomBytes(8).toString('hex'))
  const staticContent = Buffer.from('static-' + randomBytes(8).toString('hex'))
  await fs.writeFile(join(vfsDir, 'base.chk'), base)
  await fs.writeFile(join(vfsDir, 'unchanged.chk'), unchanged)
  await fs.writeFile(join(vfsDir, 'old.chk'), Buffer.from('old'))
  const password = options.password ?? 'fixture-password'
  const diff = Buffer.from('fake-hdiff-' + randomBytes(8).toString('hex'))
  const manifestObject = {
    version: '2.0.0',
    schema_version: 1,
    vfs_base_path: '',
    files: [
      {
        name: `${VFS}/fresh.chk`,
        name_path: '',
        md5: md5(fresh),
        size: fresh.length,
        diffType: 2,
        local_path: `vfs_files/files/${VFS}/fresh.chk`
      },
      {
        name: `${VFS}/base.chk`,
        name_path: '',
        md5: md5(patched),
        size: patched.length,
        diffType: 1,
        patch: [{
          base_file: `${VFS}/base.chk`,
          base_file_path: '',
          base_md5: options.baseMd5Override ?? md5(base),
          base_size: base.length,
          patch: 'diff_2.0.0_1.6.4/base_patch',
          patch_path: '',
          patch_size: diff.length
        }]
      },
      {
        name: `${VFS}/unchanged.chk`,
        name_path: '',
        md5: md5(unchanged),
        size: unchanged.length,
        diffType: 1
      }
    ]
  }
  const manifest = Buffer.from(JSON.stringify(manifestObject))
  const entries: ZipEntryFixture[] = [
    { name: `vfs_files/files/${VFS}/fresh.chk`, content: fresh },
    { name: 'diff_2.0.0_1.6.4/base_patch', content: diff },
    { name: 'delete_files.txt', content: Buffer.from(`${VFS}/old.chk\n`) },
    { name: 'config.ini', content: encryptedConfig('2.0.0') },
    { name: 'Endfield_Data/StreamingAssets/static.txt', content: staticContent }
  ]
  if (options.includeLocalManifest !== false) entries.push({ name: 'patch.json', content: manifest })
  const archive = buildAesZip(entries, password)
  const split = splitBuffer('patch.zip', archive, 2)
  const server = await startServer(
    Object.fromEntries(split.map((part) => ['/' + part.name, part.data])),
    options.slowServer === true
  )
  const parts = split.map((part) => ({
    url: `${server.base}/${part.name}`,
    name: part.name,
    size: part.data.length,
    md5: md5(part.data)
  }))
  const api = releaseResponse({
    version: '2.0.0',
    patch: parts,
    cdKey: password,
    manifestUrl: `${server.base}/manifest.json`,
    manifestMd5: md5(manifest),
    manifestSize: manifest.length
  }) as Record<string, unknown>
  server.files.set('/manifest.json', manifest)
  return { dir, server, api, manifest, parts, password, base, patched, fresh, unchanged, staticContent }
}

function updateContext(
  dir: string,
  mode: 'update' | 'preDownload',
  signal: AbortSignal,
  progress: Partial<UpdateStatus>[]
): Parameters<typeof runEndfieldUpdate>[0] {
  return {
    directory: dir,
    userData: join(dir, 'user-data'),
    mode,
    signal,
    onProgress: (value) => progress.push(value)
  }
}

async function runFixtureUpdate(
  fixture: DeltaFixture,
  options: Parameters<typeof runEndfieldUpdate>[1] = {},
  signal = new AbortController().signal
): Promise<Partial<UpdateStatus>[]> {
  stubFetch({ api: fixture.api, manifest: fixture.manifest })
  const progress: Partial<UpdateStatus>[] = []
  await runEndfieldUpdate(
    updateContext(fixture.dir, 'update', signal, progress),
    {
      applyPatch: async (_base, _diff, output) => fs.writeFile(output, fixture.patched),
      ...options
    }
  )
  return progress
}

function expectCommitStages(progress: Partial<UpdateStatus>[], delta: boolean): void {
  const messages = progress
    .filter((event) => event.phase === 'extracting' && event.progress === 0)
    .map((event) => event.message)
    .filter((message, i, all) => message !== all[i - 1])
  const stages = ['正在校验更新文件…', '正在提交已验证的游戏文件…']
  if (delta) stages.unshift('正在应用增量补丁…')
  expect(messages.slice(-stages.length)).toEqual(stages)
  expect(messages.includes('正在应用增量补丁…')).toBe(delta)
}

describe('Endfield delta update', () => {
  it('downloads split AES volumes, applies local+HDiff files and commits transactionally', async () => {
    const fixture = await makeDeltaFixture()
    const progress = await runFixtureUpdate(fixture)
    expect(await readEndfieldVersionAt(fixture.dir, 'config.ini')).toBe('2.0.0')
    expect(await fs.readFile(join(fixture.dir, VFS, 'base.chk'))).toEqual(fixture.patched)
    expect(await fs.readFile(join(fixture.dir, VFS, 'fresh.chk'))).toEqual(fixture.fresh)
    expect(await fs.readFile(join(fixture.dir, VFS, 'unchanged.chk'))).toEqual(fixture.unchanged)
    expect(await fs.readFile(join(fixture.dir, 'Endfield_Data/StreamingAssets/static.txt'))).toEqual(fixture.staticContent)
    await expect(fs.stat(join(fixture.dir, VFS, 'old.chk'))).rejects.toThrow()
    expectCommitStages(progress, true)
    expect(progress.at(-1)?.phase).toBe('done')
    expect(fixture.server.requests.filter((entry) => entry.path.startsWith('/patch.zip.')).length).toBe(2)
    await expect(fs.stat(join(fixture.dir, '_kl_endfield', 'work'))).rejects.toThrow()
    await expect(fs.stat(join(fixture.dir, '_kl_endfield', 'commit.json'))).rejects.toThrow()
  })

  it('fetches v2_patch_info_url when the archive has no patch.json', async () => {
    const fixture = await makeDeltaFixture({ includeLocalManifest: false })
    await runFixtureUpdate(fixture)
    expect(await readEndfieldVersionAt(fixture.dir, 'config.ini')).toBe('2.0.0')
    expect(await fs.readFile(join(fixture.dir, VFS, 'base.chk'))).toEqual(fixture.patched)
  })

  it('never replaces a live file when the patched output fails size/MD5', async () => {
    const fixture = await makeDeltaFixture()
    stubFetch({ api: fixture.api, manifest: fixture.manifest })
    const progress: Partial<UpdateStatus>[] = []
    await expect(runEndfieldUpdate(
      updateContext(fixture.dir, 'update', new AbortController().signal, progress),
      { applyPatch: async (_base, _diff, output) => fs.writeFile(output, 'wrong output') }
    )).rejects.toThrow(/补丁结果校验失败/)
    expect(await readEndfieldVersionAt(fixture.dir, 'config.ini')).toBe('1.6.4')
    expect(await fs.readFile(join(fixture.dir, VFS, 'base.chk'))).toEqual(fixture.base)
    expect(await fs.readFile(join(fixture.dir, VFS, 'old.chk'))).toEqual(Buffer.from('old'))
    await expect(fs.stat(join(fixture.dir, '_kl_endfield', 'work'))).rejects.toThrow()
  })

  it('stops before patching when the base MD5 does not match', async () => {
    const fixture = await makeDeltaFixture({ baseMd5Override: '0'.repeat(32) })
    stubFetch({ api: fixture.api, manifest: fixture.manifest })
    await expect(runEndfieldUpdate(
      updateContext(fixture.dir, 'update', new AbortController().signal, []),
      { applyPatch: async (_base, _diff, output) => fs.writeFile(output, fixture.patched) }
    )).rejects.toThrow(/基础文件校验失败/)
    expect(await readEndfieldVersionAt(fixture.dir, 'config.ini')).toBe('1.6.4')
    expect(await fs.readFile(join(fixture.dir, VFS, 'base.chk'))).toEqual(fixture.base)
  })

  it('stops on a package MD5 mismatch before touching the installation', async () => {
    const fixture = await makeDeltaFixture()
    const broken = JSON.parse(JSON.stringify(fixture.api)) as {
      proxy_rsps: { get_latest_game_rsp: { patch: { patches: { md5: string }[] } } }[]
    }
    broken.proxy_rsps[0].get_latest_game_rsp.patch.patches[0].md5 = 'f'.repeat(32)
    stubFetch({ api: broken, manifest: fixture.manifest })
    await expect(runEndfieldUpdate(
      updateContext(fixture.dir, 'update', new AbortController().signal, []),
      { applyPatch: async (_base, _diff, output) => fs.writeFile(output, fixture.patched) }
    )).rejects.toThrow(/校验失败|MD5/)
    expect(await readEndfieldVersionAt(fixture.dir, 'config.ini')).toBe('1.6.4')
    expect(await fs.readFile(join(fixture.dir, VFS, 'base.chk'))).toEqual(fixture.base)
  })

  it('checks free space before downloading an impossible package', async () => {
    const fixture = await makeDeltaFixture()
    const huge = '8'.repeat(15)
    const api = releaseResponse({
      version: '2.0.0',
      patch: [{
        url: 'https://cdn.example/huge.zip.001',
        name: 'huge.zip.001',
        size: Number(huge),
        md5: 'a'.repeat(32)
      }]
    })
    stubFetch({ api, manifest: fixture.manifest })
    await expect(runEndfieldUpdate(
      updateContext(fixture.dir, 'update', new AbortController().signal, []),
      { applyPatch: async (_base, _diff, output) => fs.writeFile(output, fixture.patched) }
    )).rejects.toThrow(/磁盘空间不足/)
    expect(await readEndfieldVersionAt(fixture.dir, 'config.ini')).toBe('1.6.4')
  })

  it('resumes a partially downloaded volume with a Range request', async () => {
    const fixture = await makeDeltaFixture()
    const packageDir = await ensureEndfieldPackageDirectory(fixture.dir, '2.0.0', 'patch', fixture.parts)
    const first = fixture.server.files.get(`/${fixture.parts[0].name}`)!
    const prefix = Math.max(1, Math.floor(first.length / 2))
    await fs.writeFile(join(packageDir, fixture.parts[0].name + '.part'), first.subarray(0, prefix))
    await runFixtureUpdate(fixture)
    expect(await readEndfieldVersionAt(fixture.dir, 'config.ini')).toBe('2.0.0')
    expect(fixture.server.requests.some((entry) => entry.path === `/${fixture.parts[0].name}` && entry.range))
      .toBe(true)
  })

  it('honours cancellation without applying any staged file', async () => {
    const fixture = await makeDeltaFixture({ slowServer: true })
    stubFetch({ api: fixture.api, manifest: fixture.manifest })
    const controller = new AbortController()
    const progress: Partial<UpdateStatus>[] = []
    const run = runEndfieldUpdate(
      updateContext(fixture.dir, 'update', controller.signal, progress),
      { applyPatch: async (_base, _diff, output) => fs.writeFile(output, fixture.patched) }
    )
    await fixture.server.halfWritten
    await new Promise((resolve) => setTimeout(resolve, 50))
    controller.abort(new Error('cancelled by test'))
    fixture.server.releaseSlow()
    await expect(run).rejects.toThrow()
    expect(await readEndfieldVersionAt(fixture.dir, 'config.ini')).toBe('1.6.4')
    expect(await fs.readFile(join(fixture.dir, VFS, 'base.chk'))).toEqual(fixture.base)
    expect(await fs.readFile(join(fixture.dir, VFS, 'old.chk'))).toEqual(Buffer.from('old'))
  })
})

describe('Endfield pre-download and full update', () => {
  it('reuses a completed pre-download for the formal update without refetching volumes', async () => {
    const fixture = await makeDeltaFixture()
    const preApi = releaseResponse({
      action: 0,
      version: '1.6.4',
      pre: fixture.parts,
      preVersion: '2.0.0',
      cdKey: fixture.password,
      manifestUrl: `${fixture.server.base}/manifest.json`,
      manifestMd5: md5(fixture.manifest),
      manifestSize: fixture.manifest.length
    }) as Record<string, unknown>
    stubFetch({ api: preApi, manifest: fixture.manifest })
    const preProgress: Partial<UpdateStatus>[] = []
    await runEndfieldUpdate(updateContext(fixture.dir, 'preDownload', new AbortController().signal, preProgress))
    expect(preProgress.at(-1)?.phase).toBe('done')
    expect(await readEndfieldPreDownloadState(fixture.dir, '2.0.0')).not.toBeNull()
    expect(await readEndfieldVersionAt(fixture.dir, 'config.ini')).toBe('1.6.4')
    const preRequests = fixture.server.requests.filter((entry) => entry.path.startsWith('/patch.zip.')).length
    expect(preRequests).toBe(2)
    const preInfo = await getEndfieldUpdateInfo(fixture.dir)
    expect(preInfo.preDownloadVersion).toBe('2.0.0')
    expect(preInfo.preDownloadFinished).toBe(true)

    const formalApi = releaseResponse({
      version: '2.0.0',
      patch: fixture.parts,
      cdKey: fixture.password,
      manifestUrl: `${fixture.server.base}/manifest.json`,
      manifestMd5: md5(fixture.manifest),
      manifestSize: fixture.manifest.length
    }) as Record<string, unknown>
    stubFetch({ api: formalApi, manifest: fixture.manifest })
    const info = await getEndfieldUpdateInfo(fixture.dir)
    expect(info.preDownloadVersion).toBeNull()
    const progress: Partial<UpdateStatus>[] = []
    await runEndfieldUpdate(
      updateContext(fixture.dir, 'update', new AbortController().signal, progress),
      { applyPatch: async (_base, _diff, output) => fs.writeFile(output, fixture.patched) }
    )
    expect(await readEndfieldVersionAt(fixture.dir, 'config.ini')).toBe('2.0.0')
    expect(fixture.server.requests.filter((entry) => entry.path.startsWith('/patch.zip.')).length).toBe(preRequests)
    expect(await readEndfieldPreDownloadState(fixture.dir, '2.0.0')).toBeNull()
  })

  it('installs a full package and verifies the staged executable/config before commit', async () => {
    const dir = await makeGame('1.6.4')
    await fs.writeFile(join(dir, 'Endfield_Data', 'old.txt'), 'old')
    const archive = buildPlainZip([
      { name: 'Endfield.exe', content: Buffer.from('MZ full') },
      { name: 'config.ini', content: encryptedConfig('2.0.0') },
      { name: 'Endfield_Data/StreamingAssets/full.txt', content: Buffer.from('full') }
    ])
    const split = splitBuffer('full.zip', archive, 2)
    const server = await startServer(Object.fromEntries(split.map((part) => ['/' + part.name, part.data])))
    const parts: TestPart[] = split.map((part) => ({
      url: `${server.base}/${part.name}`,
      name: part.name,
      size: part.data.length,
      md5: md5(part.data)
    }))
    const api = releaseResponse({ version: '2.0.0', full: parts }) as Record<string, unknown>
    stubFetch({ api })
    const progress: Partial<UpdateStatus>[] = []
    await runEndfieldUpdate(
      updateContext(dir, 'update', new AbortController().signal, progress),
      fullPackageOverrides()
    )
    expect(await readEndfieldVersionAt(dir, 'config.ini')).toBe('2.0.0')
    expect(await fs.readFile(join(dir, 'Endfield_Data/StreamingAssets/full.txt'), 'utf8')).toBe('full')
    expect(await fs.readFile(join(dir, 'Endfield.exe'), 'utf8')).toBe('MZ full')
    expect(await fs.readFile(join(dir, 'Endfield_Data/old.txt'), 'utf8')).toBe('old')
    expectCommitStages(progress, false)
    expect(progress.at(-1)?.phase).toBe('done')
  })

  it('rejects a full package without Endfield.exe before committing', async () => {
    const dir = await makeGame('1.6.4')
    const archive = buildPlainZip([
      { name: 'config.ini', content: encryptedConfig('2.0.0') }
    ])
    const split = splitBuffer('bad.zip', archive, 2)
    const server = await startServer(Object.fromEntries(split.map((part) => ['/' + part.name, part.data])))
    const parts: TestPart[] = split.map((part) => ({
      url: `${server.base}/${part.name}`,
      name: part.name,
      size: part.data.length,
      md5: md5(part.data)
    }))
    stubFetch({ api: releaseResponse({ version: '2.0.0', full: parts }) })
    await expect(runEndfieldUpdate(
      updateContext(dir, 'update', new AbortController().signal, []),
      fullPackageOverrides()
    )).rejects.toThrow(/Endfield\.exe/)
    expect(await readEndfieldVersionAt(dir, 'config.ini')).toBe('1.6.4')
  })
})

describe('Endfield transaction recovery', () => {
  it('finishes a journal without contacting the network and only advances the marker last', async () => {
    const dir = await makeGame('1.6.4')
    const stage = await endfieldStageDir(dir)
    await fs.mkdir(join(stage, 'Endfield_Data', 'StreamingAssets'), { recursive: true })
    await fs.writeFile(join(stage, 'config.ini'), encryptedConfig('2.0.0'))
    await fs.writeFile(join(stage, 'Endfield_Data/StreamingAssets/changed.bin'), 'new file')
    await createEndfieldCommit(dir, {
      version: '2.0.0',
      config: 'config.ini'
    })
    expect(await endfieldRecoveryPending(dir)).toBe(true)
    stubFetch({ api: () => { throw new Error('network must not be used for recovery') } })
    const progress: Partial<UpdateStatus>[] = []
    await runEndfieldUpdate(updateContext(dir, 'update', new AbortController().signal, progress))
    expect(await readEndfieldVersionAt(dir, 'config.ini')).toBe('2.0.0')
    expect(await fs.readFile(join(dir, 'Endfield_Data/StreamingAssets/changed.bin'), 'utf8')).toBe('new file')
    expect(await endfieldRecoveryPending(dir)).toBe(false)
    expect(progress.at(-1)?.message).toBe('已完成上次中断的更新')
  })

  it('treats a malformed journal as blocking instead of fake completion', async () => {
    const dir = await makeGame('1.6.4')
    await fs.mkdir(join(dir, '_kl_endfield'), { recursive: true })
    await fs.writeFile(join(dir, '_kl_endfield', 'commit.json'), '{broken')
    const info = await getEndfieldUpdateInfo(dir)
    expect(info.supported).toBe(false)
    expect(info.message).toMatch(/提交记录已损坏/)
  })
})
