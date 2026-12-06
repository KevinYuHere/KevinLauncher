import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  HOST_TEXT_ENDINGS,
  computeHostCompatibility,
  convertTextNewlines,
  sha256HostInputs
} from '../scripts/host-fingerprint.mjs'
import { wallpaperInventoryJson } from '../scripts/verify-wallpaper-host.mjs'

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

/** The repo bytes behind the 18 audited inputs: 3 shell, 11 project, 4 licenses. */
const HOST_TEXT_INPUTS = [
  'shell/package.json',
  'shell/loader.js',
  'shell/out/main/index.js',
  'src/shared/windowsLayout.json',
  'scripts/windows-executable.js',
  'scripts/build-windows-archive.mjs',
  'scripts/build-native-tools.mjs',
  'scripts/build-windows-entry.mjs',
  'scripts/hoyo-archive/WindowsArchive.cs',
  'scripts/hoyo-archive/long-path.manifest',
  'scripts/kevin-hud/build.mjs',
  'scripts/kevin-hud/KevinHud.cs',
  'scripts/windows-entry/WindowsEntry.cs',
  'scripts/windows-entry/elevated.manifest',
  'resources/wallpaper-models/licenses/Apache-2.0.txt',
  'resources/wallpaper-models/licenses/NOTICE.md',
  'resources/wallpaper-models/licenses/ONNX-Runtime-MIT.txt',
  'resources/wallpaper-models/licenses/ONNX-Runtime-ThirdPartyNotices.txt'
]

describe('host fingerprint raw algorithm', () => {
  it('keeps the published length-prefix serialization byte-for-byte', () => {
    const files = [Buffer.from('alpha\nbeta\n', 'utf8'), Buffer.from([0, 1, 2, 255])]
    const inventory = '[["model.onnx",3,"abc"]]'
    const expected = createHash('sha256')
    for (const content of files) expected.update(String(content.length) + ':').update(content)
    expected.update('wallpaper-models\0').update(inventory)
    expect(sha256HostInputs(files, inventory)).toBe(expected.digest('hex'))
  })
})

describe('lossless newline normalization', () => {
  it('converts only CRLF/LF and preserves a BOM, multibyte text and lone CR', () => {
    const source = Buffer.from('\uFEFFhead\r\nbody\n酒\r尾', 'utf8')
    const lf = convertTextNewlines(source, 'lf')
    const crlf = convertTextNewlines(source, 'crlf')
    expect(lf.toString('utf8')).toBe('\uFEFFhead\nbody\n酒\r尾')
    expect(crlf.toString('utf8')).toBe('\uFEFFhead\r\nbody\r\n酒\r尾')
    expect(crlf.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]))
    expect(convertTextNewlines(lf, 'crlf')).toEqual(crlf)
    expect(convertTextNewlines(crlf, 'lf')).toEqual(lf)
  })

  it('refuses invalid UTF-8 and unknown newline styles', () => {
    expect(() => convertTextNewlines(Buffer.from([0xff, 0xfe]), 'lf')).toThrow('UTF-8')
    expect(() => convertTextNewlines(Buffer.from('a\n'), 'cr')).toThrow('换行风格')
  })

  it('decodes every audited production text input losslessly', async () => {
    expect(HOST_TEXT_ENDINGS).toEqual(['lf', 'crlf'])
    expect(HOST_TEXT_INPUTS).toHaveLength(18)
    for (const file of HOST_TEXT_INPUTS) {
      const bytes = await readFile(join(process.cwd(), file))
      const lf = convertTextNewlines(bytes, 'lf')
      const crlf = convertTextNewlines(bytes, 'crlf')
      expect(convertTextNewlines(lf, 'crlf'), file).toEqual(crlf)
      expect(convertTextNewlines(crlf, 'lf'), file).toEqual(lf)
    }
  })
})

