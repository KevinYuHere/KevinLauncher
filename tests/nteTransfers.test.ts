import { createHash } from 'node:crypto'
import { existsSync, promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  parseNteResList,
  type NteContentIdentity,
  type NteFileEntry,
  type NteManifest,
  type NtePatchRecord,
  type NteTarget
} from '../src/main/update/nteProtocol'
import { nteCachePath } from '../src/main/update/nteInstall'
import type { NteInstall, NteLocalManifest } from '../src/main/update/nteInstall'
import {
  executeNteTransfers,
  prepareNteTransfers,
  type NteTransferExecuteOptions,
  type NteTransferProgress
} from '../src/main/update/nteTransfers'
import { downloadNteManifestFiles } from '../src/main/update/nteDownload'

// The only seam here is the HTTP transfer boundary: the production executor,
// cache hashing, retry and marker code runs unchanged. By default it delegates
// to the real shared downloader, so cache-only cases still exercise production
// behavior; individual progress cases stream chunks through this callback.
const downloadSeam = vi.hoisted(() => ({
  handler: null as null | ((
    root: string,
    entry: NteFileEntry,
    roots: readonly string[],
    branch: string,
    signal: AbortSignal,
    onProgress?: (done: number, total: number) => void
  ) => Promise<void>)
}))

vi.mock('../src/main/update/nteDownload', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/update/nteDownload')>()
  return {
    ...actual,
    downloadNteEntry: (
      root: string,
      entry: NteFileEntry,
      roots: readonly string[],
      branch: string,
      signal: AbortSignal,
      onProgress?: (done: number, total: number) => void
    ) => downloadSeam.handler
      ? downloadSeam.handler(root, entry, roots, branch, signal, onProgress)
      : actual.downloadNteEntry(root, entry, roots, branch, signal, onProgress)
  }
})

const OLD_VERSION = '1.5.12'
const TARGET_VERSION = '1.5.13'
const ROOT = 'D:/personal/Graduate/discover/KevinLauncher'
const HPATCHZ = join(ROOT, 'resources', 'hpatchz.exe')
const hasHpatchz = existsSync(HPATCHZ)
const tempRoots: string[] = []

// A real, uncompressed HDIFF13 fixture generated offline with HDiffPatch
// hdiffz v5.1.3 from the two synthetic buffers below. No game content, user
// data or Starward artifact is involved.
const PATCH_OLD = Buffer.from('hello old world! '.repeat(20))
const PATCH_NEW = Buffer.concat([PATCH_OLD.subarray(0, 50), Buffer.from('TAIL-CHANGED')])
const PATCH_BYTES = Buffer.from(
  'SERJRkYxMyYAPoJUAQMAAgAAAAwAAAAyID1UQUlMLUNIQU5HRUQ=',
  'base64'
)

afterEach(async () => {
  downloadSeam.handler = null
  vi.restoreAllMocks()
  await Promise.all(tempRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })))
})

async function tempRoot(): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'kl-nte-transfers-')))
  tempRoots.push(root)
  return root
}

function md5(data: Buffer | string): string {
  return createHash('md5').update(data).digest('hex')
}

function identity(data: Buffer): NteContentIdentity {
  return { md5: md5(data), size: data.length }
}

function resListXml(version: string, files: { path: string; data: Buffer }[]): string {
  return `<?xml version="1.0" encoding="utf-8"?>\n<ResList version="${version}" tag="baseTag">` +
    files.map((file) =>
      `<Res filename="${file.path}" filesize="${file.data.length}" md5="${md5(file.data)}"/>`
    ).join('') + '</ResList>'
}

function makeManifest(version: string, files: { path: string; data: Buffer }[]): {
  xml: string
  manifest: NteManifest
} {
  const xml = resListXml(version, files)
  return { xml, manifest: parseNteResList(xml, version) }
}

function makeTarget(
  files: { path: string; data: Buffer }[],
  patches: NtePatchRecord[] = []
): NteTarget {
  const { xml, manifest } = makeManifest(TARGET_VERSION, files)
  const listHash = md5(Buffer.from(xml, 'utf8'))
  const diffHash = md5('synthetic diff list')
  return {
    branch: 'PC_150',
    version: TARGET_VERSION,
    listHash,
    diffHash,
    releaseXml:
      `<?xml version="1.0" encoding="utf-8"?>\n<config><ResVersion>${TARGET_VERSION}</ResVersion>` +
      `<ResSize>4096</ResSize><Extra><listHash>${listHash}</listHash>` +
      `<diffHash>${diffHash}</diffHash></Extra></config>`,
    manifestXml: xml,
    resourceRoots: ['https://yhcdn1.wmupd.com/clientRes'],
    manifest,
    patches
  }
}

