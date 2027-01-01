import { readThemeArchive } from '../src/main/services/settingsBackupArchive'
import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { watch } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { bindWindowRole, canReceiveBroadcast } from '../src/main/services/windowRole'
import { compileTheme } from '../src/main/services/themePackage'
import { installThemeFile, serveThemeAsset, zipTheme } from '../src/main/services/themeRegistry'
import { registerThemeIpc } from '../src/main/ipc/appearance'
import { dispatchModuleEvent, registerThemeModulesIpc } from '../src/main/ipc/themeModules'
import { moduleHost } from '../src/main/services/moduleHost'
import { appWorkParamsFor, boundThemeValues } from '../src/shared/themeParameters'
import { EMPTY_THEME_CHOICE, themeParameterKey, type ThemeRegistrySnapshot } from '../src/shared/themePack'
import { extensionEnabled, isOfficialPack, OFFICIAL_CLASSICS, OFFICIAL_KEVIN_HUD, OFFICIAL_QINGLAN, OFFICIAL_SIGNAL_DECK } from '../src/shared/officialExtensions'
import type { ModuleData } from '../src/shared/themeModules'
import type { IpcMainInvokeEvent } from 'electron'

const host = vi.hoisted(() => ({
  root: '',
  version: '3.1.0',
  handlers: new Map<string, (event: IpcMainInvokeEvent, ...args: any[]) => unknown>()
}))
vi.mock('electron', () => ({
  app: {getPath: () => host.root, getVersion: () => host.version, isPackaged: false},
  ipcMain: {handle: (channel: string, handler: never) => host.handlers.set(channel, handler)}
}))
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return {...fs, watch:vi.fn(fs.watch)}
})
vi.mock('../src/main/ipc/context', () => ({broadcast: vi.fn(), notifyAppsChanged: vi.fn()}))
vi.mock('../src/main/ipc/dataAccess', () => ({runWithDataAccess: (_: string, action: () => unknown) => action()}))
vi.mock('../src/main/services/logger', () => ({log: vi.fn(), recordDiagnostic: vi.fn()}))
vi.mock('../src/main/services/powershell', async importOriginal => ({
  ...await importOriginal<typeof import('../src/main/services/powershell')>(),
  runPowerShell: vi.fn(async () => 'False')
}))
vi.mock('../theme-sdk/creators.signal-deck.kltheme?asset', () => ({default: resolve('theme-sdk/creators.signal-deck.kltheme')}))
vi.mock('../theme-sdk/official.classics.kltheme?asset', () => ({default: resolve('theme-sdk/official.classics.kltheme')}))
vi.mock('../theme-sdk/official.kevinhud.kltheme?asset', () => ({default: resolve('theme-sdk/official.kevinhud.kltheme')}))
vi.mock('../theme-sdk/official.qinglan.kltheme?asset', () => ({default: resolve('theme-sdk/official.qinglan.kltheme')}))
vi.mock('../theme-sdk/KevinLauncher-Theme-SDK.zip?asset', () => ({default: resolve('theme-sdk/KevinLauncher-Theme-SDK.zip')}))

const owner = 'local.counter', second = 'local.notes'
const capabilities = ['modules', 'parameters', 'materials']
const counter = {
  name: '计数', home: true, floating: true, state: {count: 0},
  elements: [{id: 'add', kind: 'button', text: '加一', action: {type: 'increment', key: 'count'}}]
}
const param = {scope: 'module.card', id: 'initial', name: '初值', kind: 'number', min: 0, max: 10,
  default: 1, bindings: [{to: 'module', property: 'count'}]}
function files(id = owner, caps = capabilities) {
  const manifest = {id, name: '测试卡片', author: '本地测试', license: 'MIT', version: '1.0.0',
    minLauncherVersion: '3.0.0', schemaVersion: 2, capabilities: caps}
  return new Map([
    ['manifest.json', Buffer.from(JSON.stringify(manifest))],
    ['modules/card.json', Buffer.from(JSON.stringify(counter))],
    ['materials/ink.json', Buffer.from(JSON.stringify({name: '墨色'}))],
    ['assets/mark.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><circle r="1"/></svg>')],
    ['parameters.json', Buffer.from(JSON.stringify({parameters: [param, {
      ...param, scope: 'material.ink', id: 'blur', name: '模糊', bindings: [{to: 'material', property: 'blur'}]
    }]}))]
  ])
}
function event(role: 'app' | 'module', pack = owner, appId?:string) {
  const url = 'http://localhost:4173/'
  const mainFrame = {url}
  const sender = {mainFrame, on: vi.fn()}
  bindWindowRole(sender as never, role, url, role === 'module' ? {pack, id: 'card',appId} : undefined)
  return {sender, senderFrame: mainFrame} as unknown as IpcMainInvokeEvent
}
const invoke = async (actor: IpcMainInvokeEvent, channel: string, ...args: unknown[]) => host.handlers.get(channel)!(actor, ...args)
let work: string
async function source(bytes: Map<string, Buffer>, name = 'import.kltheme') {
  const target = join(work, name)
  await writeFile(target, zipTheme(bytes))
  return target
}
const setting = (pack: string, scope: string, id: string) => themeParameterKey(pack, scope, id)

