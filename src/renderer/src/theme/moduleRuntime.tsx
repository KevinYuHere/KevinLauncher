import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { themeAsset, type ThemePack, type ThemeRegistrySnapshot } from '@shared/themePack'
import { appWorkParamsFor, boundThemeValues, parameterStorageScope } from '@shared/themeParameters'
import { formatModuleDuration, scopedModuleInstance, moduleKey, moduleValue, type ModuleData, type ModuleEdit, type ModuleInstance, type ThemeModule } from '@shared/themeModules'
import { useThemeLibrary, useActiveAppAppearance, ThemeRuntime } from './packRuntime'
import type { AppEntry } from '@shared/types'
import { useJellyDrag } from '../drag/useJellyDrag'
import { useWindowVisible } from '../useWindowVisible'
import SortableGrip from '../components/SortableGrip'
import Row from '../components/KevinHudRow'
import Switch from '../components/Switch'
import InlineEdit from '../components/InlineEdit'
import Collapse from '../components/Collapse'
import ThemeParameterSettings, { packParameterProps } from '../components/ThemeParameterSettings'
import Toaster, { showToast } from '../components/toast'
import './moduleRuntime.css'

const listeners = new Set<() => void>()
let current: ModuleData | null = null, unsubscribe: (() => void) | undefined, revision = 0
export const moduleFailure = (error: unknown) => { showToast(error instanceof Error ? error.message : String(error)) }
function subscribe(listener: () => void) {
  listeners.add(listener)
  if (!unsubscribe && window.api?.onModuleData) {
    const refresh = () => {
      const seq = ++revision
      void window.api.moduleData().then(data => {
        if (seq !== revision) return
        current = data
        listeners.forEach(f => f())
      }).catch(moduleFailure)
    }
    unsubscribe = window.api.onModuleData(refresh)
    refresh()
  }
  return () => {
    listeners.delete(listener)
    if (!listeners.size) { unsubscribe?.(); unsubscribe = undefined; current = null; revision++ }
  }
}
export const useModuleData = () => useSyncExternalStore(subscribe,() => current,() => null)
export function editModule(edit: ModuleEdit) {
  void window.api.moduleEdit(edit).catch(moduleFailure)
}
const float = (pack: string, id: string) => { void window.api.moduleFloat(pack,id).catch(moduleFailure) }
export const moduleEnabled = (data: ModuleData, pack: string, id: string) =>
  !data.disabledPacks.includes(pack) && data.instances[moduleKey(pack,id)]?.enabled !== false
type Display = { pack:ThemePack; def:ThemeModule; instance:ModuleInstance; choice:ThemeRegistrySnapshot['choice'] }
const EMPTY: ModuleInstance = {}
export function moduleDisplay(pack: ThemePack, id: string, lib: ThemeRegistrySnapshot, data: ModuleData): Display | undefined {
  const def = pack.modules?.[id]
  if (!lib.safe && !lib.choice.disabled.includes(pack.manifest.id) && def && moduleEnabled(data,pack.manifest.id,id)) return {pack,def,choice:lib.choice,instance:data.instances[moduleKey(pack.manifest.id,id)] ?? EMPTY}
  return undefined
}
export function ModuleCard({pack,def,instance:stored,choice,grip,floating=false}: Display & {grip?:ReactNode;floating?:boolean}) {
  const [now,setNow] = useState(Date.now)
  const visible = useWindowVisible()
  const app = useActiveAppAppearance()
  const instance = floating ? stored : scopedModuleInstance(def,stored,app?.id)
  const hostId = JSON.stringify([pack.manifest.id,def.id,pack.assetRevision,app?.id])
  const [host,setHost] = useState<{id:string;values:Record<string,string|number>}>()
  useEffect(()=>{
    if (!visible || !def.host || (!app && !floating)) return
    let active = true
    let timer: number | undefined
    const refresh = async () => {
      try {
        const values = await window.api.moduleHost(pack.manifest.id,def.id,app?.id)
        if (active) setHost(previous => {
          const keys = Object.keys(values)
          if (previous?.id === hostId && keys.length === Object.keys(previous.values).length &&
              keys.every(key => values[key] === previous.values[key])) return previous
          return {id: hostId, values}
        })
      } catch {
        if (active) setHost(undefined)
      } finally {
        if (active) timer = window.setTimeout(refresh, 1000)
      }
    }
    void refresh()
    return () => { active = false; window.clearTimeout(timer) }
  },[hostId,visible,floating,def.host])
  const params = appWorkParamsFor(pack, choice.params, app?.params)
  const running = Object.keys(instance.started ?? {}).length > 0
  useEffect(() => {
    if (!running || !visible) return
    setNow(Date.now())
    const id = window.setInterval(() => setNow(Date.now()),250)
    return () => window.clearInterval(id)
  },[running,visible])
  const bindings = boundThemeValues(pack,'module.'+def.id,'module',params)
  const target = 'module.'+def.id
  const send = (element:string,value?:string) => editModule({
    type:'act',pack:pack.manifest.id,module:def.id,element,value,...(app && {appId:app.id})
  })
  return <section className="panel glass dynamic-module" data-module-pack={pack.manifest.id}
    data-appearance-target={target} data-appearance-name={def.name} aria-label={def.name}>
    <div className="dynamic-module-title"><strong>{def.name}</strong>{grip}</div>
    {def.elements.map(el => {
      const attrs = {key:el.id,'data-appearance-target':target + '.' + el.id,'data-appearance-name':el.text || el.id}
      const value = el.bind && Object.hasOwn(def.host ?? {},el.bind) ? host?.id===hostId && Object.hasOwn(host.values,el.bind) ? host.values[el.bind] : undefined :
        el.bind ? moduleValue(def,instance,el.bind,running ? Math.max(now,instance.started?.[el.bind] ?? 0) : now,bindings) : ''
      if (el.kind === 'button') return <button {...attrs} className="btn sm" onClick={() => send(el.id)}
        aria-pressed={el.action?.type === 'timer' ? instance.started?.[el.action.key] !== undefined : undefined}>{el.text}</button>
      if (el.kind === 'input') return <div {...attrs}><InlineEdit ariaLabel={el.text || def.name} value={String(value)} title={el.text || def.name} placeholder={el.text} onCommit={v => send(el.id,v)} /></div>
      if (el.kind === 'meter') return <progress {...attrs} max={el.max} value={value === undefined ? undefined : Number(value)} aria-label={el.text || def.name}/>
      if (el.kind === 'drawing') return <img {...attrs} src={themeAsset(pack.manifest.id,el.asset!,pack.assetRevision)} alt={el.text || ''}/>
      if (el.kind === 'text') return <p {...attrs}>{el.text}</p>
      return <div {...attrs} className="dynamic-module-value">{el.text && <span>{el.text}</span>}<output>{value === undefined ? '—' : el.format === 'duration' ? formatModuleDuration(Number(value)) : String(value)}</output></div>
    })}
  </section>
}