// Two more real hdiffz v5.1.3 fixtures: old -> +"-mid-step" -> +"-final-step".
const MID_PATCH = Buffer.from('SERJRkYxMyYAgl2CVAEEAAIAAAAJAAAAglQiXC1taWQtc3RlcA==', 'base64')
const FINAL_PATCH = Buffer.from('SERJRkYxMyYAgmiCXQEEAAIAAAALAAAAgl0iZy1maW5hbC1zdGVw', 'base64')

function patchRecord(
  oldData: Buffer,
  newData: Buffer,
  patchData: Buffer
): NtePatchRecord {
  return {
    oldFile: identity(oldData),
    newFile: identity(newData),
    patch: {
      path: `__nte_patch__/${md5(patchData)}.${patchData.length}`,
      size: patchData.length,
      md5: md5(patchData),
      source: { kind: 'resource', blocks: [] }
    }
  }
}

function localManifest(path: string, data: Buffer): NteLocalManifest {
  const { xml, manifest } = makeManifest(OLD_VERSION, [{ path, data }])
  return { xml, manifest, mtimeMs: Date.now() }
}

function installAt(root: string): NteInstall {
  return { root } as NteInstall
}

async function write(path: string, data: Buffer | string): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true })
  await fs.writeFile(path, data)
}

async function seedCache(root: string, entry: NteFileEntry, data: Buffer): Promise<string> {
  const cache = nteCachePath(root, entry.md5, entry.size)
  await write(cache, data)
  return cache
}

function executeOptions(overrides: NteTransferExecuteOptions = {}): NteTransferExecuteOptions {
  return {
    requireSpace: async () => undefined,
    ...overrides
  }
}

