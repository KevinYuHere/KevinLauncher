import type { ModuleEvent } from '@shared/themeModules'
import { appWorkParamsFor, boundThemeValues } from '@shared/themeParameters'
import { AppStore } from './appStore'
import { writeFileAtomic } from './atomicFile'
import { log } from './logger'
import { activeModule, activeModuleEntries } from './moduleContributions'
import { updateHudTheme } from './themeHudSkin'
import { applyModuleAction, moduleActionState, readModuleStore } from './themeModuleState'
import { serialTheme, snapshot } from './themeRegistry'

/** One native observation fans out once, using the same serialized store as button actions. */
export function recordModuleEvent(file:string,appId:string,event:ModuleEvent):Promise<boolean> {
  const subscribers = [...activeModuleEntries()].filter(([,entry])=>entry.def.events?.[event])
  if (!subscribers.length) return Promise.resolve(false)
  const now = Date.now()
  return serialTheme(async()=>{
    const library = await snapshot()
    const store = await readModuleStore(file)
    if (library.safe || !store.writable) return false
    const app = (await AppStore.load()).apps.find(entry=>entry.id===appId)
    if (!app) return false
    let dirty = false
    for (const [key,{def,pack}] of subscribers) {
      // Revalidate after waiting for earlier edits, package removal or a developer reload.
      if (activeModule(key)?.def !== def) continue
      const action = def.events?.[event]
      if (!action) continue
      const instance = moduleActionState(def,store.data.instances[key] ??= {},appId)
      const bindings = boundThemeValues(pack,'module.'+def.id,'module',appWorkParamsFor(pack,library.choice.params,app.themeWorkParams))
      try {
        applyModuleAction(def,instance,action,bindings,now)
        dirty = true
      } catch (error) { log('module event '+key+': '+String(error)) }
    }
    if (dirty) {
      await writeFileAtomic(file,JSON.stringify(store.data))
      updateHudTheme(library,store.data)
    }
    return dirty
  })
}
