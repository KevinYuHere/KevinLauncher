import { themeId } from './themeChoice'
import { isModuleId, moduleKey, type ModuleData, type ThemeModule } from './themeModules'
import type { ThemePack, ThemeRegistrySnapshot } from './themePack'

export type ExtensionMetricId = `ext/${string}/${string}/${string}`
export function isExtensionMetricId(value:unknown):value is ExtensionMetricId {
  if (typeof value !== 'string' || value.length>167 || !value.startsWith('ext/')) return false
  const [,pack,module,id,...rest] = value.split('/')
  return !rest.length && themeId(pack) && isModuleId(module) && isModuleId(id)
}
export function activeDataModules(library:Pick<ThemeRegistrySnapshot,'safe'|'packs'|'choice'>,state:ModuleData) {
  const found = new Map<string,{pack:ThemePack;def:ThemeModule}>()
  if (!library.safe) for (const pack of library.packs) {
    const owner=pack.manifest.id
    if (state.disabledPacks.includes(owner) || library.choice.disabled.includes(owner)) continue
    for (const def of Object.values(pack.modules ?? {})) {
      const key = moduleKey(owner,def.id)
      if (state.instances[key]?.enabled !== false) found.set(key,{pack,def})
    }
  }
  return found
}
export function extensionMetricId(pack:string,module:string,id:string):ExtensionMetricId { return `ext/${pack}/${module}/${id}` }