describe('NTE transfer planning', () => {
  it('prefers a direct signed patch for pre-download and never selects the full target', async () => {
    const root = await tempRoot()
    const path = 'Client/Data/preload.bin'
    const patchData = Buffer.from('small signed delta')
    const record = patchRecord(PATCH_OLD, PATCH_NEW, patchData)
    const target = makeTarget([{ path, data: PATCH_NEW }], [record])
    await write(join(root, ...path.split('/')), PATCH_OLD)

    const plan = await prepareNteTransfers(
      installAt(root), target, target.manifest.files, localManifest(path, PATCH_OLD),
      'preDownload', new AbortController().signal
    )

    expect(plan.mode).toBe('preDownload')
    expect(plan.artifacts).toHaveLength(1)
    expect(plan.artifacts[0].purpose).toBe('patch')
    expect(plan.artifacts[0].md5).toBe(md5(patchData))
    expect(plan.operations[0].route?.steps).toHaveLength(1)
    expect(plan.targetBytes).toBe(PATCH_NEW.length)
    expect(plan.selectedBytes).toBe(patchData.length)
    expect(plan.space.additionalBytes).toBe(patchData.length)
  })

  it('dedupes one shared patch artifact across target paths', async () => {
    const root = await tempRoot()
    const paths = ['Client/Data/a.bin', 'Client/Data/b.bin']
    const patchData = Buffer.from('one shared delta')
    const record = patchRecord(PATCH_OLD, PATCH_NEW, patchData)
    const target = makeTarget(paths.map((path) => ({ path, data: PATCH_NEW })), [record])
    const local = localManifest(paths[0], PATCH_OLD)
    local.manifest = makeManifest(OLD_VERSION, paths.map((path) => ({ path, data: PATCH_OLD }))).manifest
    for (const path of paths) await write(join(root, ...path.split('/')), PATCH_OLD)

    const plan = await prepareNteTransfers(
      installAt(root), target, target.manifest.files, local,
      'preDownload', new AbortController().signal
    )

    expect(plan.artifacts).toHaveLength(1)
    expect(plan.artifacts[0].size).toBe(patchData.length)
    expect(plan.selectedBytes).toBe(patchData.length)
  })

  it('plans a multi-step formal route and keeps the full resource only as fallback', async () => {
    const root = await tempRoot()
    const path = 'Client/Data/multi.bin'
    const mid = Buffer.from('intermediate target content')
    const patchA = Buffer.from('old-to-mid')
    const patchB = Buffer.from('mid-to-target')
    const target = makeTarget([{ path, data: PATCH_NEW }], [
      patchRecord(PATCH_OLD, mid, patchA),
      patchRecord(mid, PATCH_NEW, patchB)
    ])
    await write(join(root, ...path.split('/')), PATCH_OLD)

    const plan = await prepareNteTransfers(
      installAt(root), target, target.manifest.files, localManifest(path, PATCH_OLD),
      'update', new AbortController().signal
    )

    expect(plan.operations[0].route?.steps).toHaveLength(2)
    expect(plan.artifacts.map((item) => item.purpose)).toEqual(['patch', 'patch'])
    expect(plan.artifacts.map((item) => item.md5)).toEqual([md5(patchA), md5(patchB)])
    expect(plan.fallbackArtifacts).toHaveLength(1)
    expect(plan.fallbackArtifacts[0].md5).toBe(md5(PATCH_NEW))
    expect(plan.space.additionalBytes).toBe(
      patchA.length + patchB.length + mid.length + PATCH_NEW.length
    )
  })

  it('keeps the full resource when a route is not strictly cheaper', async () => {
    const root = await tempRoot()
    const path = 'Client/Data/not-cheaper.bin'
    const equalSizedPatch = Buffer.alloc(PATCH_NEW.length, 0x42)
    const target = makeTarget([{ path, data: PATCH_NEW }], [
      patchRecord(PATCH_OLD, PATCH_NEW, equalSizedPatch)
    ])
    await write(join(root, ...path.split('/')), PATCH_OLD)

    const plan = await prepareNteTransfers(
      installAt(root), target, target.manifest.files, localManifest(path, PATCH_OLD),
      'update', new AbortController().signal
    )

    expect(plan.operations[0].route).toBeNull()
    expect(plan.artifacts).toHaveLength(1)
    expect(plan.artifacts[0].purpose).toBe('full')
    expect(plan.fallbackArtifacts).toHaveLength(0)
  })

  it('accounts resumable patch partials and preserves Pak/block source metadata', async () => {
    const root = await tempRoot()
    const path = 'Client/Data/pak.bin'
    const patchData = Buffer.from('partial patch payload')
    const record = patchRecord(PATCH_OLD, PATCH_NEW, patchData)
    record.patch.source = { kind: 'resource', blocks: [
      { index: 0, start: 0, size: 7, md5: md5(patchData.subarray(0, 7)) },
      { index: 1, start: 7, size: patchData.length - 7, md5: md5(patchData.subarray(7)) }
    ] }
    const target = makeTarget([{ path, data: PATCH_NEW }], [record])
    await write(join(root, ...path.split('/')), PATCH_OLD)
    const partial = nteCachePath(root, md5(patchData), patchData.length) + '.part'
    await write(partial, patchData.subarray(0, 6))

    const plan = await prepareNteTransfers(
      installAt(root), target, target.manifest.files, localManifest(path, PATCH_OLD),
      'preDownload', new AbortController().signal
    )
    expect(plan.remainingBytes).toBe(patchData.length - 6)
    expect(plan.artifacts[0].entry.source.kind).toBe('resource')
    expect(plan.artifacts[0].entry.source.kind === 'resource' &&
      plan.artifacts[0].entry.source.blocks).toHaveLength(2)
  })
})

