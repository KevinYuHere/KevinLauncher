import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import type { AppEntry } from '@shared/types'
import type { GameDiscoveryResult } from '@shared/gameDiscovery'
import { EMPTY_THEME_CHOICE, type ThemeRegistrySnapshot } from '@shared/themePack'
import { compileTheme } from '../src/main/services/themePackage'
import { checkedProfileLaunch } from '../src/main/services/extensionGameDiscovery'
import { gameRootPolicy } from '../src/main/services/extensionGameService'
import { registerGameDiscoveryIpc } from '../src/main/ipc/gameDiscovery'
import { registerAppsIpc } from '../src/main/ipc/apps'
import { advanceDataGeneration, withExclusiveDataAccess } from '../src/main/ipc/dataAccess'
import { collectGalleryImages } from '../src/main/services/gallery'
import { Launcher } from '../src/main/services/launcher'
import { Runtime } from '../src/main/services/runtime'
import { AppStore } from '../src/main/services/appStore'

const host = vi.hoisted(() => ({
  data: '', directory: '', pick: '', disable: false, revision: 'v1',
  handlers: new Map<string, (...args: any[]) => any>(), powershell: vi.fn(), builtinScan: vi.fn()
}))
vi.mock('electron', () => ({
  app: {getPath: () => host.data, getAppPath: () => host.data, isPackaged: false},
  dialog: {showOpenDialog: async () => ({filePaths: [host.pick], canceled: !host.pick})}
}))
vi.mock('../src/main/ipc/access', () => ({handleIpc: (id: string, fn: never) => host.handlers.set(id, fn)}))
vi.mock('../src/main/ipc/context', () => ({notifyAppsChanged: vi.fn()}))
vi.mock('../src/main/ipc/util', () => ({getDesktopWallpaper: async () => null}))
vi.mock('../src/main/services/logger', () => ({log: vi.fn()}))
vi.mock('../src/main/services/elevation', () => ({tokenIsElevated: async () => true, isElevated: async () => true}))
vi.mock('../src/main/services/discoveredGameIcons', () => ({applyImportedAppIcon: async () => undefined}))
vi.mock('../src/main/services/accent', () => ({applyAutoTheme: async () => undefined}))
vi.mock('../src/main/services/powershell', async original => ({
  ...await original<typeof import('../src/main/services/powershell')>(), runPowerShell: host.powershell
}))
vi.mock('../src/main/services/installedGameScan', () => ({scanInstalledGames: host.builtinScan}))
vi.mock('../src/main/services/themeRegistry', () => ({serialTheme: (fn: () => unknown) => fn(), snapshot: async () => library()}))

const recipe = {name:'星港漫游', markers:['Starport_Data'], uninstallNames:['星港漫游'],
  launchExecutable:'StarportLauncher.exe', monitorExecutable:'Bin/Starport.exe', screenshotDirectory:'Screenshots'}
const id = 'studio.playdesk'
const files = (value: unknown, caps = ['gameProfiles']) => new Map([
  ['manifest.json', Buffer.from(JSON.stringify({id, schemaVersion:2, version:'1.0.0', minLauncherVersion:'3.1.0',
    name:'游戏适配', author:'Studio', license:'MIT', capabilities:caps}))],
  ['games/starport.json', Buffer.from(JSON.stringify(value))]
])
function library(): ThemeRegistrySnapshot {
  return {packs:[compileTheme(files(recipe), '3.1.3', host.revision)], safe:false,
    choice:{...EMPTY_THEME_CHOICE, disabled:host.disable?[id]:[]}, warnings:[]}
}
const sender = {id: 8, once: vi.fn(), removeListener: vi.fn(), isDestroyed: () => false}
const invoke = (channel: string, ...args: unknown[]) => host.handlers.get(channel)!({sender}, ...args)
const scan = async () => (await invoke('gameDiscovery:scan') as GameDiscoveryResult).extensionCandidates!
const confirm = (ticket: string, shot: boolean): Promise<AppEntry | null> => invoke('gameDiscovery:importProfile', ticket, shot)
let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'kl-extension-game-'))
  host.data = join(root, 'config')
  host.directory = join(root, '星港 游戏')
  host.pick = join(host.directory, recipe.launchExecutable)
  host.disable = false
  host.revision = 'v1'
  await mkdir(host.data)
  await Promise.all(['Bin', 'Starport_Data', 'Screenshots'].map(path => mkdir(join(host.directory, path), {recursive:true})))
  await Promise.all([recipe.launchExecutable, recipe.monitorExecutable, 'Screenshots/photo.png']
    .map(path => writeFile(join(host.directory, path), 'inert fixture')))
  host.powershell.mockReset().mockResolvedValue(JSON.stringify([
    {name: '星港漫游试玩', directory: join(root,'other')}, {name: '星港漫游', directory: host.directory}
  ]))
  host.builtinScan.mockReset().mockResolvedValue({candidates: [], warnings: [], mode: 'quick'})
  registerAppsIpc()
  registerGameDiscoveryIpc()
})
afterEach(async () => { await rm(root, {recursive:true, force:true}); vi.restoreAllMocks() })

