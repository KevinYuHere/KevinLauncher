import { app, BrowserWindow } from 'electron'
import { join } from 'node:path'
import type { ModuleEdit, ModuleEvent } from '@shared/themeModules'
import { moduleKey, isModuleId, appScopedModule } from '@shared/themeModules'
import { appWorkParamsFor, boundThemeValues,parameterStorageScope } from '@shared/themeParameters'
import { themeId } from '@shared/themeChoice'
import { bindWindowRole, moduleWindowOwner } from '../services/windowRole'
import { floatingModuleSession } from '../services/floatingModuleSession'
import { AppStore, requireApp } from '../services/appStore'
import { floatingDefinition, floatingModuleData } from '../services/themeModuleView'
import { editModuleData, moduleDataFile, readModuleData } from '../services/themeModuleState'
import { activeModule,activeModuleInputs } from '../services/moduleContributions'
import { moduleHost } from '../services/moduleHost'
import { recordModuleEvent } from '../services/moduleEvents'
import { log } from '../services/logger'
import { runWithDataAccess } from './dataAccess'
import { showMainWindow } from '../services/behavior'
import { chooseTheme, onThemeRegistryLoaded, serialTheme, snapshot } from '../services/themeRegistry'
import { updateHudTheme } from '../services/themeHudSkin'
import { handleIpc } from './access'
import { broadcast } from './context'