describe('bounded host alternatives', () => {
  it('derives the same accepted raw pair in both newline directions', () => {
    const text = [Buffer.from('const a = 1\n// 中文\n', 'utf8'), Buffer.from('line\n', 'utf8')]
    const binary = Buffer.from([0, 1, 2, 255])
    const textIndexes = new Set([0, 1])
    const snapshot = {
      models: [['model.onnx', 4, sha256(Buffer.from('keep'))]] as [string, number, string][],
      licenses: [{ name: 'NOTICE.md', bytes: Buffer.from('notice\n', 'utf8') }]
    }
    const lfInventory = wallpaperInventoryJson(snapshot, 'lf')
    const crlfInventory = wallpaperInventoryJson(snapshot, 'crlf')
    const lfFiles = [...text, binary]
    const crlfFiles = [...text.map(bytes => convertTextNewlines(bytes, 'crlf')), binary]
    const compute = (files: Buffer[], inventory: string) => computeHostCompatibility({
      files,
      textIndexes,
      inventory,
      inventoryForEnding: (ending: 'lf' | 'crlf') => wallpaperInventoryJson(snapshot, ending)
    })

    const lf = compute(lfFiles, lfInventory)
    const crlf = compute(crlfFiles, crlfInventory)
    expect(lf.hostSha256).toBe(sha256HostInputs(lfFiles, lfInventory))
    expect(crlf.hostSha256).toBe(sha256HostInputs(crlfFiles, crlfInventory))
    expect(lf.hostSha256).not.toBe(crlf.hostSha256)
    expect(lf.hostSha256Alternates).toEqual([crlf.hostSha256])
    expect(crlf.hostSha256Alternates).toEqual([lf.hostSha256])
    expect(lf.hostSha256Alternates).not.toContain(lf.hostSha256)
    expect(crlf.hostSha256Alternates).not.toContain(crlf.hostSha256)
  })

  it('never converts binaries and publishes at most two unique valid digests', () => {
    const text = Buffer.from('a\n', 'utf8')
    const binary = Buffer.from([0, 255, 1, 2, 3])
    const result = computeHostCompatibility({
      files: [text, binary],
      textIndexes: new Set([0]),
      inventory: 'raw-inventory',
      inventoryForEnding: (ending: 'lf' | 'crlf') => 'inventory-' + ending
    })
    expect(result.hostSha256Alternates).toHaveLength(2)
    expect(new Set(result.hostSha256Alternates).size).toBe(2)
    for (const digest of [result.hostSha256, ...result.hostSha256Alternates]) {
      expect(digest).toMatch(/^[\da-f]{64}$/)
    }
    expect(result.hostSha256Alternates).toEqual([
      sha256HostInputs([text, binary], 'inventory-lf'),
      sha256HostInputs([convertTextNewlines(text, 'crlf'), binary], 'inventory-crlf')
    ])
  })

  it('omits alternatives when text or inventory cannot be measured', () => {
    const same = 'same-inventory'
    expect(computeHostCompatibility({
      files: [Buffer.from('no-newline'), Buffer.from([1, 2])],
      textIndexes: [0],
      inventory: same,
      inventoryForEnding: () => same
    }).hostSha256Alternates).toEqual([])
    expect(computeHostCompatibility({
      files: [Buffer.from([0xff])],
      textIndexes: [0],
      inventory: same,
      inventoryForEnding: () => same
    }).hostSha256Alternates).toEqual([])
    expect(computeHostCompatibility({
      files: [Buffer.from('a\n')],
      textIndexes: [0],
      inventory: same,
      inventoryForEnding: () => { throw new Error('unmeasurable') }
    }).hostSha256Alternates).toEqual([])
  })
})

describe('wallpaper inventory variants', () => {
  it('reuses measured model entries and only re-encodes fixed license texts', () => {
    const model: [string, number, string] = ['model.onnx', 4, sha256(Buffer.from('keep'))]
    const lfLicense = Buffer.from('one\ntwo\n', 'utf8')
    const snapshot = { models: [model], licenses: [{ name: 'NOTICE.md', bytes: lfLicense }] }

    expect(JSON.parse(wallpaperInventoryJson(snapshot))).toEqual([
      model,
      ['licenses/NOTICE.md', lfLicense.length, sha256(lfLicense)]
    ])
    const crlfLicense = Buffer.from('one\r\ntwo\r\n', 'utf8')
    expect(JSON.parse(wallpaperInventoryJson(snapshot, 'crlf'))).toEqual([
      model,
      ['licenses/NOTICE.md', crlfLicense.length, sha256(crlfLicense)]
    ])
    expect(JSON.parse(wallpaperInventoryJson(snapshot, 'lf'))).toEqual(JSON.parse(wallpaperInventoryJson(snapshot)))
  })

  it('rejects a license that is not lossless UTF-8 before it can become a variant', () => {
    const snapshot = {
      models: [] as [string, number, string][],
      licenses: [{ name: 'broken.txt', bytes: Buffer.from([0xff]) }]
    }
    expect(() => wallpaperInventoryJson(snapshot, 'lf')).toThrow('UTF-8')
    expect(() => wallpaperInventoryJson(snapshot)).not.toThrow()
  })
})
