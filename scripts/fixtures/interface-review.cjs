'use strict'

// Run the built renderer in verify-game-page-layout's fixture window. Only the
// isolated test profile, local theme packs and synthetic pixel buffers are used.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const args = process.argv.slice(3)
const value = (key, fallback) => args.find(v => v.startsWith('--' + key + '='))?.split('=')[1] ?? fallback
const profile = value('theme', 'default')
const light = args.includes('--light')
const compact = args.includes('--compact')
const long = args.includes('--long')
const capture = args.includes('--capture')
const root = path.resolve(__dirname, '../..')
const group = value('group', args.includes('--baseline') ? 'ui-before' : 'ui-review')
assert(/^ui-[a-z0-9-]+$/.test(group))
const out = path.join(root, 'logs', group)
const size = value('size', compact ? '900x600' : '1280x800')
const [width, height] = size.split('x').map(Number)
assert(['default','starsnow','mitia','creators.signal-deck','mixed','official.qinglan'].includes(profile))
assert(/^\d{3,4}x\d{3,4}$/.test(size))
const imageEditor = args.includes('--crop-sweep') || args.includes('--workbench-sweep')
const minHeight = value('pages','').split(',').includes('viewer') ? 360 : imageEditor ? 460 : 500
assert(width >= (imageEditor ? 390 : 450) && width <= 3840 && height >= minHeight && height <= 2400)
const scene = value('scene', '')
const mode = value('state', '')
assert(['','idle','basic','update','zero','running','no-pill'].includes(mode))
const brand=value('brand','')
assert(!brand||/^[0-9a-f]{6}$/i.test(brand))
const inkCheck = args.includes('--contrast')
assert(['','snow','coal','split','gray','none','mist'].includes(scene))
const name = [profile, light ? 'day' : 'night', size, long && 'long', scene, mode, brand, value('landscape', '')].filter(Boolean).join('-')
const images = new Map()
const day = 86400000
const days = Array.from({length:371}, (_, i) => ({
  date: new Date(Date.UTC(2025, 11, 26) + day * i).toISOString().slice(0, 10),
  sec: i % 7 <= 1 || i % 5 === 0 ? 0 : (i * i * 103 % 9800) + 420
}))
const seconds = n => days.slice(-n).reduce((total, item) => total + item.sec, 0)
const summary = {daily:days, totalSec:seconds(371), monthSec:seconds(31), weekSec:seconds(7), todaySec:seconds(1)}

function populate(answers, entries, version) {
  const lib = require('esbuild').buildSync({
    stdin: { contents: "export {applyThemeChoiceEdit} from './src/shared/themeChoice';export {EMPTY_THEME_CHOICE} from './src/shared/themePack';export {SPECIAL_AREAS} from './src/shared/specialTheme';export {MATERIAL_DEFAULTS} from './src/shared/types'; export {DEFAULT_REMINDER_OPTIONS} from './src/shared/dailyReminders'", resolveDir:root },
    bundle:true, platform:'node', write:false
  })
  const compiled = new (require('node:module').Module)(__filename, module)
  compiled._compile(lib.outputFiles[0].text, __filename)
  const {SPECIAL_AREAS, MATERIAL_DEFAULTS} = compiled.exports
  const classic = profile === 'starsnow' || profile === 'mitia'
  const material = profile==='starsnow' ? 'starfrost' : profile==='mitia' ? 'astral' :
    profile==='creators.signal-deck' ? 'liquid' : profile==='mixed' ? 'shine' : light ? 'mica' : 'blur'
  const assignments = Object.fromEntries(SPECIAL_AREAS.map(({id}, i) => [
    id, profile==='mixed' ? ['starsnow','default','mitia'][i%3] : classic ? profile : 'default'
  ]))
  const names = ['原神','异环','星布谷地','明日方舟：终末地','第五人格','崩坏：星穹铁道','绝区零','明日方舟']
  const games = entries.map((entry,i) => {
    const title = names[i]
    const target = 'D:/Games/' + title + '/Game.exe'
    return {...entry, name: long ? title + ' · ' + '超长应用名称与长单词GameLauncher'.repeat(3) : title,
      iconFile:i + '.png', moduleLabel: i === 0 ? '天空岛 · CN' : null,
      gameDirectory:'D:/Games/' + title, screenshotDirectory:'D:/Games/' + title + '/ScreenShot',
      launchMethods:['默认启动','窗口模式'].map((label,j)=>({
        id:String(j),name:label,targetPath:target,workingDirectory:'',arguments:j?'-screen-fullscreen 0':'',runAsAdmin:false
      })),
      defaultLaunchMethodId:'0', homeModules:mode==='no-pill'?{playtime:{visible:false,draggable:true,x:null,y:null}}:{},
      themeColor:brand?'#'+brand:profile==='official.qinglan'?null:light?'#965078':'#5688f7',
      glass:{...MATERIAL_DEFAULTS[material], brightness:light?92:7, opacity:scene ? (scene==='mist'?65:100) : light?36:62},
      backgroundBlur:0, backgroundDim:scene?0:15, gachaShowSecond:true,
      wallpapers:scene==='none'?[]:[{id:'a',file:'landscape.png',name:'远山.png'},{id:'b',file:'coast.png',name:'海岸.png'}],
      wallpaperSettings:{strategy:'loop', trigger:'appSwitch', triggers:[]}
    }
  })
  if (args.includes('--linked')) {
    games[0].linkedLaunchIds=['tools','assistant']
    answers['linked:list']=['游戏工具箱','长名称 · 关联启动助手'].map((name,index)=>({
      id:games[0].linkedLaunchIds[index], name, targetPath:'D:/Games/tool'+index+'.exe',
      arguments:'',workingDirectory:'',runAsAdmin:false,showInGamesRow:true
    }))
  }
  if (args.includes('--hud-fields')) {
    const {ipcMain} = require('electron')
    ipcMain.handle('apps:update', (_event, id, patch) => {
      assert.equal(id, games[0].id)
      assert.deepEqual(Object.keys(patch), ['kevinHud'])
      games[0].kevinHud = patch.kevinHud
      return games[0]
    })
    answers['kevinHud:updateLive'] = true
    answers['kevinHud:dismissPreview'] = true
  }
  if (args.includes('--launch-sweep')) {
    const {ipcMain} = require('electron')
    assert(args.includes('--linked'))
    if(long){
      games[0].launchMethods[1].name = games[3].name
      games[0].launchMethods[1].targetPath = 'C:/Program Files/'+games[3].name+'/Game.exe'
      answers['linked:list'][0].name = games[2].name
      answers['linked:list'][0].arguments = '--wait ' + 'X'.repeat(180)
    }
    ipcMain.handle('linked:update', (_e, item) => {
      const index=answers['linked:list'].findIndex(row=>row.id===item.id)
      assert(index>=0)
      return Object.assign(answers['linked:list'][index], item)
    })
    ipcMain.handle('linked:setApp', (event,id,ids,defaultId) => {
      const game=games.find(row=>row.id===id)
      Object.assign(game,{linkedLaunchIds:ids,defaultLinkedLaunchId:defaultId})
      event.sender.send('apps:changed')
      return game
    })
    ipcMain.handle('apps:setLaunchMethods', (event,id,methods,defaultId) => {
      const game=games.find(row=>row.id===id)
      Object.assign(game,{launchMethods:methods,defaultLaunchMethodId:defaultId})
      event.sender.send('apps:changed')
      return game
    })
  }
  const stamp=Date.now()
  const card=(label,minutes)=>({key:'local',label,minutes,goal:'完成日常',hidden:false,doneAt:0,deadline:0})
  if(mode==='zero'){
    for(const game of games)game.dailyCards=[{...card('本机',10),hidden:true}]
  } else {
    games[0].dailyCards=[{...card('天空岛',12),goal:'每日委托',energy:{value:173,capacity:200,minutes:8,at:stamp}}]
    games[2].dailyCards=[{...card('本机',8),goal:'收集星屑',doneAt:stamp}]
    games[4].dailyCards=[{...card('本机',18),goal:'完成今日对局',doneAt:stamp}]
    games[6].dailyCards=[{...card('绳匠',6),goal:'领取咖啡',deadline:stamp+3900000}]
  }
  const pools = ['角色活动祈愿','武器活动祈愿','常驻祈愿'].map((title,i)=>({
    game:'genshin',uid:'100001',group:'group'+i,bannerName:long?title.repeat(9):title,poolType:['301','302','200'][i],
    count:186-i*30,rankCounts:{3:126,4:15,5:4},topRank:5,secondRank:4,topPity:61-19*i,secondPity:4,
    topPityKnown:true,secondPityKnown:true,lastTopName:['星间旅人','迢迢星河','长夜之歌'][i],
    lastTopTime:'2026-12-15 11:20:00',topIntervals:{count:3,total:169,buckets:[0,0,0,0,0,0,0,2,1,0]}
  }))
  Object.assign(answers,{
    'apps:list':games,
    'runtime:list':mode==='running'?[{appId:games[0].id,rootPid:null,pids:[],elevated:false,confirmed:true,
      startedAt:new Date(stamp-3600000).toISOString(),elapsedSec:3600}]:[],
    'wallpaper:advance':games[0],
    'addons:list':answers['addons:list'].map((a,i)=>({...a,name:names[i]})),
    'app:version':version ?? '3.1.7-beta.13',
    'launcher:getSettings':{themeAreas:assignments,themeLocks:{},dynamicHome:mode!=='basic',dailyCenter:true,
      closeAction:'tray',afterLaunch:'none',autoStart:'tray',sidebarMaterial:!args.includes('--solid'),
      downloadLimitMbps:0, updateChannel:'stable',sceneAtmosphere:'none'},
    'dataDir:get': {current:'D:/Data/KevinLauncher',default:'D:/Default',programDir:'D:/Launcher'},
    'housekeeping:usage': {logs:76000,staleStaging:5115000,retainedStaging:75010000,thumbnailMemory:4200000,
      legacyThumbs:0,wallpaperMemory:31060000,wallpaperDisk:47024031,gameCache:null,models:0,media:96148433,recovery:176215432},
    'reminders:status':{options:compiled.exports.DEFAULT_REMINDER_OPTIONS,apps:games.map(({id,name},i)=>({
      id,name,configured:true,rule:{enabled:i<4,at:1200,reset:240,urgent:true,lead:45},reason:i?'quiet':'scheduled',
      due:stamp+3000000,urgent:false,ordinary:false,repeat:false,canSnooze:false
    }))},
    'playtime:totals':Object.fromEntries(entries.map(({id},i)=>[id,seconds(371-i*22)])),
    'daily:read':games.map(({id})=>({id,accounts:[],lastPlay:0})),
    'archive:list':games.slice(1,4).map(g=>({...g,archivedAt:'2026-12-24',savedPhotos:[]})),
    'queue:capacity':182000000000, 'queue:edit':{items:[]},
    'gallery:list':Array.from({length:20},(_,i)=>({name:i+'.png',path:'D:/Pictures/'+i+'.png',size:1024600,
      mtimeMs:Date.UTC(2026,11,27)-i*day, ctimeMs:Date.UTC(2026,11,27)-i*day})),
    'gacha:stats':{accounts:[{key:JSON.stringify(['genshin','100001',null]),uid:'100001',first:'2025-01-01',last:'2026-12-15'}],
      pools,total:pools.reduce((s,p)=>s+p.count,0),rankCounts:{},topRank:5,secondRank:4},
    'gacha:page':{matched:4,limit:40,offset:0,records:Array.from({length:4},(_,i)=>({
      id:String(i),itemName:['星间旅人','迢迢星河','长夜之歌','长空'][i],rankType:5,pityAtPull:65+i,
      time:'2026-12-'+(19-i)+' 11:20:10'
    }))},
    'update:info':{supported:true,game:'genshin',currentVersion:'6.0.0',latestVersion:'6.0.0',
      hasUpdate:false, preDownloadVersion:'6.1.0',preDownloadSizeBytes:25360000000,preDownloadRemainingBytes:7230000000}
  })
  if(mode==='zero') {
    answers['playtime:totals']={}
    answers['gallery:list']=[]
    answers['archive:list']=[]
    answers['gacha:stats']={accounts:[],pools:[],total:0,rankCounts:{},topRank:5,secondRank:4}
    answers['gacha:page']={matched:0,limit:40,offset:0,records:[]}
    Object.assign(summary,{totalSec:0,monthSec:0,weekSec:0,todaySec:0,daily:days.map(d=>({...d,sec:0}))})
  }
  if(mode) {
    const info=answers['update:info']
    if(mode==='update')Object.assign(info,{hasUpdate:true,latestVersion:'6.0.1'})
    Object.assign(info,{preDownloadVersion:undefined,preDownloadSizeBytes:undefined,preDownloadRemainingBytes:undefined})
  }
  const registry = answers['themes:list']
  registry.choice = {...compiled.exports.EMPTY_THEME_CHOICE, ...registry.choice}
  if (registry.packs.some(pack=>pack.manifest.id===profile)) registry.choice.global = profile
  if (profile === 'mixed') registry.choice.areas = {forms:'creators.signal-deck',cards:'creators.signal-deck'}
  if (profile === 'official.qinglan') {
    const landscape = value('landscape', 'moon')
    assert(['moon','mist','clear'].includes(landscape))
    registry.choice.params['official.qinglan/theme/landscape'] = landscape
  }
  registry.packs=registry.packs.filter(p=>p.source==='bundled')
  if (args.includes('--history-sweep')) require('./history-review.cjs').populate(answers,long)
  if (args.includes('--theme-sweep')) {
    const { ipcMain } = require('electron')
    ipcMain.handle('themes:choose', (event, edit) => {
      registry.choice = compiled.exports.applyThemeChoiceEdit(registry.choice, edit)
      event.sender.send('themes:changed')
      return registry
    })
    ipcMain.handle('launcher:setBehavior', (_event, patch) => Object.assign(answers['launcher:getSettings'], patch))
    ipcMain.handle('apps:setGlass', (event, id, glass) => {
      const game=games.find(item=>item.id===id)
      assert(game)
      Object.assign(game,{glass,updatedAt:Date.now()})
      event.sender.send('apps:changed')
      return game
    })
  }
}

