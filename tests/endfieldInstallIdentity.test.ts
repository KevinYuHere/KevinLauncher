import { afterEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { createCipheriv } from 'node:crypto'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { getEndfieldUpdateInfo } from '../src/main/update/endfieldUpdate'
import { ENDFIELD_API_URL } from '../src/main/update/endfieldApi'
import {
  createEndfieldCommit,
  endfieldStageDir,
  finishEndfieldCommit
} from '../src/main/update/endfieldCommit'
import {
  inspectEndfieldInstallation,
  readEndfieldVersionAt
} from '../src/main/update/endfieldPaths'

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
  for (const dir of tempDirs.splice(0)) await fs.rm(dir, { recursive: true, force: true })
})

function configText(version: string, channel?: 1 | 2): string {
  return `[Game]\nversion=${version}\n${channel ? `channel=${channel}\n` : ''}`
}

function encryptConfig(text: string): Buffer {
  const cipher = createCipheriv('aes-256-cbc', CONFIG_KEY, CONFIG_IV)
  return Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
}

async function writeConfig(path: string, version: string, channel?: 1 | 2): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true })
  await fs.writeFile(path, encryptConfig(configText(version, channel)))
}

async function makeInstall(): Promise<string> {
  const dir = await fs.mkdtemp(join(tmpdir(), 'kl-endfield-identity-'))
  tempDirs.push(dir)
  await fs.writeFile(join(dir, 'Endfield.exe'), Buffer.from('MZ fixture'))
  await fs.mkdir(join(dir, 'Endfield_Data'), { recursive: true })
  return dir
}

async function addOfficialMarker(dir: string): Promise<void> {
  await fs.writeFile(join(dir, 'hgsdk.dll'), Buffer.from('official'))
}

async function addBilibiliMarkers(dir: string, which: 'both' | 'sdk' | 'platform' = 'both'): Promise<void> {
  if (which !== 'platform') await fs.writeFile(join(dir, 'PCGameSDK.dll'), Buffer.from('bili'))
  if (which !== 'sdk') {
    await fs.mkdir(join(dir, 'BLPlatform64'), { recursive: true })
    await fs.writeFile(join(dir, 'BLPlatform64', 'PCGamePlatform.exe'), Buffer.from('bili'))
  }
}

function releaseResponse(version: string): Record<string, unknown> {
  return {
    proxy_rsps: [{
      kind: 'get_latest_game',
      get_latest_game_rsp: {
        action: 0,
        version,
        pkg: { packs: [] },
        patch: null,
        pre_patch: null
      }
    }]
  }
}

function stubRelease(version: string): { bodies: { proxy_reqs: { get_latest_game_req: { channel: string; version: string } }[] }[] } {
  const bodies: { proxy_reqs: { get_latest_game_req: { channel: string; version: string } }[] }[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: { body?: string }) => {
    if (String(input) !== ENDFIELD_API_URL) throw new Error('unexpected fetch ' + String(input))
    bodies.push(JSON.parse(String(init?.body)) as typeof bodies[number])
    return new Response(JSON.stringify(releaseResponse(version)), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
  }))
  return { bodies }
}

