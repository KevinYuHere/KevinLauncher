import {afterEach,describe,expect,it,vi} from 'vitest'
import {mkdtemp,rm,writeFile,utimes} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import { ModuleHost,moduleHost,galleryRangeCount } from '../src/main/services/moduleHost'
import { themedHudFrame,updateHudTheme } from '../src/main/services/themeHudSkin'
import { extensionMetricId } from '../src/shared/moduleMetrics'
import { compileThemeModule,emptyModuleData } from '../src/shared/themeModules'
import { normalizeKevinHudConfig,isKevinHudConfig,type KevinHudFrame } from '../src/shared/kevinHud'
import { EMPTY_THEME_CHOICE,type ThemePack } from '../src/shared/themePack'
import type { AppEntry,RunningApp,GalleryItem } from '../src/shared/types'
import { reorderHudMetrics, setHudMetricEnabled } from '../src/renderer/src/components/KevinHudSettings'
import { orderKevinHudMetrics } from '../src/renderer/src/components/kevinHudVisual'
import { measureKevinHudFrameWidth } from '../src/main/services/kevinHudPlacement'

const app=(id:string,name:string,screenshotDirectory:string|null=null)=>({id,name,screenshotDirectory}) as AppEntry
const declaration = {name:'记录',host:{title:'app.name',played:'playtime.sessionMs'},state:{count:1},events:{'game.ended':{type:'increment',key:'count'}},
  hudMetrics:[{id:'title',label:'当前应用',bind:'title'},{id:'count',label:'我的记录',bind:'count'},{id:'time',label:'运行时长',bind:'played',format:'duration'}]}
const compile=(raw:unknown)=>compileThemeModule('desk',raw,new Set())
const base=Date.UTC(2026,1,1),iso=(ms:number)=>new Date(ms).toISOString()
const entry={appId:'a',confirmed:true,startedAt:iso(base),activeSince:iso(base+3000),elapsedSec:3} as RunningApp
afterEach(()=>updateHudTheme({safe:false,packs:[]}))

