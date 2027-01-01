import { afterEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { createCipheriv } from 'node:crypto'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { getEndfieldUpdateInfo, runEndfieldUpdate } from '../src/main/update/endfieldUpdate'
import {
  createEndfieldCommit,
  endfieldRecoveryPending,
  endfieldStageDir
} from '../src/main/update/endfieldCommit'
import { endfieldPath, readEndfieldVersionAt } from '../src/main/update/endfieldPaths'
import {
  getNativeGameUpdateInfo,
  type NativeGameUpdateContext
} from '../src/main/update/nativeGameUpdate'
import type { AppEntry, UpdateStatus } from '../src/shared/types'

// Independent fixtures; no real game installation, server or user credential is
// read or modified.

const CONFIG_KEY = Buffer.from([
  0xc0, 0xf3, 0x0e, 0x1c, 0xe7, 0x63, 0xbb, 0xc2, 0x1c, 0xc3, 0x55, 0xa3, 0x43, 0x03, 0xac, 0x50,
  0x39, 0x94, 0x44, 0xbf, 0xf6, 0x8c, 0x4a, 0x22, 0xaf, 0x39, 0x8c, 0x0a, 0x16, 0x6e, 0xe1, 0x43
])
const CONFIG_IV = Buffer.from([
  0x33, 0x46, 0x78, 0x61, 0x19, 0x27, 0x50, 0x64, 0x95, 0x01, 0x93, 0x72, 0x64, 0x60, 0x84, 0x00
])

const tempDirs: string[] = []

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  for (const dir of tempDirs.splice(0)) await fs.rm(dir, { recursive: true, force: true })
})