// Generate repeatable edge contrast, a neutral illustration and eight app
// thumbnails in a blank test document, without consulting the desktop.
function swatches(light,scene,includePortrait) {
  const c = document.createElement('canvas')
  const ctx = c.getContext('2d')
  const png = () => c.toDataURL('image/png').split(',')[1]
  const landscape = (a,b,d) => {
    c.width=1600;c.height=1000
    const gradient=ctx.createLinearGradient(200,10,1050,1030)
    gradient.addColorStop(0,a);gradient.addColorStop(.58,b);gradient.addColorStop(1,d)
    ctx.fillStyle=gradient
    ctx.fillRect(0,0,c.width,c.height)
    ctx.fillStyle='#fff1d8'
    ctx.globalAlpha=.65
    ctx.beginPath();ctx.arc(1070,345,148,0,Math.PI*2);ctx.fill()
    for(let i=0;i<6;i++) {
      ctx.beginPath()
      ctx.moveTo(0,1000)
      for(let x=0;x<=1600;x+=4){
        ctx.lineTo(x,405+i*89+Math.sin(x*.005+i*2.7)*93+Math.sin(x*.012+i)*25+Math.sin(x*.022)*7)
      }
      ctx.lineTo(1600,1000)
      ctx.closePath()
      ctx.fillStyle=i%2 ? a : d
      ctx.globalAlpha=.23+i*.125
      ctx.fill()
    }
    return png()
  }
  const night=landscape('#152249','#9383ab','#122244')
  const day=landscape('#cee2fe','#ffebd7','#8ca6dc')
  const colors=['#457eda','#63519f','#329d8c','#b59870','#856459','#7970d4','#416078','#b26770']
  const icons=colors.map((color,i)=>{
    c.width=128;c.height=128
    const g=ctx.createLinearGradient(0,0,120,130)
    g.addColorStop(0,color);g.addColorStop(1,'#192941')
    ctx.fillStyle=g;ctx.fillRect(0,0,128,128)
    ctx.fillStyle='#f5f7fb'
    ctx.font='bold 62px Microsoft YaHei UI';ctx.textAlign='center';ctx.textBaseline='middle'
    ctx.fillText('原异星终五崩绝舟'[i],64,64)
    return png()
  })
  let main=light?day:night
  if(scene){
    c.width=1200;c.height=800
    const tone=scene==='gray'?'#777777':scene==='coal'||scene==='mist'&&light?'#0c1015':'#f9fbff'
    ctx.fillStyle=tone;ctx.fillRect(0,0,c.width,c.height)
    if(scene==='split'){
      ctx.fillStyle='#0c1015'
      ctx.fillRect(440,0,c.width-440,c.height)
    }
    main=png()
  }
  let portrait
  if (includePortrait) {
    const source = document.createElement('canvas')
    source.width = c.width
    source.height = c.height
    source.getContext('2d').drawImage(c,0,0)
    c.width = 620
    c.height = 1200
    ctx.drawImage(source,170,0,620,source.height,0,0,c.width,c.height)
    portrait = png()
  }
  return {main,alt:light?night:day,icons,portrait}
}

function media(request) {
  const {hostname,pathname}=new URL(request.url)
  let key=pathname.slice(1)
  if (hostname==='file') {
    const file = Buffer.from(key,'base64url').toString()
    if (file.endsWith('.webm') && file.includes('05 · 动态')) {
      const clip=fs.readFileSync(path.join(root,'tests/fixtures/single-depth.webm'))
      return new Response(clip,{headers:{'Content-Type':'video/webm','Content-Length':String(clip.length),'Access-Control-Allow-Origin':'*'}})
    }
    if (file.includes('04 · 失效') || args.includes('--gallery-sweep') && file.endsWith('/2.png')) {
      return new Response(Buffer.from('undecodable'),{headers:{'Content-Type':'image/png','Access-Control-Allow-Origin':'*'}})
    }
    key=file.includes('03 · 长卷') ? 'portrait.png' : file.replace(/\D/g,'')%2 ? 'landscape.png' : 'coast.png'
  }
  const data = images.get(key)
  return data ? new Response(data,{headers:{'Content-Type':'image/png','Access-Control-Allow-Origin':'*'}}) : null
}

