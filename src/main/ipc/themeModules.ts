import { app, BrowserWindow } from 'electron'
import { join } from 'node:path'
import type { ModuleEdit } from '@shared/themeModules'
import { moduleKey, isModuleId } from '@shared/themeModules'
import { boundThemeValues } from '@shared/themeParameters'
import { themeId } from '@shared/themeChoice'
import { bindWindowRole, moduleWindowOwner } from '../services/windowRole'
import { floatingModuleSession } from '../services/floatingModuleSession'
import { floatingDefinition, floatingModuleData } from '../services/themeModuleView'
import { editModuleData, moduleDataFile, readModuleData } from '../services/themeModuleState'
import { chooseTheme, onThemeRegistryLoaded, serialTheme, snapshot } from '../services/themeRegistry'
import { updateHudTheme } from '../services/themeHudSkin'
import { handleIpc } from './access'
import { broadcast } from './context'

export function registerThemeModulesIpc() {
  const file = () => moduleDataFile(app.getPath('userData'))
  const windows = new Map<string,BrowserWindow>()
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
    return owner ? floatingModuleData(data, owner, floatingDefinition(library, owner)) : data
  }))
  handleIpc('modules:edit', async (event, edit: ModuleEdit) => {
    const owner = moduleWindowOwner(event.sender)
    if (owner && (edit?.type !== 'act' || edit.pack !== owner.pack || edit.module !== owner.id))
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
      const bindings = pack && edit.type === 'act' ? boundThemeValues(pack,'module.' + edit.module,'module',library.choice.params) : {}
      const data = await editModuleData(file(),packs,edit,bindings)
      if (edit.type === 'enable') {
        updateHudTheme(library, data)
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
      const existing = windows.get(key)
      if (existing && !existing.isDestroyed()) { if (existing.isMinimized()) existing.restore(); existing.show(); existing.focus(); return }
      const win = new BrowserWindow({
        width:Math.max(320,module.width + 48),height:380,minWidth:240,minHeight:160,show:false,alwaysOnTop:true,
        autoHideMenuBar:true,title:module.name, backgroundColor:'#17191e',
        webPreferences:{preload:join(__dirname,'../preload/index.js'),session:floatingModuleSession(owner,id),sandbox:true,contextIsolation:true,nodeIntegration:false}
      })
      windows.set(key,win)
      win.once('closed',() => windows.delete(key))
      win.webContents.setWindowOpenHandler(() => ({action:'deny'}))
      const url = bindWindowRole(win.webContents,'module',app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL,{pack:owner,id})
      url.hash = 'module=' + encodeURIComponent(key)
      win.once('ready-to-show',() => win.show())
      try { await win.loadURL(url.href) } catch (error) { if (!win.isDestroyed()) win.destroy(); throw error }
    })
  })
}