async function tempDir(prefix = 'kl-endfield-journal-'): Promise<string> {
  const dir = await fs.mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function encryptConfig(version: string): Buffer {
  const text = `[Game]\nversion=${version}\n`
  const cipher = createCipheriv('aes-256-cbc', CONFIG_KEY, CONFIG_IV)
  return Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
}

async function makeInstall(version = '1.6.4'): Promise<string> {
  const dir = await tempDir()
  await fs.writeFile(join(dir, 'Endfield.exe'), Buffer.from('MZ old fixture'))
  await fs.writeFile(join(dir, 'hgsdk.dll'), Buffer.from('official marker'))
  await fs.writeFile(join(dir, 'config.ini'), encryptConfig(version))
  return dir
}

async function stageCommit(dir: string, target = '2.0.0'): Promise<void> {
  const stage = await endfieldStageDir(dir)
  await fs.mkdir(join(stage, 'Endfield_Data'), { recursive: true })
  await fs.writeFile(join(stage, 'Endfield.exe'), Buffer.from('MZ new fixture'))
  await fs.writeFile(join(stage, 'config.ini'), encryptConfig(target))
  await fs.writeFile(join(stage, 'Endfield_Data', 'new.bin'), Buffer.from('new data'))
  await createEndfieldCommit(dir, { version: target, config: 'config.ini' })
}

/** Move every staged action into the live tree but leave the journal behind. */
async function finishFilesWithoutCleanup(dir: string, target = '2.0.0'): Promise<void> {
  const stage = await endfieldStageDir(dir)
  const journalPath = await endfieldPath(dir, '_kl_endfield/commit.json')
  const journal = JSON.parse(await fs.readFile(journalPath, 'utf8')) as {
    actions: { kind: 'install' | 'remove'; path: string }[]
  }
  for (const action of journal.actions) {
    const destination = await endfieldPath(dir, action.path)
    if (action.kind === 'remove') {
      await fs.rm(destination, { force: true })
      continue
    }
    await fs.mkdir(dirname(destination), { recursive: true })
    await fs.rename(await endfieldPath(stage, action.path), destination)
  }
  expect(await readEndfieldVersionAt(dir, 'config.ini')).toBe(target)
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
  progress: Partial<UpdateStatus>[] = []
): NativeGameUpdateContext {
  return {
    directory,
    userData: join(directory, 'user'),
    mode: 'update',
    signal: new AbortController().signal,
    onProgress: (status) => progress.push(status),
    entry: { addonId: 'endfield' } as unknown as AppEntry
  }
}

describe('Endfield pending journal recovery', () => {
  it('reports a valid journal offline with its verified target version', async () => {
    const dir = await makeInstall()
    await stageCommit(dir)
    const fetchStub = noNetwork()

    const info = await getEndfieldUpdateInfo(dir)

    expect(info.supported).toBe(true)
    expect(info.hasUpdate).toBe(true)
    expect(info.currentVersion).toBe('1.6.4')
    expect(info.latestVersion).toBe('2.0.0')
    expect(info.message).toBe('上次更新中断，继续更新后可启动游戏')
    expect(fetchStub).not.toHaveBeenCalled()

    // The real native facade must pass this through instead of discarding a
    // hasUpdate result whose latestVersion was null.
    const facade = await getNativeGameUpdateInfo({
      addonId: 'endfield',
      gameDirectory: dir,
      launchMethods: []
    } as unknown as AppEntry, join(dir, 'user'))
    expect(facade.supported).toBe(true)
    expect(facade.hasUpdate).toBe(true)
    expect(facade.latestVersion).toBe('2.0.0')
    expect(fetchStub).not.toHaveBeenCalled()
  })

  it('keeps recovery visible when the target version was already written, then finishes offline', async () => {
    const dir = await makeInstall()
    await stageCommit(dir)
    await finishFilesWithoutCleanup(dir)
    const fetchStub = noNetwork()

    const info = await getEndfieldUpdateInfo(dir)
    expect(info.supported).toBe(true)
    expect(info.hasUpdate).toBe(true)
    expect(info.currentVersion).toBe('2.0.0')
    expect(info.latestVersion).toBe('2.0.0')

    const progress: Partial<UpdateStatus>[] = []
    await runEndfieldUpdate(updateContext(dir, progress))

    expect(fetchStub).not.toHaveBeenCalled()
    expect(await endfieldRecoveryPending(dir)).toBe(false)
    expect(await readEndfieldVersionAt(dir, 'config.ini')).toBe('2.0.0')
    expect(await fs.readFile(join(dir, 'Endfield_Data', 'new.bin'), 'utf8')).toBe('new data')
    expect(progress.at(-1)?.message).toBe('已完成上次中断的更新')
  })

  it('fails a malformed journal closed without contacting the network', async () => {
    const dir = await makeInstall()
    await fs.mkdir(join(dir, '_kl_endfield'), { recursive: true })
    await fs.writeFile(join(dir, '_kl_endfield', 'commit.json'), '{"schema":')
    const fetchStub = noNetwork()

    const info = await getEndfieldUpdateInfo(dir)
    expect(info.supported).toBe(false)
    expect(info.hasUpdate).toBe(false)
    expect(info.latestVersion).toBeNull()
    expect(info.message).toMatch(/损坏|无效/)
    expect(fetchStub).not.toHaveBeenCalled()
    await expect(endfieldRecoveryPending(dir)).rejects.toThrow(/损坏|无效/)
    await expect(runEndfieldUpdate(updateContext(dir))).rejects.toThrow(/损坏|无效/)
    expect(fetchStub).not.toHaveBeenCalled()
  })

  it('does not follow a junction that replaces the journal directory', async () => {
    const dir = await makeInstall()
    const outside = await tempDir('kl-endfield-outside-')
    await fs.writeFile(join(outside, 'commit.json'), '{}')
    try {
      await fs.symlink(outside, join(dir, '_kl_endfield'), process.platform === 'win32' ? 'junction' : 'dir')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') return
      throw error
    }
    const fetchStub = noNetwork()

    const info = await getEndfieldUpdateInfo(dir)
    expect(info.supported).toBe(false)
    expect(info.hasUpdate).toBe(false)
    expect(info.message).toMatch(/重解析点|链接|无效/)
    expect(fetchStub).not.toHaveBeenCalled()
    await expect(endfieldRecoveryPending(dir)).rejects.toThrow(/重解析点|链接|无效/)
  })

  it('does not treat a missing journal as a pending update', async () => {
    const dir = await makeInstall()
    expect(await endfieldRecoveryPending(dir)).toBe(false)
  })
})
