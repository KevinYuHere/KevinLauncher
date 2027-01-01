import {createRoot} from 'react-dom/client'
import GachaView from '../../src/renderer/src/components/GachaView'
import SettingsView from '../../src/renderer/src/components/SettingsView'
import DailyCenter from '../../src/renderer/src/components/DailyCenter'
import UpdateCenter from '../../src/renderer/src/components/UpdateCenter'
import ArchiveView from '../../src/renderer/src/components/ArchiveView'
import GamesRow from '../../src/renderer/src/components/GamesRow'
import HomeInsight from '../../src/renderer/src/components/HomeInsight'
import Icon from '../../src/renderer/src/components/Icon'
import {updateInfoSource} from '../../src/renderer/src/gameUpdateChecks'
import {accountKey} from '../../src/shared/drawAccounts'
import {gameName} from '../../src/renderer/src/format'
import {drawRules, seedPlan} from '../../src/shared/drawPlan'
import {newCard} from '../../src/shared/dailyBoard'

import {applyGlass,applyTheme} from '../../src/renderer/src/theme'
import {SpecialThemeProvider} from '../../src/renderer/src/theme/ThemeScope'
import {ThemeRuntime} from '../../src/renderer/src/theme/packRuntime'
import {updateChromeContrast} from '../../src/renderer/src/contrast'
import {MATERIAL_DEFAULTS} from '../../src/shared/types'
import {EMPTY_THEME_CHOICE} from '../../src/shared/themePack'
import {SPECIAL_AREAS} from '../../src/shared/specialTheme'

const mount = createRoot(document.getElementById('root'))
const noop = ()=>{}
const listen = ()=>noop
const first = {id:'one', name:'原神', addonId:'genshin', iconFile:null, wallpaperIndex:0,
  wallpapers:[], launchMethods:[], gameDirectory:'D:/Game', screenshotDirectory:'D:/Pictures', themeColor:'#2b65d4'}
first.drawPlans = [{account:accountKey('genshin',''),plan:{...seedPlan('genshin'),tickets:122}}]
const apps = [first,{...first,id:'two',name:'崩坏：星穹铁道', addonId:'starrail'},
  {...first,id:'three',name:'特别长的游戏名称'.repeat(4), addonId:'zzz'}]
const users = ['100001','100002'].map(uid=>({key:accountKey('genshin',uid),uid, first:'2025-01-01',last:'2026-12-29',synced:Date.now(),conflicts:uid==='100002'?7:0}))
const pools = users.flatMap(({uid})=>['角色活动祈愿','武器活动祈愿','常驻祈愿'].map((name,i)=>({
  group:uid+'-'+i,game:'genshin',uid,poolType:['301','302','200'][i],topPityKnown:true, secondPityKnown:true,
  bannerName:name,count:uid==='100001'?198-i*29:45,topRank:5,secondRank:4,topPity:34-i*7,secondPity:3,rankCounts:{3:132,4:18,5:4},
  topIntervals:{count:3,total:169,buckets:[0,1,0,0,0,0,0,2,0,0]},
  lastTopName:uid==='100001'?['星间旅人','澄江之弦','蓝星'][i]:'远方',lastTopTime:'2026-12-29 11:20:10'
})))
const info = {game:'genshin',supported:true,currentVersion:'1.0.0',latestVersion:'1.1.0',hasUpdate:true,mainSizeBytes:30300000000,
  mainRemainingBytes:3200000000,mainFootprint:{format:'LDIFF',transfer:3200000000,outputs:20000000000},localReuseChecked:true,
  preDownloadVersion:'1.2.0',preDownloadSizeBytes:1020000000}
const status = {appId:'two',mode:'update',progress:.64,mainProgress:1,phase:'checking',message:'正在校验更新文件…',
  work:{done:6400000000,total:10000000000,unit:'bytes'}}
const items = apps.slice(1).map((a,i)=>({appId:a.id,token:String(i),mode:i?'preDownload':'update',time:Date.now()+3600000,
  when:'ready',speed:10,bytes:500000000,buffer:15,limit:2,playing:'wait'}))
