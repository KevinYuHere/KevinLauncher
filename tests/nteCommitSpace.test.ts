import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { parseNteResList, type NteTarget } from '../src/main/update/nteProtocol'
import { NTE_CONFIG_INI, NTE_SDK_DIR, nteCachePath } from '../src/main/update/nteInstall'
import {
  createNteCommit,
  finishNteCommit,
  readNteCommitJournal,
  type NteCommitFinishOptions
} from '../src/main/update/nteCommit'
import type { SpaceNeed } from '../src/main/services/diskSpace'

const OLD_VERSION = '1.5.12'
const TARGET_VERSION = '1.5.13'
const OFFICIAL_INI = '[Launcher]\nPublishName=publish_ob\nSerialNumber=10001\n'

const tempDirs: string[] = []

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await fs.rm(dir, { recursive: true, force: true })
})

function md5(data: Buffer | string): string {
  return createHash('md5').update(data).digest('hex')
}

async function write(path: string, data: string | Uint8Array): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true })
  await fs.writeFile(path, data)
}

async function makeInstall(): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'kl-nte-space-')))
  tempDirs.push(root)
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
  return root
}

function targetFor(files: { path: string; data: Buffer }[]): NteTarget {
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

interface SpaceFixture {
  root: string
  target: NteTarget
  data: Map<string, Buffer>
}

async function makeJournal(a: Buffer, b: Buffer, options: { seedOldB?: boolean } = {}): Promise<SpaceFixture> {
  const root = await makeInstall()
  const paths = ['Client/Data/space-a.bin', 'Client/Data/space-b.bin']
  const target = targetFor([{ path: paths[0], data: a }, { path: paths[1], data: b }])
  for (const path of paths) {
    const entry = target.manifest.byPath.get(path.toLowerCase())!
    await write(nteCachePath(root, entry.md5, entry.size), path === paths[0] ? a : b)
  }
  if (options.seedOldB) {
    await write(join(root, ...paths[1].split('/')), Buffer.alloc(5, 0x42))
  }
  const entries = paths.map((path) => target.manifest.byPath.get(path.toLowerCase())!)
  await createNteCommit(root, target, entries, new AbortController().signal)
  return { root, target, data: new Map([[paths[0], a], [paths[1], b]]) }
}

function spaceCheck(): {
  options: NteCommitFinishOptions
  calls: readonly SpaceNeed[][]
} {
  const calls: SpaceNeed[][] = []
  return {
    calls,
    options: {
      fresh: true,
      requireSpace: async (needs) => {
        calls.push([...needs])
      }
    }
  }
}

describe('NTE formal commit publish-space peak', () => {
  it('checks the full-cache peak even when nothing has to be downloaded', async () => {
    const a = Buffer.from('aaaaaaaaaa')
    const b = Buffer.from('bbbbbbbbbbbbbbbbbbbb')
    const { root, data } = await makeJournal(a, b, { seedOldB: true })
    const { options, calls } = spaceCheck()

    const journal = await readNteCommitJournal(root)
    await finishNteCommit(journal!, new AbortController().signal, options)

    expect(calls).toHaveLength(1)
    // 10-byte missing target, then a 20-byte temporary file for a target with a
    // 5-byte old file: the peak occurs during the second temp copy.
    expect(calls[0].reduce((sum, need) => sum + need.bytes, 0)).toBe(30)
    expect(calls[0][0].path).toMatch(/\.kl-nte[\\/]publish[\\/]/)
    for (const [path, bytes] of data) {
      expect(await fs.readFile(join(root, ...path.split('/')))).toEqual(bytes)
    }
    expect(await readNteCommitJournal(root)).toBeNull()
  })

  it('does not publish a byte when the checked peak does not fit', async () => {
    const a = Buffer.from('0123456789')
    const b = Buffer.from('abcdefghijklmnopqrst')
    const { root, target } = await makeJournal(a, b)
    const rejected = vi.fn(async () => {
      throw new Error('磁盘空间不足')
    })
    const journal = await readNteCommitJournal(root)

    await expect(finishNteCommit(journal!, new AbortController().signal, {
      fresh: true,
      requireSpace: rejected
    })).rejects.toThrow(/磁盘空间不足/)
    expect(rejected).toHaveBeenCalledOnce()
    for (const path of target.manifest.files) {
      await expect(fs.stat(join(root, ...path.path.split('/')))).rejects.toMatchObject({ code: 'ENOENT' })
    }
    expect(await readNteCommitJournal(root)).not.toBeNull()

    const { options } = spaceCheck()
    await finishNteCommit(journal!, new AbortController().signal, options)
    for (const path of target.manifest.files) {
      expect((await fs.stat(join(root, ...path.path.split('/')))).size).toBe(path.size)
    }
  })

  it('recomputes the remaining peak when a commit is resumed', async () => {
    const a = Buffer.from('aaaaaaaaaa')
    const b = Buffer.from('bbbbbbbbbbbbbbbbbbbb')
    const { root, target } = await makeJournal(a, b)
    const firstCalls: SpaceNeed[][] = []
    const controller = new AbortController()
    const journal = await readNteCommitJournal(root)

    await expect(finishNteCommit(journal!, controller.signal, {
      fresh: true,
      requireSpace: async (needs) => {
        firstCalls.push([...needs])
      },
      onProgress: (progress) => {
        if (progress.done === 1) controller.abort(new Error('simulated crash'))
      }
    })).rejects.toThrow(/simulated crash/)
    expect(firstCalls).toHaveLength(1)
    expect(firstCalls[0].reduce((sum, need) => sum + need.bytes, 0)).toBe(30)

    const resumed = await readNteCommitJournal(root)
    expect(resumed?.cursor).toBe(1)
    const { options, calls } = spaceCheck()
    await finishNteCommit(resumed!, new AbortController().signal, options)

    expect(calls).toHaveLength(1)
    expect(calls[0].reduce((sum, need) => sum + need.bytes, 0)).toBe(20)
    for (const path of target.manifest.files) {
      const live = join(root, ...path.path.split('/'))
      expect(await fs.readFile(live)).toEqual(
        path.path.endsWith('space-a.bin') ? a : b
      )
    }
  })
})
