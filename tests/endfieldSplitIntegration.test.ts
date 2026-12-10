import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, promises as fs } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { createCipheriv, createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import type { UpdateStatus } from '@shared/types'
import { ENDFIELD_API_URL } from '../src/main/update/endfieldApi'
import { runEndfieldUpdate } from '../src/main/update/endfieldUpdate'
import {
  createEndfieldCommit,
  endfieldRecoveryPending,
  endfieldStageDir,
  finishEndfieldCommit
} from '../src/main/update/endfieldCommit'
import { endfieldPath, readEndfieldVersionAt } from '../src/main/update/endfieldPaths'

vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => process.cwd() } }))

const KEY = Buffer.from([
  0xc0, 0xf3, 0x0e, 0x1c, 0xe7, 0x63, 0xbb, 0xc2, 0x1c, 0xc3, 0x55, 0xa3, 0x43, 0x03, 0xac, 0x50,
  0x39, 0x94, 0x44, 0xbf, 0xf6, 0x8c, 0x4a, 0x22, 0xaf, 0x39, 0x8c, 0x0a, 0x16, 0x6e, 0xe1, 0x43
])
const IV = Buffer.from([
  0x33, 0x46, 0x78, 0x61, 0x19, 0x27, 0x50, 0x64, 0x95, 0x01, 0x93, 0x72, 0x64, 0x60, 0x84, 0x00
])
const PASSWORD = 'endfield-split-fixture-password'
const BASE_CONTENT = Buffer.from('endfield base chunk\n')
const PATCHED_CONTENT = Buffer.from('endfield zip64 aes patched chunk\n')
const STATIC_CONTENT = Buffer.from('endfield static payload\n')
const OLD_CONTENT = Buffer.from('endfield old chunk\n')
const DIFF_CONTENT = Buffer.from('fake diff')

const md5 = (data: Buffer): string => createHash('md5').update(data).digest('hex')
const tempDirs: string[] = []
const servers: FixtureServer[] = []

afterEach(async () => {
  vi.unstubAllGlobals()
  for (const server of servers.splice(0)) await server.close()
  for (const dir of tempDirs.splice(0)) await fs.rm(dir, { recursive: true, force: true })
})

function encryptedConfig(version: string): Buffer {
  const cipher = createCipheriv('aes-256-cbc', KEY, IV)
  return Buffer.concat([cipher.update(`[Game]\nversion=${version}\n`, 'utf8'), cipher.final()])
}

async function makeGame(): Promise<string> {
  const dir = await fs.mkdtemp(join(tmpdir(), 'kl-endfield-split-'))
  tempDirs.push(dir)
  await fs.writeFile(join(dir, 'Endfield.exe'), Buffer.from('MZ split fixture'))
  await fs.writeFile(join(dir, 'config.ini'), encryptedConfig('1.6.4'))
  await fs.writeFile(join(dir, 'hgsdk.dll'), Buffer.from('official'))
  const vfs = join(dir, 'Endfield_Data', 'StreamingAssets', 'VFS')
  await fs.mkdir(vfs, { recursive: true })
  await fs.writeFile(join(vfs, 'base.chk'), BASE_CONTENT)
  await fs.writeFile(join(vfs, 'old.chk'), OLD_CONTENT)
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

function u16(value: number): Buffer {
  const buffer = Buffer.alloc(2)
  buffer.writeUInt16LE(value, 0)
  return buffer
}

function u64(value: number | bigint): Buffer {
  const buffer = Buffer.alloc(8)
  buffer.writeBigUInt64LE(BigInt(value), 0)
  return buffer
}

function extraField(id: number, data: Buffer): Buffer {
  return Buffer.concat([u16(id), u16(data.length), data])
}

function incrementCounter(counter: Buffer): void {
  for (let i = 0; i < 16; i++) {
    if (counter[i] === 0xff) counter[i] = 0
    else {
      counter[i]++
      break
    }
  }
}

/** WinZip AES uses a little-endian counter; Node's aes-*-ctr increments big-endian. */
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
    incrementCounter(counter)
  }
  return out
}

interface FixtureEntry {
  name: string
  content: Buffer
}