beforeAll(() => {
  registerThemeIpc()
  registerThemeModulesIpc()
})
beforeEach(async () => {
  host.version = '3.1.0'
  const base = process.env.KL_CREATOR_AUDIT_TMP || tmpdir()
  await mkdir(base, {recursive: true})
  work = await mkdtemp(join(base, 'kl-creator-boundary-'))
  host.root = join(work, 'isolated-user-data')
  await mkdir(host.root)
})
afterEach(async () => {
  await rm(work, {recursive: true, force: true})
})

describe('creator package admission', () => {
  it('projects only declared scalars and keeps floating actions, events and metric state bound to their application',async()=>{
    const pack=files(), key=owner+'/card'
    const initial=setting(owner,'module.card','initial')
    pack.set('parameters.json',Buffer.from(JSON.stringify({parameters:[{...param,storageScope:'app'}]})))
    pack.set('modules/card.json',Buffer.from(JSON.stringify({...counter,host:{title:'app.name'},
      events:{'game.ended':{type:'increment',key:'count'}},hudMetrics:[{id:'runs',label:'场次',bind:'count'}]})))
    await writeFile(join(host.root,'config.json'),JSON.stringify({version:14,apps:[
      {id:'one',name:'甲',themeWorkParams:{[initial]:7}},{id:'two',name:'乙',themeWorkParams:{[initial]:3}}]}))
    await installThemeFile(await source(pack))
    moduleHost.connect({running:()=>[],total:()=>0,status:()=>{ throw Error('unrequested') },event:()=>{}})
    const launcher=event('app'),floating=event('module',owner,'one'), act={type:'act',pack:owner,module:'card',element:'add'}
    await invoke(launcher,'modules:context','two')
    const floatingLibrary=await invoke(floating,'themes:list') as ThemeRegistrySnapshot
    const floatingPack=floatingLibrary.packs.find(p=>p.manifest.id===owner)!
    expect(floatingLibrary.choice.params).toEqual({})
    expect(floatingPack.parameters.map(p=>[p.scope,p.id])).toEqual([['module.card','initial']])
    expect(boundThemeValues(floatingPack,'module.card','module',{})).toEqual({count:7})
    expect(await invoke(floating,'modules:host',owner,'card')).toEqual({title:'甲'})
    expect(await invoke(launcher,'modules:host',owner,'card','two')).toEqual({title:'乙'})
    expect(await invoke(launcher,'modules:host',owner,'card','one')).toEqual({})
    await expect(invoke(floating,'modules:host',owner,'card','two')).rejects.toThrow()
    await expect(invoke(floating,'modules:host',owner,'sibling')).rejects.toThrow()
    await expect(invoke(floating,'modules:context','two')).rejects.toThrow()
    await expect(invoke(floating,'gallery:list','one')).rejects.toThrow()
    expect(canReceiveBroadcast(floating.sender,'modules:gallery')).toBe(false)
    await invoke(floating,'modules:edit',act)
    expect((await invoke(floating,'modules:data') as ModuleData).instances[key].values).toEqual({count:8})
    await invoke(launcher,'modules:edit',{...act,appId:'two'})
    await dispatchModuleEvent('one','game.ended')
    const instances=async()=> (await invoke(launcher,'modules:data') as ModuleData).instances
    expect((await instances())[key].apps).toMatchObject({one:{values:{count:9}},two:{values:{count:4}}})
    const privateView=(await invoke(floating,'modules:data') as ModuleData).instances[key]
    expect(privateView).toMatchObject({values:{count:9}})
    expect(privateView.apps).toBeUndefined()
    expect((await invoke(floating,'themes:list') as ThemeRegistrySnapshot).packs.find(p=>p.manifest.id===owner)?.modules.card.events).toBeUndefined()
    await invoke(launcher,'modules:edit',{type:'enable',pack:owner,module:'card',enabled:false})
    expect(await invoke(floating,'modules:host',owner,'card')).toEqual({})
    await dispatchModuleEvent('one','game.ended')
    expect((await instances())[key].apps?.one.values?.count).toBe(9)
    await invoke(launcher,'themes:remove',owner)
  })
  it('installs, disables, re-enables and removes the downloadable play recap as a regular third-party package', async () => {
    const archive = resolve('theme-sdk/examples/studio.playdesk.kltheme')
    const id = 'studio.playdesk'
    const actor = event('app')
    await expect(installThemeFile(archive)).rejects.toThrow('不兼容')
    host.version = '3.1.4-beta.2'
    const installed = await installThemeFile(archive)
    const pack = installed.packs.find(entry => entry.manifest.id === id)!
    expect(pack).toBeDefined()
    expect(isOfficialPack(pack)).toBe(false)
    expect(pack.warnings).toEqual([])
    expect(pack.modules.recap).toMatchObject({
      host: {game: 'app.name'},
      hudMetrics: [
        expect.objectContaining({id:'sessions', bind:'runs'}),
        expect.objectContaining({id:'weekly', bind:'week', format:'percent', max:36000000})
      ],
    })
    expect(pack.areas.gamesBar).toMatchObject({toggleMotion:'rain-sweep'})
    expect(pack.hud).toMatchObject({visibilityMotion:'rain-sweep'})
    expect(pack.manifest.capabilities).toContain('gameProfiles')
    for (const enabled of [false, true]) {
      const next = await invoke(actor, 'themes:choose', {enable: {id, enabled}}) as ThemeRegistrySnapshot
      expect(extensionEnabled(next, id)).toBe(enabled)
    }
    await invoke(actor, 'themes:remove', id)
    const final = await invoke(actor, 'themes:list') as ThemeRegistrySnapshot
    expect(final.packs.some(entry => entry.manifest.id === id)).toBe(false)
  })
  it.each([
    {globalClick:'off', legacy:'mitia', apps:['starsnow','mitia'], expected:'off'},
    {globalClick:undefined, legacy:'mitia', apps:['starsnow'], expected:'mitia'},
    {globalClick:undefined, legacy:undefined, apps:['off','starsnow'], expected:'off'},
    {globalClick:'starsnow', legacy:undefined, apps:[], expected:'starsnow'},
    {globalClick:undefined, legacy:undefined, apps:[], expected:'off'}
  ])('restores launcher pointer selection $expected from $globalClick / $legacy / $apps', async ({globalClick,legacy,apps,expected}) => {
    await writeFile(join(host.root,'config.json'), JSON.stringify({version:14, launcher:{legacyClickWork:legacy},
      apps:apps.map((clickWork,i)=>({id:'app'+i,name:'应用'+i,clickWork}))}))
    if (globalClick) await writeFile(join(host.root,'theme-choice.json'),JSON.stringify({independentEffects:true,
      click:globalClick, disabled:[],params:{}}))
    const view = await invoke(event('app'),'themes:list') as ThemeRegistrySnapshot
    expect(view.choice).toMatchObject({click:expected,hold:expected})
    const picked = await invoke(event('app'),'themes:choose',{click:'starsnow'}) as ThemeRegistrySnapshot
    expect(picked.choice).toMatchObject({click:'starsnow',hold:'starsnow'})
    expect((await invoke(event('app'),'themes:list') as ThemeRegistrySnapshot).choice).toEqual(picked.choice)
  })
  it('imports the most-used beta pointer profile once and persists global edits separately from app launch parameters', async () => {
    const {registerAppsIpc} = await import('../src/main/ipc/apps')
    const {AppStore} = await import('../src/main/services/appStore')
    registerAppsIpc()
    const actor = event('app')
    const pack = files(owner, [...capabilities, 'effects', 'transitions'])
    pack.set('effects/click.json', Buffer.from(JSON.stringify({kind:'ring'})))
    pack.set('effects/hold.json', Buffer.from(JSON.stringify({kind:'spark'})))
    pack.set('effects/launchTransition.json', Buffer.from(JSON.stringify({template:'ripple',sweepMs:600})))
    const declarations = [
      {scope:'effect.click',id:'grain',name:'粒度',kind:'number',min:0,max:10,default:1,bindings:[{to:'uniform',property:'u_custom_grain'}]},
      {scope:'effect.hold',id:'trail',name:'尾迹',kind:'boolean',default:false,bindings:[{to:'effect',property:'trail'}]},
      {scope:'transition.launch',id:'duration',name:'时长',kind:'number',min:100,max:2000,default:600,bindings:[{to:'effect',property:'sweepMs'}]}
    ]
    pack.set('parameters.json', Buffer.from(JSON.stringify({parameters:declarations})))
    const click = setting(owner,'effect.click','grain'), hold = setting(owner,'effect.hold','trail')
    const launch = setting(owner,'transition.launch','duration')
    await writeFile(AppStore.file(), JSON.stringify({version:14,apps:[
      {id:'first',name:'甲',clickWork:'off',launchWork:'gravity',themeWorkParams:{[click]:4}},
      {id:'second',name:'乙',clickWork:owner,launchWork:owner,themeWorkParams:{[click]:0,[hold]:false}}
    ]}))
    await writeFile(join(host.root,'playtime.json'),JSON.stringify({version:1,sessions:[
      {appId:'second',startUtc:'2026-01-01T00:00:00Z',endUtc:'2026-01-01T00:01:00Z',durationSec:60}
    ]}))
    const registry = await installThemeFile(await source(pack))
    const compiled = registry.packs.find(item => item.manifest.id === owner)!
    expect(registry.choice).toMatchObject({click:owner, hold:owner, params:{[click]:0,[hold]:false}})
    const inherited = {[click]:7,[hold]:true,[launch]:900}
    await invoke(actor,'themes:choose',{params:inherited})
    const update = (app: string, params: Record<string,unknown>) => invoke(actor,'apps:update',app,{themeWorkParams:params})
    const {packParameterProps} = await import('../src/renderer/src/components/ThemeParameterSettings')
    const entries = (await AppStore.load()).apps
    const editor = (index: number, scope: string) => packParameterProps(compiled, scope, inherited, error => { throw error }, entries[index])
    const aClick = editor(0,'effect.click'), aHold = editor(0,'effect.hold'), bLaunch = editor(1,'transition.launch')
    expect(aClick.values).toEqual({grain:7})
    expect(aClick.inherited).toBeUndefined()
    vi.stubGlobal('window', {api:{ updateApp:(id:string, patch:unknown) => invoke(actor,'apps:update',id,patch),
      themeChoose:(edit:unknown) => invoke(actor,'themes:choose',edit) }})
    try {
      await Promise.all([bLaunch.onChange({duration:1200}), aHold.onChange({trail:false}), aClick.onChange({grain:0})])
    } finally { vi.unstubAllGlobals() }
    await expect(update('first',{[click]:11})).rejects.toThrow('参数')
    await expect(invoke(actor,'themes:choose',{params:{[setting(owner,'effect.hold','fiction')]:4}})).rejects.toThrow('声明范围')
    await expect(update('first',{[setting(owner,'hud','trail')]:false})).rejects.toThrow('参数')
    await expect(update('first',{[click]:'z'.repeat(1000)})).rejects.toThrow('参数')
    const oversized = Object.fromEntries(Array.from({length:2049},(_,i)=>[setting(owner,'effect.click','p'+i),0]))
    await expect(update('first',oversized)).rejects.toThrow('参数')
    await AppStore.reload()
    const [first,second] = (await AppStore.load()).apps
    expect(first.launchWork).toBe('gravity')
    expect(second.launchWork).toBe(owner)
    expect(first.themeWorkParams).toEqual({[click]:4})
    expect(second.themeWorkParams).toEqual({[click]:0,[hold]:false,[launch]:1200})
    const global = (await invoke(actor,'themes:list') as ThemeRegistrySnapshot).choice.params
    expect(global).toEqual({...inherited,[click]:0,[hold]:false})
    const a = appWorkParamsFor(compiled,global,first.themeWorkParams)
    const b = appWorkParamsFor(compiled,global,second.themeWorkParams)
    expect(boundThemeValues(compiled,'effect.click','uniform',a).u_custom_grain).toBe(0)
    expect(boundThemeValues(compiled,'effect.hold','effect',a).trail).toBe(false)
    expect(boundThemeValues(compiled,'transition.launch','effect',a).sweepMs).toBe(900)
    expect(boundThemeValues(compiled,'effect.click','uniform',b).u_custom_grain).toBe(0)
    expect(boundThemeValues(compiled,'effect.hold','effect',b).trail).toBe(false)
    expect(boundThemeValues(compiled,'transition.launch','effect',b).sweepMs).toBe(1200)
    const reset = await invoke(actor,'themes:choose',{click:'off',params:{[click]:null}}) as ThemeRegistrySnapshot
    expect(reset.choice).toMatchObject({click:'off',hold:'off'})
    expect(reset.choice.params).not.toHaveProperty(click)
    await AppStore.reload()
    expect((await invoke(actor,'themes:list') as ThemeRegistrySnapshot).choice).toEqual(reset.choice)
    await update('second',{[launch]:null})
    expect((await AppStore.load()).apps[1].themeWorkParams).toEqual({[click]:0,[hold]:false})
  })
  it('admits the shipped extensions from the versioned payload and rejects impersonation and removal', async () => {
    const main = event('app'), ids = [OFFICIAL_CLASSICS, OFFICIAL_KEVIN_HUD, OFFICIAL_SIGNAL_DECK, OFFICIAL_QINGLAN]
    const library = await invoke(main, 'themes:list') as ThemeRegistrySnapshot
    expect(library.warnings).toEqual([])
    expect(library.packs.filter(isOfficialPack).map(p => p.manifest.id)).toEqual(ids)
    for (const id of ids) {
      expect(extensionEnabled(library, id)).toBe(true)
      await expect(invoke(main, 'themes:remove', id)).rejects.toThrow('无法卸载')
      await expect(installThemeFile(await source(files(id)))).rejects.toThrow('保留')
    }
    const thirdParty = files(), manifest = JSON.parse(thirdParty.get('manifest.json')!.toString())
    thirdParty.set('manifest.json', Buffer.from(JSON.stringify({...manifest, source:'bundled', author:'KevinLauncher'})))
    const installed = await installThemeFile(await source(thirdParty))
    expect(isOfficialPack(installed.packs.find(p => p.manifest.id === owner)!)).toBe(false)
    thirdParty.set('manifest.json', Buffer.from(JSON.stringify({...manifest, hostModule:'kevinHud'})))
    await expect(installThemeFile(await source(thirdParty))).rejects.toThrow('原生模块入口保留')
  })

  it('keeps old Signal Deck choices and disables while serving only the bundled pack and artwork', async () => {
    const id = OFFICIAL_SIGNAL_DECK, main = event('app')
    const folder = join(host.root, 'theme-packs'), filename = join(folder, id + '.kltheme')
    await mkdir(folder)
    const old = zipTheme(files(id))
    await writeFile(filename, old)
    const params = {[id+'/transition.launch/trajectory']:'sobel'}
    await invoke(main, 'themes:choose', {global:id, params})
    const state = await invoke(main, 'themes:choose', {enable:{id,enabled:false}}) as ThemeRegistrySnapshot
    expect(state.choice).toMatchObject({global:id, params, disabled:[id]})
    expect(state.packs.filter(p => p.manifest.id === id)).toMatchObject([{source:'bundled',manifest:{name:'数据骇客'}}])
    expect((await serveThemeAsset(id, 'preview.png')).status).toBe(200)
    expect((await serveThemeAsset(id, 'assets/mark.svg')).status).toBe(404)
    expect(await readFile(filename)).toEqual(Buffer.from(old))
    expect(extensionEnabled(state, id)).toBe(false)
  })

  it('keeps a retired Frostcrown import on disk but never loads or advertises it', async () => {
    // Historical compatibility: a beta.3/beta.4 profile may still contain this
    // exact archive and saved selections. They stay on disk for old launchers
    // and backups, but the current build retires the owner instead of serving
    // it as if the package were still shipped.
    const id = 'official.frostcrown', main = event('app')
    const folder = join(host.root, 'theme-packs'), filename = join(folder, id + '.kltheme')
    await mkdir(folder)
    const old = zipTheme(files(id))
    await writeFile(filename, old)
    await writeFile(join(host.root, 'theme-choice.json'), JSON.stringify({
      ...EMPTY_THEME_CHOICE, global:id, click:id, hold:id,
      params:{[id + '/theme/frost']:0.42}, disabled:[id]
    }))
    const state = await invoke(main, 'themes:list') as ThemeRegistrySnapshot
    expect(state.packs.some(p => p.manifest.id === id)).toBe(false)
    expect(state.choice).toMatchObject({
      global: OFFICIAL_SIGNAL_DECK, click: 'off', hold: 'off', params: {}, disabled: []
    })
    expect(state.warnings.join('\n')).toContain('旧官方扩展已下架')
    expect(await readFile(filename)).toEqual(Buffer.from(old))
    expect((await serveThemeAsset(id, 'preview.png')).status).toBe(404)
    expect((await serveThemeAsset(id, 'assets/nodes-ridge.svg')).status).toBe(404)
  })

  it('migrates old module-package switches once and reuses saved module data through disable, restart and enable', async () => {
    const main = event('app'), floating = event('module')
    await installThemeFile(await source(files()))
    const stateFile = join(host.root, 'theme-modules.json')
    const instances = {[owner + '/card']: {values: {count: 23}}}
    await writeFile(stateFile, JSON.stringify({version: 1, disabledPacks: [owner], instances}))
    expect((await invoke(main, 'modules:data') as ModuleData).disabledPacks).toEqual([])
    const migrated = await invoke(main, 'themes:list') as ThemeRegistrySnapshot
    expect(migrated.choice.disabled).toContain(owner)
    expect(JSON.parse(await readFile(stateFile,'utf8'))).toEqual({version:1, disabledPacks:[], instances})
    await expect(invoke(main, 'modules:float', owner, 'card')).rejects.toThrow('没有启用')
    await expect(invoke(main, 'modules:edit', {type:'act', pack:owner, module:'card', element:'add'})).rejects.toThrow('停用')
    expect((await invoke(floating, 'themes:list') as ThemeRegistrySnapshot).packs).toEqual([])
    const activated = await invoke(main, 'themes:choose', {enable: {id:owner, enabled:true}}) as ThemeRegistrySnapshot
    expect(extensionEnabled(activated, owner)).toBe(true)
    const selected = await invoke(main,'themes:choose',{click:'mitia'}) as ThemeRegistrySnapshot
    expect(selected.choice).toMatchObject({click:'mitia',hold:'mitia'})
    await invoke(main, 'themes:choose', {areas:{cards:'mitia'}})
    expect((await invoke(floating, 'themes:list') as ThemeRegistrySnapshot).packs.map(p => p.manifest.id)).toContain(OFFICIAL_CLASSICS)
    await invoke(main, 'modules:edit', {type:'pack',pack:owner,enabled:false})
    await invoke(main, 'themes:choose', {enable:{id:OFFICIAL_KEVIN_HUD,enabled:false}})
    vi.resetModules()
    const restarted = await import('../src/main/services/themeRegistry')
    const lib = await restarted.snapshot()
    expect(lib.choice.disabled).toEqual([owner, OFFICIAL_KEVIN_HUD])
    expect(extensionEnabled(lib, OFFICIAL_KEVIN_HUD)).toBe(false)
    expect(extensionEnabled(await restarted.chooseTheme({enable:{id:OFFICIAL_KEVIN_HUD,enabled:true}}), OFFICIAL_KEVIN_HUD)).toBe(true)
    expect(JSON.parse(await readFile(stateFile,'utf8')).instances).toEqual(instances)
  })
  it.each([
    ['modules', 'modules/card.json', counter],
    ['parameters', 'parameters.json', {parameters: []}],
    ['materials', 'materials/ink.json', {name: '墨色'}],
    ['areas', 'areas/cards.json', {radius: 3}],
    ['ambience', 'ambience/air.json', {kind: 'stars'}],
    ['effects', 'effects/click.json', {kind: 'ring'}],
    ['transitions', 'effects/pageTransition.json', {template: 'fade'}],
    ['hud', 'hud/skin.json', {radius: 3}],
    ['pages', 'pages/main.json', {name: '我的页面', modules: ['card']}],
    ['patches', 'patches/home.json', {op: 'after', target: 'page.home', module: 'card'}]
  ] as const)('requires the %s capability for the corresponding recipe', (cap, name, recipe) => {
    const archive = files(owner, capabilities.filter(c => c !== cap))
    archive.set(name, Buffer.from(JSON.stringify(recipe)))
    expect(() => compileTheme(archive, '3.0.0')).toThrow('清单未声明所用能力：' + cap)
  })

  it('validates imports before replacing an installed package or touching existing settings', async () => {
    const good = await source(files())
    await installThemeFile(good)
    const stored = join(host.root, 'theme-packs', owner + '.kltheme'), before = await readFile(stored)
    const sentinel = Buffer.from('{"name":"独立测试配置"}')
    await writeFile(join(host.root, 'config.json'), sentinel)
    const invalid = files()
    const manifest = JSON.parse(invalid.get('manifest.json')!.toString())
    manifest.preview = 'assets/missing.svg'
    invalid.set('manifest.json', Buffer.from(JSON.stringify(manifest)))
    const bad = await source(invalid, 'invalid.kltheme')
    await expect(installThemeFile(bad)).rejects.toThrow('引用无效')
    await expect(installThemeFile(await source(files('official.audit')))).rejects.toThrow('保留')
    expect(await readFile(stored)).toEqual(before)
    expect(await readFile(join(host.root, 'config.json'))).toEqual(sentinel)
    expect(await readdir(join(host.root, 'theme-packs'))).toEqual([owner + '.kltheme'])
    expect((await readThemeArchive(stored)).has('modules/card.json')).toBe(true)
    expect((await serveThemeAsset(owner, 'assets/mark.svg')).status).toBe(200)
    expect((await serveThemeAsset(owner, 'manifest.json')).status).toBe(404)
  })

  it('rejects invalid structure and tiny out-of-budget declarations', async () => {
    const folder = files()
    folder.set('something.txt', Buffer.from('无效目录中的说明文字'))
    await expect(installThemeFile(await source(folder))).rejects.toThrow('文件名无效')
    const repeated = files()
    repeated.set('assets/MARK.svg', repeated.get('assets/mark.svg')!)
    await expect(installThemeFile(await source(repeated))).rejects.toThrow('重复路径')
    const oversize = files()
    oversize.set('modules/card.json', Buffer.from(JSON.stringify({...counter,
      elements: Array.from({length: 49}, (_, n) => ({id: 'item' + n, kind: 'text', text: '一'}))})))
    await expect(installThemeFile(await source(oversize))).rejects.toThrow('元素数量')
    const layers = files()
    layers.set('materials/ink.json', Buffer.from(JSON.stringify({name:'七层',layers:
      Array.from({length: 7}, () => ({texture:'assets/mark.svg'}))})))
    await expect(installThemeFile(await source(layers))).rejects.toThrow('最多可叠加六层')
    const archive = files()
    archive.set('parameters.json', Buffer.from(JSON.stringify({parameters:[{...param, default: 11}]})))
    await expect(installThemeFile(await source(archive))).rejects.toThrow('默认值')
    const thumbnail = files()
    thumbnail.set('assets/thumbnail.png', Buffer.from([0x89]))
    await expect(installThemeFile(await source(thumbnail))).rejects.toThrow('图片无效')
    const count = files()
    for (let i = 0; i < 256; i++) count.set('locales/empty' + i + '.json', Buffer.from('{}'))
    await expect(installThemeFile(await source(count))).rejects.toThrow('太多文件')
    expect(await readdir(host.root)).toEqual([])
  })

  it('only serves assets of packages admitted by the latest library scan', async () => {
    const installed = await source(files()), main = event('app')
    await installThemeFile(installed)
    const folder = join(host.root,'theme-packs')
    await writeFile(join(folder, second + '.kltheme'), await readFile(installed))
    await writeFile(join(folder, owner + '.kltheme'), 'invalid local test')
    const view = await invoke(main, 'themes:list') as ThemeRegistrySnapshot
    expect(view.packs.some(p => [owner,second].includes(p.manifest.id))).toBe(false)
    for (const id of [owner,second]) expect((await serveThemeAsset(id,'assets/mark.svg')).status).toBe(404)
  })

  it('keeps a last valid developer preview while local edits are incomplete', async () => {
    vi.resetModules()
    const registry = await import('../src/main/services/themeRegistry')
    const workspace = join(work, 'preview'), archive = files()
    for (const [name, content] of archive) {
      const parent = name.split('/').slice(0, -1)
      await mkdir(join(workspace, ...parent), {recursive:true})
      await writeFile(join(workspace, name), content)
    }
    const changed = vi.fn()
    try {
      const first = await registry.developTheme(workspace, changed)
      const revision = first.packs.find(p => p.manifest.id === owner)!.assetRevision
      const path = join(workspace, 'modules/card.json')
      await writeFile(path, JSON.stringify({...counter, name: ''}))
      await vi.waitFor(() => expect(changed).toHaveBeenCalled(), {timeout: 5000})
      const paused = await registry.snapshot()
      expect(paused.warnings.join(' ')).toContain('modules/card.json')
      expect(paused.packs.find(p => p.manifest.id === owner)?.assetRevision).toBe(revision)
      changed.mockClear()
      await writeFile(path, JSON.stringify({...counter, name:'修改已生效'}))
      await vi.waitFor(async () => {
        expect((await registry.snapshot()).packs.find(p => p.manifest.id === owner)?.modules.card.name).toBe('修改已生效')
      }, {timeout:5000})
      expect((await registry.snapshot()).warnings).toEqual([])
      const replacement = join(work, 'replacement')
      await cp(workspace, replacement, {recursive:true})
      vi.mocked(watch).mockImplementationOnce(() => { throw Error('测试监听不可用') })
      await expect(registry.developTheme(replacement, changed)).rejects.toThrow('监听不可用')
      await writeFile(path, JSON.stringify({...counter, name:'原目录仍在监听'}))
      await vi.waitFor(async () => {
        expect((await registry.snapshot()).packs.find(p => p.manifest.id === owner)?.modules.card.name).toBe('原目录仍在监听')
      }, {timeout:5000})
      expect(await readdir(join(host.root,'theme-packs'))).toEqual([])
    } finally {
      await registry.finishThemeSession()
    }
  })

  it('pauses installed modules after two recorded abnormal exits and keeps the original settings and package', async () => {
    vi.resetModules()
    const registry = await import('../src/main/services/themeRegistry')
    const file = await source(files())
    await registry.installThemeFile(file)
    await registry.chooseTheme({scopes:{'page.gallery':{theme:'default'}}, params:{
      [setting(owner,'module.card','initial')]: 7
    }})
    const packageFile = join(host.root,'theme-packs',owner+'.kltheme')
    const [packBefore, choiceBefore] = await Promise.all([readFile(packageFile),readFile(join(host.root,'theme-choice.json'))])
    const marker = join(host.root,'theme-session.json')
    await writeFile(marker, JSON.stringify({crashes:2}))
    await registry.beginThemeSession()
    try {
      const safe = await registry.snapshot()
      expect(safe.safe).toBe(true)
      expect(safe.quarantined).toEqual([owner])
      expect(safe.packs.some(pack => pack.manifest.id === owner)).toBe(false)
      expect((await registry.serveThemeAsset(owner,'assets/mark.svg')).status).toBe(404)
      expect(await readFile(packageFile)).toEqual(packBefore)
      expect(await readFile(join(host.root,'theme-choice.json'))).toEqual(choiceBefore)
      await registry.chooseTheme({global:'default'})
      const updated = JSON.parse(await readFile(join(host.root,'theme-choice.json'),'utf8'))
      expect(updated.params[setting(owner,'module.card','initial')]).toBe(7)
      expect(updated.scopes['page.gallery']).toEqual({theme:'default'})
      const disabled = await registry.chooseTheme({enable:{id:owner,enabled:false}})
      expect(disabled.choice.disabled).toContain(owner)
      expect(disabled.packs.some(pack => pack.manifest.id === owner)).toBe(false)
      expect((await registry.serveThemeAsset(owner,'assets/mark.svg')).status).toBe(404)
      await expect(registry.chooseTheme({enable:{id:'absent.work',enabled:false}})).rejects.toThrow('未安装')
    } finally {
      await registry.finishThemeSession()
    }
    expect(JSON.parse(await readFile(marker,'utf8'))).toEqual({crashes:0})
    vi.resetModules()
    const restarted = await import('../src/main/services/themeRegistry')
    await restarted.beginThemeSession()
    try {
      const normal = await restarted.snapshot()
      expect(normal.safe).toBe(false)
      expect(normal.choice.disabled).toContain(owner)
      const enabled = await restarted.chooseTheme({enable:{id:owner,enabled:true}})
      expect(enabled.choice.disabled).not.toContain(owner)
      expect(enabled.choice.params[setting(owner,'module.card','initial')]).toBe(7)
    } finally { await restarted.finishThemeSession() }
  })
})