const failures = []
let mark,png,printedMark,clicks=0,menus=0,checks=0,pngBytes=0,galleryReads=0,empty=false,selected
// Capture the style actually used while rendering, before any late pack decoration.
const reset = CanvasRenderingContext2D.prototype.reset
CanvasRenderingContext2D.prototype.reset = function() {
  if (this.canvas.classList.contains('draw-ticket')) printedMark = getComputedStyle(this.canvas).getPropertyValue('--ticket-emblem').trim()
  reset.call(this)
}
const saved = [],hubs=[],changed=[]
const history = {weekSec:5500,todaySec:1500,totalSec:20220,daily:[70,10,25,48,55,40,53].map((s,i)=>({date:'2026-12-'+(20+i),sec:s*60}))}
let id, glass, brand, background, assignments, registry
window.api = {
  onThemesChanged:listen,themeRegistry:async()=>registry,
  onRunningChanged:listen,onQueueChanged:listen,onGachaChanged:listen,onPlayTimeChanged:listen,onGameHistoryProgress:listen,
  updateCapacity:async()=>190000000000, updateQueue:async edit=>{if(edit){saved.push(edit);clicks++} return {items}},
  dailyFacts:async()=>apps.map(app=>({id:app.id,accounts:app.id==='one'?users.map(u=>({key:u.key,label:'UID '+u.uid})):[],lastPlay:0})),
  editDailyCard:async(id,card)=>{clicks++;saved.push({id,card})},
  archivedApps:async()=>apps.map(a=>({...a,archivedAt:'2026-12-01',savedPhotos:[]})),
  playTimeTotals:async()=>({one:4000}),playTimeSummary:async()=>history,
  gachaStats:async()=>({accounts:empty?[]:users,pools:empty?[]:pools,total:empty?0:410,rankCounts:{},topRank:5,secondRank:4}),
  gachaPage:async(id,group,_second,offset,rank)=>{
    const p = pools.find(pool=>pool.group===group)
    const matched = group==='100002-0' && rank==null ? 44 : 4
    return {offset,limit:40,matched,records:Array.from({length:Math.min(40,matched-offset)},(_,row)=>{
      const i=offset+row
      return {id:group+'-'+i,itemName:i?'星河旅人 '+i:p.lastTopName,
        pityAtPull:[68,80,73,77][i%4],rankType:rank??5,time:'2026-12-'+String(29-i%29).padStart(2,'0')+' 11:20:10'}
    })}
  },
  saveDrawPlan:async(...args)=>{clicks++;saved.push(args)},
  saveDrawTicket:async image=>{png=image;pngBytes=image.length;return true},
  galleryList:async()=>{galleryReads++;return [{name:'纪念日.png',path:'D:/Pictures/纪念日.png',mtimeMs:new Date(2026,11,29,12).getTime()}]}
}
// Use only generated fixture pixels for the custom media scheme.
const read = window.fetch.bind(window)
window.fetch = (url,init)=>read(String(url).startsWith('kevin-media://file/') ? background : url,init)
const pause = ms => new Promise(done=>setTimeout(done,ms))
const query = s=>document.querySelector(s)
const button = label=>[...document.querySelectorAll('button')].find(b=>b.offsetWidth&&b.textContent.trim().startsWith(label))
const click = async(label)=>{const target=button(label); if(!target) throw new Error('Missing button '+label);target.click();await pause(100)}
const menu = async(el,option)=>{
  if(!el)throw new Error('Missing combobox')
  const container = el.closest('.page')
  const scroll = container?.scrollTop
  el.scrollIntoView({block:'nearest'})
  el.click()
  await pause(240)
  const list=document.getElementById(el.getAttribute('aria-controls'))
  if(!list)throw new Error('Missing menu')
  const box=list.getBoundingClientRect()
  if(box.left<0||box.right>innerWidth+1||box.top<0||box.bottom>innerHeight+1)failures.push(['menu',box.toJSON()])
  menus++
  if(option!==undefined)list.querySelectorAll('[role=option]')[option].click()
  else el.click()
  if(container)container.scrollTop=scroll
  await pause(250)
}
const paint = async (elem)=>{
  mount.render(<SpecialThemeProvider assignments={assignments}>
    <div className="app" data-appearance-target="app">
      <img src={background} className="bg-layer" alt="" onLoad={updateChromeContrast}/>
      <main style={{position:'relative'}}>{elem}</main>
      <ThemeRuntime active manualBrand appId="one" nativeBrand={brand} manualMaterial={glass.material!=='blur'}/>
    </div>
  </SpecialThemeProvider>)
  await pause(175)
  updateChromeContrast()
}
const gacha = (key,entry=first)=><GachaView key={key} entry={entry} addon={{name:entry.name,id:entry.addonId,capabilities:{gacha:true}}} onBack={noop} onToast={noop} updating={false}/>
const dailyApps = [{...first,dailyCards:[{...newCard(users[0].key,'UID 100001'),
  energy:{at:Date.now(),value:156,capacity:200,minutes:8},minutes:8}]},...apps.slice(1)]
