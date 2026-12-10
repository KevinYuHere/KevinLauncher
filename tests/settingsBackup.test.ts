import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { zipSync, strToU8 } from 'fflate'
import { EMPTY_THEME_CHOICE } from '../src/shared/themePack'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createHash } from 'node:crypto'
import { extractSettingsArchive, inspectSettingsArchive } from '../src/main/services/settingsBackupArchive'
import { backupDataDirectory, requireBackup } from '../src/main/services/dataBackup'
import {
  recoverSettingsImport,
  restoreSettingsBackup,
  stageSettingsBackup
} from '../src/main/services/settingsBackup'

vi.mock('../src/main/services/appVersion', () => ({ currentAppVersion: () => '3.0.0' }))

let root: string
const legacyPresetFile = 'appearance-presets.json'
const oldConfig = '{"version":14,"apps":[{"id":"old","name":"Old"}]}'
const newConfig = '{"version":14,"apps":[{"id":"new","name":"New"}]}'
const presetFile = (name = '夜航') => JSON.stringify({
  version: 1,
  presets: [{
    id: 'preset-1',
    name,
    createdAt: '2026-11-26T08:00:00.000Z',
    updatedAt: '2026-11-26T08:00:00.000Z',
    areas: {},
    apps: {}
  }]
})
const playtime = (id: string) => JSON.stringify({ sessions: [
  { appId: id, startUtc: '2026-01-01T00:00:00Z', endUtc: '2026-01-01T00:00:15Z', durationSec: 15 }
] })

beforeEach(async () => { root = await fs.mkdtemp(join(tmpdir(), 'kl-settings-backup-')) })
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(root, { recursive: true, force: true })
})

async function write(file: string, value: string): Promise<void> {
  await fs.mkdir(dirname(file), { recursive: true })
  await fs.writeFile(file, value)
}

async function fixture() {
  const live = join(root, 'live')
  const extracted = join(root, 'extracted')
  await write(join(live, 'config.json'), oldConfig)
  await write(join(live, 'playtime.json'), playtime('old'))
  await write(join(extracted, 'config.json'), newConfig)
  await write(join(extracted, 'playtime.json'), playtime('new'))
  return { live, extracted }
}

function visualArchive(schemaVersion: number, extra: Record<string, Uint8Array> = {}) {
  const manifest={schemaVersion,id:'creators.frost',name:'霜',author:'测试',license:'MIT',
    minLauncherVersion:'3.0.0-beta.19',version:'1.0.0',capabilities:['areas']}
  return Buffer.from(zipSync({'manifest.json':strToU8(JSON.stringify(manifest)),...extra},{level:0}))
}