describe('declarative module host',()=>{
  it.each([
    {...declaration,host:{unsafe:'account.name'}}, {...declaration,host:{count:'app.name'}},
    {...declaration,elements:[{id:'change',kind:'input',bind:'title'}]},
    {...declaration,events:{'gallery.added':{type:'increment',key:'played'}}},
    {...declaration,events:{'process.start':{type:'increment',key:'count'}}},
    {...declaration,hudMetrics:[{id:'m',label:'x',bind:'title',format:'duration'}]},
    {...declaration,hudMetrics:[{id:'m',label:'x',bind:'count',format:'percent',max:0}]},
    {...declaration,hudMetrics:[{id:'m',label:'x',bind:'count',format:'percent',max:'played'}]},
    {...declaration,hudMetrics:[{id:'m',label:'x',bind:'count',format:'duration',max:1}]},
    {...declaration,elements:[{id:'view',kind:'button',text:'打开',action:{type:'openGallery',path:'C:/private'}}]},
    {...declaration,elements:[{id:'view',kind:'button',text:'打开',action:{type:'openGallery',scope:'allApps'}}]}
  ])('rejects invalid or writable host capabilities',raw=>expect(()=>compile(raw)).toThrow())

  it('uses only requested in-memory sources and keeps checkpointed time separate from the current segment',()=>{
    const host=new ModuleHost(), running=vi.fn(()=>[entry]),total=vi.fn(()=>20),status=vi.fn(()=>
      ({appId:'a',mode:'preDownload' as const,phase:'downloading' as const,downloadedBytes:26,totalBytes:100,progress:.26}))
    host.connect({running,total,status,event:vi.fn()})
    host.context('a',[app('a','甲'),app('b','乙')])
    running.mockClear()
    expect(host.values('a',['app.name'])).toEqual({'app.name':'甲'})
    expect(running).not.toHaveBeenCalled()
    expect(total).not.toHaveBeenCalled()
    expect(status).not.toHaveBeenCalled()
    expect(host.values('a',['playtime.sessionMs','playtime.totalMs','update.percent','preDownload.percent'],base+5000))
      .toEqual({'playtime.sessionMs':5000,'playtime.totalMs':22000,'preDownload.percent':26})
    host.ended('a',base,base+5000,5000)
    expect(host.values('b',['game.endedAt','game.lastSessionMs'])).toEqual({})
    expect(host.values('a',['game.endedAt','game.lastSessionMs'])).toEqual({'game.endedAt':base+5000,'game.lastSessionMs':5000})
  })

  it('indexes a confirmed session against the visible gallery, including tied timestamps',()=>{
    const items=[7,6,6,5,4,4,3].map(mtimeMs=>({mtimeMs} as GalleryItem))
    expect(galleryRangeCount(items,{start:4,end:6})).toBe(5)
    expect(galleryRangeCount(items,{start:3,end:3})).toBe(1)
    expect(galleryRangeCount(items,{start:8,end:12})).toBe(0)
    expect(galleryRangeCount(items,{start:7,end:2})).toBe(0)
    expect(galleryRangeCount(items,{start:NaN,end:6})).toBe(0)
  })

  it('shows a bounded weekly percentage from a literal or per-app goal, clipping the open segment at local Monday',()=>{
    const monday=new Date(2026,2,9).getTime(), now=monday+3600000
    const host=new ModuleHost()
    host.context('a',[app('a','甲')])
    host.connect({running:()=>[{...entry,activeSince:iso(monday-3600000)}],week:()=>1800,total:()=>0,
      status:()=>{throw Error('unrequested')},event:vi.fn()})
    expect(host.values('a',['playtime.weekMs'],now)).toEqual({'playtime.weekMs':5400000})
    const def=compile({name:'每周目标',state:{goal:100},host:{week:'playtime.weekMs'},hudMetrics:[
      {id:'literal',label:'每周目标',bind:'week',format:'percent',max:100000},
      {id:'custom',label:'我的目标',bind:'week',format:'percent',max:'goal'}]})
    const owner='studio.goals',pack={manifest:{id:owner},modules:{desk:def},parameters:[]} as unknown as ThemePack
    const id=(name:string)=>extensionMetricId(owner,'desk',name),config=normalizeKevinHudConfig({metrics:[id('literal'),id('custom')]})
    const state=emptyModuleData(),instance=state.instances[owner+'/desk']={apps:{a:{values:{goal:72000}}}}
    updateHudTheme({safe:false,packs:[pack]},state)
    moduleHost.context('a',[app('a','甲')])
    let week:number|undefined=72
    moduleHost.connect({running:()=>[],week:()=>week,total:()=>0,status:()=>{throw Error('unrequested')},event:vi.fn()})
    const values=()=>themedHudFrame({metricAppId:'a',config,values:{}} as KevinHudFrame).values
    expect(values()).toEqual({[id('literal')]:'72%',[id('custom')]:'100%'})
    week=0
    expect(values()[id('literal')]).toBe('0%')
    instance.apps.a.values.goal=0
    expect(values()[id('custom')]).toBeNull()
    week=150
    expect(values()[id('literal')]).toBe('100%')
    week=undefined
    expect(values()[id('literal')]).toBeNull()
  })

  it('uses filesystem notifications, baselines existing images silently, and drops observers on disable',async()=>{
    const dir=await mkdtemp(join(tmpdir(),'kl-module-gallery-')),host=new ModuleHost(),event=vi.fn()
    const before=join(dir,'before.png'),during=join(dir,'during.png')
    try {
      await writeFile(before,'old')
      await utimes(before,new Date(base-1000),new Date(base-1000))
      let live:RunningApp[]=[entry]
      host.connect({running:()=>live,total:()=>0,status:()=>{throw Error('unrequested')},event})
      host.context('a',[app('a','甲',dir)])
      host.galleryEnabled(true)
      const fields=['gallery.count','gallery.sessionCount','gallery.lastSessionCount'] as const
      await vi.waitFor(()=>expect(host.values('a',fields,base+5000)).toEqual({'gallery.count':1,'gallery.sessionCount':0}),{timeout:5000})
      expect(event).not.toHaveBeenCalled()
      await writeFile(during,'new')
      await utimes(during,new Date(base+2000),new Date(base+2000))
      await vi.waitFor(()=>expect(host.values('a',fields,base+5000)).toEqual({'gallery.count':2,'gallery.sessionCount':1}),{timeout:5000})
      expect(event.mock.calls).toEqual([['a','gallery.added']])
      live=[]
      host.ended('a',base,base+5000,5000)
      expect(host.range('a')).toEqual({start:base,end:base+5000})
      expect(host.values('a',fields)).toEqual({'gallery.count':2,'gallery.lastSessionCount':1})
      host.galleryEnabled(false)
      expect(host.values('a',fields)).toEqual({})
      await writeFile(join(dir,'offline.png'),'offline')
      host.galleryEnabled(true)
      await vi.waitFor(()=>expect(host.values('a',fields)['gallery.count']).toBe(3),{timeout:5000})
      expect(event.mock.calls).toEqual([['a','gallery.added'],['a','game.ended']])
    } finally { host.galleryEnabled(false); await rm(dir,{recursive:true,force:true}) }
  })

  it('preserves metric order and per-app values across skins and excludes disabled or removed metrics from live frames',()=>{
    const owner='studio.test', module=compile(declaration), id=(name:string)=>extensionMetricId(owner,'desk',name)
    const config=normalizeKevinHudConfig({skin:'off',metrics:['fps',id('count'),id('title'),id('time')],autoWidth:true,maxWidth:1600,width:160})
    expect(isKevinHudConfig(config)).toBe(true)
    const ordered=reorderHudMetrics(config.metrics,[id('title'),'fps',id('time'),id('count')])
    expect(orderKevinHudMetrics(ordered)).toEqual(ordered)
    expect(setHudMetricEnabled(ordered,id('count'),false)).toEqual(ordered.slice(0,-1))
    const pack={manifest:{id:owner},parameters:[],modules:{desk:module}} as unknown as ThemePack
    const library={packs:[pack],choice:EMPTY_THEME_CHOICE,safe:false},state=emptyModuleData()
    state.instances[owner+'/desk']={apps:{a:{values:{count:6}},b:{values:{count:9}}}}
    moduleHost.connect({running:()=>[],total:()=>0,status:()=>{throw Error('unrequested')},event:vi.fn()})
    moduleHost.context('a',[app('a','甲'),app('b','乙')])
    updateHudTheme(library,state)
    const raw={config,metricAppId:'a',phase:'monitor',appName:'甲',values:{fps:'60.0'}} as KevinHudFrame
    const a=themedHudFrame(raw), b=themedHudFrame({...raw,metricAppId:'b',config:{...config,skin:'some.skin'}})
    expect(a.values).toEqual({fps:'60.0',[id('title')]:'甲',[id('count')]:'6',[id('time')]:null})
    expect(b.values[id('count')]).toBe('9')
    expect(b.values[id('title')]).toBe('乙')
    expect(a.metricLabels?.[id('count')]).toBe('我的记录')
    expect(a.metricAppId).toBeUndefined()
    expect(measureKevinHudFrameWidth(a)).toBeGreaterThan(measureKevinHudFrameWidth({...a,config:{...config,metrics:['fps']}}))
    for (const changes of [{...library,safe:true},{...library,choice:{...EMPTY_THEME_CHOICE,disabled:[owner]}},{...library,packs:[]}]) {
      updateHudTheme(changes,state)
      expect(themedHudFrame(raw).config.metrics).toEqual(['fps'])
      expect(themedHudFrame(raw).values).toEqual({fps:'60.0'})
    }
    expect(raw.config.metrics).toHaveLength(4)
  })
})