// Measure computed geometry after the real page animation has finished.
// Intentionally scrollable lists and hidden accordion contents are excluded.
function measure(){
  const q=s=>document.querySelector(s)
  const rect=el=>el.getBoundingClientRect()
  const box=el=>[rect(el).left,rect(el).top,rect(el).width,rect(el).height].map(Math.round)
  const errors=[]
  const header=q('.page-header')
  const body=q('.page-body')
  const stage=q('.stage')
  const modules=[...document.querySelectorAll('.home > .home-module')]
  const label=q('.start-label .scroll-text')
  if (label && label.classList.contains('overflow') && (label.firstElementChild?.firstElementChild?.textContent?.length??0) <= 3)
    errors.push(['short-launch-label',box(label),label.textContent])
  const launcherLink=q('.linked-row-wrap:not(.hidden) .linked-cap')
  const wallpaper=q('.home .wallpaper-switch')
  if(launcherLink&&wallpaper&&rect(launcherLink).bottom+8>rect(wallpaper).top)
    errors.push(['linked-wallpaper-gap',box(launcherLink),box(wallpaper)])
  for (const [index,el] of modules.entries()){
    const parent=rect(el.parentElement), a=rect(el)
    if(a.left<parent.left-1||a.right>parent.right+1||a.top<parent.top-1||a.bottom>parent.bottom+1)
      errors.push(['home-outside',el.dataset.appearanceTarget,box(el)])
    for (const other of modules.slice(0,index)){
      const b=rect(other)
      if(a.left<b.right+8 && b.left<a.right+8 && a.top<b.bottom+8 && b.top<a.bottom+8)
        errors.push(['home-overlap',el.dataset.appearanceTarget,box(el),other.dataset.appearanceTarget,box(other)])
    }
  }
  const context=q('.page-context')
  if(context && context.closest('.page-title')?.querySelector('.page-heading')){
    if(rect(context).height>parseFloat(getComputedStyle(context).lineHeight)+1)
      errors.push(['header context wrapped',box(context)])
    if(context.scrollWidth>context.clientWidth+2&&context.getAttribute('aria-label')!==context.textContent)
      errors.push(['incomplete context',box(context)])
  }
  if (header && body && stage) {
    const a=rect(header), b=rect(body), c=rect(stage)
    if(Math.abs(a.left-b.left)>1||Math.abs(a.right-b.right)>1||
      Math.abs(b.left-c.left-(c.right-b.right))>1)errors.push(['gutters',box(header),box(body)])
  }
  const items='.extension-heading,.theme-pack-grid article,.theme-pack-grid p,.page-actions,.panel,.settings-action,.btn,.segmented,.select-trigger,.dl-btn,.toolbar,.dialog,.drawer,.glass-popup,.page-title,.settings-row,.settings-label,.select-menu,.modal,.about-line,.about-dep,.media-row,.module-controls,.reminder-time,.module-caret,.color-editor,.settings-main,.settings-section,.khg-preview,.ll-head,.ll-apps,.ll-apps .checkbox,.method-card-head,.method-head-inline,.setup-main,.setup-path,.setup-panel,.setup-actions,.setup-list li,.setup-brand,.setup-top,.setup-check,.setup-bar'
  const overflow=[]
  for (const el of document.querySelectorAll(items)) {
    const r=rect(el)
    if (!r.width || !r.height || el.closest('[aria-hidden=true],.collapse:not(.open) .collapse-body,[inert]'))continue
    const content=el.closest('.page-body')
    const a=content?rect(content).left:0, b=content?rect(content).right:innerWidth
    if(r.left<a-2||r.right>b+2) errors.push(['outside',String(el.className),box(el),a,b])
    if(el.scrollWidth>el.clientWidth+2 && getComputedStyle(el).textOverflow!=='ellipsis')
      overflow.push([String(el.className),el.textContent.trim().slice(0,24),el.scrollWidth,el.clientWidth])
  }
  const map=q('.heatmap')
  if (map && q('.hm-days')) {
    const cells=[...map.querySelectorAll('[data-day]')]
    const wrap=q('.heatmap-wrap')
    if(cells.length!==371) errors.push(['count',cells.length])
    if(wrap.scrollWidth>wrap.clientWidth+1 || wrap.scrollHeight>wrap.clientHeight+1)
      errors.push(['heatmap-scroll',box(wrap),wrap.scrollWidth,wrap.scrollHeight])
    for(const [i,cell] of cells.entries()){
      const a=rect(cell)
      if(i>=7){
        const prev=rect(cells[i-7])
        if(Math.abs(prev.top-a.top)>0.8 || a.left<=prev.right) {
          errors.push(['calendar-week',i,box(cell),box(cells[i-7])]);break
        }
      }
      if(i>0&&Math.abs(rect(cells[i-1]).left-a.left)<1&&rect(cells[i-1]).bottom>=a.top){
        errors.push(['calendar-overlap',i]);break
      }
    }
    const labels=[...map.querySelectorAll('.hm-months > span')].filter(el=>el.getClientRects().length)
    for(const [i,item] of labels.entries()){
      const pos=rect(item)
      if(pos.left<rect(map).left || pos.right>rect(map).right+1 || i&&rect(labels[i-1]).right>pos.left)
        errors.push(['calendar-month',i,box(item)])
    }
  }
  const modal=q('.modal,.task-workspace,.dialog')
  const surface=q('.page-header,.home,.welcome')
  const html=document.documentElement
  const stats={errors,overflow,material:html.dataset.material,theme:html.dataset.specialTheme,
    page:surface?.textContent.slice(0,25),surface:surface&&box(surface),overlay:modal&&box(modal)}
  const deps=q('.about-deps')
  if (deps) stats.about={height:Math.round(rect(deps).height),rows:getComputedStyle(deps).gridTemplateRows}
  for(const row of document.querySelectorAll('.modal-body > .settings .settings-row')){
    const text=row.querySelector('.settings-main')
    const field=row.querySelector('.settings-action > :is(.inline-edit,.path-field,.select-box)')
    if(!text||!field||!rect(row).height)continue
    if(rect(text).width<Math.min(170,rect(row).width*.4))
      errors.push(['form-label',text.innerText.slice(0,15),box(text),box(field)])
    if(rect(field).right>rect(row).right-7 || rect(field).left<rect(row).left+7)
      errors.push(['form-field',box(row),box(field)])
  }
  if(q('.setup')){
    const top=q('.setup-top'), body=q('.setup-main'), foot=q('.setup-actions')
    stats.setup={overflow:body.scrollHeight-body.clientHeight,footer:box(foot)}
    if(rect(top).bottom>rect(body).top+1||rect(body).bottom>rect(foot).top+1) errors.push(['setup-overlap'])
    const prior=foot.querySelector('button')
    if(prior&&prior.nextElementSibling && Math.abs(rect(prior).top-rect(prior.nextElementSibling).top)>1)
      errors.push(['setup-button-wrap',box(foot)])
    const panel=q('.setup-panel')
    if(Math.abs(rect(panel).left-rect(foot).left)>1||Math.abs(rect(panel).right-rect(foot).right)>1)
      errors.push(['setup-edges',box(panel),box(foot)])
    for(const button of document.querySelectorAll('.setup-actions button,.setup-close,.setup-actions .setup-warn')){
      const r=rect(button)
      if(r.top<0||r.bottom>innerHeight||!button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)))
        errors.push(['unreachable',button.innerText,box(button)])
    }
    if(stats.setup.overflow>1&&!['auto','scroll'].includes(getComputedStyle(body).overflowY))
      errors.push(['setup-scroll',stats.setup.overflow])
  }
  return stats
}