describe('settings import', () => {
  it('preserves Beta 19 appearance bytes in full snapshots and restores old backups without replacing live skins', async () => {
    const {live,extracted}=await fixture()
    const file=join('theme-packs','creators.frost.kltheme')
    const oldPack=visualArchive(1,{'areas/cards.json':strToU8('{"cut":9}')})
    const oldChoice=JSON.stringify({global:'creators.frost',areas:{cards:'creators.frost'},materials:'creators.frost/cryo',
      ambience:null,effects:'creators.frost',transitions:null,hud:null,disabled:[],params:{'creators.frost/u_custom_frost':.35}},null,3)
    await fs.mkdir(join(extracted,'theme-packs'))
    await fs.writeFile(join(extracted,file),oldPack)
    await write(join(extracted,'theme-choice.json'),oldChoice)
    requireBackup(await backupDataDirectory(extracted,'升级 beta.19'))
    const snapshot=join(extracted,'update-backup')
    expect(await fs.readFile(join(snapshot,file))).toEqual(oldPack)
    expect(await fs.readFile(join(snapshot,'theme-choice.json'),'utf8')).toBe(oldChoice)
    const stage=join(root,'export')
    await stageSettingsBackup(extracted,stage,true)
    expect(await fs.readFile(join(stage,file))).toEqual(oldPack)
    expect(await fs.readFile(join(stage,'theme-choice.json'),'utf8')).toBe(oldChoice)

    const currentPack=visualArchive(2)
    await fs.mkdir(join(live,'theme-packs'))
    await fs.writeFile(join(live,file),currentPack)
    const current=JSON.stringify({...EMPTY_THEME_CHOICE,click:'off'})
    await write(join(live,'theme-choice.json'),current)
    await restoreSettingsBackup(stage,live,async()=>{})
    expect(JSON.parse(await fs.readFile(join(live,'config.json'),'utf8'))).toEqual(JSON.parse(newConfig))
    expect(await fs.readFile(join(live,file))).toEqual(currentPack)
    expect(await fs.readFile(join(live,'theme-choice.json'),'utf8')).toBe(current)
    const clean=join(root,'clean')
    await fs.mkdir(clean)
    await restoreSettingsBackup(stage,clean,async()=>{})
    await expect(fs.access(join(clean,file))).rejects.toMatchObject({code:'ENOENT'})
    await expect(fs.access(join(clean,'theme-choice.json'))).rejects.toMatchObject({code:'ENOENT'})
  })

  it('validates archive paths, payload CRC and modern recipes before accepting a full backup',async()=>{
    const {live}=await fixture()
    await fs.mkdir(join(live,'theme-packs'))
    const file=join(live,'theme-packs','creators.frost.kltheme')
    const invalidPath=visualArchive(1,{'assets/../bad.png':new Uint8Array([1])})
    const broken=visualArchive(1,{'areas/cards.json':strToU8('original content')})
    broken[broken.indexOf('original content')] ^= 1
    const invalidRecipe=visualArchive(2,{'areas/cards.json':strToU8('{"cut":99}')})
    for(const bytes of [invalidPath,broken,invalidRecipe,visualArchive(9)]) {
      await fs.writeFile(file,bytes)
      const result=await backupDataDirectory(live,'验证快照')
      expect(result.status).toBe('failed')
    }
    await fs.writeFile(file,visualArchive(2))
    requireBackup(await backupDataDirectory(live,'当前主题'))
    await write(join(live,'theme-choice.json'),JSON.stringify({...EMPTY_THEME_CHOICE,params:{'creators.frost/u_custom_frost':42}}))
    expect((await backupDataDirectory(live,'损坏的新版参数')).status).toBe('failed')
  })

  it('exports and restores module state independently of the optional visual pack files', async () => {
    const {live, extracted} = await fixture()
    const state = JSON.stringify({version:1, instances:{'creators.timer/focus':{
      enabled:true, position:{x:0.25,y:0.5}, values:{elapsed:8000}, started:{elapsed:123456}
    }},disabledPacks:[]})
    await write(join(live,'theme-modules.json'),state)
    const stage = join(root,'export')
    await stageSettingsBackup(live,stage,false)
    expect(await fs.readFile(join(stage,'theme-modules.json'),'utf8')).toBe(state)
    await restoreSettingsBackup(stage,extracted,async()=>{})
    expect(JSON.parse(await fs.readFile(join(extracted,'theme-modules.json'),'utf8'))).toEqual(JSON.parse(state))
    await write(join(stage,'theme-modules.json'),'{"version":99}')
    await expect(restoreSettingsBackup(stage,extracted,async()=>{})).rejects.toThrow()
    expect(JSON.parse(await fs.readFile(join(extracted,'theme-modules.json'),'utf8'))).toEqual(JSON.parse(state))
  })
  it('backs up, exports, extracts and restores the Endfield sync checkpoint alongside gacha records', async () => {
    const { live, extracted } = await fixture()
    const appId = 'Endfield-01', uid = '1234', serverId = '1'
    const accountKey = JSON.stringify(['endfield', uid, serverId])
    const checkpoint = {
      version: 1, game: 'endfield', uid, serverId, accountKey, category: 'character',
      poolType: 'E_CharacterGachaPoolType_Special', poolId: 'pool-1', boundarySeqId: '10',
      key: JSON.stringify(['endfield', uid, serverId, 'character', 'E_CharacterGachaPoolType_Special', 'pool-1', []]),
      completedAt: 1_760_000_000_000, pages: 1
    }
    const data = {
      version: 1, game: 'endfield', appId, recordsCount: 0, recordsDigest: createHash('sha256').digest('hex'),
      accounts: [{ accountKey, uid, serverId, savedAt: checkpoint.completedAt, checkpoints: [checkpoint] }]
    }
    const sidecar = 'gacha/endfield-sync/' + appId + '.json'
    const records = 'gacha/' + appId + '.json'
    await write(join(live, sidecar), JSON.stringify(data))
    await write(join(live, records), '{"version":1,"records":[]}')
    await write(join(live, sidecar + '.corrupt'), 'old corrupt file')
    requireBackup(await backupDataDirectory(live, 'Endfield sync'))
    expect(JSON.parse(await fs.readFile(join(live, 'update-backup', sidecar), 'utf8'))).toEqual(data)
    const stage = join(root, 'export')
    await stageSettingsBackup(live, stage)
    expect(await fs.readdir(join(stage, 'gacha', 'endfield-sync'))).toEqual([appId + '.json'])
    const archive = join(root, 'export.zip')
    const saved = Object.fromEntries(await Promise.all(['config.json', records, sidecar].map(async name =>
      [name, await fs.readFile(join(stage, name))] as const)))
    await fs.writeFile(archive, zipSync(saved))
    const out = join(root, 'out')
    await extractSettingsArchive(archive, out, await inspectSettingsArchive(archive))
    await restoreSettingsBackup(out, extracted, async () => {})
    expect(JSON.parse(await fs.readFile(join(extracted, sidecar), 'utf8'))).toEqual(data)

    const nested = join(live, 'gacha/endfield-sync/other/unexpected.json')
    await write(nested, '{}')
    expect((await backupDataDirectory(live, 'unexpected path')).status).toBe('failed')
    await fs.rm(dirname(nested), { recursive: true })
    await write(join(live, sidecar), JSON.stringify({ ...data, appId: 'wrong-app' }))
    expect((await backupDataDirectory(live, 'mismatched app')).status).toBe('failed')
    await write(join(live, sidecar), JSON.stringify({ ...data, accounts: [{ ...data.accounts[0], checkpoints: [{}] }] }))
    expect((await backupDataDirectory(live, 'invalid checkpoint')).status).toBe('failed')
    expect(JSON.parse(await fs.readFile(join(live, 'update-backup', sidecar), 'utf8'))).toEqual(data)
  })
  it('validates every file before changing active stores', async () => {
    const { live, extracted } = await fixture()
    await write(join(extracted, 'playtime.json'), '{"sessions":null}')
    const reload = vi.fn()
    await expect(restoreSettingsBackup(extracted, live, reload)).rejects.toThrow('playtime.json')
    expect(reload).not.toHaveBeenCalled()
    expect(await fs.readFile(join(live, 'config.json'), 'utf8')).toBe(oldConfig)
    expect(await fs.readFile(join(live, 'playtime.json'), 'utf8')).toBe(playtime('old'))
  })

  it('imports an older archive without applying or replacing retired appearance presets', async () => {
    const {live,extracted} = await fixture()
    const original = presetFile('existing')
    await write(join(live, legacyPresetFile),original)
    await write(join(extracted,legacyPresetFile),'obsolete data')
    const stage=join(root,'stage')
    await stageSettingsBackup(live,stage)
    await expect(fs.access(join(stage,legacyPresetFile))).rejects.toMatchObject({code:'ENOENT'})
    await restoreSettingsBackup(extracted,live,async()=>{})
    expect(await fs.readFile(join(live,legacyPresetFile),'utf8')).toBe(original)
    expect(JSON.parse(await fs.readFile(join(live,'config.json'),'utf8')).apps[0].id).toBe('new')
  })

  it('restores both stores on a failure publishing the second file', async () => {
    const { live, extracted } = await fixture()
    const rename = fs.rename.bind(fs)
    const bad = join(live, 'import-staging', 'next', 'playtime.json')
    vi.spyOn(fs, 'rename').mockImplementation((from, to) =>
      from === bad ? Promise.reject(new Error('locked')) : rename(from, to)
    )
    const reload = vi.fn(async () => {
      expect(await fs.readFile(join(live, 'config.json'), 'utf8')).toBe(oldConfig)
      expect(await fs.readFile(join(live, 'playtime.json'), 'utf8')).toBe(playtime('old'))
    })
    await expect(restoreSettingsBackup(extracted, live, reload)).rejects.toThrow('locked')
    expect(reload).toHaveBeenCalledOnce()
    await expect(fs.access(join(live, 'import-staging'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('reloads only after both new stores are published', async () => {
    const { live, extracted } = await fixture()
    const media = join('bg', '旧版.壁纸 🌌.png')
    await write(join(extracted, media), 'wallpaper bytes')
    const reload = vi.fn(async () => {
      expect(JSON.parse(await fs.readFile(join(live, 'config.json'), 'utf8'))).toEqual(JSON.parse(newConfig))
      expect(JSON.parse(await fs.readFile(join(live, 'playtime.json'), 'utf8'))).toEqual(JSON.parse(playtime('new')))
      expect(await fs.readFile(join(live, media), 'utf8')).toBe('wallpaper bytes')
    })
    await restoreSettingsBackup(extracted, live, reload)
    expect(reload).toHaveBeenCalledOnce()
  })

  it('recovers the original through the same journal after a process stops during import', async () => {
    const { live } = await fixture()
    const work = join(live, 'import-staging')
    await write(join(work, 'previous', 'config.json'), oldConfig)
    await write(join(live, 'config.json'), newConfig)
    await write(join(live, 'auth.json'), '{}')
    await write(join(work, 'journal.json'), JSON.stringify({ complete: false, entries: [
      { name: 'config.json', existed: true }, { name: 'auth.json', existed: false }
    ] }))
    await recoverSettingsImport(live)
    expect(await fs.readFile(join(live, 'config.json'), 'utf8')).toBe(oldConfig)
    await expect(fs.access(join(live, 'auth.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('removes persisted stores and media missing from a complete restore', async () => {
    const { live, extracted } = await fixture()
    await fs.rm(join(extracted, 'playtime.json'))
    await write(join(extracted, 'config.json'), '{"version":14,"apps":[]}')
    await write(join(live, 'auth.json'), '{}')
    await write(join(live, 'gacha', 'old.json'), '{"records":[]}')
    await write(join(live, 'bg', 'old.png'), 'old image')
    await write(join(live, 'thumbs', 'other-data'), 'different ownership')
    await restoreSettingsBackup(extracted, live, async () => {})
    expect(JSON.parse(await fs.readFile(join(live, 'config.json'), 'utf8')).apps).toEqual([])
    for (const file of ['playtime.json', 'auth.json', join('gacha', 'old.json'), join('bg', 'old.png')]) {
      await expect(fs.access(join(live, file))).rejects.toMatchObject({ code: 'ENOENT' })
    }
    expect(await fs.readFile(join(live, 'thumbs', 'other-data'), 'utf8')).toBe('different ownership')
  })

  it.each(['missing.png', '../outside.png', 'CON.png'])('rejects unresolvable media %s before replacing any stores', async (file) => {
    const { live, extracted } = await fixture()
    await write(join(extracted, 'config.json'), JSON.stringify({
      version: 14, apps: [{ id: 'new', name: 'New', iconFile: file }]
    }))
    await expect(restoreSettingsBackup(extracted, live, async () => {})).rejects.toThrow(/媒体|配置/)
    expect(await fs.readFile(join(live, 'config.json'), 'utf8')).toBe(oldConfig)
  })
})

describe('pre-update snapshot', () => {
  it('publishes the new snapshot after a temporary directory sharing violation', async () => {
    const { live } = await fixture()
    const slot = join(live, 'update-backup')
    await write(join(slot, 'config.json'), newConfig)
    const rename = fs.rename.bind(fs)
    let locked = true
    vi.spyOn(fs, 'rename').mockImplementation((from, to) => {
      if (locked && String(from).startsWith(slot + '.new-') && to === slot) {
        locked = false
        return Promise.reject(Object.assign(new Error('sharing violation'), { code: 'EPERM' }))
      }
      return rename(from, to)
    })
    requireBackup(await backupDataDirectory(live, 'temporary lock'))
    expect(locked).toBe(false)
    expect(await fs.readFile(join(slot, 'config.json'), 'utf8')).toBe(oldConfig)
    expect(await fs.readdir(live)).not.toContain('update-backup.previous')
  })

  it('distinguishes no data from incomplete data and refuses the latter before a commit', async () => {
    const live = join(root, 'fresh')
    await write(join(live, 'Cache', 'file'), 'derived')
    const none = await backupDataDirectory(live, 'fresh install')
    expect(none).toEqual({ status: 'not-needed', copied: 0, failed: 0 })
    expect(() => requireBackup(none)).not.toThrow()
    await write(join(live, 'playtime.json'), playtime('still-present'))
    const incomplete = await backupDataDirectory(live, 'missing config')
    expect(incomplete.status).toBe('failed')
    expect(() => requireBackup(incomplete)).toThrow('无法备份用户数据')
  })

  it('includes appearance presets in the rotating pre-update snapshot', async () => {
    const { live } = await fixture()
    await write(join(live, legacyPresetFile), presetFile('快照'))
    const result = await backupDataDirectory(live, 'preset backup')
    expect(result).toEqual({ status: 'complete', copied: expect.any(Number), failed: 0 })
    expect(await fs.readFile(join(live, 'update-backup', legacyPresetFile), 'utf8'))
      .toBe(presetFile('快照'))
  })

  it('preserves the complete snapshot if configured media no longer exists', async () => {
    const { live } = await fixture()
    const old = join(live, 'update-backup', 'config.json')
    await write(old, oldConfig)
    await write(join(live, 'config.json'), JSON.stringify({
      version: 14, apps: [{ id: 'new', name: 'New', iconFile: 'missing.png' }]
    }))
    const result = await backupDataDirectory(live, 'test')
    expect(result.status).toBe('failed')
    expect(await fs.readFile(old, 'utf8')).toBe(oldConfig)
  })
  it('preserves the last complete snapshot when a data file fails to copy', async () => {
    const { live } = await fixture()
    const old = join(live, 'update-backup', 'config.json')
    await write(old, oldConfig)
    await write(join(live, 'config.json'), newConfig)
    const copyFile = fs.copyFile.bind(fs)
    vi.spyOn(fs, 'copyFile').mockImplementation((source, target) =>
      source === join(live, 'playtime.json') ? Promise.reject(new Error('locked')) : copyFile(source, target)
    )
    expect((await backupDataDirectory(live, 'test')).failed).toBe(1)
    expect(await fs.readFile(old, 'utf8')).toBe(oldConfig)
  })

  it('restores the old slot if the candidate cannot take its place', async () => {
    const { live } = await fixture()
    const slot = join(live, 'update-backup')
    await write(join(slot, 'config.json'), oldConfig)
    await write(join(live, 'config.json'), newConfig)
    const rename = fs.rename.bind(fs)
    vi.spyOn(fs, 'rename').mockImplementation((from, target) =>
      String(from).startsWith(`${slot}.new-`) && target === slot
        ? Promise.reject(new Error('locked')) : rename(from, target)
    )
    expect((await backupDataDirectory(live, 'test')).failed).toBeGreaterThan(0)
    expect(await fs.readFile(join(slot, 'config.json'), 'utf8')).toBe(oldConfig)
  })
})