describe('NTE transfer execution', () => {
  it('pre-download fills only the patch cache and leaves live game data untouched', async () => {
    const root = await tempRoot()
    const path = 'Client/Data/pre.bin'
    const patchData = Buffer.from('preload delta bytes')
    const record = patchRecord(PATCH_OLD, PATCH_NEW, patchData)
    const target = makeTarget([{ path, data: PATCH_NEW }], [record])
    const live = join(root, ...path.split('/'))
    await write(live, PATCH_OLD)
    const plan = await prepareNteTransfers(
      installAt(root), target, target.manifest.files, localManifest(path, PATCH_OLD),
      'preDownload', new AbortController().signal
    )
    const downloads = vi.fn(async (artifact: { path: string }) => {
      await write(artifact.path, patchData)
    })

    const result = await executeNteTransfers(
      installAt(root), target, plan, 'preDownload', new AbortController().signal,
      undefined, executeOptions({ downloadArtifact: downloads })
    )

    expect(downloads).toHaveBeenCalledTimes(1)
    expect(result.completedBytes).toBe(patchData.length)
    expect(await fs.readFile(nteCachePath(root, md5(patchData), patchData.length))).toEqual(patchData)
    expect((await fs.stat(nteCachePath(root, md5(patchData), patchData.length) + '.verified')).isFile())
      .toBe(true)
    expect(await fs.readFile(live)).toEqual(PATCH_OLD)
    await expect(fs.stat(join(root, ...path.split('/')))).resolves.toBeDefined()
    await expect(fs.stat(nteCachePath(root, md5(PATCH_NEW), PATCH_NEW.length)))
      .rejects.toMatchObject({ code: 'ENOENT' })
    expect(result.verifiedTargets).toBe(0)
  })

  it.skipIf(!hasHpatchz)('reuses a preloaded patch in a formal update and writes only target cache', async () => {
    const root = await tempRoot()
    const path = 'Client/Data/formal.bin'
    const record = patchRecord(PATCH_OLD, PATCH_NEW, PATCH_BYTES)
    const target = makeTarget([{ path, data: PATCH_NEW }], [record])
    const live = join(root, ...path.split('/'))
    await write(live, PATCH_OLD)
    await seedCache(root, record.patch, PATCH_BYTES)
    const prePlan = await prepareNteTransfers(
      installAt(root), target, target.manifest.files, localManifest(path, PATCH_OLD),
      'preDownload', new AbortController().signal
    )
    const preResult = await executeNteTransfers(
      installAt(root), target, prePlan, 'preDownload', new AbortController().signal,
      undefined, executeOptions()
    )
    expect(preResult.completedBytes).toBe(PATCH_BYTES.length)

    const plan = await prepareNteTransfers(
      installAt(root), target, target.manifest.files, localManifest(path, PATCH_OLD),
      'update', new AbortController().signal
    )
    expect(plan.operations[0].route).not.toBeNull()
    const progress: NteTransferProgress[] = []
    const result = await executeNteTransfers(
      installAt(root), target, plan, 'update', new AbortController().signal,
      (item) => progress.push(item), executeOptions({ hpatchzPath: HPATCHZ })
    )

    expect(result.fallbackPaths).toEqual([])
    expect(result.appliedPatches).toHaveLength(1)
    expect(await fs.readFile(nteCachePath(root, md5(PATCH_NEW), PATCH_NEW.length))).toEqual(PATCH_NEW)
    const marker = JSON.parse(await fs.readFile(
      nteCachePath(root, md5(PATCH_NEW), PATCH_NEW.length) + '.verified', 'utf8'
    ))
    expect(marker).toMatchObject({ md5: md5(PATCH_NEW), size: PATCH_NEW.length })
    // The live file is the old source until C commits the new cache.
    expect(await fs.readFile(live)).toEqual(PATCH_OLD)
    expect(progress.some((item) => item.phase === 'applying')).toBe(true)
    expect(progress.at(-1)?.phase).toBe('done')
    expect(await fs.readdir(join(root, '.kl-nte', 'cache'))).not.toContain(
      `${md5(PATCH_BYTES)}.${PATCH_BYTES.length}`
    )
  })

  it.skipIf(!hasHpatchz)('applies a multi-step signed route and removes intermediate caches', async () => {
    const root = await tempRoot()
    const path = 'Client/Data/multi-step.bin'
    const mid = Buffer.concat([PATCH_OLD, Buffer.from('-mid-step')])
    const final = Buffer.concat([mid, Buffer.from('-final-step')])
    const patchA = MID_PATCH
    const patchB = FINAL_PATCH
    const target = makeTarget([{ path, data: final }], [
      patchRecord(PATCH_OLD, mid, patchA),
      patchRecord(mid, final, patchB)
    ])
    const live = join(root, ...path.split('/'))
    await write(live, PATCH_OLD)
    await seedCache(root, target.patches![0].patch, patchA)
    await seedCache(root, target.patches![1].patch, patchB)

    const plan = await prepareNteTransfers(
      installAt(root), target, target.manifest.files, localManifest(path, PATCH_OLD),
      'update', new AbortController().signal
    )
    expect(plan.operations[0].route?.steps).toHaveLength(2)
    const result = await executeNteTransfers(
      installAt(root), target, plan, 'update', new AbortController().signal,
      undefined, executeOptions({ hpatchzPath: HPATCHZ })
    )

    expect(result.fallbackPaths).toEqual([])
    expect(result.appliedPatches).toHaveLength(2)
    expect(await fs.readFile(nteCachePath(root, md5(final), final.length))).toEqual(final)
    expect(await fs.readFile(live)).toEqual(PATCH_OLD)
    const cacheDir = join(root, '.kl-nte', 'cache')
    const names = await fs.readdir(cacheDir)
    expect(names).not.toContain(`${md5(mid)}.${mid.length}`)
    expect(names).toContain(`${md5(final)}.${final.length}`)
  })

  it('falls back to the full resource when the patch source no longer matches', async () => {
    const root = await tempRoot()
    const path = 'Client/Data/source-mismatch.bin'
    const record = patchRecord(PATCH_OLD, PATCH_NEW, PATCH_BYTES)
    const target = makeTarget([{ path, data: PATCH_NEW }], [record])
    const live = join(root, ...path.split('/'))
    const corrupt = Buffer.from(PATCH_OLD)
    corrupt[0] ^= 0xff
    await write(live, corrupt)
    await seedCache(root, record.patch, PATCH_BYTES)
    const plan = await prepareNteTransfers(
      installAt(root), target, target.manifest.files, localManifest(path, PATCH_OLD),
      'update', new AbortController().signal
    )
    expect(plan.operations[0].route).not.toBeNull()
    const spaceChecks: number[] = []
    const downloads = vi.fn(async (artifact: { path: string }) => {
      await write(artifact.path, PATCH_NEW)
    })

    const result = await executeNteTransfers(
      installAt(root), target, plan, 'update', new AbortController().signal,
      undefined,
      executeOptions({
        hpatchzPath: HPATCHZ,
        downloadArtifact: downloads,
        requireSpace: async (needs) => { spaceChecks.push(needs[0]?.bytes ?? 0) }
      })
    )

    expect(result.fallbackPaths).toEqual([path])
    expect(downloads).toHaveBeenCalledTimes(1)
    // Initial plan admission, then the fallback reserve check.
    expect(spaceChecks).toHaveLength(2)
    expect(await fs.readFile(nteCachePath(root, md5(PATCH_NEW), PATCH_NEW.length))).toEqual(PATCH_NEW)
    expect(await fs.readFile(live)).toEqual(corrupt)
  })

  it('falls back to the full resource when applying a delta fails, without touching the live file', async () => {
    const root = await tempRoot()
    const path = 'Client/Data/apply-error.bin'
    const record = patchRecord(PATCH_OLD, PATCH_NEW, PATCH_BYTES)
    const target = makeTarget([{ path, data: PATCH_NEW }], [record])
    const live = join(root, ...path.split('/'))
    await write(live, PATCH_OLD)
    await seedCache(root, record.patch, PATCH_BYTES)
    const plan = await prepareNteTransfers(
      installAt(root), target, target.manifest.files, localManifest(path, PATCH_OLD),
      'update', new AbortController().signal
    )
    let fullDownloads = 0
    const result = await executeNteTransfers(
      installAt(root), target, plan, 'update', new AbortController().signal,
      undefined,
      executeOptions({
        applyPatch: async () => { throw new Error('synthetic hpatch failure') },
        downloadArtifact: async (artifact) => {
          fullDownloads++
          await write(artifact.path, PATCH_NEW)
        }
      })
    )

    expect(fullDownloads).toBe(1)
    expect(result.fallbackPaths).toEqual([path])
    expect(await fs.readFile(live)).toEqual(PATCH_OLD)
    expect(await fs.readFile(nteCachePath(root, md5(PATCH_NEW), PATCH_NEW.length))).toEqual(PATCH_NEW)
  })

  it('falls back when the downloaded delta is corrupt, but not on a plain network failure', async () => {
    const root = await tempRoot()
    const path = 'Client/Data/delta-network.bin'
    const record = patchRecord(PATCH_OLD, PATCH_NEW, PATCH_BYTES)
    const target = makeTarget([{ path, data: PATCH_NEW }], [record])
    const live = join(root, ...path.split('/'))
    await write(live, PATCH_OLD)
    const plan = await prepareNteTransfers(
      installAt(root), target, target.manifest.files, localManifest(path, PATCH_OLD),
      'update', new AbortController().signal
    )

    const network = vi.fn(async (artifact: { purpose: string }) => {
      if (artifact.purpose === 'patch') throw new Error('下载失败：HTTP 503')
    })
    await expect(executeNteTransfers(
      installAt(root), target, plan, 'update', new AbortController().signal,
      undefined, executeOptions({ downloadArtifact: network })
    )).rejects.toThrow(/HTTP 503/)
    expect(network).toHaveBeenCalledTimes(1)
    await expect(fs.stat(nteCachePath(root, md5(PATCH_NEW), PATCH_NEW.length)))
      .rejects.toMatchObject({ code: 'ENOENT' })

    const corrupt = vi.fn(async (artifact: { purpose: string; path: string }) => {
      if (artifact.purpose === 'patch') throw new Error('文件校验失败（MD5 不匹配）')
      await write(artifact.path, PATCH_NEW)
    })
    const result = await executeNteTransfers(
      installAt(root), target, plan, 'update', new AbortController().signal,
      undefined, executeOptions({ downloadArtifact: corrupt })
    )
    expect(result.fallbackPaths).toEqual([path])
    expect(await fs.readFile(nteCachePath(root, md5(PATCH_NEW), PATCH_NEW.length))).toEqual(PATCH_NEW)
    expect(await fs.readFile(live)).toEqual(PATCH_OLD)
  })

  it('honors cancellation during patch application and does not fall back', async () => {
    const root = await tempRoot()
    const path = 'Client/Data/cancel.bin'
    const record = patchRecord(PATCH_OLD, PATCH_NEW, PATCH_BYTES)
    const target = makeTarget([{ path, data: PATCH_NEW }], [record])
    const live = join(root, ...path.split('/'))
    await write(live, PATCH_OLD)
    await seedCache(root, record.patch, PATCH_BYTES)
    const plan = await prepareNteTransfers(
      installAt(root), target, target.manifest.files, localManifest(path, PATCH_OLD),
      'update', new AbortController().signal
    )
    const controller = new AbortController()
    const downloads = vi.fn(async () => undefined)

    await expect(executeNteTransfers(
      installAt(root), target, plan, 'update', controller.signal,
      undefined,
      executeOptions({
        applyPatch: async () => {
          controller.abort(new Error('synthetic cancellation'))
          throw new Error('process stopped')
        },
        downloadArtifact: downloads
      })
    )).rejects.toThrow(/synthetic cancellation/)

    expect(downloads).not.toHaveBeenCalled()
    expect(await fs.readFile(live)).toEqual(PATCH_OLD)
    await expect(fs.stat(nteCachePath(root, md5(PATCH_NEW), PATCH_NEW.length)))
      .rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('reuses one shared full-target cache for two target paths', async () => {
    const root = await tempRoot()
    const paths = ['Client/Data/shared-a.bin', 'Client/Data/shared-b.bin']
    const target = makeTarget(paths.map((path) => ({ path, data: PATCH_NEW })))
    const plan = await prepareNteTransfers(
      installAt(root), target, target.manifest.files, null,
      'update', new AbortController().signal
    )
    expect(plan.artifacts).toHaveLength(1)
    const downloads = vi.fn(async (artifact: { path: string }) => {
      await write(artifact.path, PATCH_NEW)
    })
    const result = await executeNteTransfers(
      installAt(root), target, plan, 'update', new AbortController().signal,
      undefined, executeOptions({ downloadArtifact: downloads })
    )
    expect(downloads).toHaveBeenCalledTimes(1)
    expect(result.verifiedTargets).toBe(2)
    expect(result.completedBytes).toBe(PATCH_NEW.length * 2)
    await expect(fs.stat(join(root, ...paths[0].split('/'))))
      .rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('streams the resumable suffix, grows a rejected cache, and reports a verified cache as zero', async () => {
    const root = await tempRoot()
    const path = 'Client/Data/progress.bin'
    const data = Buffer.from(Array.from({ length: 100 }, (_, index) => index))
    const target = makeTarget([{ path, data }])
    const entry = target.manifest.files[0]
    const cache = nteCachePath(root, entry.md5, entry.size)
    const part = cache + '.part'
    await write(part, data.subarray(0, 40))

    const signal = new AbortController().signal
    let plan = await prepareNteTransfers(
      installAt(root), target, target.manifest.files, null, 'update', signal
    )
    expect(plan.remainingBytes).toBe(60)

    // Stream 40 -> 60 -> 80 -> 100 through the real downloader callback shape,
    // exactly as a resumable range transfer would.
    downloadSeam.handler = async (_root, _entry, _roots, _branch, transferSignal, onProgress) => {
      transferSignal.throwIfAborted()
      onProgress?.(40, data.length)
      await fs.appendFile(part, data.subarray(40, 60))
      onProgress?.(60, data.length)
      await fs.appendFile(part, data.subarray(60, 80))
      onProgress?.(80, data.length)
      await fs.appendFile(part, data.subarray(80))
      onProgress?.(data.length, data.length)
      await fs.rename(part, cache)
    }
    const first: NteTransferProgress[] = []
    const firstResult = await executeNteTransfers(
      installAt(root), target, plan, 'update', signal,
      (item) => first.push(item), executeOptions()
    )
    expect(firstResult.downloadedBytes).toBe(60)
    expect(first.filter((item) => item.phase === 'downloading').at(-1)).toMatchObject({
      downloadedBytes: 60,
      totalDownloadBytes: 60
    })
    expect(first.map((item) => item.phase)).toEqual(
      expect.arrayContaining(['checking', 'downloading', 'verifying', 'done'])
    )
    expect(await fs.readFile(cache)).toEqual(data)

    // A same-size stale cache makes planning look free. Verification must reject
    // it and grow the expected payload before the replacement bytes arrive.
    await fs.writeFile(cache, Buffer.alloc(data.length, 0xaa))
    plan = await prepareNteTransfers(
      installAt(root), target, target.manifest.files, null, 'update', signal
    )
    expect(plan.remainingBytes).toBe(0)
    downloadSeam.handler = async (_root, _entry, _roots, _branch, transferSignal, onProgress) => {
      transferSignal.throwIfAborted()
      onProgress?.(0, data.length)
      await write(part, data.subarray(0, 50))
      onProgress?.(50, data.length)
      await fs.appendFile(part, data.subarray(50))
      onProgress?.(data.length, data.length)
      await fs.rename(part, cache)
    }
    const stale: NteTransferProgress[] = []
    const staleResult = await executeNteTransfers(
      installAt(root), target, plan, 'update', signal,
      (item) => stale.push(item), executeOptions()
    )
    expect(staleResult.downloadedBytes).toBe(data.length)
    expect(stale.some((item) => item.phase === 'downloading' && item.totalDownloadBytes === data.length))
      .toBe(true)
    expect(stale.filter((item) => item.phase === 'downloading').at(-1)).toMatchObject({
      downloadedBytes: data.length,
      totalDownloadBytes: data.length
    })

    // A valid fully cached payload is verified without any network transfer.
    plan = await prepareNteTransfers(
      installAt(root), target, target.manifest.files, null, 'update', signal
    )
    expect(plan.remainingBytes).toBe(0)
    downloadSeam.handler = async () => { throw new Error('unexpected network transfer') }
    const cached: NteTransferProgress[] = []
    const cachedResult = await executeNteTransfers(
      installAt(root), target, plan, 'update', signal,
      (item) => cached.push(item), executeOptions()
    )
    expect(cachedResult.downloadedBytes).toBe(0)
    expect(cached.every((item) => item.downloadedBytes === 0)).toBe(true)
  })


  it('writes verified markers through the legacy manifest downloader without network', async () => {
    const root = await tempRoot()
    const data = Buffer.from('existing verified cache')
    const entry: NteFileEntry = {
      path: 'Client/Data/cached.bin',
      size: data.length,
      md5: md5(data),
      source: { kind: 'resource', blocks: [] }
    }
    await seedCache(root, entry, data)
    await downloadNteManifestFiles(
      root, { version: TARGET_VERSION } as NteManifest, [entry],
      ['https://yhcdn1.wmupd.com/clientRes'], 'PC_150', new AbortController().signal
    )
    expect((await fs.stat(nteCachePath(root, entry.md5, entry.size) + '.verified')).isFile()).toBe(true)
  })
})