// Probe text at its real glyph bounds. Hide only painted glyphs in the offscreen
// document, keeping gradients, blurs, wallpaper and control fills composited.
function inkSamples(inspect,checkFields,checkInputs){
  const samples=[]
  const selector='.theme-pack-grid h4,.theme-pack-grid small,.theme-pack-grid p,.linked-cap,.page-title,.page-heading,.page-context,.pools-bar .panel-title > span,.pools-bar .panel-title small,.page-subtitle,.settings-name,.settings-desc,.settings-group-title,.panel-title,.stat-value,.stat-label,.btn:not(:disabled),.tab,.seg,.select-value,.hi-title,.hi-sub span,.hi-stats,.home-insight>div>div,.home-insight .hint,.playtime-pill span,.hm-months span,.hm-weekday,.select-option-label,.hint,.select-trigger,.modal-title,.switch>span:last-child:not(.switch-track),.pool-col-name,.pool-col-count,.draw-latest b,.pp-tier,.pp-val,.draw-lead,.hm-selected,.desc dt,.desc dd,.hm-legend>span,.stat-value small,.pool-row-name,.pool-row-pity,.hi-stats strong,.hi-stats span,.hi-state,.home-insight strong,.home-insight small,.scroll-text span,.hub-identity b,.panel-head>b,.hub-count,.hm-selected span,.hm-selected b,.draw-note,.draw-kicker,.tabs .tab,.home-message,.home-message span,.home-history>span,.hi-version,.start-btn .scroll-text-copy,.chart-values span,.chart-values b,.chart-stats span,.chart-stats b,.hub-count small,.hub-stats b,.hub-stats span,.archive-facts span,.daily-tally>div,.checkbox-label,.queue-index,.hub-fields label,.empty-title,.pool-row-name small,.settings-section-title,.daily-energy b,.daily-energy span,.daily-deadline b,.daily-deadline time,.pool-pages span,.gap-bars small,.gap-bars span,.dl-row-sub,.dl-row-percent,.dl-row-eta,.update-progress-meta>span,.daily-goal span,.archive-facts span,.empty>p,.about-key,.about-dep span,.about-dep em,.about-disclaimer,.usage-value,.usage-value small,.about-link,.inline-edit-text,.path-field-text,.modal-header h2,.modal-body label,.reminder-time>span,.app-icon-meta>div,.wallpaper-name,.wl-name,.range-value,.kh-metric-name,.kh-metric-desc,.game-discovery h3,.ll-meta>span,.ll-apps .checkbox-label>span,.check-group-title,.confirm-text,.method-index,.viewer-name,.viewer-resolution,.viewer-percent,.viewer-error>p,.thumb-placeholder>span,.thumb-caption>span,.thumb-caption>time,.setup-brand-name,.setup-brand-sub,.setup-step,.setup-step>span,.setup-title-lg,.setup-sub,.setup-sub b,.setup-note,.setup-warn,.setup-field-label,.setup-meta span,.setup-list em,.setup-list li>span,.setup-check-path,.setup-check b,.setup-check small,.setup-hint,.setup-hint strong,.setup-progress-value' +
    ',.kh-section-label,.kh-head-sub,.kh-wordmark,.kh-fresh,.kh-notice,.kh-num-label,.kh-num-unit,.kh-style-badge,' +
    '.kh-metrics-note,.kh-status,.kh-drawer-title,.khg-preview-copy>span,.khg-label,.khg-number-unit,.khg-hint,' +
    '.khg-stops-title,.khg-stops-count,.khg-stop-name,.khg-stop-hex,.khg-inline-label,.khg-mini-label,.khg-foot,.crop-hint,.crop-zoom>span,.crop-zoom output' +
    (checkFields?',.cutout-title h2,.cutout-title span,.cutout-status,.cutout-readout>span,.cutout-readout b,.cutout-tools p,.btn:disabled,.field>label,.field-hint,.history-head>span,.history-origin,.history-origin b,.history-account>span,.history-caption>span,.history-lines .btn span,.history-reward b,.history-summary summary,.history-draft b,.history-staged [role=cell],.history-proof [role=cell]':'')
  const toRGB=document.createElement('canvas').getContext('2d',{willReadFrequently:true})
  // A scrolled text line can straddle the panel's clip. Exclude the pixels
  // belonging to fixed headers rather than scoring them as its background.
  const clips=new Map()
  const view=[0,0,innerWidth,innerHeight]
  function clipFor(el){
    if(!el || el===document.body)return view
    if(clips.has(el))return clips.get(el)
    const style=getComputedStyle(el)
    let box=style.position==='fixed'?view:clipFor(el.parentElement)
    if(style.overflowX!=='visible'||style.overflowY!=='visible'){
      const r=el.getBoundingClientRect()
      box=[Math.max(box[0],r.left),Math.max(box[1],r.top),Math.min(box[2],r.right),Math.min(box[3],r.bottom)]
    }
    clips.set(el,box)
    return box
  }
  const paint=(el,id,full,icon=false,pseudo=null)=>{
    const [left,top,right,bottom]=clipFor(el.parentElement)
    const x=Math.max(full[0],left), y=Math.max(full[1],top)
    const w=Math.min(right,full[0]+full[2])-x,h=Math.min(bottom,full[1]+full[3])-y
    const box=[x,y,w,h]
    if(w<3||h<3||y<1||y+h>innerHeight||x<1||x+w>innerWidth) return
    if(!el.contains(document.elementFromPoint(x+w/2,y+h/2)))return
    const style=getComputedStyle(icon ? el.querySelector('svg') ?? el : el,pseudo)
    toRGB.clearRect(0,0,1,1)
    toRGB.fillStyle=style.color;toRGB.fillRect(0,0,1,1)
    const fg=[...toRGB.getImageData(0,0,1,1).data]
    const large=icon||parseFloat(style.fontSize)>=24||(parseInt(style.fontWeight)>=700&&parseFloat(style.fontSize)>=18.67)
    const gradient=el.closest('[data-ink-gradient]')
    const extra={}
    let alpha=pseudo ? +style.opacity : 1
    for(let p=el;p;p=p.parentElement)alpha*=+getComputedStyle(p).opacity
    if(alpha!==1)fg[3]=Math.round(alpha*fg[3])
    if(inspect){
      // Keep the raw measurements, but mark positions hidden by a sticky
      // header or menu so partial occlusion can be audited independently.
      let hidden = 0, bit = 1
      for (const fx of [.1,.3,.5,.7,.9]) for (const fy of [.28,.5,.72]) {
        if(!el.contains(document.elementFromPoint(x+w*fx,y+h*fy))) hidden |= bit
        bit <<= 1
      }
      if (hidden) extra.occluded = hidden
      if(checkInputs && el.matches('input, textarea')) {
        extra.fieldShade=el.style.getPropertyValue('--field-shade')
        extra.fieldShadow=getComputedStyle(el).boxShadow
      }
      extra.paint=[]
      for(let p=el;p;p=p.parentElement){
        const s=getComputedStyle(p)
        const own=p.style.getPropertyValue('--local-ink')
        if(!own && s.backgroundColor==='rgba(0, 0, 0, 0)'&&s.backgroundImage==='none')continue
        const r=p.getBoundingClientRect()
        extra.paint.push([String(p.className),own,s.backgroundColor,s.backgroundImage.slice(0,s.backgroundImage.startsWith('radial-gradient')?390:110),
          s.backdropFilter.slice(0,60),[r.x,r.y,r.width,r.height].map(Math.round),s.backgroundSize])
      }
    }
    if(gradient&&getComputedStyle(gradient).backgroundClip==='text'){
      const r=gradient.getBoundingClientRect()
      extra.segments=[...getComputedStyle(gradient).getPropertyValue('--ink-gradient').matchAll(
        /rgba\((\d+), (\d+), (\d+), [\d.]+\) [\d.]+% ([\d.]+)%/g)]
        .map(m=>[r.left+r.width*Number(m[4])/100,Number(m[1]),Number(m[2]),Number(m[3]),255])
      if(!extra.segments.length)throw new Error('Split ink has no stops: '+id)
    }
    samples.push({id,fg,large,box,...extra})
  }
  const range=document.createRange()
  for (const el of document.querySelectorAll(selector)){
    if(el.closest('[inert],.collapse:not(.open) .collapse-body')||!el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))continue
    const bounds=el.getBoundingClientRect()
    if(bounds.bottom<0||bounds.top>innerHeight)continue
    for(const node of el.childNodes){
      if(node.nodeType!==Node.TEXT_NODE||!node.nodeValue.trim())continue
      range.selectNodeContents(node)
      for(const r of range.getClientRects()){
        const x=Math.max(r.left,bounds.left),end=Math.min(r.right,bounds.right)
        paint(el,el.className+' '+node.nodeValue.trim().slice(0,18),[x,r.top,end-x,r.height])
      }
    }
  }
  // Input values and placeholders have no rendered child text node. Use
  // the first visible line and its real start position. Store no field text.
  if(checkInputs){
    const pen=document.createElement('canvas').getContext('2d')
    let index=0
    for(const el of document.querySelectorAll('input,textarea')){
      if(!['text','url','search','number','textarea','email','tel'].includes(el.type))continue
      if(el.closest('[inert],.collapse:not(.open) .collapse-body')||!el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))continue
      const pseudo=el.matches(':placeholder-shown')?'::placeholder':null
      const text=(pseudo?el.placeholder:el.value).split(/\r?\n/,1)[0]
      if(!text)continue
      const style=getComputedStyle(el)
      const font=pseudo?getComputedStyle(el,pseudo):style
      const r=el.getBoundingClientRect()
      const left=r.left+el.clientLeft+parseFloat(style.paddingLeft)
      const right=r.left+el.clientLeft+el.clientWidth-parseFloat(style.paddingRight)
      const height=parseFloat(font.lineHeight)||parseFloat(font.fontSize)*1.2
      pen.font=font.font||[font.fontWeight,font.fontSize,font.fontFamily].join(' ')
      pen.letterSpacing=font.letterSpacing==='normal'?'0px':font.letterSpacing
      const width=pen.measureText(text).width
      const spare=Math.max(0,right-left-width)
      const x=left+(style.textAlign==='center'?spare/2:/right|end/.test(style.textAlign)?spare:0)-el.scrollLeft
      const y=el.type==='textarea'?r.top+el.clientTop+parseFloat(style.paddingTop)-el.scrollTop:r.top+(r.height-height)/2
      if(y<r.top-1||y+height>r.bottom+1)continue
      const from=Math.max(left,x)
      paint(el,'field-'+(pseudo?'hint':'value')+' '+index+++' '+el.className,
        [from,y,Math.min(right,x+width)-from,height],false,pseudo)
    }
  }
  for(const el of document.querySelectorAll('.rail-item,.rail-update-btn,.win-btn:enabled,.game-add,.games-toggle,.modal-close:enabled,.setup-close:enabled,.empty-icon')) {
    const r=el.getBoundingClientRect()
    if(!r.width||!r.height)continue
    paint(el,'icon-'+el.className+' '+el.getAttribute('aria-label'),[r.left+r.width/2-8,r.top+r.height/2-8,16,16],true)
  }
  return samples
}

const luminance = ([r,g,b]) => {
  const convert=v=>v<=.04045*255 ? v/(255*12.92) : ((v/255+.055)/1.055)**2.4
  return .2126*convert(r)+.7152*convert(g)+.0722*convert(b)
}
// Chromium can return the previous composited frame even after two RAFs.
// Paint a changing marker outside all sample boxes with the measurement CSS,
// and verify the actual pixels before accepting a plate.
let probeFrame=0
async function captureProbe(web,delay,css) {
  const green=32+(++probeFrame*47)%190
  const marker='html::after{content:""!important;position:fixed!important;inset:5px auto auto 10px!important;'+
    'width:4px!important;height:4px!important;pointer-events:none;z-index:2147483647!important;'+
    'opacity:1!important;background:rgb(249,'+green+',193)!important}'
  const key=await web.insertCSS(css+marker)
  try {
    for(let attempt=0;attempt<35;attempt++){
      web.invalidate()
      await delay(attempt===0?80:50)
      const frame=await web.capturePage()
      const {width:w,height:h}=frame.getSize()
      assert.equal(w,width)
      assert.equal(h,height)
      const bytes=frame.toBitmap()
      const i=4*(7*w+12)
      if(Math.abs(bytes[i]-193)<=1&&Math.abs(bytes[i+1]-green)<=1&&Math.abs(bytes[i+2]-249)<=1)
        return {frame,bytes,green}
    }
    throw new Error('The offscreen renderer did not commit measurement frame '+probeFrame)
  } finally {
    await web.removeInsertedCSS(key)
    web.invalidate()
    await delay(50)
  }
}

// Hidden windows can lag by several compositor frames while rendering
// refractive glass. Wait for finite UI transitions, ignoring ambient loops.
function settledPage(){
  return new Promise((resolve,reject)=>{
    const limit=performance.now()+8000
    let stable=0
    const observe=()=>{
      const running=document.getAnimations().filter(a=>{
        const timing=a.effect?.getComputedTiming()
        return (a.playState==='running'||a.pending)&&a.playbackRate!==0&&timing?.endTime<=2200
      })
      if(!running.length && ++stable>=2)return resolve(true)
      if(running.length)stable=0
      if(performance.now()>limit)return reject(Error('Transitions not settled: '+running.map(a=>a.animationName||a.transitionProperty)))
      requestAnimationFrame(observe)
    }
    requestAnimationFrame(observe)
  })
}

// Only unmarked, freshly committed frames go into the offline comparison.
async function capturePage(web,delay) {
  const {green}=await captureProbe(web,delay,'')
  for(let attempt=0;attempt<35;attempt++){
    const shot=await web.capturePage()
    const bytes=shot.crop({x:12,y:7,width:1,height:1}).toBitmap()
    if(Math.abs(bytes[0]-193)>1||Math.abs(bytes[1]-green)>1||Math.abs(bytes[2]-249)>1)return shot
    web.invalidate()
    await delay(50)
  }
  throw Error('The renderer did not remove the measurement marker')
}

async function readContrast(web,run,delay,label){
  const inputs=args.includes('--input-ink')
  const flags=[args.includes('--inspect-ink'),args.includes('--history-sweep')||args.includes('--fields-ink'),inputs]
  const samples=await run('('+inkSamples.toString()+')('+flags.join(',')+')')
  const hideInput=inputs?'input::placeholder,textarea::placeholder{color:transparent!important;-webkit-text-fill-color:transparent!important}input,textarea{caret-color:transparent!important}':''
  const {frame,bytes}=await captureProbe(web,delay,hideInput+'*{-webkit-text-fill-color:transparent!important;text-shadow:none!important}[data-ink-gradient]{background-image:none!important}.rail-item svg,.rail-update-btn svg,.win-btn svg,.game-add svg,.games-toggle svg,.modal-close svg,.setup-close svg,.empty-icon svg{visibility:hidden!important}')
  if(args.includes('--inspect-ink'))fs.writeFileSync(path.join(out,name+'-'+label+'-plate.png'),frame.toPNG())
  for (const sample of samples){
    const {box:[x,y,bw,bh]}=sample
    const ratios=[]
    const visible=[]
    const backgrounds=[]
    for(const fx of [.1,.3,.5,.7,.9])for(const fy of [.28,.5,.72]){
      const i=4*(Math.floor(y+bh*fy)*width+Math.floor(x+bw*fx))
      const bg=[bytes[i+2],bytes[i+1],bytes[i]]
      const stop=sample.segments?.find(part=>part[0]>x+bw*fx)??sample.segments?.at(-1)
      const fg=stop?.slice(1)??sample.fg
      const painted=bg.map((v,j)=>v+(fg[j]-v)*fg[3]/255)
      const a=luminance(bg)+.05,b=luminance(painted)+.05
      ratios.push(Math.max(a,b)/Math.min(a,b))
      if(sample.occluded && !(sample.occluded & (1 << (ratios.length-1)))) visible.push(ratios.at(-1))
      backgrounds.push(bg)
    }
    ratios.sort((a,b)=>a-b)
    sample.bg=backgrounds[7]
    sample.ratio=+ratios[7].toFixed(3)
    sample.low=+ratios[1].toFixed(3)
    sample.failed=ratios[7]<(sample.large?3:4.5)
    sample.edgeFailed=ratios[1]<(sample.large?3:4.5)
    if(sample.occluded) {
      visible.sort((a,b)=>a-b)
      sample.visibleCount=visible.length
      sample.visibleLow=+visible[Math.min(1,visible.length-1)].toFixed(3)
      sample.visibleMedian=+visible[Math.floor(visible.length/2)].toFixed(3)
    }
  }
  return samples
}

