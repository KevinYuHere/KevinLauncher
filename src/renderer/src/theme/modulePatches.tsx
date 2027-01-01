import { useEffect, useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ThemePack } from '@shared/themePack'
import type { ThemeModulePatch } from '@shared/themeModules'
import { ModuleCard, moduleDisplay, moduleEnabled, moduleFailure, useModuleData } from './moduleRuntime'
import ThemeParameterSettings, { packParameterProps } from '../components/ThemeParameterSettings'
import { useActiveAppAppearance, useEffectiveThemeParams, useThemeLibrary } from './packRuntime'
import { ensureAppearanceTargets } from './moduleTargets'

type Active = { pack:ThemePack; patch:ThemeModulePatch; target:HTMLElement; destination?:HTMLElement; mount:HTMLElement; release:()=>void }
const lookup = (root:HTMLElement,id:string) => root.dataset.appearanceTarget === id ? root :
  root.querySelector<HTMLElement>('[data-appearance-target="'+CSS.escape(id)+'"]')

/** Project the real control to a layout slot without reparenting a React-owned DOM node. */
function moveControl(source:HTMLElement, slot:HTMLElement) {
  const width = source.getBoundingClientRect().width, height=source.getBoundingClientRect().height
  const saved = new Map<string,[string,string]>()
  const set = (key:string,value:string) => {
    if (!saved.has(key)) saved.set(key,[source.style.getPropertyValue(key),source.style.getPropertyPriority(key)])
    source.style.setProperty(key,value,'important')
  }
  slot.style.flex='0 1 auto'
  slot.style.width=width+'px'; slot.style.maxWidth='100%'; slot.style.height=height+'px'
  const anchorName = '--kl-module-' + crypto.randomUUID()
  slot.style.setProperty('anchor-name', anchorName)
  const oldPopover=source.getAttribute('popover')
  const prior = getComputedStyle(source)
  const display=prior.display === 'none' ? 'block' : prior.display
  const background=prior.backgroundColor,color=prior.color,border=prior.border,padding=prior.padding
  source.setAttribute('popover','manual')
  source.setAttribute('data-extension-moved','')
  set('position-anchor',anchorName); set('margin','0'); set('max-width','none')
  set('min-width','0'); set('height','auto'); set('background-color',background); set('color',color); set('border',border); set('padding',padding)
  // A manual popover retains its original React event path and escapes clipping ancestors.
  let visible = true
  const align = () => {
    if (!slot.isConnected || !source.isConnected) return
    if (!visible) { if (source.matches(':popover-open')) source.hidePopover(); set('display','none'); return }
    if (!source.matches(':popover-open')) source.showPopover()
    set('display',display)
    const h=Math.ceil(source.getBoundingClientRect().height)
    if(h>0 && slot.offsetHeight!==h) slot.style.height=h+'px'
  }
  const io = new IntersectionObserver(entries => {visible=entries[0]?.isIntersecting!==false; align()})
  const ro = new ResizeObserver(align)
  const cancel = () => { try { align() } catch { /* The source may be unmounting. */ } }
  io.observe(slot); ro.observe(slot); ro.observe(source)
  window.addEventListener('scroll',cancel,true); window.addEventListener('resize',cancel); cancel()
  return () => {
    ro.disconnect();io.disconnect();window.removeEventListener('scroll',cancel,true);window.removeEventListener('resize',cancel)
    if(source.matches(':popover-open')) source.hidePopover()
    source.removeAttribute('data-extension-moved')
    if(oldPopover===null) source.removeAttribute('popover'); else source.setAttribute('popover',oldPopover)
    for(const [k,[v,p]] of saved) {if(v) source.style.setProperty(k,v,p);else source.style.removeProperty(k)}
  }
}

