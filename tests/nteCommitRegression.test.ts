import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  decodeNteResListUnverified,
  encodeNteResList,
  parseNteResList,
  type NteFileEntry,
  type NteTarget
} from '../src/main/update/nteProtocol'
import {
  assertNteOfficialChannel,
  nteCachePath,
  nteCacheStatus,
  planNteTarget,
  readLocalNteManifest,
  readNteInstall,
  verifyNteCacheEntry,
  NTE_CONFIG_INI,
  NTE_SDK_DIR
} from '../src/main/update/nteInstall'
import { createNteCommit, finishNteCommit, readNteCommitJournal } from '../src/main/update/nteCommit'
import { parseXml, xmlChild, xmlChildren, xmlText } from '../src/main/update/nteXml'

// These fixtures are generated locally. No official server, game installation
// or user credential is read or modified.

const OLD_VERSION = '1.5.12'
const TARGET_VERSION = '1.5.13'
const OFFICIAL_INI = '[Launcher]\nPublishName=publish_ob\nSerialNumber=10001\n'

interface FileSpec {
  path: string
  data: Buffer
}

const tempRoots: string[] = []

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })))
})

function md5(data: Buffer | string): string {
  return createHash('md5').update(data).digest('hex')
}

async function tempRoot(): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'kl-nte-commit-')))
  tempRoots.push(root)
  return root
}

async function write(path: string, data: string | Uint8Array): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true })
  await fs.writeFile(path, data)
}

async function makeInstall(configIni: string | null = OFFICIAL_INI): Promise<{ root: string; sdk: string }> {
  const root = await tempRoot()
  await write(
    join(root, 'Client', 'WindowsNoEditor', 'HT', 'Binaries', 'Win64', 'HTGame.exe'),
    Buffer.from('game')
  )
  await write(join(root, 'NTELauncher.exe'), Buffer.from('launcher'))
  const sdk = join(root, ...NTE_SDK_DIR.split('/'))
  await write(join(sdk, 'config.xml'),
    `<?xml version="1.0" encoding="utf-8"?>\n<config>` +
    `<ResVersion>${OLD_VERSION}</ResVersion>` +
    '<LocalBranch>PC_150</LocalBranch><ResSize>1</ResSize>' +
    `<Extra><listHash>${md5('old-list')}</listHash><diffHash>${md5('old-diff')}</diffHash></Extra></config>`)
  if (configIni !== null) await write(join(root, ...NTE_CONFIG_INI.split('/')), configIni)
  return { root, sdk }
}

function resListXml(version: string, files: FileSpec[], extra = ''): string {
  return `<?xml version="1.0" encoding="utf-8"?>\n<ResList version="${version}" tag="baseTag">` +
    files.map((file) =>
      `<Res filename="${file.path}" filesize="${file.data.length}" md5="${md5(file.data)}"/>`
    ).join('') + extra + '</ResList>'
}

function makeTarget(files: FileSpec[]): NteTarget {
  const manifestXml = resListXml(TARGET_VERSION, files)
  const listHash = md5(Buffer.from(manifestXml, 'utf8'))
  const diffHash = md5('diff-list')
  const releaseXml = `<?xml version="1.0" encoding="utf-8"?>\n<config>` +
    `<ResVersion>${TARGET_VERSION}</ResVersion><ResSize>4096</ResSize>` +
    `<Extra><listHash>${listHash}</listHash><diffHash>${diffHash}</diffHash></Extra></config>`
  return {
    branch: 'PC_150',
    version: TARGET_VERSION,
    listHash,
    diffHash,
    releaseXml,
    manifestXml,
    resourceRoots: ['https://yhcdn1.wmupd.com/clientRes'],
    manifest: parseNteResList(manifestXml, TARGET_VERSION)
  }
}

function entryAt(target: NteTarget, path: string): NteFileEntry {
  const entry = target.manifest.byPath.get(path.toLowerCase())
  if (!entry) throw new Error('fixture entry missing: ' + path)
  return entry
}

async function seedCache(root: string, entry: NteFileEntry, data: Buffer): Promise<string> {
  const path = nteCachePath(root, entry.md5, entry.size)
  await write(path, data)
  return path
}

