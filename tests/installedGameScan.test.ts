import { afterEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { ADDON_IDS } from '../src/main/addons/registry'
import { discoveredGameToNewApp, type GameDiscoveryProgress } from '@shared/gameDiscovery'
import { InstalledGameScanner } from '../src/main/services/installedGameScan'
import { indexGameVolumes } from '../src/main/services/gameVolumeIndex'

const temporary: string[] = []
async function fixture() {
  const root = await fs.mkdtemp(join(tmpdir(), 'kl-fullscan-'))
  temporary.push(root)
  const inventory = vi.fn(async () => ({ roots: [root], issues: [] }))
  const scanner = new InstalledGameScanner(inventory, {
    environment: {}, identityVInstall:false, registry:{ readCandidates:async () => [] }
  })
  return {root, scanner, inventory}
}
afterEach(async () => {
  await Promise.all(temporary.splice(0).map(root => fs.rm(root, {recursive:true, force:true})))
})
async function write(root:string, path:string, data = '') {
  const target = join(root, path)
  await fs.mkdir(dirname(target), {recursive:true})
  await fs.writeFile(target, data)
}
async function unity(root:string, exe:string) {
  await write(root, exe + '.exe')
  await fs.mkdir(join(root, exe + '_Data'))
}

describe('read-only discovery on arbitrary mounted roots', () => {
  it('checks registered paths and fixed layouts without opening a directory walker, including when no install is registered', async () => {
    const {root, inventory} = await fixture()
    const registered = join(root, '自定义位置', '有登记')
    const unregistered = join(root, '其他位置', '更深处', '独立副本')
    await unity(registered, 'YuanShen')
    await unity(unregistered, 'YuanShen')
    const readCandidates = vi.fn(async () => [{game:'genshin' as const, path:registered}])
    const scanner = new InstalledGameScanner(inventory, {environment:{},identityVInstall:false,registry:{readCandidates}})
    const walk = vi.spyOn(fs,'opendir')
    try {
      const found = await scanner.scan({addonId:'genshin'})
      expect(found).toMatchObject({mode:'quick', candidates:[{installDirectory:registered,source:'registry'}]})
      expect(found.coverage).toBeUndefined()
      readCandidates.mockResolvedValue([])
      const missing = await scanner.scan({mode:'quick', refresh:true, addonId:'genshin'})
      expect(missing.candidates).toEqual([])
      expect(walk).not.toHaveBeenCalled()
      expect(inventory).not.toHaveBeenCalled()
      expect((await scanner.scan({mode:'deep',addonId:'genshin'})).candidates).toHaveLength(2)
      expect((await scanner.scan({addonId:'genshin'})).candidates).toEqual([])
      expect(inventory).toHaveBeenCalledTimes(1)
      expect(readCandidates).toHaveBeenCalledTimes(2)
    } finally { walk.mockRestore() }
  })

  it('coalesces concurrent registry refreshes, cancels a waiting reader, and keeps the other request alive', async () => {
    const {inventory} = await fixture()
    let resume!: () => void
    const gate = new Promise<void>(resolve => { resume = resolve })
    const readCandidates = vi.fn(async () => { await gate; return [] })
    const scanner = new InstalledGameScanner(inventory, {environment:{},identityVInstall:false,registry:{readCandidates}})
    const cancel = new AbortController()
    const progress = vi.fn()
    const first = scanner.scan({mode:'deep',refresh:true,signal:cancel.signal,onProgress:progress})
    const second = scanner.scan({mode:'quick',refresh:true})
    cancel.abort()
    try { await expect(first).rejects.toMatchObject({name:'AbortError'}) }
    finally { resume() }
    expect(await second).toMatchObject({mode:'quick',candidates:[]})
    expect(readCandidates).toHaveBeenCalledTimes(1)
    expect(inventory).not.toHaveBeenCalled()
    expect(progress).not.toHaveBeenCalled()
  })

  it('finds every catalog module without registry entries, including independent clients, regions and helper installs', async () => {
    const { root, scanner } = await fixture()
    const custom = join(root, '我的硬盘', 'archive', ...Array.from({length:17}, (_,i) => String(i)))
    const shape = { genshin:'YuanShen', zzz:'ZenlessZoneZero', starrail:'StarRail', arknights:'Arknights', petitplanet:'PetitPlanet' }
    for (const [id, exe] of Object.entries(shape)) await unity(join(custom, id), exe)
    await fs.mkdir(join(custom, 'petitplanet', 'PhotoAlbum'))
    await write(join(custom,'petitplanet'), 'config.ini', 'game_biz=hyg_cn')
    await unity(join(custom, '海外的原神'), 'GenshinImpact')
    await unity(join(custom, '铁路副本'), 'StarRail')
    await write(join(custom,'铁路副本'), 'config.ini', 'game_biz=hkrpg_global')
    const nte = join(custom, '自由命名')
    await write(nte, 'NTELauncher.exe')
    await write(nte, 'Client/WindowsNoEditor/HT/Binaries/Win64/HTGame.exe')
    const hyper = join(custom, 'Hypergryph Launcher')
    const endfield = join(hyper, 'games', 'EndField Game')
    await unity(endfield, 'Endfield')
    await write(endfield,'config.ini','version=2.1.0')
    await write(endfield,'hgsdk.dll')
    await write(hyper,'Launcher.exe')
    const bili = join(custom, '独立游戏目录')
    await unity(bili, 'Endfield')
    await write(bili,'config.ini','version=2.1.0\nchannel=2')
    await write(bili,'PCGameSDK.dll')
    const tool = join(custom, '工具在这里')
    for (const file of ['点我启动工具.bat', 'python-embed/python.exe', 'src/main.pyc']) await write(tool,file)
    const game = join(custom, '第五人格的游戏在另一处')
    await write(game, 'dwrg.exe')
    await write(game, '.idv-login-installation.json', JSON.stringify({path:join(game,'dwrg.exe'),startup_path:'dwrg.exe'}))
    for (const file of ['dwrg.exe','NTELauncher.exe','StarRail.exe','点我启动工具.bat','Launcher.exe']) await write(join(custom,'无关下载'), file)
    await write(join(custom,'无关下载'), 'StarRail_Data')
    const progress: GameDiscoveryProgress[] = []
    const result = await scanner.scan({ mode: 'deep', onProgress: item => progress.push(item) })
    expect(result.mode).toBe('deep')
    expect(result.coverage).toMatchObject({complete:true, issueCount:0})
    expect(result.candidates.map(c=>c.game).sort()).toEqual([...ADDON_IDS,'genshin','starrail','endfield'].sort())
    expect(result.candidates.find(c=>c.installDirectory === tool)).toMatchObject({suggestedGameDirectory:game})
    expect(result.candidates.find(c=>c.installDirectory === endfield)).toMatchObject({edition:'官服',launch:{targetPath:join(hyper,'Launcher.exe')}})
    const nteBin = join(nte, 'Client', 'WindowsNoEditor', 'HT', 'Binaries', 'Win64')
    expect(result.candidates.find(c=>c.game === 'nte')).toMatchObject({
      installDirectory: nte,
      launch: {
        targetPath: join(nteBin, 'HTGame.exe'),
        arguments: '',
        workingDirectory: nteBin,
        runAsAdmin: true
      },
      monitorProcessNames: ['HTGame.exe']
    })
    const standalone = result.candidates.find(c=>c.installDirectory === bili)!
    expect(standalone.edition).toBe('B 服')
    expect(discoveredGameToNewApp(standalone).launchMethods[0].targetPath).toBe('')
    expect(result.candidates.find(c=>c.installDirectory.endsWith('海外的原神'))).toMatchObject({edition:'国际服',monitorProcessNames:['GenshinImpact.exe']})
    expect(result.candidates.find(c=>c.installDirectory.endsWith('铁路副本'))?.edition).toBe('国际服')
    expect(result.candidates.find(c=>c.game === 'petitplanet')?.suggestedScreenshotDirectory).toBe(join(custom,'petitplanet','PhotoAlbum'))
    expect(progress[0].phase).toBe('quick')
    expect(progress.at(-1)?.directories).toBeGreaterThan(17)
  })

  it('does not truncate copies, traverses folder mounts, deduplicates aliases and handles junction loops', async () => {
    const {root} = await fixture()
    const nested = join(root,'挂载到文件夹')
    await fs.mkdir(nested)
    const alias = join(root,'卷的另一个挂载位置')
    await fs.symlink(nested, alias, 'junction')
    await fs.symlink(root, join(nested,'循环'), 'junction')
    for (let i=0;i<36;i++) await unity(join(nested, '副本' + i), 'YuanShen')
    const scanner = new InstalledGameScanner(async () => ({roots:[root,nested,alias],issues:[]}), {
      environment:{},identityVInstall:false,registry:{readCandidates:async()=>[{game:'genshin',path:join(alias,'副本5')}]}
    })
    const result = await scanner.scan({mode:'deep',addonId:'genshin',existingApps:[{gameDirectory:join(alias,'副本2')}]})
    expect(result.candidates).toHaveLength(36)
    expect(result.coverage).toMatchObject({complete:true, roots:[root,nested,alias]})
    expect(result.candidates.filter(item=>item.alreadyAdded)).toHaveLength(1)
  })

  it('reuses a filename index between modules, revalidates removed files and explicitly refreshes new locations', async () => {
    const {root, scanner, inventory} = await fixture()
    const game = join(root,'一个游戏')
    await unity(game, 'YuanShen')
    expect((await scanner.scan({mode:'deep',addonId:'genshin'})).candidates).toHaveLength(1)
    await fs.unlink(join(game,'YuanShen.exe'))
    expect((await scanner.scan({mode:'deep',addonId:'genshin'})).candidates).toHaveLength(0)
    await unity(join(root,'刚移动的副本'), 'StarRail')
    expect((await scanner.scan({mode:'deep',addonId:'starrail'})).candidates).toHaveLength(0)
    expect(inventory).toHaveBeenCalledTimes(1)
    expect((await scanner.scan({mode:'deep',addonId:'starrail',refresh:true})).candidates).toHaveLength(1)
    expect(inventory).toHaveBeenCalledTimes(2)
  })

  it('keeps good matches while reporting offline paths and errors; cancellation detaches only its own reader', async () => {
    const {root} = await fixture()
    await unity(join(root,'明日方舟'), 'Arknights')
    let ready!: () => void, resume!: () => void
    const started = new Promise<void>(resolve => { ready = resolve })
    const gate = new Promise<void>(resolve => { resume = resolve })
    const inventory = vi.fn(async () => {
      ready(); await gate
      return {roots:[root,join(root,'已拔出')],issues:[{path:'挂载目录',reason:'没有读取权限'}]}
    })
    const scanner = new InstalledGameScanner(inventory, {environment:{}, identityVInstall:false, registry:{readCandidates:async()=>[]}})
    const cancel = new AbortController()
    const first = scanner.scan({mode:'deep',signal:cancel.signal,addonId:'genshin'})
    await started
    const second = scanner.scan({mode:'deep',addonId:'arknights'})
    const quick = await scanner.scan({addonId:'arknights'})
    expect(quick).toMatchObject({mode:'quick',candidates:[]})
    expect(quick.coverage).toBeUndefined()
    cancel.abort()
    await expect(first).rejects.toMatchObject({name:'AbortError'})
    resume()
    const result = await second
    expect(inventory).toHaveBeenCalledTimes(1)
    expect(result.candidates).toHaveLength(1)
    expect(result.coverage).toMatchObject({complete:false,issueCount:2})
    expect(result.coverage?.issues.map(item=>item.path)).toEqual(['挂载目录',join(root,'已拔出')])
    const control = new AbortController()
    await expect(indexGameVolumes(new Set(), control.signal, () => control.abort(), async()=>({roots:[root],issues:[]}))).rejects.toMatchObject({name:'AbortError'})
  })
})