describe('Endfield root config authority', () => {
  it('uses the root config and ignores a conflicting legacy Endfield_Data config', async () => {
    const dir = await makeInstall()
    const rootConfig = join(dir, 'config.ini')
    const legacyConfig = join(dir, 'Endfield_Data', 'config.ini')
    await writeConfig(rootConfig, '1.7.2', 1)
    await writeConfig(legacyConfig, '1.6.4', 2)
    await addOfficialMarker(dir)

    const installation = await inspectEndfieldInstallation(dir)

    expect(installation.configRelative).toBe('config.ini')
    expect(installation.configPath.toLowerCase()).toBe((await fs.realpath(rootConfig)).toLowerCase())
    expect(installation.localVersion).toBe('1.7.2')
    expect(installation.channel).toBe('official')
    // The stale file is ignored, not deleted or rewritten by inspection.
    expect(await fs.readFile(legacyConfig)).toEqual(encryptConfig(configText('1.6.4', 2)))
  })

  it('accepts a plaintext root config', async () => {
    const dir = await makeInstall()
    await fs.writeFile(join(dir, 'config.ini'), configText('1.8.0', 2))
    await addBilibiliMarkers(dir, 'sdk')

    const installation = await inspectEndfieldInstallation(dir)

    expect(installation.configRelative).toBe('config.ini')
    expect(installation.localVersion).toBe('1.8.0')
    expect(installation.channel).toBe('bilibili')
  })

  it('commits the marker to the root config and leaves the legacy file untouched', async () => {
    const dir = await makeInstall()
    await writeConfig(join(dir, 'config.ini'), '1.6.4', 1)
    await writeConfig(join(dir, 'Endfield_Data', 'config.ini'), '1.6.4', 2)
    await addOfficialMarker(dir)
    const installation = await inspectEndfieldInstallation(dir)

    const stage = await endfieldStageDir(dir)
    await fs.mkdir(join(stage, 'Endfield_Data', 'StreamingAssets'), { recursive: true })
    await writeConfig(join(stage, 'config.ini'), '1.7.2', 1)
    await fs.writeFile(join(stage, 'Endfield_Data', 'StreamingAssets', 'new.bin'), 'new')

    await createEndfieldCommit(dir, {
      version: '1.7.2',
      config: installation.configRelative
    })
    await expect(finishEndfieldCommit(dir)).resolves.toBe(true)

    expect(await readEndfieldVersionAt(dir, 'config.ini')).toBe('1.7.2')
    expect(await readEndfieldVersionAt(dir, 'Endfield_Data/config.ini')).toBe('1.6.4')
    expect(await fs.readFile(join(dir, 'Endfield_Data', 'StreamingAssets', 'new.bin'), 'utf8')).toBe('new')
  })

  it('rejects a legacy-only layout instead of pretending it is a valid install', async () => {
    const dir = await makeInstall()
    await writeConfig(join(dir, 'Endfield_Data', 'config.ini'), '1.6.4', 1)
    await addOfficialMarker(dir)

    await expect(inspectEndfieldInstallation(dir)).rejects.toThrow(/旧版 Endfield_Data\/config\.ini|根目录 config\.ini/)
    const info = await getEndfieldUpdateInfo(dir)
    expect(info.supported).toBe(false)
    expect(info.currentVersion).toBeNull()
    expect(info.hasUpdate).toBe(false)
    expect(info.message).toMatch(/根目录 config\.ini/)
  })

  it('does not rescue an unreadable root config with a valid legacy config', async () => {
    const dir = await makeInstall()
    await fs.writeFile(join(dir, 'config.ini'), 'not-a-hypergryph-config')
    await writeConfig(join(dir, 'Endfield_Data', 'config.ini'), '1.6.4', 1)
    await addOfficialMarker(dir)

    await expect(inspectEndfieldInstallation(dir)).rejects.toThrow(/根目录 config\.ini/)
    const info = await getEndfieldUpdateInfo(dir)
    expect(info.supported).toBe(false)
    expect(info.message).toMatch(/根目录 config\.ini/)
  })

  it('rejects a directory at the authoritative config path', async () => {
    const dir = await makeInstall()
    await fs.mkdir(join(dir, 'config.ini'))
    await writeConfig(join(dir, 'Endfield_Data', 'config.ini'), '1.6.4', 1)
    await addOfficialMarker(dir)

    await expect(inspectEndfieldInstallation(dir)).rejects.toThrow(/普通文件/)
  })

  it('rejects an install with no config at either location', async () => {
    const dir = await makeInstall()
    await addOfficialMarker(dir)

    await expect(inspectEndfieldInstallation(dir)).rejects.toThrow(/未找到终末地版本配置/)
  })
})

