import { describe, expect, it } from 'vitest'
import { mkdtemp, readFile, readdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compileTheme } from '../src/main/services/themePackage'
import { editModuleData, readModuleData, validateThemeModuleStore } from '../src/main/services/themeModuleState'
import { compileThemeModule, compileThemePatch, moduleValue } from '../src/shared/themeModules'
import { allowsChannel } from '../src/main/ipc/access'


async function sample(id:string) {
  const path=join(process.cwd(),'theme-sdk/examples',id)
  const files=new Map<string,Buffer>()
  for(const e of await readdir(path,{recursive:true,withFileTypes:true})) if(e.isFile()){
    const file=join(e.parentPath,e.name)
    files.set(file.slice(path.length+1).replaceAll('\\','/'),await readFile(file))
  }
  return compileTheme(files,'3.0.0')
}
describe('installed declarative modules',()=>{
  it('compiles the SDK examples through the package entry point',async()=>{
    const timer=await sample('creators.timer'), notes=await sample('creators.fieldnotes')
    expect(timer.pages.focus.modules).toEqual(['focus'])
    expect(timer.patches.playtime.target).toBe('page.playtime.body')
    expect(timer.modules.focus.floating).toBe(true)
    expect(notes.patches.gallery.module).toBe('caption')
    expect(notes.patches.settings).toMatchObject({target:'module.caption.record',op:'after',parameters:'module.caption'})
    expect(notes.parameters.find(p => p.id==='goal')?.bindings).toContainEqual({to:'module',property:'goal'})
  })
  it('validates actions, asset ownership, semantic targets and restoration',()=>{
    const compile=(elements:unknown[])=>compileThemeModule('clock',{name:'Clock',state:{count:0},elements},new Set())
    expect(()=>compile([{id:'a',kind:'button',text:'click',action:{type:'increment',key:'missing'}}])).toThrow()
    expect(()=>compile([{id:'a',kind:'drawing',asset:'https://example.org/img.svg'}])).toThrow()
    expect(()=>compile([{id:'a',kind:'text',text:'x',onclick:'script'}])).toThrow()
    expect(()=>compileThemePatch('a',{target:'page[x]',op:'remove'})).toThrow()
    expect(()=>compileThemePatch('a',{target:'page.title',op:'move',destination:'page.title'})).toThrow()
    expect(()=>compileThemePatch('a',{target:'page.gallery',op:'after',parameters:'hud'})).toThrow()
    expect(()=>compileThemePatch('a',{target:'page.gallery',op:'append',parameters:'theme',module:'caption'})).toThrow()
    expect(()=>validateThemeModuleStore({version:2,instances:{},disabledPacks:[]})).toThrow()
    expect(()=>validateThemeModuleStore({version:1,instances:{'creators.timer/focus':{position:{x:2,y:1}}},disabledPacks:[]})).toThrow()
    expect(allowsChannel('module','modules:edit')).toBe(true)
    for(const c of ['modules:float','themes:install','apps:launch','data:import']) expect(allowsChannel('module',c)).toBe(false)
  })
  it('shares elapsed time, counter and position on disk, and rejects unregistered actions',async()=>{
    const folder=await mkdtemp(join(tmpdir(),'kl-modules-state-'))
    try {
      const timer=await sample('creators.timer'), file=join(folder,'theme-modules.json'), module='focus',pack=timer.manifest.id
      const packs=new Map([[pack,timer]]), read=async()=>(await readModuleData(file)).instances[pack+'/'+module]
      const act=(element:string,time:number)=>editModuleData(file,packs,{type:'act',module,pack,element},{},time)
      await act('toggle',1000); await act('mark',2000)
      expect(moduleValue(timer.modules.focus,await read(),'elapsed',3500)).toBe(2500)
      await editModuleData(file,packs,{type:'position',pack,module,x:.4,y:.8})
      await act('toggle',6000)
      expect(await read()).toMatchObject({values:{elapsed:5000,count:1},position:{x:.4,y:.8},started:{}})
      const before=await readFile(file,'utf8')
      await expect(act('launch',7000)).rejects.toThrow()
      expect(await readFile(file,'utf8')).toBe(before)
      await editModuleData(file,packs,{type:'enable',pack,module,enabled:false})
      await expect(act('mark',8000)).rejects.toThrow()
      await editModuleData(file,packs,{type:'enable',pack,module,enabled:true})
      await act('clear',9000)
      expect(moduleValue(timer.modules.focus,await read(),'elapsed',10000)).toBe(0)
      expect(moduleValue(timer.modules.focus,await read(),'goal',10000,{goal:7})).toBe(7)
      await writeFile(file,'{"version":42}')
      await expect(act('mark',11000)).rejects.toThrow()
      expect(await readFile(file,'utf8')).toBe('{"version":42}')
    } finally {await rm(folder,{recursive:true,force:true})}
  })
})