describe('floating module dispatch and storage', () => {
  it('starts a shared module action with the same app-specific value shown on the launcher card', async () => {
    const pack = files()
    pack.set('parameters.json', Buffer.from(JSON.stringify({parameters:[{...param, storageScope:'app'}]})))
    pack.set('modules/card.json', Buffer.from(JSON.stringify({...counter, elements:[
      ...counter.elements, {id:'reset',kind:'button',text:'重置',action:{type:'reset',key:'count'}}
    ]})))
    const key = setting(owner,'module.card','initial')
    await writeFile(join(host.root,'config.json'), JSON.stringify({version:14,apps:[
      {id:'app-a',name:'甲',themeWorkParams:{[key]:5}}, {id:'app-b',name:'乙',themeWorkParams:{[key]:8}}
    ]}))
    await installThemeFile(await source(pack))
    const launcher = event('app'), floating = event('module')
    const edit = {type:'act',pack:owner,module:'card',element:'add'}
    const count = async () => (await invoke(launcher,'modules:data') as ModuleData).instances[owner+'/card'].values?.count
    for (const [appId, expected] of [['app-a',6], ['app-b',9]] as const) {
      await invoke(launcher,'modules:edit',{...edit, appId})
      expect(await count()).toBe(expected)
      await invoke(launcher,'modules:edit',{...edit, element:'reset', appId})
    }
    await expect(invoke(floating,'modules:edit',{...edit, appId:'app-b'})).rejects.toThrow('只能操作自身')
    await invoke(floating,'modules:edit',edit)
    expect(await count()).toBe(2)
  })

  it('resolves inherited module bindings before projecting the floating card', async () => {
    const pack = files()
    pack.set('parameters.json', Buffer.from(JSON.stringify({parameters:[
      {...param, scope:'theme', id:'base', bindings:[]},
      {...param, inherit:{parameter:'base'}}
    ]})))
    await installThemeFile(await source(pack))
    await invoke(event('app'), 'themes:choose', {params:{[setting(owner,'theme','base')]:8}})
    const view = await invoke(event('module'), 'themes:list') as ThemeRegistrySnapshot
    const own = view.packs.find(p => p.manifest.id === owner)!
    expect(own.parameters.map(p => p.id)).toEqual(['initial'])
    expect(view.choice.params).toEqual({})
    expect(boundThemeValues(own, 'module.card', 'module', view.choice.params)).toEqual({count:8})
  })

  it('returns the owned card and visible mixed appearance while keeping sibling state and diagnostics private', async () => {
    const main = event('app'), floating = event('module')
    const pack = files()
    pack.set('modules/desk.json', Buffer.from(JSON.stringify(counter)))
    await installThemeFile(await source(pack))
    await installThemeFile(await source(files(second)))
    const stateFile = join(host.root, 'theme-modules.json')
    const state = {version: 1, disabledPacks: ['local.disabled'], instances: {
      [owner + '/card']: {values: {count: 3, previousField: 'OLD_FIELD'}},
      [owner + '/desk']: {values: {count: 5}}, [second + '/card']: {values: {count: 7}}
    }}
    await writeFile(stateFile, JSON.stringify(state))
    const ownParam = setting(owner, 'module.card', 'initial')
    await invoke(main, 'themes:choose', {global: second, scopes: {
      'page.gallery': {theme: 'local.gallery'}, 'module.card': {materials: second + '/ink'}
    }, params: {[ownParam]: 6, [setting(second, 'material.ink', 'blur')]: 4, [setting(second, 'module.card', 'initial')]: 9}})
    // A diagnostic is host UI information. Supply a normal invalid theme as its source.
    await writeFile(join(host.root, 'theme-packs', 'local.unreadable.kltheme'), 'invalid fixture')
    expect((await invoke(main, 'themes:list') as ThemeRegistrySnapshot).warnings.length).toBeGreaterThan(0)
    const view = await invoke(floating, 'themes:list') as ThemeRegistrySnapshot
    expect(view.warnings).toEqual([])
    expect(view.quarantined).toBeUndefined()
    expect(view.choice.params).toEqual({})
    expect(Object.keys(view.choice.scopes)).toEqual(['module.card'])
    const own = view.packs.find(p => p.manifest.id === owner)!, mix = view.packs.find(p => p.manifest.id === second)!
    expect(Object.keys(own.modules)).toEqual(['card'])
    expect(mix.modules).toEqual({})
    expect(mix.parameters.some(p => p.scope.startsWith('module.'))).toBe(false)
    expect(boundThemeValues(mix, 'material.ink', 'material', view.choice.params)).toEqual({blur: 4})
    expect(boundThemeValues(own, 'module.card', 'module', view.choice.params)).toEqual({count: 6})
    expect(await invoke(floating, 'modules:data')).toEqual({version: 1, disabledPacks: [],
      instances: {[owner + '/card']: {values: {count: 3}}}})
    const before = await readFile(stateFile)
    for (const edit of [
      {type:'act', pack:second, module:'card', element:'add'},
      {type:'act', pack:owner, module:'desk', element:'add'},
      {type:'enable', pack:owner, module:'card', enabled:false},
      {type:'act', pack:owner, module:'card', element:'unregistered'}
    ]) await expect(invoke(floating, 'modules:edit', edit)).rejects.toThrow()
    for (const channel of ['themes:choose','themes:install','themes:remove','modules:float'])
      await expect(invoke(floating, channel)).rejects.toThrow('当前窗口')
    expect(await readFile(stateFile)).toEqual(before)
    await invoke(floating, 'modules:edit', {type:'act', pack:owner, module:'card', element:'add'})
    expect((await invoke(main, 'modules:data') as ModuleData).instances).toEqual({
      ...state.instances, [owner + '/card']: {values: {count: 4, previousField: 'OLD_FIELD'}, started: {}}
    })
    await invoke(main, 'modules:edit', {type:'enable', pack:owner, module:'card', enabled:false})
    expect((await invoke(floating, 'modules:data') as ModuleData).instances).toEqual({[owner+'/card']:{enabled:false}})
    expect((await invoke(floating, 'themes:list') as ThemeRegistrySnapshot).packs).toEqual([])
    await expect(invoke(floating, 'modules:edit', {type:'act',pack:owner,module:'card',element:'add'})).rejects.toThrow('停用')
    expect(canReceiveBroadcast(floating.sender, 'gacha:progress')).toBe(false)
    expect(canReceiveBroadcast(main.sender, 'gacha:progress')).toBe(true)
    expect(canReceiveBroadcast(floating.sender, 'modules:changed')).toBe(true)
  })

  it('preserves the saved options and timer store when requests are outside their declared ranges', async () => {
    const main = event('app')
    const pack = files()
    const timer = {...counter, state:{count: Number.MAX_SAFE_INTEGER},
      elements:[{id:'start',kind:'button',text:'计时',action:{type:'timer',key:'count'}}]}
    pack.set('modules/card.json', Buffer.from(JSON.stringify(timer)))
    await installThemeFile(await source(pack))
    const key = setting(owner, 'module.card', 'initial')
    await invoke(main,'themes:choose',{params:{[key]:3}})
    const choice = join(host.root, 'theme-choice.json')
    const saved = await readFile(choice)
    await expect(invoke(main,'themes:choose',{params:{[key]:11}})).rejects.toThrow('声明范围')
    await expect(invoke(main,'themes:choose',{params:{[setting(second, 'module.card', 'missing')]:1}})).rejects.toThrow('声明范围')
    expect(await readFile(choice)).toEqual(saved)
    const data = {version:1,disabledPacks:[],instances:{[owner+'/card']:{values:{count:Number.MAX_SAFE_INTEGER},started:{count:1}}}}
    const file = join(host.root, 'theme-modules.json')
    await writeFile(file, JSON.stringify(data))
    await expect(invoke(event('module'),'modules:edit',{type:'act',pack:owner,module:'card',element:'start'})).rejects.toThrow('安全范围')
    expect(await readFile(file, 'utf8')).toBe(JSON.stringify(data))
  })
})
