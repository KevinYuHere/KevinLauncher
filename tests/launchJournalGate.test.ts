import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { parseNteResList, type NteTarget } from '../src/main/update/nteProtocol'
import {
  createNteCommit
} from '../src/main/update/nteCommit'
import { NTE_CONFIG_INI, NTE_SDK_DIR, nteCachePath } from '../src/main/update/nteInstall'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  linkedLaunches: vi.fn(),
  launch: vi.fn(),
  isUpdatingInstall: vi.fn(async () => false)
}))

vi.mock('electron', () => ({
  app: { getPath: () => '' },
  BrowserWindow: { fromWebContents: vi.fn() },
  ipcMain: { handle: vi.fn() },
  shell: { openPath: vi.fn() }
}))
vi.mock('../src/main/ipc/access', () => ({
  handleIpc: (channel: string, handler: (...args: unknown[]) => unknown) => mocks.handlers.set(channel, handler)
}))
vi.mock('../src/main/ipc/context', () => ({
  updates: { isUpdatingInstall: mocks.isUpdatingInstall },
  runtime: { reserveLaunch: vi.fn() },
  playTime: {}
}))
vi.mock('../src/main/ipc/kevinHud', () => ({
  prepareAppLaunchHud: vi.fn(),
  prepareLinkedLaunchHud: vi.fn()
}))
vi.mock('../src/main/services/appStore', () => ({
  AppStore: { load: vi.fn(), linkedLaunches: mocks.linkedLaunches }
}))
vi.mock('../src/main/services/launcher', () => ({
  Launcher: { launch: mocks.launch }
}))

import { assertGameLaunchAllowed, registerLaunchIpc } from '../src/main/ipc/launch'

const OLD_VERSION = '1.5.12'
const TARGET_VERSION = '1.5.13'
const OFFICIAL_INI = '[Launcher]\nPublishName=publish_ob\nSerialNumber=10001\n'
const tempDirs: string[] = []

afterEach(async () => {
  vi.clearAllMocks()
  for (const dir of tempDirs.splice(0)) await fs.rm(dir, { recursive: true, force: true })
})

beforeEach(() => {
  mocks.isUpdatingInstall.mockResolvedValue(false)
})

function md5(data: Buffer | string): string {
  return createHash('md5').update(data).digest('hex')
}

async function write(path: string, data: string | Uint8Array): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true })
  await fs.writeFile(path, data)
}

async function tempRoot(prefix = 'kl-launch-gate-'): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), prefix)))
  tempDirs.push(root)
  return root
}

async function writeEndfieldJournal(root: string, corrupt = false): Promise<void> {
  await fs.mkdir(join(root, '_kl_endfield'), { recursive: true })
  const content = corrupt
    ? '{"schema":'
    : JSON.stringify({
      schema: 1,
      id: 'fixture-journal',
      version: '2.0.0',
      config: 'config.ini',
      actions: [{
        kind: 'install',
        path: 'config.ini',
        size: 1,
        sha256: createHash('sha256').update('config').digest('hex')
      }]
    })
  await fs.writeFile(join(root, '_kl_endfield', 'commit.json'), content)
}

async function writeNteJournal(root: string, corrupt = false): Promise<void> {
  if (corrupt) {
    await write(join(root, '.kl-nte', 'commit.json'), '{"schema":')
    return
  }
  await write(
    join(root, 'Client', 'WindowsNoEditor', 'HT', 'Binaries', 'Win64', 'HTGame.exe'),
    Buffer.from('game')
  )
  await write(join(root, 'NTELauncher.exe'), Buffer.from('launcher'))
  await write(join(root, ...NTE_CONFIG_INI.split('/')), OFFICIAL_INI)
  const sdk = join(root, ...NTE_SDK_DIR.split('/'))
  await write(join(sdk, 'config.xml'),
    `<?xml version="1.0" encoding="utf-8"?>\n<config>` +
    `<ResVersion>${OLD_VERSION}</ResVersion><LocalBranch>PC_150</LocalBranch><ResSize>1</ResSize>` +
    `<Extra><listHash>${md5('old-list')}</listHash><diffHash>${md5('old-diff')}</diffHash></Extra></config>`)

  const data = Buffer.from('pending content')
  const path = 'Client/Data/pending.bin'
  const manifestXml = `<?xml version="1.0" encoding="utf-8"?>\n<ResList version="${TARGET_VERSION}" tag="baseTag">` +
    `<Res filename="${path}" filesize="${data.length}" md5="${md5(data)}"/></ResList>`
  const listHash = md5(Buffer.from(manifestXml, 'utf8'))
  const diffHash = md5('diff-list')
  const target: NteTarget = {
    branch: 'PC_150',
    version: TARGET_VERSION,
    listHash,
    diffHash,
    releaseXml: `<?xml version="1.0" encoding="utf-8"?>\n<config>` +
      `<ResVersion>${TARGET_VERSION}</ResVersion><ResSize>4096</ResSize>` +
      `<Extra><listHash>${listHash}</listHash><diffHash>${diffHash}</diffHash></Extra></config>`,
    manifestXml,
    resourceRoots: ['https://yhcdn1.wmupd.com/clientRes'],
    manifest: parseNteResList(manifestXml, TARGET_VERSION)
  }
  const entry = target.manifest.byPath.get(path.toLowerCase())!
  await write(nteCachePath(root, entry.md5, entry.size), data)
  await createNteCommit(root, target, [entry], new AbortController().signal)
}