export async function dispatchModuleEvent(appId:string,event:ModuleEvent) {
  await runWithDataAccess('modules:event',async()=>{
    if (await recordModuleEvent(moduleDataFile(app.getPath('userData')),appId,event)) broadcast('modules:changed')
  }).catch(error=>log('module event: '+String(error)))
}
export function registerThemeModulesIpc() {
  const file = () => moduleDataFile(app.getPath('userData'))
  const windows = new Map<string,BrowserWindow>()
  const inputs = new WeakMap<BrowserWindow,string>()
  let contextRevision = 0
  handleIpc('modules:context', async (_event,id:unknown)=>{
    if (id !== null && (typeof id !== 'string' || id.length>160)) throw Error('应用无效')
    const revision = ++contextRevision, apps = (await AppStore.load()).apps
    if (revision !== contextRevision) return
    const prior = moduleHost.selectedApp
    moduleHost.context(id,apps)
    if (prior !== moduleHost.selectedApp) broadcast('modules:changed')
    for (const [key,win] of windows) {
      if (win.isDestroyed()) continue
      const boundId=moduleWindowOwner(win.webContents)?.appId
      if (!boundId) continue
      const entry=apps.find(item=>item.id===boundId)
      if (!entry) {win.destroy();continue}
      const signature=JSON.stringify(activeModuleInputs(key,entry.themeWorkParams))
      if (signature!==inputs.get(win)) {
        inputs.set(win,signature)
        win.webContents.send('themes:changed')
      }
    }
  })
  handleIpc('modules:host',(event,pack:string,id:string,appId?:string)=>{
    const owner = moduleWindowOwner(event.sender)
    if (!themeId(pack) || !isModuleId(id) || (owner && (appId!==undefined || owner.pack!==pack || owner.id!==id)))
      throw Error('无效的宿主数据请求')
    const def = activeModule(moduleKey(pack,id))?.def
    const appKey = owner ? owner.appId : appId
    if (!def?.host || !appKey || (owner ? !def.floating : appKey!==moduleHost.selectedApp)) return {}
    const values=moduleHost.values(appKey,Object.values(def.host))
    return Object.fromEntries(Object.entries(def.host).filter(([,field])=>values[field]!==undefined).map(([alias,field])=>[alias,values[field]]))
  })
  app.once?.('will-quit',()=>moduleHost.galleryEnabled(false))
  onThemeRegistryLoaded((library, state) => {
    for (const [key, win] of windows) {
      const [pack, id] = key.split('/')
      if (!win.isDestroyed() && !floatingDefinition(library, {pack, id}, state)) win.destroy()
    }
  })
  handleIpc('modules:data', event => serialTheme(async () => {
    const owner = moduleWindowOwner(event.sender)
    let data = await readModuleData(file())
    if (!owner && !data.disabledPacks.length) return data
    const library = await snapshot()
    if (data.disabledPacks.length) data = await readModuleData(file())
    return owner ? floatingModuleData(data, owner, floatingDefinition(library, owner),owner.appId) : data
  }))
  handleIpc('modules:edit', async (event, edit: ModuleEdit) => {
    const owner = moduleWindowOwner(event.sender)
    if (owner && (edit?.type !== 'act' || edit.pack !== owner.pack || edit.module !== owner.id || edit.appId !== undefined))
      throw Error('悬浮模块只能操作自身')
    await serialTheme(async () => {
      const library = await snapshot()
      if (library.safe) throw Error('安全模式中已暂停扩展')
      if (owner && !floatingDefinition(library, owner)) throw Error('此模块没有启用悬浮窗')
      const packs = new Map(library.packs.map(p => [p.manifest.id,p]))
      if (edit?.type === 'pack') {
        // Older launcher views sent their whole-package toggle through this channel.
        await chooseTheme({enable: {id: edit.pack, enabled: edit.enabled}})
        broadcast('themes:changed')
        return
      }
      const pack = packs.get(edit?.pack)
      if (library.choice.disabled.includes(edit?.pack)) throw Error('扩展包已停用')
      if (edit.type === 'act' && owner?.appId) edit = {...edit,appId:owner.appId}
      if (edit.type === 'act' && isModuleId(edit.module)) {
        const def = activeModule(moduleKey(edit.pack,edit.module))?.def
        const element = edit.element
        const action = def?.elements.find(el=>el.id === element)?.action
        if (!owner && def && appScopedModule(def) && edit.appId !== moduleHost.selectedApp) throw Error('请选择当前应用')
        if (action?.type === 'openGallery') {
          if (edit.value !== undefined || !edit.appId || (!owner && edit.appId !== moduleHost.selectedApp)) throw Error('请选择当前应用')
          const entry = requireApp(await AppStore.load(),edit.appId)
          if (!entry.screenshotDirectory) throw Error('此应用尚未设置截图目录')
          const range = action.scope === 'session' ? moduleHost.range(entry.id) : undefined
          if (action.scope === 'session' && !range) throw Error('暂无本次游戏记录')
          showMainWindow()
          broadcast('modules:gallery',{appId:entry.id,range})
          return
        }
      }
      const appParams = edit?.type === 'act' && edit.appId !== undefined
        ? requireApp(await AppStore.load(), edit.appId).themeWorkParams : undefined
      const bindings = pack && edit.type === 'act' ? boundThemeValues(pack,'module.' + edit.module,'module',
        appWorkParamsFor(pack, library.choice.params, appParams)) : {}
      const data = await editModuleData(file(),packs,edit,bindings)
      updateHudTheme(library,data)
      if (edit.type === 'enable') {
        if (!edit.enabled) {
          const win = windows.get(moduleKey(edit.pack, edit.module))
          if (win && !win.isDestroyed()) win.destroy()
        }
      }
    })
    broadcast('modules:changed')
  })
  handleIpc('modules:float', async (_event, owner: string, id: string) => {
    if (!themeId(owner) || !isModuleId(id)) throw Error('模块标识无效')
    await serialTheme(async () => {
      const lib = await snapshot(), state = await readModuleData(file())
      const module = floatingDefinition(lib, {pack: owner, id}, state)
      const key = moduleKey(owner,id)
      if (!module) throw Error('此模块没有启用悬浮窗')
      const scoped = appScopedModule(module) || module.elements.some(el=>el.action?.type==='openGallery') ||
        activeModule(key)?.pack.parameters.some(p=>p.scope==='module.'+id && parameterStorageScope(p)==='app')
      const appId = scoped ? moduleHost.selectedApp ?? undefined : undefined
      if (scoped && !appId) throw Error('请选择当前应用')
      const appParams = appId ? requireApp(await AppStore.load(),appId).themeWorkParams : undefined
      const existing = windows.get(key)
      if (existing && !existing.isDestroyed()) {
        if (moduleWindowOwner(existing.webContents)?.appId===appId) {
          if (existing.isMinimized()) existing.restore()
          existing.show(); existing.focus(); return
        }
        existing.destroy()
      }
      const win = new BrowserWindow({
        width:Math.max(320,module.width + 48),height:380,minWidth:240,minHeight:160,show:false,alwaysOnTop:true,
        autoHideMenuBar:true,title:module.name, backgroundColor:'#17191e',
        webPreferences:{preload:join(__dirname,'../preload/index.js'),session:floatingModuleSession(owner,id),sandbox:true,contextIsolation:true,nodeIntegration:false}
      })
      windows.set(key,win)
      if (appId) inputs.set(win,JSON.stringify(activeModuleInputs(key,appParams)))
      const release = appId && moduleHost.retain(appId)
      win.once('closed',() => { if (release) release(); if (windows.get(key)===win) windows.delete(key) })
      win.webContents.setWindowOpenHandler(() => ({action:'deny'}))
      const url = bindWindowRole(win.webContents,'module',app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL,{pack:owner,id,appId})
      url.hash = 'module=' + encodeURIComponent(key)
      win.once('ready-to-show',() => win.show())
      try { await win.loadURL(url.href) } catch (error) { if (!win.isDestroyed()) win.destroy(); throw error }
    })
  })
}