function place(pack:ThemePack,patch:ThemeModulePatch,target:HTMLElement,destination?:HTMLElement):Active | undefined {
  const mount=document.createElement('div')
  mount.setAttribute('data-extension-mount',patch.id)
  let restore=()=>{}
  let releaseAnchor=()=>{}
  const anchor=patch.op==='move'?destination:target
  const absolute=anchor && getComputedStyle(anchor).position==='absolute'
  if(absolute && anchor && patch.op!=='remove' && patch.op!=='append'){
    const update=()=>{
      const parent=anchor.offsetParent
      if(!(parent instanceof HTMLElement)) return
      const above=patch.op==='before' || patch.op==='move'
      const top=patch.op==='replace'?anchor.offsetTop:above?anchor.offsetTop-mount.offsetHeight-8:anchor.offsetTop+anchor.offsetHeight+8
      mount.style.left=Math.max(0,Math.min(anchor.offsetLeft,parent.clientWidth-mount.offsetWidth))+'px'
      mount.style.top=Math.max(0,Math.min(top,parent.clientHeight-mount.offsetHeight))+'px'
    }
    mount.style.position='absolute';mount.style.zIndex=getComputedStyle(anchor).zIndex
    mount.style.width=(patch.module?pack.modules[patch.module]?.width:target.offsetWidth)+'px';mount.style.maxWidth='100%'
    const ro=new ResizeObserver(update), mo=new MutationObserver(update)
    ro.observe(anchor);ro.observe(mount);if(anchor.parentElement)ro.observe(anchor.parentElement)
    mo.observe(anchor,{attributes:true,attributeFilter:['style','class']})
    releaseAnchor=()=>{ro.disconnect();mo.disconnect()}
  }
  if (patch.op==='move') {
    if(!destination || target.contains(destination) || target.hasAttribute('popover') || !target.getClientRects().length) {releaseAnchor();return}
    destination.before(mount)
    restore=moveControl(target,mount)
  } else {
    if (patch.op==='before' || patch.op==='replace') target.before(mount)
    if (patch.op==='after') target.after(mount)
    if (patch.op==='append') target.append(mount)
    if (patch.op==='replace' || patch.op==='remove') {
      const wasInert=target.inert
      target.setAttribute('data-extension-hidden',absolute && patch.op==='replace' ? 'keep-size' : '')
      target.inert=true
      restore=()=>{target.removeAttribute('data-extension-hidden');target.inert=wasInert}
    }
  }
  return {pack,patch,target,destination,mount,release:()=>{releaseAnchor();restore();mount.remove()}}
}
export function ModulePatches({route}:{route:string}) {
  const lib=useThemeLibrary(), data=useModuleData()
  const params=useEffectiveThemeParams(), activeApp=useActiveAppAppearance()
  const appOwner=activeApp ? {id:activeApp.id,themeWorkParams:activeApp.params} : undefined
  const [active,setActive]=useState<Active[]>([])
  // State-only actions update the cards without unmounting the patches.
  const activation = data ? JSON.stringify([data.disabledPacks,Object.entries(data.instances).filter(([,v])=>v.enabled===false).map(([id])=>id)]) : ''
  useLayoutEffect(()=>{
    const root=document.querySelector<HTMLElement>('.app[data-appearance-target]')
    if(!root) return
    const entries=new Map<string,Active>()
    const specs=lib && !lib.safe && data ? lib.packs.flatMap(pack=>
      lib.choice.disabled.includes(pack.manifest.id) || data.disabledPacks.includes(pack.manifest.id) ? [] : Object.values(pack.patches ?? {}).filter(p=>
        (!p.module || moduleEnabled(data,pack.manifest.id,p.module)) &&
        (!p.parameters?.startsWith('module.') || moduleEnabled(data,pack.manifest.id,p.parameters.slice(7)))).map(patch=>({pack,patch}))) : []
    let raf=0,disposed=false
    function sync() {
      if(disposed || !root) return
      // Keep portal hosts stable on routine timer ticks and child re-renders.
      ensureAppearanceTargets(root)
      let changed=false
      const claimed=new Set<HTMLElement>()
      for(const {pack,patch} of specs) {
        const key=pack.manifest.id+'/'+patch.id, old=entries.get(key)
        const target=lookup(root,patch.target),destination=patch.destination ? lookup(root,patch.destination) ?? undefined:undefined
        const exclusive=patch.op==='move'||patch.op==='replace'||patch.op==='remove'
        if(old && (old.target!==target || old.destination!==destination ||
            (old.patch.op!=='remove' && !old.mount.isConnected))) {old.release();entries.delete(key);changed=true}
        if(!target || (exclusive && claimed.has(target))) continue
        if(exclusive) claimed.add(target)
        if(entries.has(key) || (patch.op==='move' && !destination)) continue
        const item=place(pack,patch,target,destination)
        if(item) {entries.set(key,item);changed=true}
      }
      if(changed) setActive([...entries.values()])
    }
    const schedule=()=>{if(!raf) raf=requestAnimationFrame(()=>{raf=0;sync()})}
    // Theme scopes can also address native controls when no structural patches exist.
    const observe = specs.length>0 || Object.keys(lib?.choice.scopes ?? {}).length>0
    sync()
    const observer=new MutationObserver(changes=>{
      if(changes.some(c=>[...c.addedNodes,...c.removedNodes].some(n=>n.nodeType===Node.ELEMENT_NODE))) schedule()
    })
    if(observe) observer.observe(root,{childList:true,subtree:true})
    return ()=>{disposed=true;cancelAnimationFrame(raf);observer.disconnect();for(const item of entries.values()) item.release();setActive([])}
  },[lib,activation,route])
  useEffect(()=>{if(!lib || !data) setActive([])},[lib,data])
  return <>{lib && data && active.map(({pack,patch,mount})=>{
    if (!mount.isConnected) return null
    if (patch.parameters) return createPortal(<>
      {(['app','launcher'] as const).map(layer => {
        const props=packParameterProps(pack,patch.parameters!,lib.choice.params,moduleFailure,appOwner,{layer,effective:params})
        return <ThemeParameterSettings key={layer} {...props}/>
      })}
    </>,mount,pack.manifest.id+'/'+patch.id)
    const display=patch.module ? moduleDisplay(pack,patch.module,lib,data) : undefined
    return display ? createPortal(<ModuleCard {...display}/>,mount,pack.manifest.id+'/'+patch.id) : null
  })}</>
}