async function junction(from: string, to: string): Promise<boolean> {
  try {
    await fs.symlink(to, from, process.platform === 'win32' ? 'junction' : 'dir')
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM') return false
    throw error
  }
}

describe('apps:launch native journal gate', () => {
  it('allows a normal directory without a pending transaction', async () => {
    const root = await tempRoot()
    await expect(assertGameLaunchAllowed(root)).resolves.toBeUndefined()
  })

  it('blocks an Endfield pending journal', async () => {
    const root = await tempRoot()
    await writeEndfieldJournal(root)
    await expect(assertGameLaunchAllowed(root)).rejects.toThrow(/终末地.*请先完成|请先完成.*终末地/)
  })

  it('blocks an Arknights recovery journal independent of the selected app binding', async () => {
    const root = await tempRoot()
    const journal = join(root, '_kl_stage', 'commit.json')
    await write(journal, JSON.stringify({
      schema: 1, id: 'fixture', version: '2.0.0',
      actions: [{ kind: 'install', path: 'config.ini', size: 1, sha256: '0'.repeat(64) }]
    }))
    await expect(assertGameLaunchAllowed(root)).rejects.toThrow(/请先完成.*明日方舟/)
    registerLaunchIpc()
    mocks.linkedLaunches.mockResolvedValue([{ id: 'linked', targetPath: join(root, 'game.exe') }])
    await expect(mocks.handlers.get('linked:launch')!({}, 'linked')).resolves.toMatchObject({
      ok: false, error: expect.stringContaining('明日方舟')
    })
    expect(mocks.launch).not.toHaveBeenCalled()
    await write(journal, '{')
    await expect(assertGameLaunchAllowed(root)).rejects.toThrow(/明日方舟更新提交记录无效/)
  })

  it('blocks an NTE pending journal and also blocks it through a mixed entry directory', async () => {
    const root = await tempRoot()
    await writeNteJournal(root)
    await expect(assertGameLaunchAllowed(root)).rejects.toThrow(/异环.*请先完成|请先完成.*异环/)
  })

  it('fails malformed journals closed instead of skipping the gate', async () => {
    const endfield = await tempRoot()
    await writeEndfieldJournal(endfield, true)
    await expect(assertGameLaunchAllowed(endfield)).rejects.toThrow(/终末地更新提交记录无效/)

    const nte = await tempRoot()
    await writeNteJournal(nte, true)
    await expect(assertGameLaunchAllowed(nte)).rejects.toThrow(/异环更新提交记录无效/)
  })

  it('does not follow a linked native work directory', async () => {
    const root = await tempRoot()
    const outside = await tempRoot('kl-launch-gate-outside-')
    if (!await junction(join(root, '_kl_endfield'), outside)) return
    await expect(assertGameLaunchAllowed(root)).rejects.toThrow(/终末地更新提交记录无效|重解析点|链接/)
  })

  it('blocks while an update task owns an overlapping installation', async () => {
    const root = await tempRoot()
    mocks.isUpdatingInstall.mockResolvedValueOnce(true)
    await expect(assertGameLaunchAllowed(root)).rejects.toThrow(/正在更新/)
  })
})