describe('Endfield channel identity', () => {
  it('accepts an official client', async () => {
    const dir = await makeInstall()
    await writeConfig(join(dir, 'config.ini'), '1.7.2', 1)
    await addOfficialMarker(dir)

    await expect(inspectEndfieldInstallation(dir)).resolves.toMatchObject({
      configRelative: 'config.ini',
      channel: 'official'
    })
  })

  it('accepts a Bilibili client with both launcher markers', async () => {
    const dir = await makeInstall()
    await writeConfig(join(dir, 'config.ini'), '1.7.2', 2)
    await addBilibiliMarkers(dir)

    await expect(inspectEndfieldInstallation(dir)).resolves.toMatchObject({ channel: 'bilibili' })
  })

  it('accepts a Bilibili client that only carries PCGameSDK.dll', async () => {
    const dir = await makeInstall()
    await writeConfig(join(dir, 'config.ini'), '1.7.2')
    await addBilibiliMarkers(dir, 'sdk')

    await expect(inspectEndfieldInstallation(dir)).resolves.toMatchObject({ channel: 'bilibili' })
  })

  it('accepts a Bilibili client that only carries PCGamePlatform.exe', async () => {
    const dir = await makeInstall()
    await writeConfig(join(dir, 'config.ini'), '1.7.2')
    await addBilibiliMarkers(dir, 'platform')

    await expect(inspectEndfieldInstallation(dir)).resolves.toMatchObject({ channel: 'bilibili' })
  })

  it('rejects a client carrying both official and Bilibili markers', async () => {
    const dir = await makeInstall()
    await writeConfig(join(dir, 'config.ini'), '1.7.2')
    await addOfficialMarker(dir)
    await addBilibiliMarkers(dir)

    await expect(inspectEndfieldInstallation(dir)).rejects.toThrow(/无法区分/)
  })

  it('rejects a client without trusted channel markers even if the config declares a channel', async () => {
    const dir = await makeInstall()
    await writeConfig(join(dir, 'config.ini'), '1.7.2', 2)

    await expect(inspectEndfieldInstallation(dir)).rejects.toThrow(/无法识别终末地客户端渠道/)
  })

  it('rejects a config channel that contradicts the launcher markers', async () => {
    const officialDir = await makeInstall()
    await writeConfig(join(officialDir, 'config.ini'), '1.7.2', 2)
    await addOfficialMarker(officialDir)
    await expect(inspectEndfieldInstallation(officialDir)).rejects.toThrow(/渠道与客户端文件不一致/)

    const bilibiliDir = await makeInstall()
    await writeConfig(join(bilibiliDir, 'config.ini'), '1.7.2', 1)
    await addBilibiliMarkers(bilibiliDir)
    await expect(inspectEndfieldInstallation(bilibiliDir)).rejects.toThrow(/渠道与客户端文件不一致/)
  })
})

describe('Endfield update info uses the authoritative identity', () => {
  it('queries the release with the root version and official channel, not the stale legacy file', async () => {
    const dir = await makeInstall()
    await writeConfig(join(dir, 'config.ini'), '1.7.2', 1)
    await writeConfig(join(dir, 'Endfield_Data', 'config.ini'), '1.6.4', 2)
    await addOfficialMarker(dir)
    const stub = stubRelease('1.7.2')

    const info = await getEndfieldUpdateInfo(dir)

    expect(info.supported).toBe(true)
    expect(info.currentVersion).toBe('1.7.2')
    expect(info.latestVersion).toBe('1.7.2')
    expect(info.message).toBe('已是最新版本')
    expect(stub.bodies).toHaveLength(1)
    expect(stub.bodies[0].proxy_reqs[0].get_latest_game_req).toMatchObject({
      channel: '1',
      sub_channel: '1',
      version: '1.7.2'
    })
  })

  it('uses the Bilibili channel from install markers when the config omits channel', async () => {
    const dir = await makeInstall()
    await writeConfig(join(dir, 'config.ini'), '1.7.2')
    await addBilibiliMarkers(dir, 'platform')
    const stub = stubRelease('1.7.2')

    const info = await getEndfieldUpdateInfo(dir)

    expect(info.supported).toBe(true)
    expect(info.currentVersion).toBe('1.7.2')
    expect(stub.bodies).toHaveLength(1)
    expect(stub.bodies[0].proxy_reqs[0].get_latest_game_req).toMatchObject({
      channel: '2',
      sub_channel: '2',
      version: '1.7.2'
    })
  })

  it('blocks the release lookup before any network request for a legacy-only install', async () => {
    const dir = await makeInstall()
    await writeConfig(join(dir, 'Endfield_Data', 'config.ini'), '1.6.4', 1)
    await addOfficialMarker(dir)
    const fetchStub = vi.fn()
    vi.stubGlobal('fetch', fetchStub)

    const info = await getEndfieldUpdateInfo(dir)

    expect(info.supported).toBe(false)
    expect(info.hasUpdate).toBe(false)
    expect(info.message).toMatch(/根目录 config\.ini/)
    expect(fetchStub).not.toHaveBeenCalled()
  })
})
