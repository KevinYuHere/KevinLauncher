import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { parseNteResList, type NteTarget } from '../src/main/update/nteProtocol'
import { NTE_CONFIG_INI, NTE_SDK_DIR, nteCachePath } from '../src/main/update/nteInstall'
import {
  createNteCommit,
  readNteCommitJournal
} from '../src/main/update/nteCommit'
import { ProcessTree } from '../src/main/services/processTree'
import { getNteUpdateInfo, runNteUpdate } from '../src/main/update/nteUpdate'
import {
  getNativeGameUpdateInfo,
  type NativeGameUpdateContext
} from '../src/main/update/nativeGameUpdate'
import type { AppEntry, UpdateStatus } from '../src/shared/types'

// Generated local fixtures only. No official server, installed game or account
// credential is read or modified.

const OLD_VERSION = '1.5.12'
const TARGET_VERSION = '1.5.13'
const OFFICIAL_INI = '[Launcher]\nPublishName=publish_ob\nSerialNumber=10001\n'

const tempDirs: string[] = []

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  for (const dir of tempDirs.splice(0)) await fs.rm(dir, { recursive: true, force: true })
})

function md5(data: Buffer | string): string {
  return createHash('md5').update(data).digest('hex')
}

async function tempRoot(): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'kl-nte-journal-')))
  tempDirs.push(root)
  return root
}

async function write(path: string, data: string | Uint8Array): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true })
  await fs.writeFile(path, data)
}

function configXml(version: string): string {
  return `<?xml version="1.0" encoding="utf-8"?>\n<config>` +
    `<ResVersion>${version}</ResVersion>` +
    '<LocalBranch>PC_150</LocalBranch><ResSize>1</ResSize>' +
    '<Extra><listHash>' + md5('old-list') + '</listHash><diffHash>' + md5('old-diff') +
    '</diffHash></Extra></config>'
}

async function makeInstall(): Promise<string> {
  const root = await tempRoot()
  await write(
    join(root, 'Client', 'WindowsNoEditor', 'HT', 'Binaries', 'Win64', 'HTGame.exe'),
    Buffer.from('game')
  )
  await write(join(root, 'NTELauncher.exe'), Buffer.from('launcher'))
  await write(join(root, ...NTE_CONFIG_INI.split('/')), OFFICIAL_INI)
  const sdk = join(root, ...NTE_SDK_DIR.split('/'))
  await write(join(sdk, 'config.xml'), configXml(OLD_VERSION))
  return root
}

function makeTarget(files: { path: string; data: Buffer }[]): NteTarget {
  const manifestXml = `<?xml version="1.0" encoding="utf-8"?>\n<ResList version="${TARGET_VERSION}" tag="baseTag">` +
    files.map((file) =>
      `<Res filename="${file.path}" filesize="${file.data.length}" md5="${md5(file.data)}"/>`
    ).join('') + '</ResList>'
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

async function createJournal(root: string): Promise<{
  target: NteTarget
  path: string
  data: Buffer
}> {
  const data = Buffer.from('pending NTE update content', 'utf8')
  const path = 'Client/WindowsNoEditor/HT/Content/Test/pending.bin'
  const target = makeTarget([{ path, data }])
  const entry = target.manifest.byPath.get(path.toLowerCase())!
  const cache = nteCachePath(root, entry.md5, entry.size)
  await write(cache, data)
  await createNteCommit(root, target, [entry], new AbortController().signal)
  return { target, path, data }
}

function noNetwork(): ReturnType<typeof vi.fn> {
  const fetchStub = vi.fn(async () => {
    throw new Error('network must not be used for a pending journal')
  })
  vi.stubGlobal('fetch', fetchStub)
  return fetchStub
}

function updateContext(
  directory: string,
  mode: 'update' | 'preDownload',
  progress: Partial<UpdateStatus>[] = []
): NativeGameUpdateContext {
  return {
    directory,
    userData: join(directory, 'user'),
    mode,
    signal: new AbortController().signal,
    onProgress: (status) => progress.push(status),
    entry: { addonId: 'nte' } as unknown as AppEntry
  }
}

describe('NTE pending journal recovery', () => {
  it('reports a valid journal before any network request', async () => {
    const root = await makeInstall()
    const { target } = await createJournal(root)
    const fetchStub = noNetwork()

    const info = await getNteUpdateInfo(root)

    expect(info.supported).toBe(true)
    expect(info.currentVersion).toBe(OLD_VERSION)
    expect(info.latestVersion).toBe(target.version)
    expect(info.hasUpdate).toBe(true)
    expect(info.message).toBe('上次更新中断，继续更新后可启动游戏')
    expect(fetchStub).not.toHaveBeenCalled()

    const facade = await getNativeGameUpdateInfo({
      addonId: 'nte',
      gameDirectory: root,
      launchMethods: []
    } as unknown as AppEntry, join(root, 'user'))
    expect(facade.supported).toBe(true)
    expect(facade.hasUpdate).toBe(true)
    expect(facade.latestVersion).toBe(target.version)
    expect(fetchStub).not.toHaveBeenCalled()
  })

  it('keeps recovery visible when the target version was already written and finishes offline', async () => {
    const root = await makeInstall()
    const { path, data } = await createJournal(root)
    await write(join(root, ...path.split('/')), data)
    const sdk = join(root, ...NTE_SDK_DIR.split('/'))
    await write(join(sdk, 'config.xml'), configXml(TARGET_VERSION))
    const fetchStub = noNetwork()
    vi.spyOn(ProcessTree, 'snapshot').mockResolvedValue([])

    const info = await getNteUpdateInfo(root)
    expect(info.supported).toBe(true)
    expect(info.currentVersion).toBe(TARGET_VERSION)
    expect(info.latestVersion).toBe(TARGET_VERSION)
    expect(info.hasUpdate).toBe(true)

    const progress: Partial<UpdateStatus>[] = []
    await runNteUpdate(updateContext(root, 'update', progress))

    expect(fetchStub).not.toHaveBeenCalled()
    expect(await readNteCommitJournal(root)).toBeNull()
    expect(await fs.readFile(join(root, ...path.split('/')))).toEqual(data)
    expect(progress.at(-1)?.message).toBe('已完成上次中断的更新')
  })

  it('fails a malformed journal closed before the network', async () => {
    const root = await makeInstall()
    await write(join(root, '.kl-nte', 'commit.json'), '{"schema":')
    const fetchStub = noNetwork()

    const info = await getNteUpdateInfo(root)
    expect(info.supported).toBe(false)
    expect(info.hasUpdate).toBe(false)
    expect(info.latestVersion).toBeNull()
    expect(info.message).toMatch(/损坏|无效|解析/)
    expect(fetchStub).not.toHaveBeenCalled()
    await expect(runNteUpdate(updateContext(root, 'update'))).rejects.toThrow(/损坏|无效|解析/)
    expect(fetchStub).not.toHaveBeenCalled()
  })

  it('never publishes a pending transaction from pre-download mode', async () => {
    const root = await makeInstall()
    const { path } = await createJournal(root)
    const fetchStub = noNetwork()

    await expect(runNteUpdate(updateContext(root, 'preDownload')))
      .rejects.toThrow(/请先完成上次中断的更新/)
    expect(fetchStub).not.toHaveBeenCalled()
    await expect(fs.stat(join(root, ...path.split('/')))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readNteCommitJournal(root)).not.toBeNull()
  })

  it('does not treat a missing journal as a pending update', async () => {
    const root = await makeInstall()
    expect(await readNteCommitJournal(root)).toBeNull()
  })
})
