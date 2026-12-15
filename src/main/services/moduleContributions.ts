import { activeDataModules, isExtensionMetricId } from '@shared/moduleMetrics'
import { emptyModuleData, formatModuleDuration, moduleKey, moduleValue, scopedModuleInstance, type ModuleData } from '@shared/themeModules'
import { appWorkParamsFor, boundThemeValues } from '@shared/themeParameters'
import type { ThemeRegistrySnapshot } from '@shared/themePack'
import type { ThemeParamValue } from '@shared/themePack'
import type { KevinHudFrame, KevinHudConfig } from '@shared/kevinHud'
import { moduleHost } from './moduleHost'

let library:Pick<ThemeRegistrySnapshot,'safe'|'packs'|'choice'> | undefined
let state = emptyModuleData()
let active:ReturnType<typeof activeDataModules> = new Map()
export const activeModule = (key:string) => active.get(key)
export const activeModuleEntries = () => active.entries()
export function activeModuleInputs(key:string,appParams?:Record<string,ThemeParamValue>) {
  const entry=active.get(key)
  if (!library || !entry) return {}
  const {pack,def}=entry
  return boundThemeValues(pack,'module.'+def.id,'module',appWorkParamsFor(pack,library.choice.params,appParams))
}
export function updateModuleContributions(next:NonNullable<typeof library>, data:ModuleData) {
  library = next
  state = data
  active = activeDataModules(next,data)
  moduleHost.galleryEnabled(Array.from(active.values()).some(({def}) => def.events?.['gallery.added'] ||
    Object.values(def.host ?? {}).some(field=>field.startsWith('gallery.')) ||
    def.elements.some(el=>el.action?.type==='openGallery' && el.action.scope==='session')))
}
export function moduleMetricFrame(frame:KevinHudFrame,config:KevinHudConfig):KevinHudFrame {
  if (!config.metrics.some(isExtensionMetricId)) return frame
  const labels:NonNullable<KevinHudFrame['metricLabels']> = {}, values = {...frame.values}
  const now = Date.now(), appId = frame.metricAppId
  const metrics = config.metrics.filter(id=>{
    if (!isExtensionMetricId(id)) return true
    const [,owner,module,localId] = id.split('/')
    const key = moduleKey(owner,module), entry = active.get(key)
    const metric = entry?.def.hudMetrics?.find(item=>item.id===localId)
    if (!entry || !metric || !library) { delete values[id]; return false }
    const {def,pack} = entry, field = Object.hasOwn(def.host ?? {},metric.bind) ? def.host![metric.bind] : undefined
    const instance = scopedModuleInstance(def,state.instances[key] ?? {},appId)
    const bindings = boundThemeValues(pack,'module.'+module,'module',appWorkParamsFor(pack,library.choice.params,frame.appParams))
    const result = !appId ? undefined : field ? moduleHost.values(appId,[field],now)[field] : moduleValue(def,instance,metric.bind,now,bindings)
    labels[id] = metric.label
    if (result === undefined) values[id] = null
    else if (metric.format === 'percent') {
      const target = typeof metric.max === 'string' ? moduleValue(def,instance,metric.max,now,bindings) : metric.max
      values[id] = typeof result === 'number' && typeof target === 'number' && target > 0
        ? Math.round(100*Math.max(0,Math.min(1,result/target)))+'%' : null
    } else values[id] = metric.format === 'duration' ? formatModuleDuration(Number(result)) : String(result)
    return true
  })
  const {metricAppId:_appId,...view} = frame
  return {...view,config:{...config,metrics},values,metricLabels:labels}
}
