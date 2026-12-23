import { afterEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createCipheriv, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto'
import { deflateRawSync, crc32 } from 'node:zlib'
import { extractZip } from '../src/main/update/zipAes'
import { readZipEntries } from '../src/main/update/zipAesReader'

const PASSWORD = 'zip64-volume-fixture-password'
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER)
const tempDirs: string[] = []

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await fs.rm(dir, { recursive: true, force: true })
})

async function tempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

/** Same little-endian counter increment the reader uses. */
function incrementCounter(counter: Buffer): void {
  for (let i = 0; i < 16; i++) {
    if (counter[i] === 0xff) counter[i] = 0
    else {
      counter[i]++
      break
    }
  }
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
    incrementCounter(counter)
  }
  return out
}

function u16(value: number): Buffer {
  const buffer = Buffer.alloc(2)
  buffer.writeUInt16LE(value, 0)
  return buffer
}

function u32(value: number): Buffer {
  const buffer = Buffer.alloc(4)
  buffer.writeUInt32LE(value, 0)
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

interface Zip64Fields {
  sizes?: boolean
  offset?: boolean
  disk?: boolean
}

interface FixtureEntry {
  name: string
  content: Buffer
  encrypted?: boolean
  deflate?: boolean
  zip64?: Zip64Fields
}

interface BuiltEntry {
  localOffset: number
  dataStart: number
  dataEnd: number
  /** Absolute MAC offset, or -1 for a plain entry. */
  macOffset: number
  centralHeaderOffset: number
  /** Absolute offset of the ZIP64 local-header-offset value, or -1. */
  zip64LocalOffsetFieldOffset: number
}

interface BuiltArchive {
  bytes: Buffer
  entries: BuiltEntry[]
  centralOffset: number
  zip64EocdOffset: number
  locatorOffset: number
  eocdOffset: number
  totalUncompressed: number
}

/**
 * Build a small ZIP64 archive whose EOCD fields are sentinels and whose central
 * entries use 0x0001 extras. `baseOffset` shifts the archive inside a larger
 * file without materialising the prefix, which is used for the >4 GiB test.
 */
function buildZip64(entries: readonly FixtureEntry[], password: string, baseOffset = 0): BuiltArchive {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  const built: BuiltEntry[] = []
  let centralLength = 0
  let relativeOffset = 0

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const encrypted = entry.encrypted ?? true
    const realMethod = entry.deflate ? 8 : 0
    const zip64 = entry.zip64 ?? { sizes: true, offset: true, disk: true }
    const sizes = zip64.sizes === true
    const offset = zip64.offset === true
    const disk = zip64.disk === true
    const compressed = entry.deflate ? deflateRawSync(entry.content) : Buffer.from(entry.content)
    let payload = compressed
    let crc = crc32(entry.content)
    let payloadMacOffset = -1
    let aesExtra: Buffer | null = null

    if (encrypted) {
      const salt = randomBytes(16)
      const derived = pbkdf2Sync(Buffer.from(password, 'utf8'), salt, 1000, 66, 'sha1')
      const encKey = derived.subarray(0, 32)
      const macKey = derived.subarray(32, 64)
      const verify = derived.subarray(64, 66)
      const ciphertext = aesCtr(encKey, compressed)
      const mac = createHmac('sha1', macKey).update(ciphertext).digest().subarray(0, 10)
      payload = Buffer.concat([salt, verify, ciphertext, mac])
      payloadMacOffset = 16 + 2 + ciphertext.length
      crc = 0
      aesExtra = Buffer.alloc(11)
      aesExtra.writeUInt16LE(0x9901, 0)
      aesExtra.writeUInt16LE(7, 2)
      aesExtra.writeUInt16LE(2, 4)
      aesExtra.write('AE', 6, 'ascii')
      aesExtra.writeUInt8(3, 8)
      aesExtra.writeUInt16LE(realMethod, 9)
    }

    const localExtraParts: Buffer[] = []
    if (sizes) {
      localExtraParts.push(extraField(0x0001, Buffer.concat([
        u64(entry.content.length),
        u64(payload.length)
      ])))
    }
    if (aesExtra) localExtraParts.push(aesExtra)
    const localExtra = Buffer.concat(localExtraParts)
    const absoluteLocalOffset = baseOffset + relativeOffset
    const dataStart = absoluteLocalOffset + 30 + name.length + localExtra.length

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(encrypted || sizes ? 51 : 20, 4)
    local.writeUInt16LE((encrypted ? 0x0001 : 0) | 0x0800, 6)
    local.writeUInt16LE(encrypted ? 99 : realMethod, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(sizes ? 0xffffffff : payload.length, 18)
    local.writeUInt32LE(sizes ? 0xffffffff : entry.content.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(localExtra.length, 28)

    const zip64CentralParts: Buffer[] = []
    if (sizes) zip64CentralParts.push(u64(entry.content.length), u64(payload.length))
    if (offset) zip64CentralParts.push(u64(absoluteLocalOffset))
    if (disk) zip64CentralParts.push(u32(0))
    const centralExtraParts: Buffer[] = []
    let zip64DataOffsetInExtra = -1
    if (zip64CentralParts.length > 0) {
      const data = Buffer.concat(zip64CentralParts)
      zip64DataOffsetInExtra = 4
      centralExtraParts.push(extraField(0x0001, data))
    }
    if (aesExtra) centralExtraParts.push(aesExtra)
    const centralExtra = Buffer.concat(centralExtraParts)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(51, 4)
    central.writeUInt16LE(encrypted || sizes ? 51 : 20, 6)
    central.writeUInt16LE((encrypted ? 0x0001 : 0) | 0x0800, 8)
    central.writeUInt16LE(encrypted ? 99 : realMethod, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(sizes ? 0xffffffff : payload.length, 20)
    central.writeUInt32LE(sizes ? 0xffffffff : entry.content.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(centralExtra.length, 30)
    central.writeUInt16LE(disk ? 0xffff : 0, 34)
    central.writeUInt32LE(offset ? 0xffffffff : absoluteLocalOffset, 42)

    const centralHeaderOffset = centralLength
    const zip64DataOffset = centralHeaderOffset + 46 + name.length +
      (zip64DataOffsetInExtra >= 0 ? zip64DataOffsetInExtra : 0)
    const localOffsetFieldOffset = zip64DataOffsetInExtra >= 0 && offset
      ? zip64DataOffset + (sizes ? 16 : 0)
      : -1

    localParts.push(local, name, localExtra, payload)
    centralParts.push(central, name, centralExtra)
    centralLength += central.length + name.length + centralExtra.length

    built.push({
      localOffset: absoluteLocalOffset,
      dataStart,
      dataEnd: dataStart + payload.length,
      macOffset: payloadMacOffset >= 0 ? dataStart + payloadMacOffset : -1,
      centralHeaderOffset,
      zip64LocalOffsetFieldOffset: localOffsetFieldOffset
    })
    relativeOffset += local.length + name.length + localExtra.length + payload.length
  }

  const localBytes = Buffer.concat(localParts)
  const centralBytes = Buffer.concat(centralParts)
  const centralOffset = baseOffset + localBytes.length
  const zip64EocdOffset = centralOffset + centralBytes.length
  const locatorOffset = zip64EocdOffset + 56
  const eocdOffset = locatorOffset + 20

  const zip64Record = Buffer.alloc(56)
  zip64Record.writeUInt32LE(0x06064b50, 0)
  zip64Record.writeBigUInt64LE(44n, 4)
  zip64Record.writeUInt16LE(45, 12)
  zip64Record.writeUInt16LE(45, 14)
  zip64Record.writeUInt32LE(0, 16)
  zip64Record.writeUInt32LE(0, 20)
  zip64Record.writeBigUInt64LE(BigInt(entries.length), 24)
  zip64Record.writeBigUInt64LE(BigInt(entries.length), 32)
  zip64Record.writeBigUInt64LE(BigInt(centralBytes.length), 40)
  zip64Record.writeBigUInt64LE(BigInt(centralOffset), 48)

  const locator = Buffer.alloc(20)
  locator.writeUInt32LE(0x07064b50, 0)
  locator.writeUInt32LE(0, 4)
  locator.writeBigUInt64LE(BigInt(zip64EocdOffset), 8)
  locator.writeUInt32LE(1, 16)

  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0xffff, 8)
  eocd.writeUInt16LE(0xffff, 10)
  eocd.writeUInt32LE(0xffffffff, 12)
  eocd.writeUInt32LE(0xffffffff, 16)

  return {
    bytes: Buffer.concat([localBytes, centralBytes, zip64Record, locator, eocd]),
    entries: built.map((entry) => ({
      ...entry,
      centralHeaderOffset: baseOffset + localBytes.length + entry.centralHeaderOffset,
      zip64LocalOffsetFieldOffset: entry.zip64LocalOffsetFieldOffset >= 0
        ? baseOffset + localBytes.length + entry.zip64LocalOffsetFieldOffset
        : -1
    })),
    centralOffset,
    zip64EocdOffset,
    locatorOffset,
    eocdOffset,
    totalUncompressed: entries.reduce((sum, entry) => sum + entry.content.length, 0)
  }
}

function fixtureEntries(): FixtureEntry[] {
  return [
    {
      name: 'vfs_files/测试/diff/patch.bin',
      content: Buffer.from('KevinLauncher ZIP64 endfield fixture '.repeat(500), 'utf8'),
      deflate: true,
      zip64: { sizes: true, offset: true, disk: true }
    },
    {
      name: 'config.ini',
      content: randomBytes(2048),
      zip64: { sizes: false, offset: true, disk: false }
    },
    {
      name: 'plain.txt',
      content: Buffer.from('independent plain deflate fixture '.repeat(100), 'utf8'),
      encrypted: false,
      deflate: true,
      zip64: { sizes: false, offset: true }
    },
    {
      name: 'empty.txt',
      content: Buffer.alloc(0),
      encrypted: false,
      zip64: { sizes: false, offset: true }
    },
    {
      name: 'empty-dir/',
      content: Buffer.alloc(0),
      encrypted: false,
      zip64: { sizes: false, offset: true }
    }
  ]
}

async function expectExtracted(out: string, entries: readonly FixtureEntry[]): Promise<void> {
  for (const entry of entries) {
    if (entry.name.endsWith('/')) {
      expect((await fs.stat(join(out, entry.name))).isDirectory()).toBe(true)
    } else {
      expect(await fs.readFile(join(out, entry.name))).toEqual(entry.content)
    }
  }
}

async function writeSplit(dir: string, bytes: Buffer, cut: number, key: string): Promise<string[]> {
  const first = join(dir, `${key}.zip.001`)
  const second = join(dir, `${key}.zip.002`)
  await fs.writeFile(first, bytes.subarray(0, cut))
  await fs.writeFile(second, bytes.subarray(cut))
  return [first, second]
}

describe('extractZip / ZIP64 volumes', () => {
  it('reads ZIP64 AE-2 metadata and extracts stored/deflate entries', async () => {
    const dir = await tempDir('kl-zip64-')
    const zipPath = join(dir, 'full.zip')
    const entries = fixtureEntries()
    const archive = buildZip64(entries, PASSWORD)
    await fs.writeFile(zipPath, archive.bytes)

    const listed = await readZipEntries({ zipPath })
    expect(listed).toHaveLength(entries.length)
    expect(listed[0]).toMatchObject({
      name: entries[0].name,
      method: 8,
      encrypted: true,
      aesStrength: 3,
      aesVersion: 2,
      localHeaderOffset: archive.entries[0].localOffset
    })
    expect(listed[1]).toMatchObject({ method: 0, encrypted: true, aesStrength: 3 })
    expect(listed[2]).toMatchObject({ method: 8, encrypted: false, aesStrength: 0 })
    expect(listed[3]).toMatchObject({ compressedSize: 0, uncompressedSize: 0 })

    const out = join(dir, 'out')
    let before = -1
    const progress: Array<[number, number]> = []
    await extractZip({
      zipPath,
      destDir: out,
      password: PASSWORD,
      beforeExtract: async (bytes) => { before = bytes },
      onProgress: (extracted, total) => progress.push([extracted, total])
    })
    expect(before).toBe(archive.totalUncompressed)
    expect(progress.at(-1)).toEqual([archive.totalUncompressed, archive.totalUncompressed])
    await expectExtracted(out, entries)
  })

  it('virtually concatenates two volumes at data, central-directory and EOCD boundaries', async () => {
    const dir = await tempDir('kl-zip64-volumes-')
    const entries = fixtureEntries()
    const archive = buildZip64(entries, PASSWORD)
    const cuts = [
      archive.entries[0].dataStart + 16 + 2 + 7,
      archive.entries[0].dataEnd,
      archive.centralOffset + 8,
      archive.zip64EocdOffset + 20,
      archive.locatorOffset + 9,
      archive.eocdOffset + 9
    ]
    for (const [index, cut] of cuts.entries()) {
      expect(cut).toBeGreaterThan(0)
      expect(cut).toBeLessThan(archive.bytes.length)
      const volumeDir = join(dir, `volumes-${index}`)
      const out = join(dir, `out-${index}`)
      await fs.mkdir(volumeDir, { recursive: true })
      const volumes = await writeSplit(volumeDir, archive.bytes, cut, `case-${index}`)
      const listed = await readZipEntries({ volumes })
      expect(listed).toHaveLength(entries.length)
      await extractZip({ volumes, destDir: out, password: PASSWORD })
      await expectExtracted(out, entries)
    }

    const reversedDir = join(dir, 'reversed')
    await fs.mkdir(reversedDir, { recursive: true })
    const volumes = await writeSplit(reversedDir, archive.bytes, cuts[2], 'reversed')
    await expect(
      extractZip({ volumes: volumes.reverse(), destDir: join(dir, 'out-reversed'), password: PASSWORD })
    ).rejects.toThrow()
  })

  it('verifies AE-2 authentication across two volumes', async () => {
    const dir = await tempDir('kl-zip64-auth-')
    const entries = fixtureEntries()
    const archive = buildZip64(entries, PASSWORD)
    const splitAt = archive.centralOffset + 12
    const volumeDir = join(dir, 'volumes')
    await fs.mkdir(volumeDir, { recursive: true })
    const volumes = await writeSplit(volumeDir, archive.bytes, splitAt, 'auth')

    await expect(extractZip({
      volumes,
      destDir: join(dir, 'wrong-password'),
      password: 'wrong-password'
    })).rejects.toThrow()

    const corrupted = Buffer.from(archive.bytes)
    corrupted[archive.entries[1].macOffset] ^= 0x01
    const badDir = join(dir, 'bad')
    await fs.mkdir(badDir, { recursive: true })
    const badVolumes = await writeSplit(badDir, corrupted, splitAt, 'bad')
    await expect(extractZip({
      volumes: badVolumes,
      destDir: join(dir, 'bad-out'),
      password: PASSWORD
    })).rejects.toThrow(`补丁校验失败：${entries[1].name}`)
  })

  it('rejects ZIP64 values above the safe-integer range and out-of-bounds records', async () => {
    const dir = await tempDir('kl-zip64-bounds-')
    const entries = fixtureEntries()
    const archive = buildZip64(entries, PASSWORD)

    const huge = Buffer.from(archive.bytes)
    huge.writeBigUInt64LE(MAX_SAFE + 1n, archive.entries[0].zip64LocalOffsetFieldOffset)
    const hugePath = join(dir, 'huge.zip')
    await fs.writeFile(hugePath, huge)
    await expect(readZipEntries({ zipPath: hugePath })).rejects.toThrow('超出安全范围')

    const badCentralOffset = Buffer.from(archive.bytes)
    badCentralOffset.writeBigUInt64LE(BigInt(archive.bytes.length + 4096), archive.zip64EocdOffset + 48)
    const badCentralPath = join(dir, 'bad-central.zip')
    await fs.writeFile(badCentralPath, badCentralOffset)
    await expect(readZipEntries({ zipPath: badCentralPath })).rejects.toThrow()

    const badLocator = Buffer.from(archive.bytes)
    badLocator.writeUInt32LE(0, archive.locatorOffset)
    const badLocatorPath = join(dir, 'bad-locator.zip')
    await fs.writeFile(badLocatorPath, badLocator)
    await expect(readZipEntries({ zipPath: badLocatorPath })).rejects.toThrow('ZIP64 目录定位失败')
  })

  it('rejects path traversal before writing outside the destination', async () => {
    const dir = await tempDir('kl-zip64-path-')
    const archive = buildZip64([{
      name: '../escaped.txt',
      content: Buffer.from('must not escape'),
      encrypted: false,
      zip64: { sizes: false, offset: true }
    }], PASSWORD)
    const zipPath = join(dir, 'path.zip')
    await fs.writeFile(zipPath, archive.bytes)
    await expect(extractZip({
      zipPath,
      destDir: join(dir, 'out'),
      password: PASSWORD
    })).rejects.toThrow('补丁路径无效')
    await expect(fs.stat(join(dir, 'escaped.txt'))).rejects.toThrow()
  })

  it('rejects invalid sources and honours an aborted signal', async () => {
    const dir = await tempDir('kl-zip64-input-')
    const archive = buildZip64(fixtureEntries(), PASSWORD)
    const zipPath = join(dir, 'full.zip')
    await fs.writeFile(zipPath, archive.bytes)
    const controller = new AbortController()
    controller.abort()

    await expect(extractZip({ destDir: join(dir, 'none') })).rejects.toThrow('来源无效')
    await expect(extractZip({
      zipPath,
      volumes: [zipPath],
      destDir: join(dir, 'both'),
      password: PASSWORD
    })).rejects.toThrow('来源无效')
    await expect(extractZip({
      volumes: [],
      destDir: join(dir, 'empty'),
      password: PASSWORD
    })).rejects.toThrow('分卷列表无效')
    await expect(extractZip({
      volumes: [zipPath, zipPath],
      destDir: join(dir, 'duplicate'),
      password: PASSWORD
    })).rejects.toThrow('重复文件')
    await expect(extractZip({
      zipPath,
      destDir: join(dir, 'aborted'),
      password: PASSWORD,
      signal: controller.signal
    })).rejects.toThrow()
  })

  it('resolves >4 GiB local and central offsets with a small sparse file', async () => {
    const dir = await tempDir('kl-zip64-sparse-')
    const zipPath = join(dir, 'sparse.zip')
    const gap = 0x1_0000_0000 + 4096
    const entries: FixtureEntry[] = [{
      name: 'large-offset.bin',
      content: Buffer.from('ZIP64 sparse offset fixture'),
      deflate: true,
      encrypted: true,
      zip64: { sizes: true, offset: true, disk: true }
    }]
    const archive = buildZip64(entries, PASSWORD, gap)
    const handle = await fs.open(zipPath, 'w')
    try {
      await handle.truncate(gap)
      await handle.write(archive.bytes, 0, archive.bytes.length, gap)
    } finally {
      await handle.close()
    }
    expect((await fs.stat(zipPath)).size).toBe(gap + archive.bytes.length)
    expect(archive.centralOffset).toBeGreaterThan(0xffffffff)
    expect(archive.entries[0].localOffset).toBeGreaterThan(0xffffffff)

    const listed = await readZipEntries({ zipPath })
    expect(listed[0].localHeaderOffset).toBe(archive.entries[0].localOffset)
    const out = join(dir, 'out')
    await extractZip({ zipPath, destDir: out, password: PASSWORD })
    await expectExtracted(out, entries)
  }, 60_000)
})
