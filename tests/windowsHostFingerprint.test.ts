import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import catalog from '../src/shared/wallpaperModelAssets.json'
import { isHotUpdateCompatible } from '../src/main/services/appUpdateManifest'
import {
  HOST_TEXT_ENDINGS,
  LEGACY_HOST_BASELINE,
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

describe('legacy shared-host projection', () => {
  const inventory = 'synthetic-inventory'
  const text = [
    Buffer.from('loader\nline\n', 'utf8'),
    Buffer.from('application-owned hud\n', 'utf8'),
    Buffer.from('entry\n', 'utf8')
  ]
  const binary = Buffer.from([0, 1, 2, 255])
  const files = [...text, binary]
  const textIndexes = new Set([0, 1, 2])
  const excludedIndex = 1
  const variant = (source: Buffer[], ending: 'lf' | 'crlf'): Buffer[] => source.map((content, index) =>
    textIndexes.has(index) ? convertTextNewlines(content, ending) : content)
  const lfFiles = files
  const crlfFiles = variant(files, 'crlf')
  const shared = (source: Buffer[], value = inventory) =>
    sha256HostInputs(source.filter((_, index) => index !== excludedIndex), value)
  const baseline = {
    version: 'test',
    appOwnedFiles: ['excluded'],
    fullSha256: {
      lf: sha256HostInputs(lfFiles, inventory),
      crlf: sha256HostInputs(crlfFiles, inventory)
    },
    sharedSha256: {
      lf: shared(lfFiles),
      crlf: shared(crlfFiles)
    }
  }
  const legacy = { excludedIndexes: [excludedIndex], baseline }

  it('projects a changed application-owned input onto the pinned full pair in both directions', () => {
    const changed = [files[0], Buffer.from('new application-owned hud\n'), files[2], files[3]]
    expect(computeHostCompatibility({
      files: changed, textIndexes, inventory, legacy
    })).toEqual({
      hostSha256: baseline.fullSha256.lf,
      hostSha256Alternates: [baseline.fullSha256.crlf],
      legacyProjection: 'test'
    })
    expect(computeHostCompatibility({
      files: variant(changed, 'crlf'), textIndexes, inventory, legacy
    })).toEqual({
      hostSha256: baseline.fullSha256.crlf,
      hostSha256Alternates: [baseline.fullSha256.lf],
      legacyProjection: 'test'
    })
  })

  it('ignores an additional application-owned source at the end of the host list', () => {
    const extra = Buffer.from('extra application-owned source\n', 'utf8')
    const withExtra = [files[0], files[1], files[2], extra, files[3]]
    expect(computeHostCompatibility({
      files: withExtra,
      textIndexes: new Set([0, 1, 2, 3]),
      inventory,
      legacy: { excludedIndexes: [1, 3], baseline }
    })).toEqual({
      hostSha256: baseline.fullSha256.lf,
      hostSha256Alternates: [baseline.fullSha256.crlf],
      legacyProjection: 'test'
    })
  })

  it('never projects when a shared input changed', () => {
    const changed = [Buffer.from('changed loader\n'), files[1], files[2], files[3]]
    const result = computeHostCompatibility({ files: changed, textIndexes, inventory, legacy })
    expect(result.hostSha256).toBe(sha256HostInputs(changed, inventory))
    expect(result.hostSha256Alternates).not.toContain(baseline.fullSha256.lf)
    expect(result.hostSha256Alternates).not.toContain(baseline.fullSha256.crlf)
    expect(result.legacyProjection).toBeUndefined()
  })

  it('rejects invalid or empty projection boundaries', () => {
    expect(() => computeHostCompatibility({
      files, textIndexes, inventory, legacy: { excludedIndexes: [99], baseline }
    })).toThrow('宿主兼容')
    expect(() => computeHostCompatibility({
      files, textIndexes, inventory, legacy: { excludedIndexes: [], baseline }
    })).toThrow('宿主兼容')
    expect(() => computeHostCompatibility({
      files, textIndexes, inventory,
      legacy: { excludedIndexes: [excludedIndex], baseline: { ...baseline, sharedSha256: { lf: 'bad', crlf: 'bad' } } }
    })).toThrow('宿主兼容基线无效')
  })
})

const PINNED_HOST_COMMIT = 'd364b244632674009e46938c891f6046c6a32af2'
const PINNED_HUD_SPECS = [
  {
    file: 'scripts/kevin-hud/build.mjs', size: 2301,
    sha256: '1446b54ac46b2ce8fa035040e8cb8d86895d02068e7f27e0c956ca1a240127e1'
  },
  {
    file: 'scripts/kevin-hud/KevinHud.cs', size: 63345,
    sha256: '862a81a310145354c08d3a086456d0ea0adae7204e9bf4998e0f0daa1b0e06f7'
  }
] as const
const HOST_PROJECT_SOURCES = [
  'scripts/hoyo-archive/WindowsArchive.cs',
  'scripts/hoyo-archive/long-path.manifest',
  'scripts/build-windows-archive.mjs',
  'scripts/build-native-tools.mjs',
  ...LEGACY_HOST_BASELINE.appOwnedFiles,
  'scripts/build-windows-entry.mjs',
  'scripts/windows-entry/WindowsEntry.cs',
  'scripts/windows-entry/elevated.manifest',
  'src/shared/windowsLayout.json',
  'scripts/windows-executable.js'
]
const HOST_PACKAGED_FILES = [
  'shell/package.json',
  'shell/loader.js',
  'shell/out/main/index.js',
  'resources/hpatchz.exe',
  'resources/icon.ico',
  'resources/icon.png'
]
const HOST_LICENSES = [
  'Apache-2.0.txt',
  'NOTICE.md',
  'ONNX-Runtime-MIT.txt',
  'ONNX-Runtime-ThirdPartyNotices.txt'
]

/** The release commit may be absent from a shallow Windows CI checkout. */
const pinnedCommitAvailable = (() => {
  try {
    execFileSync('git', ['cat-file', '-e', PINNED_HOST_COMMIT + '^{commit}'], {
      cwd: process.cwd(), stdio: 'ignore', env: gitEnvironment()
    })
    return true
  } catch {
    return false
  }
})()

function gitEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_CONFIG_')) delete env[key]
  }
  return env
}