async function seedOldResList(sdk: string, files: FileSpec[], extra = ''): Promise<void> {
  await write(join(sdk, 'ResList.xml'), encodeNteResList(resListXml(OLD_VERSION, files, extra), '1289'))
}

async function readSdkManifest(sdk: string): Promise<ReturnType<typeof parseXml>> {
  const bytes = await fs.readFile(join(sdk, 'ResList.xml'))
  return parseXml(decodeNteResListUnverified(bytes, '1289').toString('utf8'))
}

async function readSdkConfig(sdk: string) {
  return parseXml(await fs.readFile(join(sdk, 'config.xml'), 'utf8'))
}

describe('NTE commit cache sharing and legacy options', () => {
  it('publishes two targets sharing one (MD5,size) and preserves legacy BaseVersion', async () => {
    const { root, sdk } = await makeInstall()
    const shared = Buffer.from('shared-target-bytes')
    const paths = ['Client/Data/shared-a.bin', 'Client/Data/shared-b.bin']
    const target = makeTarget(paths.map((path) => ({ path, data: shared })))
    const entries = paths.map((path) => entryAt(target, path))
    expect(target.listHash).toBe(md5(Buffer.from(target.manifestXml, 'utf8')))

    await seedOldResList(sdk, [], '<BaseVersion tag="zh"><Res filename="Client/Base/opt.bin" ' +
      `filesize="1" md5="${md5('optional')}"/></BaseVersion>`)
    const cache = await seedCache(root, entries[0], shared)
    expect((await fs.stat(cache)).size).toBe(shared.length)

    const journal = await createNteCommit(root, target, entries, new AbortController().signal)
    expect(journal.actions).toHaveLength(2)
    await finishNteCommit(journal, new AbortController().signal, { fresh: true })

    for (const path of paths) {
      expect(await fs.readFile(join(root, ...path.split('/')))).toEqual(shared)
    }
    const localRoot = await readSdkManifest(sdk)
    const baseVersions = xmlChildren(localRoot, 'BaseVersion')
    expect(baseVersions).toHaveLength(1)
    expect(baseVersions[0].attributes).toContainEqual(['tag', 'zh'])
    expect(xmlChildren(baseVersions[0], 'Res')[0].attributes)
      .toContainEqual(['filename', 'Client/Base/opt.bin'])
    expect(parseNteResList(
      decodeNteResListUnverified(await fs.readFile(join(sdk, 'ResList.xml')), '1289').toString('utf8'),
      TARGET_VERSION
    ).files).toHaveLength(2)

    const config = await readSdkConfig(sdk)
    expect(xmlText(xmlChild(config, 'ResVersion'))).toBe(TARGET_VERSION)
    expect(xmlText(xmlChild(config, 'ResCount'))).toBe('2')
    expect(xmlChildren(config, 'Res')).toHaveLength(0)
    expect(await readNteCommitJournal(root)).toBeNull()
  })

  it('separates a size-only placeholder from a measured cache pass', async () => {
    const { root } = await makeInstall()
    const data = Buffer.from('cache-verification')
    const target = makeTarget([{ path: 'Client/Data/cache.bin', data }])
    const entry = entryAt(target, 'Client/Data/cache.bin')
    const cache = await seedCache(root, entry, data)

    const pending = await nteCacheStatus(root, entry)
    expect(pending.present).toBe(true)
    expect(pending.complete).toBe(false)
    expect(pending.pendingVerification).toBe(true)

    expect((await verifyNteCacheEntry(root, entry, new AbortController().signal)).state).toBe('verified')
    const measured = await nteCacheStatus(root, entry)
    expect(measured.complete).toBe(true)
    expect(measured.verified).toBe(true)
    expect(measured.pendingVerification).toBe(false)

    await fs.writeFile(cache, Buffer.alloc(data.length, 0x41))
    expect((await verifyNteCacheEntry(root, entry, new AbortController().signal)).state).toBe('corrupt')
    await expect(fs.stat(cache)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(fs.stat(cache + '.verified')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('keeps strict verification for a same-size live file when requested', async () => {
    const { root, sdk } = await makeInstall()
    const good = Buffer.from('correct-bytes')
    const bad = Buffer.from('corrupt-bytes')
    const path = 'Client/Data/repair.bin'
    const target = makeTarget([{ path, data: good }])
    const entry = entryAt(target, path)

    await seedOldResList(sdk, [{ path, data: good }])
    await write(join(root, ...path.split('/')), bad)
    await seedCache(root, entry, good)

    const install = await readNteInstall(root, new AbortController().signal)
    const local = await readLocalNteManifest(install, new AbortController().signal)
    expect(local?.manifest.byPath.get(path.toLowerCase())?.md5).toBe(entry.md5)
    const plan = await planNteTarget(root, target.manifest, local, new AbortController().signal, {
      verify: true
    })
    expect(plan.hashedFiles).toBe(1)
    expect(plan.changed.map((item) => item.path)).toContain(path)

    const journal = await createNteCommit(root, target, plan.changed, new AbortController().signal)
    await finishNteCommit(journal, new AbortController().signal, { fresh: true })
    expect(await fs.readFile(join(root, ...path.split('/')))).toEqual(good)
  })

  it('resumes after an interrupted publish while retaining the shared source', async () => {
    const { root, sdk } = await makeInstall()
    const shared = Buffer.from('resume-shared-bytes')
    const paths = ['Client/Data/resume-a.bin', 'Client/Data/resume-b.bin']
    const target = makeTarget(paths.map((path) => ({ path, data: shared })))
    const entries = paths.map((path) => entryAt(target, path))
    const cache = await seedCache(root, entries[0], shared)
    const journal = await createNteCommit(root, target, entries, new AbortController().signal)

    const controller = new AbortController()
    await expect(finishNteCommit(journal, controller.signal, {
      fresh: true,
      onProgress: (progress) => {
        if (progress.done === 1) controller.abort(new Error('simulated crash'))
      }
    })).rejects.toThrow(/simulated crash/)

    const resumed = await readNteCommitJournal(root)
    expect(resumed?.cursor).toBe(1)
    expect(await fs.readFile(cache)).toEqual(shared)
    expect(xmlText(xmlChild(await readSdkConfig(sdk), 'ResVersion'))).toBe(OLD_VERSION)

    await finishNteCommit(resumed!, new AbortController().signal, { fresh: false })
    for (const path of paths) {
      expect(await fs.readFile(join(root, ...path.split('/')))).toEqual(shared)
    }
    expect(xmlText(xmlChild(await readSdkConfig(sdk), 'ResVersion'))).toBe(TARGET_VERSION)
    expect(await readNteCommitJournal(root)).toBeNull()
  })
})

describe('NTE metadata fast path and aggregate checking progress', () => {
  async function setMtime(path: string, iso: string): Promise<void> {
    const time = new Date(iso)
    await fs.utimes(path, time, time)
  }

  it('reuses an ordinary unchanged file without hashing when the installed manifest agrees', async () => {
    const { root, sdk } = await makeInstall()
    const data = Buffer.from('unchanged-fast-path')
    const path = 'Client/Data/stable.bin'
    const target = makeTarget([{ path, data }])
    const live = join(root, ...path.split('/'))
    await write(live, data)
    await setMtime(live, '2026-01-01T00:00:00Z')
    await seedOldResList(sdk, [{ path, data }])
    await setMtime(join(sdk, 'ResList.xml'), '2026-01-02T00:00:00Z')

    const install = await readNteInstall(root, new AbortController().signal)
    const local = await readLocalNteManifest(install, new AbortController().signal)
    expect(local?.mtimeMs).toBeGreaterThan(new Date('2026-01-01T12:00:00Z').getTime())
    const progress: number[] = []
    const plan = await planNteTarget(root, target.manifest, local, new AbortController().signal, {
      onProgress: (done, total) => progress.push(done / total)
    })
    expect(plan.changed).toEqual([])
    expect(plan.unchanged).toBe(1)
    expect(plan.hashedFiles).toBe(0)
    expect(progress).toEqual([1])
  })

  it('hashes an ambiguous same-size file and reuses it when it already matches the target', async () => {
    const { root, sdk } = await makeInstall()
    const targetData = Buffer.from('target-content')
    const oldData = Buffer.from('old-content!!!')
    expect(oldData.length).toBe(targetData.length)
    const path = 'Client/Data/ambiguous.bin'
    const target = makeTarget([{ path, data: targetData }])
    await write(join(root, ...path.split('/')), targetData)
    await seedOldResList(sdk, [{ path, data: oldData }])

    const install = await readNteInstall(root, new AbortController().signal)
    const local = await readLocalNteManifest(install, new AbortController().signal)
    const plan = await planNteTarget(root, target.manifest, local, new AbortController().signal)
    expect(plan.changed).toEqual([])
    expect(plan.unchanged).toBe(1)
    expect(plan.hashedFiles).toBe(1)
  })

  it('hashes a same-size file written after the installed manifest instead of trusting the record', async () => {
    const { root, sdk } = await makeInstall()
    const good = Buffer.from('correct-content')
    const bad = Buffer.from('corrupt-content')
    expect(bad.length).toBe(good.length)
    const path = 'Client/Data/suspicious.bin'
    const target = makeTarget([{ path, data: good }])
    const live = join(root, ...path.split('/'))
    await write(live, bad)
    await seedOldResList(sdk, [{ path, data: good }])
    await setMtime(join(sdk, 'ResList.xml'), '2026-01-01T00:00:00Z')
    await setMtime(live, '2026-01-02T00:00:00Z')

    const install = await readNteInstall(root, new AbortController().signal)
    const local = await readLocalNteManifest(install, new AbortController().signal)
    const plan = await planNteTarget(root, target.manifest, local, new AbortController().signal)
    expect(plan.hashedFiles).toBe(1)
    expect(plan.changed.map((item) => item.path)).toEqual([path])
  })

  it('reports monotonic aggregate checking progress over mixed real files', async () => {
    const { root, sdk } = await makeInstall()
    const stable = Buffer.from('stable-data')
    const missing = Buffer.from('missing-data')
    const wrong = Buffer.from('wrong-size-data')
    const ambiguous = Buffer.from('ambiguous-data')
    const oldAmbiguous = Buffer.from('old-ambiguous!')
    expect(oldAmbiguous.length).toBe(ambiguous.length)
    const stablePath = 'Client/Data/stable.bin'
    const missingPath = 'Client/Data/missing.bin'
    const wrongPath = 'Client/Data/wrong-size.bin'
    const ambiguousPath = 'Client/Data/ambiguous.bin'
    const target = makeTarget([
      { path: stablePath, data: stable },
      { path: missingPath, data: missing },
      { path: wrongPath, data: wrong },
      { path: ambiguousPath, data: ambiguous }
    ])
    await write(join(root, ...stablePath.split('/')), stable)
    await setMtime(join(root, ...stablePath.split('/')), '2026-01-01T00:00:00Z')
    await write(join(root, ...wrongPath.split('/')), Buffer.from('short'))
    await write(join(root, ...ambiguousPath.split('/')), ambiguous)
    await seedOldResList(sdk, [
      { path: stablePath, data: stable },
      { path: wrongPath, data: wrong },
      { path: ambiguousPath, data: oldAmbiguous }
    ])
    await setMtime(join(sdk, 'ResList.xml'), '2026-01-02T00:00:00Z')

    const install = await readNteInstall(root, new AbortController().signal)
    const local = await readLocalNteManifest(install, new AbortController().signal)
    const progress: number[] = []
    const plan = await planNteTarget(root, target.manifest, local, new AbortController().signal, {
      onProgress: (done, total) => progress.push(done / total)
    })
    expect(progress).toEqual([0.25, 0.5, 0.75, 1])
    expect(plan.changed.map((item) => item.path)).toEqual([missingPath, wrongPath])
    expect(plan.unchanged).toBe(2)
    expect(plan.hashedFiles).toBe(1)
    expect(plan.changedBytes).toBe(missing.length + wrong.length)
  })
})

describe('NTE commit safety boundaries', () => {
  it('refuses to rewrite an unreadable legacy SDK ResList.xml', async () => {
    const { root, sdk } = await makeInstall()
    const data = Buffer.from('legacy-data')
    const path = 'Client/Data/legacy.bin'
    const target = makeTarget([{ path, data }])
    const entry = entryAt(target, path)
    await seedCache(root, entry, data)
    const oldManifest = Buffer.from('not a patcher xml')
    await write(join(sdk, 'ResList.xml'), oldManifest)
    const oldConfig = await fs.readFile(join(sdk, 'config.xml'))
    const journal = await createNteCommit(root, target, [entry], new AbortController().signal)

    await expect(finishNteCommit(journal, new AbortController().signal, { fresh: true }))
      .rejects.toThrow(/ResList\.xml 解码失败/)
    expect(await fs.readFile(join(sdk, 'ResList.xml'))).toEqual(oldManifest)
    expect(await fs.readFile(join(sdk, 'config.xml'))).toEqual(oldConfig)
    expect(await readNteCommitJournal(root)).not.toBeNull()
  })

  it('recognizes the official channel and refuses Bilibili/unknown installs before writing', async () => {
    const official = await makeInstall()
    expect((await readNteInstall(official.root, new AbortController().signal)).channel).toBe('official')

    const bilibili = await makeInstall('[Launcher]\nPublishName=publish_ob_B\nSerialNumber2=10002\n')
    await expect(readNteInstall(bilibili.root, new AbortController().signal)).rejects.toThrow(/B 服/)

    const overseas = await makeInstall('[Launcher]\nPublishName=publish_PC\n')
    await expect(readNteInstall(overseas.root, new AbortController().signal)).rejects.toThrow(/国际服/)

    const globalMarker = await makeInstall()
    await write(join(globalMarker.root, 'NTEGlobalGame.exe'), Buffer.from('global'))
    await expect(readNteInstall(globalMarker.root, new AbortController().signal))
      .rejects.toThrow(/国际服/)

    const unknown = await makeInstall(null)
    const install = await readNteInstall(unknown.root, new AbortController().signal)
    expect(install.channel).toBe('unknown')
    await expect(assertNteOfficialChannel(unknown.root)).rejects.toThrow(/无法确认/)

    const data = Buffer.from('channel-data')
    const target = makeTarget([{ path: 'Client/Data/channel.bin', data }])
    const entry = entryAt(target, 'Client/Data/channel.bin')
    await seedCache(unknown.root, entry, data)
    await expect(createNteCommit(unknown.root, target, [entry], new AbortController().signal))
      .rejects.toThrow(/无法确认/)
    expect(await readNteCommitJournal(unknown.root)).toBeNull()
  })

  it('does not fabricate or replace an official signature field', async () => {
    const { root } = await makeInstall()
    const data = Buffer.from('signed-data')
    const path = 'Client/Data/signed.bin'
    const target = makeTarget([{ path, data }])
    target.releaseXml = target.releaseXml.replace('</config>',
      '<Signature>official-signature</Signature></config>')
    const entry = entryAt(target, path)
    await seedCache(root, entry, data)

    await expect(createNteCommit(root, target, [entry], new AbortController().signal))
      .rejects.toThrow(/签名\/授权/)
    expect(await readNteCommitJournal(root)).toBeNull()
    await expect(fs.stat(join(root, ...path.split('/')))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects a target manifest whose authenticated hash does not match', async () => {
    const { root } = await makeInstall()
    const data = Buffer.from('hash-data')
    const target = makeTarget([{ path: 'Client/Data/hash.bin', data }])
    const entry = entryAt(target, 'Client/Data/hash.bin')
    await seedCache(root, entry, data)
    // Keep both declarations consistent so the version identity check passes;
    // a trailing newline must still fail the byte-level manifest MD5.
    const wrong = { ...target, manifestXml: target.manifestXml + '\n' }
    expect(md5(Buffer.from(wrong.manifestXml, 'utf8'))).not.toBe(wrong.listHash)

    await expect(createNteCommit(root, wrong, [entry], new AbortController().signal))
      .rejects.toThrow(/资源清单校验失败/)
    expect(await readNteCommitJournal(root)).toBeNull()
  })
})
