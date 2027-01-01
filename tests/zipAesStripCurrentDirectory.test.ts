import { describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { crc32 } from 'node:zlib'
import { extractZip } from '../src/main/update/zipAes'

interface FixtureEntry {
  name: string
  content?: Buffer
}

/** Build a plain (unencrypted, stored) ZIP, matching a `tar -a` app payload. */
function buildStoredZip(entries: FixtureEntry[]): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const content = entry.content ?? Buffer.alloc(0)
    const checksum = crc32(content)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4) // version needed
    local.writeUInt16LE(0x0800, 6) // UTF-8 names
    local.writeUInt16LE(0, 8) // stored
    local.writeUInt32LE(checksum, 14)
    local.writeUInt32LE(content.length, 18)
    local.writeUInt32LE(content.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    locals.push(local, name, content)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4) // version made by
    central.writeUInt16LE(20, 6) // version needed
    central.writeUInt16LE(0x0800, 8) // UTF-8 names
    central.writeUInt16LE(0, 10) // stored
    central.writeUInt32LE(checksum, 16)
    central.writeUInt32LE(content.length, 20)
    central.writeUInt32LE(content.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, name)

    offset += local.length + name.length + content.length
  }

  const centralDirectory = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralDirectory.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, centralDirectory, eocd])
}

async function extractFixture(
  entries: FixtureEntry[],
  options: { stripCurrentDirectory?: boolean } = {}
): Promise<{ dir: string; outDir: string }> {
  const dir = await fs.mkdtemp(join(tmpdir(), 'kl-zip-strip-'))
  const zipPath = join(dir, 'payload.zip')
  const outDir = join(dir, 'out')
  await fs.writeFile(zipPath, buildStoredZip(entries))
  await extractZip({ zipPath, destDir: outDir, ...options })
  return { dir, outDir }
}

describe('extractZip stripCurrentDirectory', () => {
  it('rejects a ./ root entry and prefixed names by default', async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'kl-zip-strip-'))
    try {
      const zipPath = join(dir, 'payload.zip')
      await fs.writeFile(zipPath, buildStoredZip([{ name: './' }, { name: './package.json' }]))
      await expect(extractZip({ zipPath, destDir: join(dir, 'out') })).rejects.toThrow('补丁路径无效')
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('skips exactly ./ and strips one leading ./ from files and directories', async () => {
    const content = Buffer.from('{"name":"kevin-launcher"}')
    const { dir, outDir } = await extractFixture(
      [
        { name: './' },
        { name: './package.json', content },
        { name: './resources/' },
        { name: './resources/app-version.txt', content: Buffer.from('3.1.0') }
      ],
      { stripCurrentDirectory: true }
    )
    try {
      expect(await fs.readFile(join(outDir, 'package.json'))).toEqual(content)
      expect(await fs.readFile(join(outDir, 'resources', 'app-version.txt'))).toEqual(
        Buffer.from('3.1.0')
      )
      expect((await fs.readdir(outDir)).sort()).toEqual(['package.json', 'resources'])
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('handles the consistent backslash root and prefix', async () => {
    const { dir, outDir } = await extractFixture(
      [
        { name: '.\\' },
        { name: '.\\package.json', content: Buffer.from('ok') }
      ],
      { stripCurrentDirectory: true }
    )
    try {
      expect(await fs.readFile(join(outDir, 'package.json'))).toEqual(Buffer.from('ok'))
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it.each([
    '././package.json',
    './../escape.txt',
    './C:/escape.txt',
    './/absolute.txt'
  ])('still rejects %s after enabling the option', async (name) => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'kl-zip-strip-'))
    try {
      const zipPath = join(dir, 'payload.zip')
      await fs.writeFile(zipPath, buildStoredZip([{ name }]))
      await expect(
        extractZip({ zipPath, destDir: join(dir, 'out'), stripCurrentDirectory: true })
      ).rejects.toThrow('补丁路径无效')
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('still rejects duplicates after stripping the prefix', async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'kl-zip-strip-'))
    try {
      const zipPath = join(dir, 'payload.zip')
      await fs.writeFile(
        zipPath,
        buildStoredZip([
          { name: './a.txt', content: Buffer.from('one') },
          { name: 'a.txt', content: Buffer.from('two') }
        ])
      )
      await expect(
        extractZip({ zipPath, destDir: join(dir, 'out'), stripCurrentDirectory: true })
      ).rejects.toThrow('补丁包路径重复')
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})