describe('third-party game profiles', () => {
  it('requires a declared capability and accepts only bounded relative data', () => {
    expect(() => compileTheme(files(recipe, []), '3.1.3')).toThrow('gameProfiles')
    for (const fields of [{arguments:'demo'}, {launchExecutable:'Help.txt'}, {monitorExecutable:'../Game.exe'},
      {markers:['part/../config']}, {screenshotDirectory:'C:/Pictures'}, {uninstallNames:[]}, {markers:['a','A']}]) {
      expect(() => compileTheme(files({...recipe,...fields}), '3.1.3')).toThrow('games/starport.json')
    }
  })

  it('discovers exact registry matches, confirms and persists the two EXEs and chosen gallery', async () => {
    const [found] = await scan()
    expect(found).toMatchObject({name:recipe.name, owner:id, source:'registry', alreadyAdded:false,
      executablePath:host.pick, monitorPath:join(host.directory, recipe.monitorExecutable)})
    expect((await AppStore.load()).apps).toEqual([])
    const entry = (await confirm(found.ticket, true))!
    const onDisk = JSON.parse(await readFile(AppStore.file(), 'utf8')).apps[0]
    expect(onDisk).toMatchObject({id:entry.id, extensionGame:{pack:id, profile:'starport', monitorExecutable:recipe.monitorExecutable},
      launchMethods:[{targetPath:host.pick, runAsAdmin:false, arguments:''}], monitorProcessNames:['Starport.exe'],
      screenshotDirectory:join(host.directory,'Screenshots'), addonId:null})
    expect((await collectGalleryImages(entry.screenshotDirectory!)).map(item => item.name)).toEqual(['photo.png'])
    const [duplicate] = await scan()
    expect(duplicate.alreadyAdded).toBe(true)
    await expect(confirm(duplicate.ticket, false)).rejects.toThrow('已经添加')
    host.disable = true
    expect(await scan()).toEqual([])
    expect(await checkedProfileLaunch(entry, host.pick, gameRootPolicy())).toEqual({
      standardUserOnly:true, monitor:join(host.directory, recipe.monitorExecutable)
    })
  })

  it('rechecks active package revision, window ownership, explicit file and existing markers', async () => {
    let [found] = await scan()
    advanceDataGeneration()
    await expect(confirm(found.ticket,false)).rejects.toThrow()
    ;[found] = await scan()
    await expect(host.handlers.get('gameDiscovery:importProfile')!({sender:{...sender,id:99}},found.ticket,false)).rejects.toThrow()
    host.disable = true
    await expect(confirm(found.ticket,false)).rejects.toThrow()
    host.disable = false
    ;[found] = await scan()
    host.revision = 'v2'
    await expect(confirm(found.ticket,false)).rejects.toThrow()
    ;[found] = await scan()
    host.pick = found.monitorPath
    await expect(confirm(found.ticket,false)).rejects.toThrow()
    ;[found] = await scan()
    host.pick = found.executablePath
    await rm(join(host.directory, recipe.markers[0]), {recursive:true})
    await expect(confirm(found.ticket,false)).rejects.toThrow()
    expect((await AppStore.load()).apps).toEqual([])
  })

  it('releases the data gate before disk scanning and discards results across a configuration replacement', async () => {
    host.builtinScan.mockImplementationOnce(async () => {
      await withExclusiveDataAccess('move', async () => { advanceDataGeneration() })
      return {candidates: [], warnings: [], mode:'deep'}
    })
    await expect(scan()).rejects.toThrow('数据已更换')
    const [found] = await scan()
    host.powershell.mockResolvedValue('[]')
    await expect(confirm(found.ticket,false)).rejects.toThrow('安装记录已变化')
    expect((await AppStore.load()).apps).toEqual([])
  })

  it('checks a manually chosen root, leaves screenshots opt-in, and rejects linked or built-in layouts', async () => {
    host.pick = host.directory
    const manual = async () => (await invoke('gameDiscovery:chooseProfileRoot') as GameDiscoveryResult).extensionCandidates!
    host.powershell.mockResolvedValue('[]')
    expect(await scan()).toEqual([])
    const [found] = await manual()
    expect(found.source).toBe('selected-folder')
    host.pick = found.executablePath
    const entry = (await confirm(found.ticket, false))!
    expect(entry.screenshotDirectory).toBeNull()
    await rm(join(host.directory, 'Bin'), {recursive:true})
    await mkdir(join(root, 'other'))
    await writeFile(join(root,'other','Starport.exe'), 'placeholder')
    await symlink(join(root,'other'), join(host.directory,'Bin'), 'junction')
    await expect(checkedProfileLaunch(entry, found.executablePath, gameRootPolicy())).rejects.toThrow()
    host.pick = host.directory
    expect(await manual()).toEqual([])
    await rm(join(host.directory,'Bin'))
    await mkdir(join(host.directory,'Bin'))
    await writeFile(join(host.directory,recipe.monitorExecutable), 'placeholder')
    await writeFile(join(host.directory,'starrail.exe'), 'built-in fixture')
    expect(await manual()).toEqual([])
  })

  it('routes profile launches only through the standard-user worker and fails closed on a missing response', async () => {
    const spec = {standardUserOnly:true, targetPath:host.pick, arguments:'', workingDirectory:host.directory, runAsAdmin:false}
    host.powershell.mockImplementation(async (_script, options) => JSON.parse(options.input).receipt + '/123')
    expect(await Launcher.launch(spec)).toMatchObject({ok:true,pid:123,elevated:false})
    const [script, options] = host.powershell.mock.calls[0]
    expect(script).toContain('Document.Application')
    expect(script).toContain('ProtectedData]::Protect')
    expect(script).toContain('WriteLine($sealed)')
    expect(script).not.toContain(spec.targetPath)
    expect(script).not.toContain(JSON.parse(options.input).receipt)
    host.powershell.mockResolvedValue('failed')
    expect(await Launcher.launch(spec)).toMatchObject({ok:false,pid:null,elevated:false})
    expect(host.powershell).toHaveBeenCalledTimes(2)
  })

  it('times only the exact game process when the launcher and another same-name child are running', async () => {
    const start = Date.now()
    const processAt = (pid: number, ppid: number, path: string, elapsed: number) =>
      ({pid, ppid, executable:path, name:basename(path), createdAt:start+elapsed})
    const launch = processAt(100,1,host.pick,0)
    const actual = processAt(102,100,join(host.directory,recipe.monitorExecutable),5)
    const other = processAt(103,100,join(root,'Starport.exe'),4)
    const runtime = new Runtime({snapshot: async () => [launch,other,actual], dispose: async () => {}})
    try {
      runtime.start('entry',100,false,['Starport.exe'],true,{requestedAt:start, spawnedAt:start,
        rootExecutable:host.pick, monitorExecutable:actual.executable})
      await vi.waitFor(() => expect(runtime.list()).toMatchObject([{confirmed:true,pids:[102],startedAt:new Date(start+5).toISOString()}]))
    } finally { await runtime.dispose() }
  })
})