const readHostFile = (file: string): Promise<Buffer> => readFile(join(process.cwd(), file))

function readPinnedHud(file: string): Buffer {
  return execFileSync('git', ['show', PINNED_HOST_COMMIT + ':' + file], {
    cwd: process.cwd(), maxBuffer: 4 * 1024 * 1024, env: gitEnvironment()
  })
}

async function pinnedWallpaperInventory(ending?: 'lf' | 'crlf'): Promise<string> {
  const models = Object.entries(catalog)
    .sort(([left], [right]) => left < right ? -1 : 1)
    .map(([name, spec]) => [name, spec.size, spec.sha256] as [string, number, string])
  const licenses = await Promise.all(HOST_LICENSES.map(async name => ({
    name, bytes: await readHostFile('resources/wallpaper-models/licenses/' + name)
  })))
  return wallpaperInventoryJson({ models, licenses }, ending ?? null)
}

describe.skipIf(!pinnedCommitAvailable)('released v3.1.2 shared host', () => {
  it('recomputes the published full and shared digests from the release tree', async () => {
    expect(PINNED_HUD_SPECS.map(spec => spec.file)).toEqual([...LEGACY_HOST_BASELINE.appOwnedFiles])
    const oldHud = PINNED_HUD_SPECS.map(spec => {
      const bytes = readPinnedHud(spec.file)
      expect(bytes.length).toBe(spec.size)
      expect(sha256(bytes)).toBe(spec.sha256)
      return bytes
    })
    const packaged = await Promise.all(HOST_PACKAGED_FILES.map(readHostFile))
    const project = await Promise.all(HOST_PROJECT_SOURCES.map(file => {
      const hudIndex = LEGACY_HOST_BASELINE.appOwnedFiles.indexOf(file)
      return hudIndex >= 0 ? oldHud[hudIndex] : readHostFile(file)
    }))
    const files = [...packaged, ...project]
    const textIndexes = new Set([
      0, 1, 2,
      ...project.map((_, index) => packaged.length + index)
    ])
    // The checkout may materialize text as LF or CRLF. Normalize the audited
    // text inputs once so the proof itself is independent of the local ending.
    const lfFiles = files.map((bytes, index) =>
      textIndexes.has(index) ? convertTextNewlines(bytes, 'lf') : bytes)
    const lfInventory = await pinnedWallpaperInventory('lf')
    const crlfInventory = await pinnedWallpaperInventory('crlf')
    const inventoryForEnding = (ending: 'lf' | 'crlf') =>
      ending === 'lf' ? lfInventory : crlfInventory

    // The raw v3.1.2 pair still reproduces the published canonical/LF hashes.
    const original = computeHostCompatibility({
      files: lfFiles, textIndexes, inventory: lfInventory, inventoryForEnding
    })
    expect(original.hostSha256).toBe(LEGACY_HOST_BASELINE.fullSha256.lf)
    expect(original.hostSha256Alternates).toEqual([LEGACY_HOST_BASELINE.fullSha256.crlf])

    // The pinned shared constants are exactly the same serialization with the
    // two application-owned HUD sources removed.
    const excluded = new Set(project.flatMap((_, index) =>
      LEGACY_HOST_BASELINE.appOwnedFiles.includes(HOST_PROJECT_SOURCES[index])
        ? [packaged.length + index]
        : []))
    expect(excluded.size).toBe(2)
    expect(sha256HostInputs(lfFiles.filter((_, index) => !excluded.has(index)), lfInventory))
      .toBe(LEGACY_HOST_BASELINE.sharedSha256.lf)
    const crlfFiles = lfFiles.map((bytes, index) =>
      textIndexes.has(index) ? convertTextNewlines(bytes, 'crlf') : bytes)
    expect(sha256HostInputs(crlfFiles.filter((_, index) => !excluded.has(index)), crlfInventory))
      .toBe(LEGACY_HOST_BASELINE.sharedSha256.crlf)

    // An application-owned HUD change must still project to the same pair.
    const changedHud = oldHud.map(bytes => Buffer.concat([
      bytes, Buffer.from('\n// application-owned HUD change\n', 'utf8')
    ]))
    const changedProject = HOST_PROJECT_SOURCES.map((file, index) => {
      const hudIndex = LEGACY_HOST_BASELINE.appOwnedFiles.indexOf(file)
      return hudIndex >= 0 ? changedHud[hudIndex] : project[index]
    })
    const changedFiles = [...packaged, ...changedProject]
    const changedLfFiles = changedFiles.map((bytes, index) =>
      textIndexes.has(index) ? convertTextNewlines(bytes, 'lf') : bytes)
    const legacy = { excludedIndexes: [...excluded], baseline: LEGACY_HOST_BASELINE }
    expect(computeHostCompatibility({
      files: changedLfFiles, textIndexes, inventory: lfInventory, inventoryForEnding, legacy
    })).toEqual({
      hostSha256: LEGACY_HOST_BASELINE.fullSha256.lf,
      hostSha256Alternates: [LEGACY_HOST_BASELINE.fullSha256.crlf],
      legacyProjection: '3.1.2'
    })
    const changedCrlf = changedLfFiles.map((bytes, index) =>
      textIndexes.has(index) ? convertTextNewlines(bytes, 'crlf') : bytes)
    expect(computeHostCompatibility({
      files: changedCrlf, textIndexes, inventory: crlfInventory, inventoryForEnding, legacy
    })).toEqual({
      hostSha256: LEGACY_HOST_BASELINE.fullSha256.crlf,
      hostSha256Alternates: [LEGACY_HOST_BASELINE.fullSha256.lf],
      legacyProjection: '3.1.2'
    })

    // The runtime gate accepts the projected pair in both newline directions.
    const protocols = { shellProtocol: 2, installProtocol: 3, dataSchema: 1 }
    expect(isHotUpdateCompatible(
      { ...protocols, hostSha256: LEGACY_HOST_BASELINE.fullSha256.lf },
      {
        ...protocols, hostSha256: LEGACY_HOST_BASELINE.fullSha256.crlf,
        hostSha256Alternates: [LEGACY_HOST_BASELINE.fullSha256.lf]
      }
    )).toBe(true)
    expect(isHotUpdateCompatible(
      { ...protocols, hostSha256: LEGACY_HOST_BASELINE.fullSha256.crlf },
      {
        ...protocols, hostSha256: LEGACY_HOST_BASELINE.fullSha256.lf,
        hostSha256Alternates: [LEGACY_HOST_BASELINE.fullSha256.crlf]
      }
    )).toBe(true)

    // A real shared input difference must reject the projection.
    for (const index of [1, 3, 12]) {
      const changed = [...changedLfFiles]
      changed[index] = Buffer.concat([changed[index], Buffer.from('\nshared change\n')])
      const result = computeHostCompatibility({
        files: changed, textIndexes, inventory: lfInventory, inventoryForEnding, legacy
      })
      expect(result.legacyProjection).toBeUndefined()
      expect(result.hostSha256).not.toBe(LEGACY_HOST_BASELINE.fullSha256.lf)
      expect(result.hostSha256Alternates).not.toContain(LEGACY_HOST_BASELINE.fullSha256.crlf)
    }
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