// A white-to-black change immediately behind the menu must not reach the
// option labels. Probe the centre of each edge, clear of rounded corners.
async function measureMenuBleed(web, run, delay) {
  const box=await run(`(()=>{
    const menu=document.querySelector('.select-menu'), r=menu.getBoundingClientRect()
    return {x:Math.ceil(r.x),y:Math.ceil(r.y),width:Math.floor(r.width)-1,height:Math.floor(r.height)-1,
      z:Number(getComputedStyle(menu).zIndex)-1}
  })()`)
  const capture=async fill=>{
    const {bytes}=await captureProbe(web,delay,
      'body::before{content:"";position:fixed;inset:0;pointer-events:none;background:'+fill+';z-index:'+box.z+'}')
    return bytes
  }
  const black=await capture('#000'), white=await capture('#fff')
  const diff=(x,y)=>{
    const i=((box.y+y)*width+box.x+x)*4
    return Math.max(...[0,1,2].map(c=>Math.abs(white[i+c]-black[i+c])))
  }
  const inset=11
  const values=[]
  for(let i=2;i<=8;i++){
    const x=Math.round(box.width*i/10),y=Math.round(box.height*i/10)
    values.push(diff(x,inset),diff(x,box.height-inset),diff(inset,y),diff(box.width-inset,y))
  }
  return values.sort((a,b)=>b-a)[2]
}