function HomeCard({display,index}:{display:Display;index:number}) {
  const ref = useRef<HTMLDivElement>(null)
  const [space,setSpace] = useState({x:0,y:0})
  const [offset,setOffset] = useState<{x:number;y:number}|null>(null)
  const position = display.instance.position ?? {x:0.45+(index%3)*0.16, y:0.12+(Math.floor(index/3)%4)*0.19}
  const base = {x:space.x*position.x,y:space.y*position.y}
  const clamp = (v:number,max:number) => Math.min(Math.max(0,v),max)
  useLayoutEffect(() => {
    const node = ref.current, stage = node?.parentElement
    if (!node || !stage) return
    const measure = () => setSpace({x:Math.max(0,stage.clientWidth-node.offsetWidth), y:Math.max(0,stage.clientHeight-node.offsetHeight)})
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(stage); ro.observe(node)
    return () => ro.disconnect()
  },[])
  const move = (dx:number,dy:number) => ({x:clamp(base.x+dx,space.x),y:clamp(base.y+dy,space.y)})
  const save = (x:number,y:number) => editModule({type:'position',pack:display.pack.manifest.id,module:display.def.id,x:space.x?x/space.x:0,y:space.y?y/space.y:0})
  const {onPointerDown} = useJellyDrag(ref,{enabled:true,mode:'position',onDrag:(dx,dy) => setOffset(move(dx,dy)),
    onDrop:(dx,dy) => { const p=move(dx,dy); save(p.x,p.y); setOffset(null) },onCancel:()=>setOffset(null)})
  const p=offset ?? base
  return <div ref={ref} className="home-module dynamic-home-module" style={{left:p.x,top:p.y,width:display.def.width}}
    onKeyDown={e => {
      if (!(e.target instanceof Element) || !e.target.closest('.ll-grip')) return
      const arrow: Record<string,[number,number]> = {ArrowLeft:[-12,0],ArrowRight:[12,0],ArrowUp:[0,-12],ArrowDown:[0,12]}
      if (arrow[e.key]) { e.preventDefault(); const v=move(...arrow[e.key]); save(v.x,v.y) }
    }}>
    <ModuleCard {...display} grip={<SortableGrip label="移动卡片，可使用方向键" handle={{onPointerDown,dragging:offset!==null}}/>}/>
  </div>
}
export function HomeExtensionModules() {
  const lib=useThemeLibrary(),data=useModuleData()
  if (!lib || !data) return null
  return <>{lib.packs.flatMap(pack => Object.keys(pack.modules ?? {}).flatMap(id => {
    const display=moduleDisplay(pack,id,lib,data)
    return display?.def.home ? [display] : []
  })).map((display,index)=><HomeCard key={moduleKey(display.pack.manifest.id,display.def.id)} display={display} index={index}/>)}</>
}
export function ExtensionModulesManager({onPage,emptyMessage,app}:{
  onPage:(pack:string,id:string)=>void;emptyMessage?:string;app?:Pick<AppEntry,'id'|'themeWorkParams'>
}) {
  const lib=useThemeLibrary(),data=useModuleData()
  const [editing,setEditing]=useState('')
  // HUD skins are selected in the one per-app HUD dropdown, never by a
  // dedicated module switch here. The extension master switch still lives in
  // the extension library and the KEVIN HUD host keeps its own enable switch.
  const regularModules = (pack: ThemePack) => Object.values(pack.modules ?? {})
    .filter(module => module.extension?.slot !== 'hud.skin')
  const packs = lib && data && !lib.safe ? lib.packs.filter(pack =>
    !lib.choice.disabled.includes(pack.manifest.id) && !data.disabledPacks.includes(pack.manifest.id) &&
    (regularModules(pack).length || Object.keys(pack.pages ?? {}).length)
  ) : []
  if (!packs.length) return lib && data && emptyMessage ? <div className="settings-empty">{emptyMessage}</div> : null
  return <div className="kh-modules-section" data-appearance-target="manager.extensions">
    <div className="kh-section-label">扩展模块</div>
    <div className="settings">{lib && data && packs.map(pack=>{
      const owner = pack.manifest.id
      return <div key={owner}>
        {regularModules(pack).map(m=>{
          const on=moduleEnabled(data,owner,m.id)
          const key=moduleKey(owner,m.id), scope='module.'+m.id
          const layers = (['launcher','app'] as const).filter(layer => (layer === 'launcher' || app) &&
            pack.parameters.some(p => p.scope === scope && parameterStorageScope(p) === layer))
          return <Collapse key={key} open={editing===key} header={<Row name={m.name}><div className="module-controls">
            {m.floating && <button className="btn sm ghost" disabled={!on} onClick={()=>float(owner,m.id)}>打开悬浮窗</button>}
            {!!layers.length && <button className="btn sm ghost" aria-expanded={editing===key} onClick={()=>setEditing(editing===key?'':key)}>模块参数</button>}
            <Switch label="启用" checked={on} onChange={enabled=>editModule({type:'enable',pack:owner,module:m.id,enabled})}/>
          </div></Row>}>{editing===key && layers.map(layer => <ThemeParameterSettings key={layer}
            {...packParameterProps(pack,scope,lib.choice.params,moduleFailure,app,{layer})}/>)}</Collapse>
        })}
        {Object.values(pack.pages ?? {}).map(p=><Row key={p.id} name={p.name}><button className="btn sm ghost" onClick={()=>onPage(owner,p.id)}>打开页面</button></Row>)}
      </div>
    })}</div></div>
}
export function ExtensionPage({owner,id,back}:{owner:string;id:string;back:()=>void}) {
  const lib=useThemeLibrary(),data=useModuleData(),pack=lib?.packs.find(p=>p.manifest.id===owner)
  const page=pack?.pages?.[id]
  const available=lib && !lib.safe && !lib.choice.disabled.includes(owner) && data && !data.disabledPacks.includes(owner) && page && pack
  return <div className="page"><div className="page-header"><h1 className="page-title">{page?.name || '扩展页面'}</h1>
    <div className="page-actions"><button className="btn ghost" onClick={back}>返回模块管理</button></div></div>
    <div className="page-body">{available ? page.modules.map(mid=>{
      const display=moduleDisplay(pack,mid,lib,data)
      return display ? <ModuleCard key={mid} {...display}/> : null
    }) : <p role="status">{!data || !lib ? '正在读取模块…':'此扩展已停用或移除'}</p>}</div></div>
}
export function FloatingModule({owner,id}:{owner:string;id:string}) {
  const lib=useThemeLibrary(),data=useModuleData(),pack=lib?.packs.find(p=>p.manifest.id===owner)
  const display=lib && data && pack ? moduleDisplay(pack,id,lib,data) : undefined
  useEffect(()=>{void import('../theme').then(({applyGlass})=>applyGlass(null)).catch(moduleFailure)},[])
  useEffect(()=>{if(lib && data && !display) void window.api.windowClose().catch(moduleFailure)},[!!display,lib,data])
  return <div className="dynamic-float" data-appearance-target="floating">{display ? <ModuleCard {...display} floating/> : <p role="status">正在读取模块…</p>}
    <ThemeRuntime active manualBrand={false} manualMaterial={false}/><Toaster/></div>
}