/**
 * Independently built AE-2/ZIP64 archive. Every central entry stores its local
 * offset as a 0xffffffff sentinel plus a 0x0001 ZIP64 extra; the archive ends
 * with a ZIP64 EOCD record, locator and sentinel 32-bit EOCD so a reader must
 * follow the 64-bit directory instead of assuming a small legacy ZIP.
 */
function buildAesZip64(entries: readonly FixtureEntry[], password: string): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const salt = randomBytes(16)
    const derived = pbkdf2Sync(Buffer.from(password, 'utf8'), salt, 1000, 66, 'sha1')
    const encKey = derived.subarray(0, 32)
    const macKey = derived.subarray(32, 64)
    const verify = derived.subarray(64, 66)
    const ciphertext = aesCtr(encKey, entry.content)
    const mac = createHmac('sha1', macKey).update(ciphertext).digest().subarray(0, 10)
    const payload = Buffer.concat([salt, verify, ciphertext, mac])

    const aesExtra = Buffer.alloc(11)
    aesExtra.writeUInt16LE(0x9901, 0)
    aesExtra.writeUInt16LE(7, 2)
    aesExtra.writeUInt16LE(2, 4)
    aesExtra.write('AE', 6, 'ascii')
    aesExtra.writeUInt8(3, 8)
    aesExtra.writeUInt16LE(0, 9)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(51, 4)
    local.writeUInt16LE(0x0801, 6)
    local.writeUInt16LE(99, 8)
    local.writeUInt32LE(0, 14)
    local.writeUInt32LE(payload.length, 18)
    local.writeUInt32LE(entry.content.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(aesExtra.length, 28)

    const zip64Extra = extraField(0x0001, u64(offset))
    const centralExtra = Buffer.concat([zip64Extra, aesExtra])
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(51, 4)
    central.writeUInt16LE(45, 6)
    central.writeUInt16LE(0x0801, 8)
    central.writeUInt16LE(99, 10)
    central.writeUInt32LE(0, 16)
    central.writeUInt32LE(payload.length, 20)
    central.writeUInt32LE(entry.content.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(centralExtra.length, 30)
    central.writeUInt16LE(0, 34)
    central.writeUInt32LE(0xffffffff, 42)

    locals.push(local, name, aesExtra, payload)
    centrals.push(central, name, centralExtra)
    offset += local.length + name.length + aesExtra.length + payload.length
  }

  const centralBytes = Buffer.concat(centrals)
  const zip64Offset = offset + centralBytes.length
  const record = Buffer.alloc(56)
  record.writeUInt32LE(0x06064b50, 0)
  record.writeBigUInt64LE(44n, 4)
  record.writeUInt16LE(45, 12)
  record.writeUInt16LE(45, 14)
  record.writeUInt32LE(0, 16)
  record.writeUInt32LE(0, 20)
  record.writeBigUInt64LE(BigInt(entries.length), 24)
  record.writeBigUInt64LE(BigInt(entries.length), 32)
  record.writeBigUInt64LE(BigInt(centralBytes.length), 40)
  record.writeBigUInt64LE(BigInt(offset), 48)

  const locator = Buffer.alloc(20)
  locator.writeUInt32LE(0x07064b50, 0)
  locator.writeUInt32LE(0, 4)
  locator.writeBigUInt64LE(BigInt(zip64Offset), 8)
  locator.writeUInt32LE(1, 16)

  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0xffff, 8)
  eocd.writeUInt16LE(0xffff, 10)
  eocd.writeUInt32LE(0xffffffff, 12)
  eocd.writeUInt32LE(0xffffffff, 16)

  return Buffer.concat([...locals, centralBytes, record, locator, eocd])
}

function fixtureEntries(): FixtureEntry[] {
  const manifest = Buffer.from(JSON.stringify({
    version: '2.0.0',
    schema_version: 1,
    files: [{
      name: 'Endfield_Data/StreamingAssets/VFS/base.chk',
      md5: md5(PATCHED_CONTENT),
      size: PATCHED_CONTENT.length,
      diffType: 1,
      patch: [{
        base_file: 'Endfield_Data/StreamingAssets/VFS/base.chk',
        base_md5: md5(BASE_CONTENT),
        base_size: BASE_CONTENT.length,
        patch: 'diff/base.patch',
        patch_size: DIFF_CONTENT.length
      }]
    }]
  }))
  return [
    { name: 'patch.json', content: manifest },
    { name: 'vfs_files/vfs_patch/diff/base.patch', content: DIFF_CONTENT },
    { name: 'delete_files.txt', content: Buffer.from('Endfield_Data/StreamingAssets/VFS/old.chk\n') },
    { name: 'config.ini', content: encryptedConfig('2.0.0') },
    { name: 'Endfield_Data/StreamingAssets/static.txt', content: STATIC_CONTENT }
  ]
}