async function runReview({ win, run, until, click, button, delay, output, answers, finishInstall }) {
  fs.mkdirSync(out,{recursive:true})
  const web=win.webContents
  const results={}
  const errors=[]
  web.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']}, (_d,done)=>done({cancel:true}))
  web.session.setPermissionRequestHandler((_w,_p,respond)=>respond(false))
  web.setWindowOpenHandler(()=>({action:'deny'}))
  web.on('console-message',ev=>{if(ev.level==='error') errors.push(ev.message)})
  win.setContentSize(width,height)
  await win.loadURL('about:blank')
  const buffers=await run('('+swatches.toString()+')('+light+','+JSON.stringify(scene)+','+value('pages','').split(',').includes('viewer')+')')
  for(const [key,value] of Object.entries({'landscape.png':buffers.main,'coast.png':buffers.alt,...Object.fromEntries(buffers.icons.map((v,i)=>[i+'.png',v]))}))
    images.set(key,Buffer.from(value,'base64'))
  if (buffers.portrait) images.set('portrait.png',Buffer.from(buffers.portrait,'base64'))
  await win.loadFile(path.join(output,'renderer/index.html'))
  web.send('window:shown')
  await until(scene==='none'?'document.querySelector(".home")':'document.querySelector(".home") && document.querySelector(".bg-layer")?.naturalWidth',run,9000)
  // Give only the invisible renderer a logical focus for :focus-visible.
  if(args.includes('--heading-sweep') || args.includes('--crop-sweep') || args.includes('--hud-fields') || args.includes('--gallery-sweep') || args.includes('--keyboard-sweep') || value('pages','').split(',').includes('viewer')){
    web.debugger.attach('1.3')
    await web.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true})
  }
  const save=async (label,settle=620)=>{
    await delay(profile==='default' ? settle : Math.max(1000,settle))
    await run('('+settledPage.toString()+')()')
    results[label]=await run('('+measure.toString()+')()')
    if (capture) {
      const shot=await capturePage(web,delay)
      assert(!shot.isEmpty())
      fs.writeFileSync(path.join(out,name+'-'+label+'.png'),shot.toPNG())
    }
    if(inkCheck) {
      const samples=await readContrast(web,run,delay,label)
      results[label].ink=samples
      console.log('ink',name,label,samples.length,samples.filter(item=>item.failed).length,'low contrast')
    }
    const {errors,overflow,page}=results[label]
    console.log(name,label,JSON.stringify({page,errors,overflow}).slice(0,900))
  }
  const nav=async label=>{
    await click('.rail-item[aria-label="'+label+'"]')
    await until('document.querySelector(".page")')
  }
  const pages={time:'使用时长',history:'抽卡记录',gallery:'图库',update:'更新',advanced:'高级功能',
    linked:'关联启动',settings:'设置',appearance:'外观'}
  const filter=value('pages','all')
  const include=key=>filter==='all'||filter.split(',').includes(key)
  const details=args.includes('--details')
  const see=async (target, block='start')=>{
    const expr='document.querySelector('+JSON.stringify(target)+')'
    await until(expr)
    await delay(420)
    await run(expr+'.scrollIntoView({behavior:"instant",block:'+JSON.stringify(block)+'})')
  }
  if(include('home')){
    await save('home',800)
    if(!args.includes('--baseline')){
      if(args.includes('--bar-sweep')) {
        const row="document.querySelector('.games')"
        assert(await run(row+".scrollWidth>"+row+'.clientWidth+10'))
        await run(row+".querySelectorAll('.game-chip:not(.daily-chip)')[7].click()")
        await until("document.querySelector('.hi-title')?.textContent.startsWith('明日方舟')")
        await save('bar-last')
        const aligned=`(()=>{const row=document.querySelector('.games'),active=row.querySelector('.game-chip.active').getBoundingClientRect(),b=row.getBoundingClientRect()
          return active.left>=b.left-1 && active.right<=b.right+1})()`
        assert(await run(aligned),'Selected game should scroll into view')
        await run(row+".scrollLeft="+row+".scrollWidth")
        await until(row+".dataset.overflow==='left'")
        await run(row+".querySelector('.game-chip:not(.daily-chip)').click()")
        await until("document.querySelector('.hi-title')?.textContent.startsWith('原神')")
        await save('bar-first')
        assert(await run(aligned),'Reselected game should scroll into view')
      }
      if(mode==='running'||mode==='no-pill')assert.ok(await run("document.querySelector('.hi-stats')?.textContent.includes('总时长')"))
      if(mode==='running')assert.ok(await run("document.querySelector('.playtime-pill')?.ariaLabel.startsWith('本次运行')"))
      if(mode==='no-pill')assert.ok(await run("!document.querySelector('.playtime-pill')"))
      if(mode!=='basic'&&!['running','no-pill'].includes(mode)){
        assert.ok(await run("!!document.querySelector('button.hi-stats.home-history') && !document.querySelector('.hi-stats').textContent.includes('总时长')"))
        if(args.includes('--interact')){
          await click('button.hi-stats.home-history')
          await until("!!document.querySelector('.playtime-page')")
          await button('返回主页')
          await until("!!document.querySelector('.home')")
        }
      }
    }
  }
  if (args.includes('--theme-sweep')) {
    const registry=answers['themes:list']
    const launcher=async()=>{
      await nav('外观')
      await click('button[data-seg="launcher"]')
      await see('.appearance-mix')
    }
    const home=async(variant, label)=>{
      await click('.rail-item[aria-label="主页"]')
      await until('document.querySelector(".home")')
      const art='.stage > .kl-ornament[data-kl-css] > .surface'
      if (variant) {
        const selector='.stage > .kl-ornament[data-kl-css="areas/'+variant+'.css"] > .surface'
        await until('document.querySelector('+JSON.stringify(selector)+')')
        await until('getComputedStyle(document.querySelector('+JSON.stringify(selector)+')).backgroundImage.includes("theme-asset")')
      }
      await save(label)
      assert.equal(await run('document.querySelectorAll('+JSON.stringify(art)+').length'),variant?1:0,label)
    }
    const choose=async(field, value, preview)=>{
      const selector='button[aria-label="'+field+'"]'
      await see(selector,'center')
      await click(selector)
      const expr="[...document.querySelectorAll('.select-menu:not(.closing) .select-option')].find(b=>b.textContent.trim()==="+JSON.stringify(value)+')'
      await until(expr)
      if(preview)await save(preview)
      await run(expr+'.click()')
      await until('!document.querySelector(".select-menu")')
      await until('document.querySelector('+JSON.stringify(selector)+')?.textContent.trim()==='+JSON.stringify(value))
    }
    await launcher()
    await choose('整体主题','青岚','theme-menu')
    await see('.appearance-mix')
    await save('theme-controls')
    assert.equal(registry.choice.global,'official.qinglan')
    assert(!(await run("document.querySelector('.stage > .kl-ornament[data-kl-css]')")))
    await choose('主页山水','薄雾')
    await home('mist','home-mist')
    await launcher()
    await choose('主页山水','留白')
    await home(null,'home-clear')
    await launcher()
    await click('button[aria-label="重置主页山水"]')
    await until("document.querySelector('button[aria-label=主页山水]')?.textContent.trim()==='远山'")
    await button('选择区域主题')
    await choose('区域 · 游戏卡片','启动器默认')
    assert.equal(registry.choice.areas.cards,'default')
    await choose('区域 · 游戏卡片','跟随整体设置')
    assert(!registry.choice.areas.cards)
    assert(!(await run("document.body.innerText.includes('流萤数量')")))
    await choose('场景氛围','流萤')
    await until("document.body.innerText.includes('流萤数量')")
    await see('button[aria-label="场景氛围"]','center')
    await save('theme-atmosphere')
    await choose('点击与长按特效','青岚')
    for (const slot of ['点击','长按']){
      await click('button[aria-label="预览启动器'+slot+'特效"]')
      await until("document.querySelector('.appearance-effect-preview')")
      await delay(500)
    }
    await choose('场景氛围','无')
    await choose('点击与长按特效','无')
    await home('river','home-restored')
    await nav('外观')
    await choose('玻璃材质','跟随主题 · 澄潭')
    await click('button[aria-label="调整玻璃细节"]')
    await see('button[aria-label="重置澄潭模糊（全局）"]','center')
    await save('theme-inherited')
    assert(!(await run("document.body.innerText.includes('背景色彩浓度')")))
    assert(await run("document.documentElement.hasAttribute('data-kl-material')"))
    assert(!answers['apps:list'][0].glass.work)
    await choose('玻璃材质','云母')
    await until("!document.documentElement.hasAttribute('data-kl-material')")
    await until("document.body.innerText.includes('背景色彩浓度')")
    await choose('玻璃材质','跟随主题 · 澄潭')
    await until("document.documentElement.hasAttribute('data-kl-material')")
    await click('button[aria-label="调整玻璃细节"]')
    await launcher()
    await choose('整体主题','启动器默认')
    await home(null,'home-default')
    await nav('外观')
    await choose('玻璃材质','青岚 · 澄潭','theme-material-menu')
    await click('button[aria-label="调整玻璃细节"]')
    await see('[aria-label="调整玻璃细节"]','center')
    await save('theme-material')
    assert.equal(answers['apps:list'][0].glass.work,'official.qinglan/pool')
    await choose('玻璃材质','毛玻璃')
    await delay(650)
    assert.equal(answers['apps:list'][0].glass.work,null)
    await launcher()
    await choose('整体主题','青岚')
    await home('river','home-final')
  }
  for(const [key,label] of Object.entries(pages)){
    const sub=key+'-launcher'
    const drawPages=['records','plan','curve','ticket','sync']
    const exploreDraw=key==='history' && drawPages.some(label=>filter.split(',').includes(label))
    const exploreUpdate=key==='update'&&filter.split(',').some(x=>['steps','queue'].includes(x))
    const exploreArchive=key==='settings'&&filter.split(',').includes('archive')
    if(!exploreUpdate&&!exploreArchive&&!include(key)&&!exploreDraw&&!(include(sub)&&['appearance','settings'].includes(key))&&!(key==='advanced'&&(include('modules')||include('extensions'))))continue
    await nav(label)
    if(include(key))await save(key)
    if (key === 'linked' && args.includes('--launch-sweep')) {
      const first='[data-ll-id="tools"] '
      if(!args.includes('--baseline'))assert.equal(await run('document.querySelectorAll(".ll-apps").length'),0)
      await click(first+'.module-caret')
      await see(first+'.ll-head')
      await save('linked-item',520)
      await see(first+'.ll-apps','center')
      await save('linked-apps')
      await click(first+'.switch-label')
      await delay(120)
      const tool=answers['linked:list'][0]
      assert(tool.runAsAdmin && tool.showInGamesRow)
      assert.equal(tool.targetPath,'D:/Games/tool0.exe')
      const choice=first+'.ll-apps .checkbox:nth-child(2) .checkbox-label'
      await click(choice)
      await delay(260)
      assert.deepEqual(answers['apps:list'][1].linkedLaunchIds,['tools'])
      assert.equal(answers['apps:list'][1].defaultLinkedLaunchId,'tools')
      await click(first+'.module-caret')
      if(!args.includes('--baseline')){
        // The body stays mounted through the 0fr transition, then releases
        // the checkbox grid and all images including when reopening rapidly.
        const state=await run(`(()=>{
          const body=document.querySelector('.ll-card .collapse-reveal')
          return {active:body.getAnimations().length,icons:body.querySelectorAll('.ll-apps img').length}
        })()`)
        if(state.active)assert.ok(state.icons)
        await until('!document.querySelector(".ll-apps")')
        await click(first+'.module-caret')
        await until('document.querySelector(".ll-apps .checkbox:nth-child(2) button")?.ariaChecked==="true"')
        await delay(130)
        await click(first+'.module-caret')
        await delay(40)
        await click(first+'.module-caret')
        await delay(320)
        assert.equal(await run('document.querySelectorAll(".ll-apps").length'),1)
        await click(first+'.module-caret')
        await until('!document.querySelector(".ll-apps")')
      }
      await delay(400)
      await click(first+'button.danger')
      await until("document.querySelector('.confirm-modal')")
      await save('linked-confirm')
      await run("document.querySelector('.confirm-modal').parentElement.click()")
      await delay(280)
      assert(await run("!!document.querySelector('.confirm-modal')"))
      await click('.confirm-modal button[data-dialog-first]')
      await until("!document.querySelector('.confirm-modal')")
    }
    if (key === 'gallery' && args.includes('--gallery-sweep')) {
      const {ipcMain} = require('electron')
      const opened=[]
      const targets=[]
      ipcMain.handle('gallery:openViewer', (_ev,list,at) => {opened.push([list.length,list[at]])})
      ipcMain.handle('gallery:contextMenu', (_ev,file) => {targets.push(file)})
      await until("document.querySelector('.gallery-thumb img')?.complete")
      await run("document.querySelector('.gallery-thumb').focus({focusVisible:true})")
      const move=async key=>run("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:"+JSON.stringify(key)+"}))")
      const focused=async index=>until("document.activeElement.dataset.tileIndex==="+JSON.stringify(String(index)))
      await move('End')
      await focused(19)
      await move('Home')
      await focused(0)
      await move('ArrowRight')
      await focused(1)
      await move('ContextMenu')
      await save('gallery-keyboard',320)
      await run('document.activeElement.click()')
      await delay(100)
      assert.deepEqual(opened,[[20, answers['gallery:list'][1].path]])
      assert.deepEqual(targets,[answers['gallery:list'][1].path])
      ipcMain.removeHandler('gallery:openViewer')
      ipcMain.removeHandler('gallery:contextMenu')
      if (!args.includes('--baseline')) {
        await until("document.querySelector('.gallery-thumb .thumb-placeholder')")
        assert.equal(await run("getComputedStyle(document.querySelector('.gallery-thumb:focus .thumb-caption')).opacity"),'1')
        assert(await run("[...document.querySelectorAll('.gallery-thumb .thumb-caption')].every(el=>el.scrollWidth<=el.clientWidth+1)"))
      }
    }
    if (key === 'appearance' && args.includes('--drawer-sweep')) {
      const toggle = '[aria-label="调整玻璃细节"]'
      await click(toggle)
      await delay(550)
      const align = (gap) => run(`(() => {
        const head = document.querySelector('${toggle}').closest('.collapse-head')
        const copy = head.nextElementSibling.querySelector('.kh-copy-head')
        const page = head.closest('.page')
        const origin = page.getBoundingClientRect().top + parseFloat(getComputedStyle(head).top) + parseFloat(getComputedStyle(page).paddingTop)
        page.scrollBy({top:copy.getBoundingClientRect().top - origin - ${gap},behavior:'instant'})
      })()`)
      for (const gap of [0,-30]) {
        await align(gap)
        const tag = gap ? 'drawer-middle' : 'drawer-pinned'
        await save(tag,380)
        const check = await run(`(() => {
          const head = document.querySelector('${toggle}').closest('.collapse-head')
          const box = head.getBoundingClientRect()
          const inside = (x,y) => head.contains(document.elementFromPoint(x,y))
          const covered = []
          for(const el of head.querySelectorAll('button, .settings-name, .settings-desc')) {
            const r = el.getBoundingClientRect()
            if(r.width && r.height && !inside(r.left+r.width/2, r.top+r.height/2))
              covered.push([el.className,el.textContent?.slice(0,12)])
          }
          const copy = head.nextElementSibling.querySelector('.kh-copy-head').getBoundingClientRect()
          return {covered,offset:Math.round(copy.top-box.top),width:box.width}
        })()`)
        results[tag].hitTest = check
        if (!args.includes('--baseline')) {
          assert.ok(Math.abs(check.offset - gap) < 3,JSON.stringify(check))
          assert.deepEqual(check.covered, [], 'Sticky header blocked: '+JSON.stringify(check))
          const solid = await run(`(() => {
            const head = document.querySelector('${toggle}').closest('.collapse-head')
            const row = getComputedStyle(head.firstElementChild)
            const context = document.createElement('canvas').getContext('2d')
            context.fillStyle = row.backgroundColor
            context.fillRect(0,0,1,1)
            return context.getImageData(0,0,1,1).data[3]
          })()`)
          assert.equal(solid,255,'Visible text can bleed through the pinned heading')
        }
      }
      await click(toggle)
    }
    if(exploreUpdate) {
      if(include('steps')){
        for (const [label,phase,progress,mainProgress,message] of [
          ['prepare','checking',0,0,'正在准备更新清单…'],
          ['transfer','downloading',.32,undefined,'正在下载游戏资源…'],
          ['verify','checking',.42,1,'正在校验更新文件…'],
          ['write','extracting',.42,1,'正在应用游戏补丁…'],
          ['pause','paused',.32,undefined,'已暂停'],
          ['retry','error',.32,undefined,'网络连接已断开'],
          ['finish','done',1,undefined,'预下载完成'],
        ]) {
          const totalBytes=mainProgress===undefined?7000000000:0
          web.send('update:progress',{appId:'genshin',mode:'preDownload',phase,progress,mainProgress,message,
            totalBytes,downloadedBytes:totalBytes*progress})
          await save(label,400)
          if(mainProgress!==undefined){
            const bars=await run(`[...document.querySelectorAll('.update-page .update-progress [role=progressbar]')].map(el=>{
              const r=el.getBoundingClientRect();return [r.x,r.y,r.width,r.bottom,el.ariaValueNow]})`)
            assert.equal(bars.length,2)
            const [a,b]=bars
            assert.ok(a[0]===b[0]&&a[2]===b[2]&&a[3]<b[1])
            if(!long&&!args.includes('--baseline')&&width>=900)assert.ok(b[3]<=height)
            assert.equal(a[4],String(mainProgress*100))
            assert.equal(b[4],progress?'42':null)
          }
        }
        web.send('update:progress',{appId:'genshin',mode:'preDownload',phase:'idle',progress:0,totalBytes:0,downloadedBytes:0})
      }
      if(include('queue')){
        await button('更新中心')
        await until('document.querySelector(".hub-page")')
        await save('queue')
      }
    }
    if(exploreDraw) {
      if(include('records')){
        await click('.draw-sample summary')
        await run("document.querySelector('.pool-col').scrollIntoView({block:'start'})")
        await save('records')
        await run("document.querySelector('.page').scrollTop = 0")
      }
      for (const [label,tab] of [['plan','plan'],['ticket','tickets'],['sync','manage']]){
        if(!include(label)&&!(label==='plan' && include('curve')))continue
        await click('button[data-seg="'+tab+'"]')
        await run("document.querySelector('.page').scrollTop = 0")
        if(include(label))await save(label)
        if(label==='plan' && include('curve')){
          await until('document.querySelector(".draw-chart svg[role=slider]")')
          await run("document.querySelector('.draw-chart').scrollIntoView({block:'center'})")
          await save('mass')
          await button('累计概率')
          await save('curve')
        }
      }
    }
    if(key==='time' && mode==='zero' && !args.includes('--baseline')){
      await until("document.querySelector('.hm-selected')?.textContent.includes('近一年还没有使用记录')")
      assert.equal(await run(`document.querySelectorAll('.hm-days [data-level="0"]').length`),371)
    }
    if(key==='time' && !args.includes('--baseline') && args.includes('--interact')){
      for(const [key,index] of [['Home',0],['ArrowRight',7],['ArrowDown',8],['ArrowUp',7],['ArrowLeft',0],['End',370]]){
        await run("document.querySelector('.heatmap').dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:"+JSON.stringify(key)+"}))")
        await until('document.querySelector(".hm-cell.selected")?.dataset.day==='+JSON.stringify(String(index)))
        assert.ok(await run("document.querySelector('.hm-selected').textContent.includes("+JSON.stringify(days[index].date)+")"))
      }
      await save('time-selected',150)
    }
    if(key==='advanced' && include('modules')){
      await button('模块管理')
      await save('modules')
      if (args.includes('--hud-fields')) {
        await click('.kh-head-actions .module-caret')
        await until("document.querySelector('.kh-form .kh-hotkey input')")
        const probe = async (sel, name, replacement) => {
          await see(sel,'center')
          const input = 'document.querySelector('+JSON.stringify(sel)+')'
          const original = await run(input+'.value')
          const before = JSON.stringify(answers['apps:list'][0].kevinHud)
          const set = async (value,key) => {
            await run(`(()=>{
              const el=${input}
              el.focus({focusVisible:true})
              Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)})
              el.dispatchEvent(new Event('input',{bubbles:true}))
            })()`)
            await delay(65)
            assert.equal(await run(input+'.value'),value)
            if(key === 'blur')await run(input+'.blur()')
            else await run(input+".dispatchEvent(new KeyboardEvent('keydown',{key:"+JSON.stringify(key)+",bubbles:true,cancelable:true}))")
            await delay(350)
          }
          await set(replacement,'Escape')
          const value = await run(input+'.value')
          const kept = before === JSON.stringify(answers['apps:list'][0].kevinHud)
          console.log('cancel',name,JSON.stringify({original,value,kept}))
          if(!args.includes('--baseline')){
            assert.equal(value,original,'Esc should restore the displayed value')
            assert(kept,'Esc must not commit pending HUD edits')
          }
          await set(replacement,'Enter')
          assert.equal(await run(input+'.value'),replacement)
          if(name==='hud-hotkey')assert.equal(answers['apps:list'][0].kevinHud?.hotkey,replacement)
          await run(input+'.focus({focusVisible:true})')
          await save(name,450)
          await set(original,'blur')
          assert.equal(await run(input+'.value'),original)
        }
        await see('.kh-card')
        await save('hud-controls')
        await probe('.kh-form .kh-hotkey input','hud-hotkey','Ctrl+Shift+H')
        await probe('.kh-pair .kh-num-input','hud-size','660')
        await see('.kh-form [data-seg="gradient"]','center')
        await click('.kh-form [data-seg="gradient"]')
        await until("document.querySelector('.khg-preview')")
        await see('.khg-preview','center')
        await save('hud-gradient')
        await probe('.kh-form .khg-number-input','hud-stop','32')
        const checkFields = await run(`(()=>{
          const head=document.querySelector('.kh-head').getBoundingClientRect()
          const ctx=document.createElement('canvas').getContext('2d')
          const clipped=[...document.querySelectorAll('.kh-form :is(.kh-num-input,.khg-number-input)')].flatMap(el=>{
            if(!el.clientWidth)return []
            const cs=getComputedStyle(el)
            ctx.font=cs.font
            const space=el.clientWidth-parseFloat(cs.paddingLeft)-parseFloat(cs.paddingRight)
            const fit=Math.ceil(ctx.measureText(el.value).width)+16
            return fit>space?[{number:el.value,fit,space}]:[]
          })
          return {height:Math.round(head.height),clipped}
        })()`)
        console.log('HUD fields',JSON.stringify(checkFields))
        if(!args.includes('--baseline')){
          assert.deepEqual(checkFields.clipped,[],'number and native spinner must fit beside the unit')
          assert(checkFields.height<=84,'pinned HUD title should leave room for the editor')
        }
        await click('.kh-head-actions .module-caret')
      }
      if (args.includes('--launch-sweep')) {
        const launch = '[data-module-id="launch"]'
        const selector = launch+' .launch-editor '
        await click(launch+' .module-caret')
        await see(launch)
        await save('methods')
        await see(selector+'.method-card:not(.method-card-pinned)','center')
        await save('methods-more')
        await click(selector+'.method-card-pinned .switch-label')
        await delay(220)
        assert(answers['apps:list'][0].launchMethods[0].runAsAdmin)
        await see(selector+'.select-trigger','center')
        await click(selector+'.select-trigger')
        await until("document.querySelector('.select-menu')")
        await save('method-menu')
        await run("document.querySelector('.select-menu .select-option:last-child').click()")
        await until("!document.querySelector('.select-menu')")
        await delay(380)
        assert.equal(answers['apps:list'][0].defaultLaunchMethodId,'1')
        await save('method-changed')
        await click(launch+' .module-caret')
      }
      if(details){
        const play='[data-module-id="playtime"] .module-caret'
        await click(play)
        await until("document.querySelector('.daily-reminders')")
        await see('[data-module-id="playtime"]')
        await save('reminders')
        await button('调整设置')
        await see('.daily-reminders .collapse.open .collapse-head')
        await save('quiet')
      }
    }
    if (key==='advanced' && (details && include('modules') || filter.split(',').includes('extensions'))) {
      await button('扩展管理')
      await until("document.querySelector('.extension-library')")
      await run("document.querySelector('.page').scrollTop=0")
      await save('extensions')
      if(!args.includes('--baseline')){
        await see('.theme-pack-grid')
        await save('extension-cards')
        await see('.theme-pack-grid article:last-child','center')
        await save('extension-last')
        if (await run("!!document.querySelector('.extension-cover')")) {
          await until("document.querySelectorAll('.extension-cover img').length === 4 && [...document.querySelectorAll('.extension-cover img')].every(i=>i.naturalWidth>0&&!i.hidden)")
          assert.equal(await run(`[...document.querySelectorAll('.extension-cover')].every(el => {
            const width=el.closest('article').clientWidth
            return el.clientHeight>=84 && Math.abs(el.clientWidth-width)<=2
          })`),true,'Each cover must fill its card')
        }
      }
    }
    if(details&&key==='settings'){
      await click('button[aria-label=展开高级设置]')
      await see('button[aria-label=收起高级设置]')
      await save('directories')
    }
    if(details&&key==='appearance'){
      await click('button[aria-label=自定义主题色]')
      await see('.settings-color-panel','center')
      await save('color')
      await click('button[aria-label=收起主题色选择]')
      await click('button[aria-label=调整玻璃细节]')
      await see('[aria-label=调整玻璃细节]','center')
      await save('glass')
      await click('button[aria-label=调整玻璃细节]')
      await see('[data-appearance-section=wallpaper]')
      await save('wallpapers')
    }
    if(['settings','appearance'].includes(key)&&(include(sub)||exploreArchive)){
      await click('button[data-seg="launcher"]')
      if(include(sub))await save(sub,720)
      if(details&&key==='settings'){
        await see('.settings-section:has(.usage-value)')
        await save('storage')
        await see('.settings-section:has(.about-deps)')
        await save('about')
        await run("const page=document.querySelector('.page'); page.scrollTop = page.scrollHeight")
        await save('credits')
      }
      if(details&&key==='appearance'){
        await button('选择区域主题')
        await see('.appearance-mix')
        await save('areas')
      }
      if(exploreArchive){
        await button('打开档案馆')
        await until('document.querySelector(".hub-page")')
        await save('archive')
      }
    }
  }
  if(args.includes('--workbench-sweep')){
    await require('./workbench-review.cjs')({run,until,click,button,nav,see,save,delay,baseline:args.includes('--baseline')})
  }
  if(args.includes('--heading-sweep')){
    await require('./heading-review.cjs')({run,until,click,button,nav,save,delay,win,width,height,baseline:args.includes('--baseline')})
  }
  if(args.includes('--history-sweep')){
    await require('./history-review.cjs').review({run, until, click, button, nav, see, save, delay, baseline:args.includes('--baseline')})
  }
  if(args.includes('--keyboard-sweep')){
    await require('./keyboard-review.cjs')({run, until, click, save, delay, web, captureProbe, luminance, baseline:args.includes('--baseline')})
  }
  if(include('add')){
    await click('.game-add')
    await save('add')
    if(args.includes('--crop-sweep')){
      await require('./crop-review.cjs')({run, until, click, save, delay, web, buffers, baseline:args.includes('--baseline')})
    }
    if(args.includes('--menus')){
      const sel='[aria-label="绑定游戏模块"]'
      await see(sel,'center')
      await click(sel)
      await until("document.querySelector('.select-menu:not(.closing)')")
      await save('menu')
      if(scene!=='none'){
        const bleed=await measureMenuBleed(web,run,delay)
        console.log(name,'menu underlay difference',bleed)
        results.menu.underlayDifference=bleed
        if(!args.includes('--baseline'))assert(bleed<=4,'Text behind the menu can show through, delta='+bleed)
      }
      const key=async name=>run("document.querySelector("+JSON.stringify(sel)+").dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:"+JSON.stringify(name)+"}))")
      for(const end of ['End','Home']){
        await key(end)
        await delay(180)
        const check=await run(`(()=>{
          const menu=document.querySelector('.select-menu'), list=menu.querySelector('.select-options')||menu
          const layer=menu.querySelector('.wp-region-layer').getBoundingClientRect()
          const active=menu.querySelector('.highlighted').getBoundingClientRect(), rect=list.getBoundingClientRect()
          return {top:rect.top,bottom:rect.bottom,layerTop:layer.top,layerBottom:layer.bottom,y:active.top,y2:active.bottom}
        })()`)
        if(!args.includes('--baseline')){
          assert(check.y>=check.top-1 && check.y2<=check.bottom+1)
          if(scene!=='none')assert(check.layerTop<=check.top+1 && check.layerBottom>=check.bottom-1)
        }
        if(end==='End')await save('menu-end',180)
      }
      await key('Escape')
      await until("!document.querySelector('.select-menu')")
    }
    if(args.includes('--launch-sweep')){
      const editor='.modal .launch-editor--card'
      await see(editor)
      await save('add-method')
      await button('添加启动方式')
      await until("document.querySelectorAll('.modal .method-block').length===2")
      await button('添加启动方式')
      await until("document.querySelectorAll('.modal .method-block').length===3")
      const names=()=>run("[...document.querySelectorAll('.modal .method-name .inline-edit-text')].map(el=>el.innerText.trim())")
      const original=await names()
      assert.deepEqual(original,['默认','启动方式 2','启动方式 3'])
      await run("document.querySelector('.modal .method-block .ll-grip').dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'ArrowDown'}))")
      await delay(460)
      assert.deepEqual(await names(),[original[0],original[2],original[1]])
      await see(editor+' .ll-grip','center')
      await save('add-reorder')
      await click(editor+' .select-trigger')
      await until("document.querySelector('.select-menu')")
      await run("document.querySelector('.select-menu .select-option:last-child').click()")
      await until("!document.querySelector('.select-menu')")
      assert.deepEqual(await names(),[original[1],original[0],original[2]])
    }
    await click('[aria-label="关闭添加应用"]')
    await until("!document.querySelector('.modal')")
  }
  if(include('daily')||include('manage')){
    await click('.daily-chip')
    await until("document.querySelector('.daily-overview')")
    if(include('daily'))await save('daily')
    if(include('manage')&&filter!=='all') {
      await click('button[data-seg="manage"]')
      await save('manage')
      await button('添加独立账号')
      await save('editor')
      await button('取消')
    }
  }
  if (filter.split(',').includes('viewer')) {
    const { ipcMain } = require('electron')
    const files = ['01 · '+('晨光与山间云雾·'.repeat(long?12:1))+'拾光.png','02 · 远山.png','03 · 长卷.png','04 · 失效.png','05 · 动态.webm']
      .map(name=>'D:/Pictures/风景/'+name)
    const menus = []
    let index = 0, closed = 0
    const url = () => 'viewer='+encodeURIComponent(files[index])
    ipcMain.handle('gallery:viewerNav', (_ev,direction) => {
      assert([1,-1].includes(direction))
      index = (index + direction + files.length) % files.length
      return files[index]
    })
    ipcMain.handle('gallery:contextMenu', (_ev,target) => {menus.push(target)})
    ipcMain.handle('window:close', () => { closed++ })
    await win.loadURL('about:blank')
    await win.loadFile(path.join(output,'renderer/index.html'),{hash:url()})
    const key=async name=>run("window.dispatchEvent(new KeyboardEvent('keydown',{cancelable:true,bubbles:true,key:"+JSON.stringify(name)+"}))")
    const loaded = () => until("document.querySelector('img.viewer-img')?.naturalWidth > 0")
    const motion = () => run("window.dispatchEvent(new MouseEvent('mousemove',{bubbles:true}))")
    const bounds = () => run(`(()=>{
      const rect=s=>document.querySelector(s).getBoundingClientRect()
      const stage=rect('.viewer-stage')
      const image=rect('.viewer-img')
      const name=rect('.viewer-name')
      const tools=rect('.viewer-actions')
      const arrows=[rect('.viewer-nav.prev'),rect('.viewer-nav.next')]
      return {x:image.x,y:image.y,w:image.width,h:image.height,
        title:name.right<=tools.left+1 && name.left>=0 && tools.right<=innerWidth,
        centered:arrows.every(r=>Math.abs((r.top+r.bottom-stage.top-stage.bottom)/2)<=1),
        fits:image.top>=stage.top-.6&&image.bottom<=stage.bottom+.6&&image.left>=-.6&&image.right<=innerWidth+.6}
    })()`)
    const updated=!args.includes('--baseline')
    const show=async label=>{
      await motion()
      await save(label,400)
      const geometry=await bounds()
      results[label].media=geometry
      assert(geometry.title,JSON.stringify(geometry))
      if (updated) {
        assert(geometry.centered,JSON.stringify(geometry))
        if(label!=='viewer-zoom')assert(geometry.fits,JSON.stringify(geometry))
      }
      return geometry
    }
    await loaded()
    const fit=await show('viewer')
    const pointer=await run(`(()=>{
      const box=document.querySelector('.viewer-img').getBoundingClientRect()
      const x=Math.round(box.left+box.width*.35),y=Math.round(box.top+box.height*.44)
      document.querySelector('.viewer-stage').dispatchEvent(new WheelEvent('wheel',{deltaY:-320,clientX:x,clientY:y,bubbles:true,cancelable:true}))
      return {x,y}
    })()`)
    const zoomed=await show('viewer-zoom')
    assert(zoomed.w > fit.w*1.4)
    if(updated){
      for(const [axis,dimension] of [['x','w'],['y','h']]) {
        const fraction = rect => (pointer[axis]-rect[axis])/rect[dimension]
        assert.ok(Math.abs(fraction(zoomed)-fraction(fit))<.002,'Wheel moved image away from pointer')
      }
      await key('0')
      await delay(240)
      assert(Math.abs((await bounds()).w-fit.w)<1)
      await click('[aria-label="放大"]')
      await delay(220)
      assert((await bounds()).w > fit.w)
      await click('[aria-label="缩小"]')
      await delay(220)
      assert(Math.abs((await bounds()).w-fit.w)<1)
      await click('[aria-label="按原始大小查看"]')
      await delay(220)
      const original=await run("document.querySelector('img.viewer-img').naturalWidth")
      assert(Math.abs((await bounds()).w-original)<1)
      await run("document.querySelector('.viewer-img').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))")
      await delay(220)
      assert(Math.abs((await bounds()).w-fit.w)<1)
      await run("document.querySelector('.viewer-nav.next').focus({focusVisible:true})")
      await delay(1450)
      assert.equal(await run("getComputedStyle(document.querySelector('.viewer-nav.next')).opacity"),'1')
      await run("document.activeElement.blur()")
    }
    await key('ArrowRight')
    await until("document.querySelector('.viewer-name').textContent.includes('02 ·')")
    await loaded()
    await click('.viewer-nav.next')
    await until("document.querySelector('.viewer-name').textContent.includes('03 ·')")
    await loaded()
    await show('viewer-portrait')
    await click('.viewer-nav.next')
    await until("document.querySelector('.viewer-name').textContent.includes('04 ·')")
    if(updated) {
      await until("document.querySelector('.viewer-error')")
      await save('viewer-unavailable',400)
      await click('[aria-label="重新加载"]')
      await until("document.querySelector('.viewer-error')")
      await click('.viewer-actions [aria-label="更多操作"]')
      await delay(150)
      assert.deepEqual(menus,[files[3]])
    }
    await key('ArrowRight')
    await until("document.querySelector('video.viewer-img')?.videoWidth > 0")
    await show('viewer-video')
    if(updated) {
      const video=await run("(()=>{const v=document.querySelector('video'); return [v.controls,v.loop,v.muted,v.paused]})()")
      assert.deepEqual(video,[true,true,true,false])
    }
    await key('ArrowRight')
    await until("document.querySelector('.viewer-name').textContent.includes('01 ·')")
    await loaded()
    if(updated){
      index=1
      await win.loadFile(path.join(output,'renderer/index.html'),{hash:url()})
      await until("document.querySelector('.viewer-name')?.textContent.includes('02 ·')")
      await loaded()
      await key('ArrowLeft')
      await until("document.querySelector('.viewer-name').textContent.includes('01 ·')")
      await key('Escape')
      await delay(200)
      assert.equal(closed,1)
    }
  }
  if(filter==='all'||include('setup')){
    for (const hash of ['install','uninstall']){
      await win.loadURL('about:blank')
      await win.loadFile(path.join(output,'renderer/index.html'),{hash})
      await until(hash==='install'?'document.querySelector(".setup-path input")?.value':'document.querySelector("[role=checkbox]") && !document.querySelector(".setup-actions .danger").disabled')
      await save(hash)
      if(!args.includes('--setup-sweep'))continue
      if(hash==='install'){
        const setData=async value=>run(`(()=>{
          const input=document.querySelector('input[aria-label="用户数据目录"]')
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)})
          input.dispatchEvent(new Event('input',{bubbles:true}))
        })()`)
        const data=await run('document.querySelector(\'input[aria-label="用户数据目录"]\').value')
        const dir=await run('document.querySelector(\'input[aria-label="安装位置"]\').value')
        await setData(dir)
        await until("document.querySelector('.setup-actions .primary').disabled")
        await run("document.querySelector('.setup-main').scrollTop=10000")
        await save('install-overlap')
        await setData(data)
        await until("!document.querySelector('.setup-actions .primary').disabled")
        await button('下一步')
        await until('document.querySelector(".setup-list")')
        await save('install-confirm')
        assert.deepEqual(await run('[...document.querySelectorAll(".setup-list em")].map(e=>e.textContent).filter(s=>s.includes(":"))'),[dir,data])
        await button('返回')
        await until("document.querySelector('.setup-path input')")
        await button('下一步')
        await until('document.querySelector(".setup-list")')
        await button('开始安装')
        await until('document.querySelector("[aria-label=安装进度]")')
        web.send('installer:progress',{phase:'copying',done:179400000,total:460000000,current:dir+'\\resources\\'+data.split('\\').at(-1)+'\\app.asar'})
        await until('document.querySelector("[aria-label=安装进度]").getAttribute("aria-valuenow")==="39"')
        await save('install-copy')
        finishInstall()
        await until('document.querySelector(".setup-title-lg")?.textContent==="安装完成"')
        await save('install-done')
      }else{
        const check='.setup-check [role=checkbox]'
        assert.equal(await run('document.querySelector("[role=checkbox]").ariaChecked'),'true')
        await click(check)
        await until('document.querySelector(".setup-warn")')
        await save('uninstall-delete')
        await click(check)
        await until('!document.querySelector(".setup-warn")')
        await button('确认卸载')
        await until('document.querySelector("[aria-label=卸载进度]")')
        web.send('uninstaller:progress',{step:'正在移除启动器文件…'})
        await save('uninstall-progress')
      }
    }
  }
  fs.writeFileSync(path.join(out,name+'.json'),JSON.stringify({results,errors},null,2))
  assert(Object.keys(results).length)
  assert.deepEqual(errors,[])
  if(!args.includes('--baseline'))assert.deepEqual(Object.entries(results).filter(([,v])=>v.errors.length),[])
}

module.exports={populate,summary,media,run:runReview}
