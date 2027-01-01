import type { ModuleData, ThemeModule } from '@shared/themeModules'
import { emptyModuleData, moduleKey, scopedModuleInstance } from '@shared/themeModules'
import { EMPTY_THEME_CHOICE, type ThemeParamValue, type ThemeRegistrySnapshot } from '@shared/themePack'
import { appWorkParamsFor, effectiveThemeParameterValue } from '@shared/themeParameters'
import { classicCatalog } from '@shared/classicAppearance'
import { OFFICIAL_CLASSICS } from '@shared/officialExtensions'

export interface ModuleWindowIdentity {
  pack: string
  id: string
  appId?:string
}

export function floatingDefinition(library: ThemeRegistrySnapshot, owner: ModuleWindowIdentity, state?: ModuleData) {
  if (library.safe || library.choice.disabled.includes(owner.pack) || state?.disabledPacks.includes(owner.pack) ||
      state?.instances[moduleKey(owner.pack, owner.id)]?.enabled === false) return undefined
  const modules = library.packs.find(p => p.manifest.id === owner.pack)?.modules
  const def = modules && Object.hasOwn(modules, owner.id) ? modules[owner.id] : undefined
  return def?.floating ? def : undefined
}

export function floatingModuleData(data: ModuleData, owner: ModuleWindowIdentity, def: ThemeModule | undefined,appId?:string): ModuleData {
  const view = emptyModuleData()
  const key = moduleKey(owner.pack, owner.id)
  const source = data.instances[key]
  const instance = def && source ? scopedModuleInstance(def,source,appId) : source
  if (data.disabledPacks.includes(owner.pack)) view.disabledPacks.push(owner.pack)
  if (!def || instance?.enabled === false || view.disabledPacks.length) {
    view.instances[key] = { enabled: false }
  } else if (instance) {
    // An upgraded package may no longer declare every previously saved field.
    const declared = <T>(values: Record<string, T>) => Object.fromEntries(
      Object.entries(values).filter(([field]) => Object.hasOwn(def.state, field))
    )
    view.instances[key] = {
      ...(instance.enabled !== undefined && {enabled: instance.enabled}),
      ...(instance.position && {position: instance.position}),
      ...(instance.values && {values: declared(instance.values)}),
      ...(instance.started && {started: declared(instance.started)})
    }
  }
  return view
}

/** Supply the host-rendered card and applicable appearance recipes, without publishing other module state. */
export function floatingThemeView(library: ThemeRegistrySnapshot, owner: ModuleWindowIdentity, state: ModuleData,
  appParams?:Record<string,ThemeParamValue>): ThemeRegistrySnapshot {
  const def = floatingDefinition(library, owner, state)
  if (!def)
    return { safe: library.safe, choice: structuredClone(EMPTY_THEME_CHOICE), packs: [], warnings: [] }
  const moduleScope = 'module.' + def.id
  const targets = new Set(['floating', 'module', moduleScope, 'cards', 'inputs', 'focusRing', 'textAccent', 'toast', 'clickEffect'])
  for (const element of def.elements) targets.add(moduleScope + '.' + element.id)
  const source = library.choice
  const choice = {
    ...EMPTY_THEME_CHOICE,
    independentEffects: source.independentEffects,
    global: source.global,
    snow: source.snow,
    scopes: Object.fromEntries(Object.entries(source.scopes).filter(([target]) => targets.has(target))),
    areas: Object.fromEntries(Object.entries(source.areas).filter(([target]) => targets.has(target))),
    params: {},
    disabled: source.disabled.filter(id => id === owner.pack)
  }
  const selected = new Set<string>()
  const classics = classicCatalog(library)
  const classicIds = new Set<string>(classics ? [...classics.themes, ...classics.materials, ...classics.clicks, ...classics.launch].map(work => work.id) : [])
  const select = (selection?: string | null) => {
    if (selection) selected.add(classicIds.has(selection) ? OFFICIAL_CLASSICS : selection.split('/')[0])
  }
  select(choice.global)
  for (const value of Object.values(choice.areas)) select(value)
  for (const scope of Object.values(choice.scopes)) Object.values(scope).forEach(select)
  const packs = library.packs.filter(p => p.manifest.id === owner.pack ||
    selected.has(p.manifest.id) && !source.disabled.includes(p.manifest.id)).map(pack => {
    const mine = pack.manifest.id === owner.pack
    const moduleParams = mine ? appWorkParamsFor(pack,source.params,appParams) : source.params
    const parameters = pack.parameters.flatMap(p => {
      if (p.scope.startsWith('module.')) {
        if (!mine || p.scope !== moduleScope) return []
      } else if (!selected.has(pack.manifest.id) || p.scope === 'hud' ||
        (p.scope.startsWith('target.') && !targets.has(p.scope.slice('target.'.length)))) return []
      if (!p.bindings.length) return []
      // The floating renderer only needs effective recipe inputs, never the preference map or editor controls.
      return [{ ...p, default: effectiveThemeParameterValue(pack, p, p.scope===moduleScope ? moduleParams : source.params),
        inherit: undefined, control: undefined, visibleWhen: undefined }]
    })
    return { manifest:pack.manifest, source:pack.source, assetRevision:pack.assetRevision, assetNames:pack.assetNames,
      light:pack.light,dark:pack.dark,svg:pack.svg,design:pack.design, materials:pack.materials, ambience:pack.ambience, areas:pack.areas,
      ambienceId:pack.ambienceId, click:pack.click, hold:pack.hold,pageTransition:pack.pageTransition,launchTransition:pack.launchTransition,
      shaders:pack.shaders, css:pack.css, classics:pack.classics, hud:undefined, parameters,
      modules: mine ? { [def.id]: {...def,extension:undefined,events:undefined,hudMetrics:undefined} } : {}, pages:{},patches:{},warnings:[] }
  })
  return { safe: library.safe, choice, packs, warnings: [] }
}
