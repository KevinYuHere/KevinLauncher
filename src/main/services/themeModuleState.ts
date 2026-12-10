import { openJsonStore } from './jsonStore'
import { join } from 'node:path'
import { writeFileAtomic } from './atomicFile'
import { themeId } from '@shared/themeChoice'
import { appScopedModule, emptyModuleData, isModuleId, isModuleValue, moduleKey, moduleValue,
  type ModuleData, type ModuleEdit, type ModuleInstance, type ThemeModule, type ThemeModuleAction } from '@shared/themeModules'

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const coordinate = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1
function validInstance(v: unknown): boolean {
  if (!record(v) || Object.keys(v).some(k => !['position','enabled','values','started','apps'].includes(k))) return false
  return (v.enabled === undefined || typeof v.enabled === 'boolean') &&
    (v.apps === undefined || record(v.apps) && Object.entries(v.apps).every(([key,app])=> validAppKey(key) && record(app) &&
      Object.keys(app).every(k=>k==='values'||k==='started') && validInstance(app))) &&
    (v.position === undefined || record(v.position) && coordinate(v.position.x) && coordinate(v.position.y)) &&
    (v.values === undefined || record(v.values) && Object.entries(v.values).every(([k,n]) => isModuleId(k) && isModuleValue(n))) &&
    (v.started === undefined || record(v.started) && Object.entries(v.started).every(([k,n]) => isModuleId(k) && typeof n === 'number' && Number.isSafeInteger(n) && n >= 0))
}
export function validModuleData(v: unknown): v is ModuleData {
  return record(v) && v.version === 1 && Array.isArray(v.disabledPacks) && v.disabledPacks.every(themeId) &&
    record(v.instances) && Object.entries(v.instances).every(([key,inst]) => {
      const [pack,module,...more] = key.split('/')
      return !more.length && themeId(pack) && isModuleId(module) && validInstance(inst)
    })
}
export async function readModuleStore(file: string) {
  const store = await openJsonStore(file,emptyModuleData,'模块数据')
  if (!validModuleData(store.data)) throw Error('模块数据格式无法识别，原文件已保留')
  return store
}
export function validateThemeModuleStore(value: unknown): ModuleData {
  if (!validModuleData(value)) throw Error('模块数据格式无法识别')
  return value
}
export const moduleDataFile = (userData: string) => join(userData, 'theme-modules.json')
const validAppKey = (key:unknown):key is string => typeof key === 'string' && key.length > 0 && key.length <= 160 &&
  !['__proto__','constructor','prototype'].includes(key)
export function moduleActionState(def:ThemeModule,instance:ModuleInstance,appId?:string):ModuleInstance {
  if (!appScopedModule(def)) return instance
  if (!validAppKey(appId)) throw Error('请选择当前应用')
  const apps = instance.apps ??= {}
  if (!Object.hasOwn(apps,appId)) apps[appId] = {}
  return apps[appId]
}
export function applyModuleAction(def:ThemeModule,instance:ModuleInstance,action:ThemeModuleAction,
  bindings:Record<string,unknown>,now:number) {
  const {type,key} = action
  const before = moduleValue(def,instance,key,now,bindings)
  const values = instance.values ??= {}, started = instance.started ??= {}
  if (type === 'increment' && typeof before === 'number') {
    const next = before + (action.by ?? 1)
    if (!isModuleValue(next)) throw Error('数值超过安全范围')
    values[key] = next
    if (started[key] !== undefined) started[key] = now
  } else if (type === 'toggle' && typeof before === 'boolean') values[key] = !before
  else if (type === 'reset') { delete values[key]; delete started[key] }
  else if (type === 'timer' && typeof before === 'number') {
    if (!isModuleValue(before)) throw Error('计时超过安全范围')
    values[key] = before
    if (started[key] === undefined) started[key] = now
    else delete started[key]
  } else throw Error('状态类型和动作不匹配')
}
export async function readModuleData(file: string) { return (await readModuleStore(file)).data }
type Definitions = { modules?: Record<string,ThemeModule> }
export async function editModuleData(file: string, packs: ReadonlyMap<string,Definitions>, edit: ModuleEdit,
  bindings: Record<string,unknown> = {}, now = Date.now()) {
  if (!edit || !themeId(edit.pack) || !packs.has(edit.pack)) throw Error('扩展包未安装')
  const {data,writable} = await readModuleStore(file)
  if (!writable) throw Error('模块数据不可写，原文件已保留')
  if (edit.type === 'pack') {
    if (typeof edit.enabled !== 'boolean') throw Error('无效的开关')
    data.disabledPacks = data.disabledPacks.filter(p => p !== edit.pack)
    if (!edit.enabled) data.disabledPacks.push(edit.pack)
  } else {
    if (!isModuleId(edit.module)) throw Error('模块标识无效')
    const modules = packs.get(edit.pack)?.modules
    const def = modules && Object.hasOwn(modules, edit.module) ? modules[edit.module] : undefined
    if (!def || data.disabledPacks.includes(edit.pack)) throw Error('模块未启用')
    const key = moduleKey(edit.pack,edit.module)
    const instance: ModuleInstance = data.instances[key] ??= {}
    if (edit.type === 'enable') {
      if (typeof edit.enabled !== 'boolean') throw Error('无效的开关')
      instance.enabled = edit.enabled
    } else {
      if (instance.enabled === false) throw Error('模块已停用')
      if (edit.type === 'position') {
        if (!def.home || !coordinate(edit.x) || !coordinate(edit.y)) throw Error('模块位置无效')
        instance.position = {x:edit.x,y:edit.y}
      } else if (edit.type === 'act') {
        const element = def.elements.find(e => e.id === edit.element)
        const action = element?.action
        const local = moduleActionState(def,instance,edit.appId)
        if (element?.kind === 'input' && element.bind && typeof edit.value === 'string' && isModuleValue(edit.value)) {
          ;(local.values ??= {})[element.bind] = edit.value
        } else if (action && action.type !== 'openGallery' && edit.value === undefined) {
          applyModuleAction(def,local,action,bindings,now)
        } else throw Error('未声明此操作')
      } else throw Error('未知模块操作')
    }
  }
  await writeFileAtomic(file,JSON.stringify(data))
  return data
}
