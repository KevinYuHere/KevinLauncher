import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installLauncher } from '../src/main/services/installerFlow'
import type { SpaceNeed } from '../src/main/services/diskSpace'
import { programDataOverlap, GAME_FILE_CATALOG_NAME } from '../src/shared/paths'

const fixture = vi.hoisted(() => ({
  root: '', current: '', target: '', version: '3.1.0', previous: null as string | null, closing: vi.fn(async () => true),
  committed: vi.fn(), capacity: vi.fn<(_: readonly SpaceNeed[]) => Promise<void>>()
}))
vi.mock('electron', () => ({
  app: { getVersion: () => fixture.version, getPath: (name: string) => name === 'userData' ? fixture.current : fixture.root }
}))
vi.mock('../src/main/services/install', async importOriginal => ({
  ...await importOriginal<typeof import('../src/main/services/install')>(),
  closeRunningInstances: fixture.closing,
  installedVersion: () => fixture.previous,
  applyPayload: async (_source: string, _target: string, _progress: unknown,
    lifecycle: { beforeStage: (space: SpaceNeed[]) => Promise<void> }) => {
    await lifecycle.beforeStage([])
    fixture.committed()
  }
}))
vi.mock('../src/main/services/diskSpace', () => ({ requireDiskSpace: fixture.capacity }))

beforeEach(async () => {
  vi.clearAllMocks()
  fixture.previous = null
  fixture.version = '3.1.0'
  fixture.root = await realpath(await mkdtemp(join(tmpdir(), 'kl-installer-flow-')))
  fixture.current = join(fixture.root, 'existing')
  fixture.target = join(fixture.root, 'destination', 'KevinLauncherData')
  await mkdir(fixture.current)
})
afterEach(() => rm(fixture.root, { recursive: true, force: true }))

it.each([['2.0.5','3.1.0'],['3.1.0-beta.1','3.1.0'],['3.1.0-beta.2','3.1.0-beta.3']])(
  'records the observed %s to %s overwrite only after a verified backup', async (previous, version) => {
  fixture.previous = previous
  fixture.version = version
  const file = join(fixture.current,'config.json')
  const receipt = join(fixture.current,'upgrade-source.json')
  await writeFile(file,JSON.stringify({apps:[{id:'old',name:'旧应用',iconFile:'missing.png'}]}))
  await expect(installLauncher(join(fixture.root,'program'),undefined,vi.fn())).rejects.toThrow('备份')
  await expect(readFile(receipt)).rejects.toMatchObject({code:'ENOENT'})
  expect(fixture.committed).not.toHaveBeenCalled()
  await writeFile(file,JSON.stringify({apps:[]}))
  await installLauncher(join(fixture.root,'program'),undefined,vi.fn())
  expect(JSON.parse(await readFile(receipt,'utf8'))).toEqual({schema:1,from:previous,to:version,source:'install'})
})

it.each([null,'3.2.0'])('discards an old receipt when installing over %s', async previous => {
  fixture.previous = previous
  const receipt = join(fixture.current,'upgrade-source.json')
  await writeFile(receipt,JSON.stringify({schema:1,from:'2.0.5',to:'3.1.0',source:'hot'}))
  await installLauncher(join(fixture.root,'program'),undefined,vi.fn())
  await expect(readFile(receipt)).rejects.toMatchObject({code:'ENOENT'})
})

it('rejects nested data directories before asking a running launcher to close', async () => {
  await expect(installLauncher(join(fixture.root, 'program'), join(fixture.current, 'nested'), vi.fn()))
    .rejects.toThrow('新旧数据目录不能互相包含')
  expect(fixture.closing).not.toHaveBeenCalled()
  expect(fixture.committed).not.toHaveBeenCalled()
})

it('charges the target volume for the new snapshot and retained file index before committing the program', async () => {
  const config = '{"apps":[]}'
  await writeFile(join(fixture.current, 'config.json'), config)
  await writeFile(join(fixture.current, GAME_FILE_CATALOG_NAME), Buffer.alloc(250))
  await mkdir(fixture.target, { recursive: true })
  await writeFile(join(fixture.target, 'existing.txt'), 'keep')
  const staged = Buffer.byteLength(config) * 2 + 250 + 4
  fixture.capacity.mockImplementation(async needs => {
    if (needs.some(need => need.path === fixture.target && need.bytes >= staged)) throw Error('磁盘空间不足')
  })
  await expect(installLauncher(join(fixture.root, 'program'), fixture.target, vi.fn())).rejects.toThrow('磁盘空间不足')
  expect(fixture.capacity.mock.calls.at(-1)?.[0]).toEqual([{path: fixture.target, bytes: staged}])
  expect(fixture.committed).not.toHaveBeenCalled()
  expect(await readFile(join(fixture.current, 'config.json'), 'utf8')).toBe(config)
})

it('checks both existing and target data roots before staging any program files', async () => {
  await expect(installLauncher(join(fixture.current, 'app'), fixture.target, vi.fn())).rejects.toThrow('用户数据目录不能与安装目录')
  const program = join(fixture.root, 'KevinLauncher')
  await expect(installLauncher(program, join(program, 'data'), vi.fn())).rejects.toThrow('用户数据目录不能与安装目录')
  expect(fixture.closing).not.toHaveBeenCalled()
  expect(fixture.committed).not.toHaveBeenCalled()
})

it('recognizes program/data containment across separator and case changes but not prefix siblings', () => {
  expect(programDataOverlap('C:/Apps/KL', 'c:\\apps\\kl\\')).toBe(true)
  expect(programDataOverlap('C:/Apps/KL', 'c:\\apps')).toBe(true)
  expect(programDataOverlap('C:/Apps/KL', 'C:/Apps/KL data')).toBe(false)
  expect(programDataOverlap('C:/Apps/KL', 'D:/data', 'c:/apps/kl/sub')).toBe(true)
})