function releaseResponse(parts: readonly TestPart[]): Record<string, unknown> {
  const size = parts.reduce((sum, part) => sum + part.size, 0)
  return {
    proxy_rsps: [{
      kind: 'get_latest_game',
      get_latest_game_rsp: {
        action: 1,
        version: '2.0.0',
        pkg: { packs: [] },
        patch: {
          package_size: String(size),
          total_size: String(size * 2),
          cd_key: PASSWORD,
          patches: parts.map((part) => ({
            url: part.url,
            package_size: String(part.size),
            md5: part.md5
          }))
        },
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
  progress: Partial<UpdateStatus>[],
  onProgress?: (value: Partial<UpdateStatus>) => void
): Parameters<typeof runEndfieldUpdate>[0] {
  return {
    directory: dir,
    userData: join(dir, 'user-data'),
    mode: 'update',
    signal: new AbortController().signal,
    onProgress: (value) => {
      progress.push(value)
      onProgress?.(value)
    }
  }
}

async function expectInstalled(dir: string): Promise<void> {
  expect(await readEndfieldVersionAt(dir, 'config.ini')).toBe('2.0.0')
  expect(await fs.readFile(join(dir, 'Endfield_Data', 'StreamingAssets', 'VFS', 'base.chk')))
    .toEqual(PATCHED_CONTENT)
  expect(await fs.readFile(join(dir, 'Endfield_Data', 'StreamingAssets', 'static.txt')))
    .toEqual(STATIC_CONTENT)
  await expect(fs.stat(join(dir, 'Endfield_Data', 'StreamingAssets', 'VFS', 'old.chk')))
    .rejects.toMatchObject({ code: 'ENOENT' })
  await expect(fs.stat(join(dir, '_kl_endfield', 'work')))
    .rejects.toMatchObject({ code: 'ENOENT' })
  await expect(fs.stat(join(dir, '_kl_endfield', 'commit.json')))
    .rejects.toMatchObject({ code: 'ENOENT' })
}

async function runFixture(
  split: boolean,
  blockJoined = false
): Promise<{ dir: string; server: FixtureServer }> {
  const dir = await makeGame()
  const archive = buildAesZip64(fixtureEntries(), PASSWORD)
  let parts: TestPart[]
  let server: FixtureServer
  let joinedId = ''
  if (split) {
    const cut = Math.floor(archive.length / 2)
    const first = archive.subarray(0, cut)
    const second = archive.subarray(cut)
    server = await startServer({
      '/patch.zip.001': first,
      '/patch.zip.002': second
    })
    const byName: Record<string, Buffer> = {
      'patch.zip.001': first,
      'patch.zip.002': second
    }
    // Deliberately shuffle the API array: the suffix owns concatenation order.
    parts = ['patch.zip.002', 'patch.zip.001'].map((name) => ({
      url: `${server.base}/${name}`,
      name,
      size: byName[name].length,
      md5: md5(byName[name])
    }))
    joinedId = createHash('sha256')
      .update(['patch.zip.001', 'patch.zip.002'].join('|'))
      .digest('hex')
  } else {
    server = await startServer({ '/patch.zip': archive })
    parts = [{
      url: `${server.base}/patch.zip`,
      name: 'patch.zip',
      size: archive.length,
      md5: md5(archive)
    }]
  }
  stubApi(releaseResponse(parts))
  const progress: Partial<UpdateStatus>[] = []
  let blocked = false
  await runEndfieldUpdate(updateContext(dir, progress, (value) => {
    if (!blockJoined || blocked || value.message !== '正在解压更新包…') return
    blocked = true
    // A joined-copy implementation would remove this directory and then try
    // to stream the two volumes into the same name before extracting. The
    // direct-volume path never touches it.
    mkdirSync(join(dir, '_kl_endfield', 'work', `${joinedId}.zip.joined`), { recursive: true })
  }), {
    applyPatch: async (_base, _diff, output) => fs.writeFile(output, PATCHED_CONTENT)
  })
  expect(progress.at(-1)?.phase).toBe('done')
  if (blockJoined) expect(blocked).toBe(true)
  expect(server.requests.filter((path) => path.startsWith('/patch.zip')).length).toBe(parts.length)
  await expectInstalled(dir)
  return { dir, server }
}

describe('Endfield AES ZIP64 split extraction', () => {
  it('extracts official-style multi-volume AE-2 ZIP64 through the full update path', async () => {
    const { server } = await runFixture(true)
    expect(server.requests).toContain('/patch.zip.001')
    expect(server.requests).toContain('/patch.zip.002')
  }, 30_000)

  it('never materialises a joined archive in the work directory', async () => {
    await runFixture(true, true)
  }, 30_000)

  it('keeps single-volume AES input compatible', async () => {
    const { server } = await runFixture(false)
    expect(server.requests).toContain('/patch.zip')
  }, 30_000)
})

async function makeCommitCrashFixture(): Promise<{
  dir: string
  journalPath: string
  journalBytes: Buffer
}> {
  const dir = await makeGame()
  const stage = await endfieldStageDir(dir)
  await fs.mkdir(join(stage, 'Endfield_Data', 'StreamingAssets'), { recursive: true })
  await fs.writeFile(join(stage, 'Endfield.exe'), Buffer.from('MZ committed fixture'))
  await fs.writeFile(join(stage, 'config.ini'), encryptedConfig('2.0.0'))
  await fs.writeFile(join(stage, 'Endfield_Data', 'StreamingAssets', 'new.bin'), Buffer.from('new file'))
  await createEndfieldCommit(dir, {
    version: '2.0.0',
    config: 'config.ini',
    deletions: ['Endfield_Data/StreamingAssets/VFS/old.chk']
  })
  const journalPath = await endfieldPath(dir, '_kl_endfield/commit.json')
  const journalBytes = await fs.readFile(journalPath)
  await expect(finishEndfieldCommit(dir)).resolves.toBe(true)
  // Simulate a crash in cleanupJournal: work/stage/cursor were removed, but
  // the durable journal survived the power loss.
  await fs.mkdir(dirname(journalPath), { recursive: true })
  await fs.writeFile(journalPath, journalBytes)
  return { dir, journalPath, journalBytes }
}

describe('Endfield commit cleanup-gap recovery', () => {
  it('recovers without ENOENT when the stage and cursor were already cleaned', async () => {
    const { dir, journalPath } = await makeCommitCrashFixture()
    expect(await endfieldRecoveryPending(dir)).toBe(true)
    await expect(fs.stat(join(dir, '_kl_endfield', 'work')))
      .rejects.toMatchObject({ code: 'ENOENT' })

    // The deletion record is still authoritative during replay.
    await fs.writeFile(join(dir, 'Endfield_Data', 'StreamingAssets', 'VFS', 'old.chk'), 'resurrected')
    await expect(finishEndfieldCommit(dir)).resolves.toBe(true)
    expect(await endfieldRecoveryPending(dir)).toBe(false)
    await expect(fs.stat(journalPath)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readEndfieldVersionAt(dir, 'config.ini')).toBe('2.0.0')
    expect(await fs.readFile(join(dir, 'Endfield_Data', 'StreamingAssets', 'new.bin'), 'utf8')).toBe('new file')
    await expect(fs.stat(join(dir, 'Endfield_Data', 'StreamingAssets', 'VFS', 'old.chk')))
      .rejects.toMatchObject({ code: 'ENOENT' })

    // A second recovery attempt has nothing left to do.
    await expect(finishEndfieldCommit(dir)).resolves.toBe(false)
  })

  it('refuses success while a live final file no longer matches the journal', async () => {
    const { dir } = await makeCommitCrashFixture()
    const target = join(dir, 'Endfield_Data', 'StreamingAssets', 'new.bin')
    await fs.writeFile(target, 'tampered after cleanup')
    await expect(finishEndfieldCommit(dir)).rejects.toThrow(/最终校验/)
    expect(await endfieldRecoveryPending(dir)).toBe(true)

    await fs.writeFile(target, 'new file')
    await expect(finishEndfieldCommit(dir)).resolves.toBe(true)
    expect(await endfieldRecoveryPending(dir)).toBe(false)
  })
})