function bounds(page) {
  if(!query('.page'))throw new Error('Missing '+page)
  for(const el of document.querySelectorAll('.page,.page-body,.panel,.panel-head,.panel-body,.page-actions,.draw-toolbar,.draw-fields,.btn,.seg,.segmented,.pool-col,.pool-row,.pool-pages,.hub-fields,.hub-line,.draw-number,.select-box,.draw-chart,.draw-lead strong,.draw-bar,.draw-bar b,.draw-form .switch,.draw-ticket,.gap-bars,.draw-sample')) {
    const box=el.getBoundingClientRect()
    if(!box.width||!box.height)continue
    if(box.left< -1||box.right>innerWidth+1||el.scrollWidth>el.clientWidth+2)
      failures.push([page,String(el.className).slice(0,65),el.textContent.trim().slice(0,20), Math.round(box.x),Math.round(box.width),el.scrollWidth])
  }
  const graph=query('.draw-chart svg[role="slider"]')
  if(graph) {
    const labels=[...graph.querySelectorAll('text')].map(el=>el.getBoundingClientRect())
    const box=graph.closest('.panel').getBoundingClientRect()
    if(labels.some(r=>r.left<box.left-1||r.right>box.right+1))failures.push(['axis-outside',page])
    if(labels.some((a,i)=>labels.slice(i+1).some(b=>a.left<b.right&&b.left<a.right&&a.top<b.bottom&&b.top<a.bottom)))
      failures.push(['axis-overlap',page])
  }
}
window.tests={
  async theme(theme,material,brightness){
    id = theme
    const light = brightness >= 50
    brand = light ? '#d04a61' : '#589aff'
    glass = {...MATERIAL_DEFAULTS[material],brightness,opacity:light?22:60}
    assignments = Object.fromEntries(SPECIAL_AREAS.map(area=>[area.id,id]))
    registry = {safe:false, packs:__fixturePacks, warnings:[],
      choice:{...EMPTY_THEME_CHOICE,global:__fixturePacks.some(p=>p.manifest.id===id)?id:null}}
    applyTheme(brand)
    applyGlass(glass)
    const c = document.createElement('canvas')
    c.width=900;c.height=700
    const ctx=c.getContext('2d')
    const g=ctx.createLinearGradient(0,0,900,700)
    g.addColorStop(0,light?'#fcf8f8':'#111f3c')
    g.addColorStop(.55,light?'#dfdae4':'#46405c')
    g.addColorStop(1,light?'#e1eeff':'#172b44')
    ctx.fillStyle=g;ctx.fillRect(0,0,900,700)
    background=c.toDataURL()
  },
  async edge(rule){
    const setups = {
      radiance:['genshin',{tickets:1,pity:89,radiance:8}],
      ep:['genshin',{tickets:1,pity:77,guaranteed:true,groupUp:true}],
      chronicle:['genshin',{tickets:1,pity:89,guaranteed:true}],
      crossover:['starrail',{tickets:1,pity:89}],
      echo:['zzz',{tickets:8,pity:79,firstBonus:true,guaranteed:true,copies:2}],
      stableFirst:['zzz',{progress:49,tickets:1}],
      double:['arknights',{progress:260,pity:2,tickets:70}],
      rebuild:['endfield',{progress:90,pendingUrgent:3}],
      joint:['endfield',{progress:30,pendingUrgent:1}],
      arsenal:['endfield',{progress:70,pity:30,tickets:1}],
      standardBoard:['nte',{pity:3,selectorProgress:49,tickets:1}],
      arc:['nte',{spareKeys:9,currency:160}]
    }
    const [addonId,values]=setups[rule]
    const plan={...seedPlan(addonId,drawRules(addonId).find(r=>r.id===rule)),...values}
    const check=(what,condition)=>{
      checks++
      if(!condition)failures.push([rule,what,query('.draw-lead')?.textContent?.slice(0,140)])
    }
    const toggle=async (text,clickLabel=false)=>{
      const sw=[...document.querySelectorAll('.draw-form .switch')].find(el=>el.textContent.includes(text))
      if(!sw)throw new Error('Missing switch '+text)
      if(clickLabel)sw.querySelector('.switch-label').click()
      else sw.querySelector('[role=switch]').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))
      await pause(80)
    }
    const edit=async(text,value)=>{
      const field=[...document.querySelectorAll('.draw-fields label')].find(el=>el.textContent.includes(text))?.querySelector('input')
      if(!field)throw new Error('Missing field '+text)
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,String(value))
      field.dispatchEvent(new Event('input',{bubbles:true}))
      await pause(80)
    }
    const headline=()=>query('.draw-lead strong')?.textContent
    const lead=()=>query('.draw-lead')?.textContent||''
    empty=true
    await paint(gacha('edge-'+rule,{...first,addonId,name:gameName(addonId),drawPlans:[{account:accountKey(addonId,''),plan}]}))
    await click('抽卡规划')
    const locked=rule==='ep'||rule==='chronicle'
    check('reopen',!!query('[aria-label="卡池模型"]') && button('保存预算')?.disabled===locked)
    if(locked){
      check('no stale fate',!query('.draw-chart') && query('[role=alert]')?.textContent.includes('同一期'))
      bounds('saved-'+rule)
      await click('本期定轨未变')
    }
    if(rule==='radiance'){
      check('conditional vs trigger',headline()==='62.50%'&&query('.draw-form').textContent.includes('25.00%'))
      await edit('当前垫抽',0)
      check('unconditional',headline()==='0.38%')
      await edit('当前垫抽',89)
      await menu(query('[aria-label="捕获明光计数"]'),0)
      const summary=[...document.querySelectorAll('summary')].find(el=>el.textContent.includes('推算明光'))
      summary.click();await pause(80);await click('从上方状态开始')
      for(let i=0;i<3;i++){await click('歪了');await click('大保底')}
      await click('将计数')
      check('three verified losses',lead().includes('预留 1 抽')&&headline()==='100%')
      summary.click()
      await menu(query('[aria-label="捕获明光计数"]'),8)
    }
    if(rule==='ep'){
      check('late bound',headline()==='0%–100%')
      await click('换期或改选')
      check('preserves group',headline()==='0%–50.00%')
      await edit('目标份数',7)
      await edit('已有纠缠之缘',530)
      check('late copies',document.querySelectorAll('.draw-bar').length===7&&headline()?.includes('–'))
    }
    if(rule==='chronicle'){
      check('has fate',headline()==='100%')
      query('.draw-target').click()
      await pause(80)
      const title=query('.draw-target input')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(title,'改选的目标')
      title.dispatchEvent(new Event('input',{bubbles:true}))
      await pause(80)
      title.dispatchEvent(new FocusEvent('focusout',{bubbles:true}))
      await pause(100)
      check('renamed target',button('保存预算').disabled&&!query('.draw-chart')&&!!button('本期定轨未变'))
      await click('换期或改选')
      check('zero fate',headline()==='50.00%')
    }
    if(rule==='crossover'){
      check('direct',headline()==='50.00%')
      await toggle('随机八选一',true)
      check('random',headline()==='56.25%')
    }
    if(rule==='echo')check('discount',lead().includes('模型上限 79 张票'))
    if(rule==='stableFirst'){
      check('single',headline()==='100%')
      await menu(query('[aria-label="优先使用八折十连"]'),1)
      check('discount bundle',headline()==='0%')
    }
    if(rule==='double'){
      check('first paid',query('.draw-form').textContent.includes('第一档已给'))
      await toggle('其他共享')
      check('manual',query('.draw-form').textContent.includes('首档已发放'))
    }
    if(rule==='rebuild'){
      check('previously earned',lead().includes('只用免费机会'))
      await menu(query('[aria-label="已获未用加急十连"]'),1)
      check('one free ten',headline()==='3.93%'&&query('.draw-chart').textContent.includes('仅用加急十连'))
    }
    if(rule==='joint')check('independent',headline()==='1.98%')
    if(rule==='arsenal'){
      check('eighth claim',headline()==='100%')
      await menu(query('[aria-label="本池累计申领"]'),3)
      check('fourth claim',headline()===((1-.99**10+.25*.96**10)*100).toFixed(2)+'%')
      await toggle('按整次申领')
      check('pieces',query('.draw-fields').textContent.includes('本池已出件数'))
      await toggle('按整次申领')
    }
    if(rule==='standardBoard'){
      check('selector',headline()==='100%')
      await toggle('计入首次')
      check('ordinary',headline()!=='100%')
    }
    if(rule==='arc'){
      check('spare keys',headline()==='7.25%')
      await edit('最高品级垫抽',5)
      check('invalid progress',!query('.draw-chart')&&button('保存预算').disabled)
      await edit('未出 UP 件数',5)
    }
    check('usable',!button('保存预算').disabled&&query('.draw-chart svg')&&!/Infinity|NaN/.test(query('.draw-plan-layout').textContent))
    query('.page').scrollTop=0
    if(innerWidth<730)query('.draw-lead')?.scrollIntoView({block:'start'})
    await pause(100)
    bounds('edge-'+rule)
  },
  edgeResult(){return {checks,menus,failures}},
  async poolOptions(){
    empty=true
    let count=0
    for(const addonId of ['genshin','starrail','zzz','arknights','endfield','nte','petitplanet']){
      await paint(gacha('rules-'+addonId,{...first,addonId,name:gameName(addonId),drawPlans:[]}))
      await click('抽卡规划')
      const choices=[...drawRules(addonId),{id:'manual',name:'自定义概率模型'}]
      for(const [i,rule] of choices.entries()){
        const name=addonId+'-'+rule.id
        const selector=()=>query('[aria-label="卡池模型"]')
        await menu(selector(),i)
        if(!selector().textContent.includes(rule.name))failures.push(['selected',name])
        const chart=query('.draw-chart svg')
        if(!chart||/Infinity|NaN/.test(chart.outerHTML+query('.draw-plan-layout').textContent))
          failures.push(['invalid-chart',name])
        if(!button('保存预算')||button('保存预算').disabled)failures.push(['invalid-default',name])
        bounds(name)
        count++
      }
    }
    return {failures,menus,count}
  },
  async render(page){
    empty=page==='empty'||page==='extras'
    if(page==='history')await paint(gacha(page))
    if(page==='settings'||page==='shelve') {
      await paint(<SettingsView key={page} entry={page==='settings'?null:{...first,monitorProcessNames:[]}}
        addons={[{id:'genshin',name:'原神'}]} launcher={{dailyCenter:true,dynamicHome:true,closeAction:'tray',afterLaunch:'none',
          autoStart:'tray',updateChannel:'stable',downloadLimitMbps:0}} version="3.1.7-beta.10" usage={null} dataDir="D:/Launcher"
        onSetBehavior={value=>changed.push(value)} onOpenHub={value=>hubs.push(value)} onRemove={value=>changed.push(value)} />)
      if(page==='shelve')button('从启动器移除').scrollIntoView({block:'end'})
    }
    if(page==='plan')await click('抽卡规划')
    if(page==='ticket'){await click('纪念票根');await pause(150)}
    if(page==='sync')await click('同步与体检')
    if(page==='empty')await paint(gacha(page))
    if(page==='daily')await paint(<DailyCenter apps={dailyApps} running={[]} active back={noop} launch={noop} reminder={noop}/>)
    if(page==='manage')await click('管理')
    if(page==='archive')await paint(<ArchiveView addons={apps.map(a=>({id:a.addonId,capabilities:{gacha:true}}))} active back={noop} restore={noop}/>)
    if(page==='updates'||page==='activity')await paint(<UpdateCenter key={page} apps={apps} currentId="one" active back={noop} open={noop}
      check={async()=>info} limit={0} statuses={page==='activity'?{two:status}:{}} infos={{one:{source:updateInfoSource(first),info}}} />)
    if(page==='home')await paint(<div className="page"><div className="panel panel-body"><GamesRow apps={apps} currentId={null} onSelect={noop}
      onDaily={()=>{clicks++;selected='daily'}} dailyActive onReorder={noop} onAdd={noop}/>
      <div className="home-info glass"><div className="hi-heading"><div className="hi-title">{first.name}</div>
          <span className="hi-state">未运行</span></div>
        <div className="hi-sub"><span>原神</span><span className="hi-version">版本 {info.currentVersion}</span></div>
        <HomeInsight entry={first} info={info} visible daily />
        <button className="hi-stats"><Icon name="clock" size={16} /><span>总时长</span><strong>123 小时</strong>
          <Icon name="chevronRight" size={16} /></button></div></div></div>)
    if(page==='extras')await paint(gacha(page,{...first,addonId:'zzz'}))
  },
  async inspect(page){
    bounds(page)
    if(page==='history'){
      if(id.startsWith('creators.') && !query('.panel[data-kl-area="cards"]'))failures.push(['missing-signal'])
      if((id==='mitia'||id==='starsnow') && document.documentElement.dataset.specialCards!==id)failures.push(['missing-classic'])
      await menu(query('[aria-label="选择抽卡账号"]'),1)
      bounds('second-uid')
      query('.draw-sample summary').click()
      await pause(60)
      bounds('actual-distribution')
      if(queryAll('.gap-bars [role=listitem]')<10)failures.push(['gap-bars'])
      if(!query('.draw-latest')?.textContent.includes('远方'))failures.push(['uid-filter'])
      const pool=query('.pool-col'), list=()=>pool.querySelector('.pool-records')
      if(list().querySelectorAll('.pool-row').length!==40 || !pool.querySelector('.pool-pages')) failures.push(['initial-records'])
      else {
        list().scrollTop=500
        pool.querySelector('.pool-pages button:last-child').click()
        await pause(80)
        bounds('last-records')
        if(list().scrollTop || !list().textContent.includes('星河旅人 40') || !pool.querySelector('.pool-pages button:last-child').disabled)
          failures.push(['last-records'])
        pool.querySelector('.pool-pages button').click()
        await pause(80)
        if(list().scrollTop||!list().textContent.includes('远方')||!pool.querySelector('.pool-pages button').disabled)
          failures.push(['previous-records'])
      }
      await menu(query('[aria-label="选择抽卡账号"]'),0)
    }
    if(page==='plan'){
      await menu(query('[aria-label="卡池模型"]'))
      await menu(query('[aria-label="捕获明光计数"]'),8)
      await click('累计概率')
      const graph=query('.draw-chart svg[role="slider"]'), end=Number(graph.getAttribute('aria-valuemax'))
      if(![...graph.querySelectorAll('text')].some(label=>label.textContent==='100%')) failures.push(['cumulative-axis'])
      for(const [key,expected] of [['Home',0],['ArrowRight',1],['PageUp',11],['End',end],['ArrowLeft',end-1],['PageDown',end-11]]) {
        const event=new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true})
        graph.dispatchEvent(event)
        await pause(35)
        if(graph.getAttribute('aria-valuenow')!==String(expected)||!event.defaultPrevented||!graph.getAttribute('aria-valuetext').includes('累计达成'))
          failures.push(['chart-key',key])
      }
      const summary=[...document.querySelectorAll('summary')].find(el=>el.textContent.includes('推算明光'))
      summary.click();await pause(100);await click('从上方状态开始');await click('歪了');await click('大保底');await click('将计数')
      if(!query('[aria-label="捕获明光计数"]').textContent.includes('9'))failures.push(['radiance'])
      bounds('radiance')
      await click('保存')
      await menu(query('[aria-label="选择抽卡账号"]'),2)
      if(!query('[aria-label="选择抽卡账号"]').textContent.includes('仅预算')||!query('.draw-plan-layout').textContent.includes('122 抽'))
        failures.push(['detached-budget'])
      await menu(query('[aria-label="选择抽卡账号"]'),0)
    }
    if(page==='ticket'){
      const canvas=query('canvas')
      mark=getComputedStyle(canvas).getPropertyValue('--ticket-emblem').trim()
      const expected=({default:'orbit',starsnow:'prism',mitia:'constellation','creators.signal-deck':'grid','official.qinglan':'orbit'})[id]
      if(mark!==expected)failures.push(['ticket-style',mark,expected])
      if(canvas.width!==1200||canvas.height!==720)failures.push(['ticket-dimensions'])
      await click('导出 PNG')
      if(printedMark!==expected)failures.push(['ticket-bitmap',printedMark,expected])
      const before = canvas.getContext('2d').getImageData(795,114,4,4).data.join()
      await menu(query('[aria-label="选择同日截图"]'),1)
      if(before===canvas.getContext('2d').getImageData(795,114,4,4).data.join()||query('[role=alert]'))failures.push(['photo-load'])
      document.querySelectorAll('.ticket-shelf button')[1].click()
      await pause(120)
      if(query('[aria-label="选择同日截图"]'))failures.push(['photo-crossed-days'])
      if(galleryReads!==1)failures.push(['repeated-gallery-reads',galleryReads])
    }
    if(page==='sync'&&query('[aria-label="选择抽卡账号"]')?.textContent.includes('仅预算'))failures.push(['budget-in-history'])
    if(page==='daily'){await click('只有 20 分钟');bounds('route')}
    if(page==='manage'){await click('添加独立账号');bounds('card-editor');await click('取消')}
    if(page==='archive'){
      await click('抽卡记录');await click('同步与体检');await pause(380)
      if(button('清空当前账号')||button('更新记录')) failures.push(['archive-mutation'])
      bounds('archive-gacha')
    }
    if(page==='updates'){
      await menu(query('[aria-label="选择需要更新的游戏"]'))
      await menu(query('.hub-fields [role=combobox]'),2)
      bounds('ready')
      await click('加入队列')
      if(!saved.some(e=>e.kind==='book'&&e.input.when==='ready'))failures.push(['booking'])
    }
    if(page==='home'){
      query('.daily-chip').click()
      if(selected!=='daily'||queryAll('.home-week i')!==7)failures.push(['daily-chip'])
    }
    if(page==='settings'){
      await click('打开')
      await click('打开档案馆')
      await click('管理更新')
      for(const label of ['日常中心','动态主页']) query('[role="switch"][aria-label="'+label+'"]')
        .dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))
      if(hubs.join(',')!=='daily,archive,downloads'||!changed.some(p=>p.dailyCenter===false)||!changed.some(p=>p.dynamicHome===false))
        failures.push(['settings',hubs,changed])
    }
    if(page==='shelve'){
      const toggle=query('[role="switch"][aria-label="备份图库照片"]')
      if(toggle?.getAttribute('aria-checked')!=='false')failures.push(['archive-consent'])
      toggle.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))
      await pause(70)
      await click('从启动器移除')
      if(changed.at(-1)!==true)failures.push(['archive-transfer'])
    }
    if(page==='extras'){
      for(const addonId of ['starrail','zzz','arknights','endfield','nte','petitplanet']){
        await paint(gacha(addonId,{...first,addonId}))
        bounds('empty-'+addonId)
        await click('抽卡规划')
        bounds('plan-'+addonId)
      }
    }
  },
  ticket:()=>png,
  result:()=>({ failures:failures.slice(0,24), pngBytes, mark, clicks, menus })
}
function queryAll(s){return document.querySelectorAll(s).length}
