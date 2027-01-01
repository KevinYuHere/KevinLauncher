// Run with Electron after building. Hidden-only: one offscreen, non-focusable
// window, generated images and a disposable profile. It opens no visible window,
// starts no launcher main process, requests no UAC, injects no system input and
// takes no host focus. CDP focus emulation marks only this document active so
// focus-gated visuals still run.
const { app, BrowserWindow, ipcMain, protocol } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const zlib = require('node:zlib')
const assert = require('node:assert/strict')

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'kl-ui-check-'))
const out = path.resolve(process.argv[2] || path.join(__dirname, '../out'))
app.setPath('userData', temp)
app.setPath('crashDumps', path.join(temp, 'crashes'))
app.disableHardwareAcceleration()
protocol.registerSchemesAsPrivileged([{ scheme: 'kevin-media', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }])

function png(width, height, white) {
  function chunk(name, bytes) {
    const chunk = Buffer.alloc(bytes.length + 12)
    chunk.writeUInt32BE(bytes.length)
    chunk.write(name, 4)
    bytes.copy(chunk, 8)
    chunk.writeUInt32BE(zlib.crc32(chunk.subarray(4, -4)), chunk.length - 4)
    return chunk
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header[8] = 1
  const stride = Math.ceil(width / 8) + 1
  const raster = Buffer.alloc(stride * height, white ? 255 : 0x55)
  for (let y = 0; y < height; y++) raster[y * stride] = 0
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'), chunk('IHDR',header), chunk('IDAT',zlib.deflateSync(raster)), chunk('IEND',Buffer.alloc(0))])
}

async function verify() {
  await app.whenReady()
  const images = new Map([['8K.png',png(7680,4320,true)], ['16K.png',png(15360,8640,false)]])
  const reads = {}
  protocol.handle('kevin-media', request => {
    const key = new URL(request.url).pathname.slice(1)
    if (images.has(key)) reads[key] = (reads[key] || 0) + 1
    return new Response(images.get(key) || null, { status: images.has(key) ? 200 : 404,
      headers: { 'Content-Type': 'image/png', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' } })
  })
  const apps = ['8K', '16K','missing'].map(name => ({
    name, id:name, launchMethods:[], linkedLaunchIds: [], monitorProcessNames: [], environmentVariables:{},
    homeModules:{}, launchEffect:'none', autoTheme:false, backgroundBlur:0, backgroundDim:0,
    wallpapers:[{id:name,file:name+'.png',name}], wallpaperIndex:0, wallpaperSettings:{},
    glass:{material:'blur',brightness:40,blur:8}
  }))
  const settings = {themeAreas:{},themeLocks:{},sidebarMaterial:false,updateChannel:'stable',downloadLimitMbps:0}
  const answers = {
    'themes:list':{packs:require('./fixtures/bundled-extensions.cjs')(),warnings:[],safe:false,choice:{global:null,areas:{},scopes:{},materials:'official.classics/astral',ambience:'off',click:'mitia',hold:'mitia',pageTransition:'starsnow',launchTransition:'gravity',disabled:[],params:{}}},
    'modules:data':{version:1,instances:{},disabledPacks:[],enabledPacks:[]},'addons:list':[], 'ui:getPrefs':{},'apps:list':apps,'runtime:list':[], 'linked:list':[],
    'boot:discoveryStatus':{active:false,phase:'inactive'}, 'modules:context':undefined, 'upgrade:migrationStatus':null,
    'playtime:totals':{},'launcher:getSettings':settings,'fonts:list':[],'app:version':'trial','app:ready':null,
    // Hidden fixture: no visible main window, so the contract result is "no intro".
    'app:upgradeFeatures':null,
    'wallpaper:desktop':null,'dataDir:get':{},'housekeeping:usage':{},'appUpdate:hostNeeded':false,'appUpdate:status':{},
    'update:status':{phase:'idle'},'appUpdate:state':{phase:'idle'},'window:isMaximized':false,
    'window:activity':true
  }
  for (const [channel,value] of Object.entries(answers)) ipcMain.handle(channel,()=>value)
  ipcMain.handle('themes:choose',(event,patch)=>{
    Object.assign(answers['themes:list'].choice,patch)
    if (patch.click) answers['themes:list'].choice.hold = patch.click
    event.sender.send('themes:changed')
    return answers['themes:list']
  })
  ipcMain.handle('apps:update',(event,id,patch)=>{
    const entry = apps.find(item => item.id === id)
    assert.ok(entry)
    assert.ok(Object.keys(patch).every(key => key === 'launchWork'))
    Object.assign(entry, patch)
    event.sender.send('apps:changed')
    return entry
  })
  ipcMain.handle('launcher:setBehavior',(event,patch)=>{
    Object.assign(settings,patch)
    event.sender.send('launcher:changed')
    return settings
  })
  const win = new BrowserWindow({width:1000,height:660,show:false,focusable:false,skipTaskbar:true,
    webPreferences:{preload:path.join(out,'preload/index.js'),sandbox:true,offscreen:true,backgroundThrottling:false}})
  const run = src => win.webContents.executeJavaScript(src)
  win.webContents.on('console-message',details => {
    if (details.level === 'error') console.error('renderer:',details.message)
  })
  // The renderer pauses continuous visuals unless the document is visible and
  // focused. The offscreen window is not focusable and is not reliably reported
  // as active, so emulate focus/activity for this document only through CDP.
  // This does not show the window or touch host focus; it follows navigations.
  await win.loadURL('about:blank')
  win.webContents.debugger.attach('1.3')
  await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true})
  await win.loadFile(path.join(out,'renderer/index.html'))
  async function until(condition, label, timeout=20000) {
    const until = Date.now()+timeout
    while(Date.now()<until) {
      if(await run(condition))return
      await new Promise(r=>setTimeout(r,25))
    }
    throw new Error('Timed out: '+ label+' '+JSON.stringify(await run("({body:document.body.innerText.slice(0,240),perf:window.__klPerf?.slice(-8),imgs:[...document.images].map(i=>[i.className,i.naturalWidth])})")))
  }
  await until('document.hasFocus() && !document.hidden','emulated active document')
  const active = "document.querySelector('img.bg-layer')"
  const ready = active+"?.complete && "+active+"?.naturalWidth > 0"
  await until(ready,'first wallpaper')
  const first = await run(active+'.src')
  const firstWidth = await run(active+'.naturalWidth')
  assert.ok(first.startsWith('blob:') && firstWidth <= 1200)

  // Regression for the full-window grey flash: a page switch may animate the
  // stage, but never `.app-anim` (whichever fixed rail/topbar and glass
  // backdrop surfaces it contains) or a counter-animation on those layers.
  await run(`(() => {
    const watched = new Map([
      [document.querySelector('.app-anim'), 'app-anim'],
      [document.querySelector('.stage'), 'stage'],
      [document.querySelector('.rail'), 'rail'],
      [document.querySelector('.topbar'), 'topbar'],
      [document.querySelector('.bg-layer'), 'wallpaper'],
      [document.querySelector('.bg-scrim'), 'scrim']
    ])
    window.__klNavStarts = []
    document.addEventListener('animationstart', event => {
      const node = watched.get(event.target)
      if (node && !event.pseudoElement) {
        window.__klNavStarts.push({ node, animation: event.animationName })
      }
    })
  })()`)
  await run("document.querySelector('.rail-item[aria-label=设置]').click()")
  await until("document.querySelector('.stage .page-title')?.textContent === '设置'", 'settings page')
  await run("document.querySelector('.rail-item[aria-label=主页]').click()")
  await until("!!document.querySelector('.stage .home')", 'home after page switch')
  await until("window.__klNavStarts.some(entry => entry.node === 'stage')", 'default page slide')
  await new Promise(r => setTimeout(r, 400))
  const navStarts = await run('window.__klNavStarts')
  assert.deepEqual(
    [...new Set(navStarts.map(({ node, animation }) => node + ':' + animation))],
    ['stage:appIn'],
    'only the stage may animate during a page switch'
  )
  assert.deepEqual(
    await run(`({
      root: getComputedStyle(document.querySelector('.app-anim')).animationName,
      stage: getComputedStyle(document.querySelector('.stage')).animationName,
      rail: getComputedStyle(document.querySelector('.rail')).animationName,
      topbar: getComputedStyle(document.querySelector('.topbar')).animationName,
      wallpaper: getComputedStyle(document.querySelector('.bg-layer')).animationName,
      scrim: getComputedStyle(document.querySelector('.bg-scrim')).animationName
    })`),
    { root: 'none', stage: 'appIn', rail: 'none', topbar: 'none', wallpaper: 'none', scrim: 'none' }
  )

  const select = index => run("document.querySelectorAll('.game-chip')["+index+"].click()")
  const paint = { frames: 0, black: 0 }
  function inspectFrame(_event, _dirty, frame) {
    const pixels = frame.resize({ width: 48, height: 32 }).toBitmap()
    if (pixels.length === 0) return
    paint.frames++
    const visible = pixels.some((value, index) => index % 4 !== 3 && value > 12)
    if (!visible) paint.black++
  }
  win.webContents.on('paint', inspectFrame)
  await run(`window.__klFrameTimes = []
    window.__klSampleFrames = true
    requestAnimationFrame(function sample(time) {
      window.__klFrameTimes.push(time)
      if (window.__klSampleFrames) requestAnimationFrame(sample)
    })`)
  const switchAt = Date.now()
  await select(1)
  await until(ready+' && '+active+'.src !== '+JSON.stringify(first),'cold 16K')
  const second = await run(active+'.src')
  assert.ok(second.startsWith('blob:') && await run(active+'.naturalWidth') <= 1200)
  const cold = Date.now()-switchAt
  const frameTimes = await run('window.__klSampleFrames = false; window.__klFrameTimes.slice()')
  const gaps = frameTimes.slice(1).map((time, index) => time - frameTimes[index])
  const coldFrames = { count: frameTimes.length, maxGapMs: gaps.length ? Math.round(Math.max(...gaps)) : null }
  await select(2)
  await new Promise(r=>setTimeout(r,300))
  assert.equal(await run(active+'.src'),second)
  const warmAt=Date.now()
  await select(0)
  await until(active+'.src === '+JSON.stringify(first),'warm 8K')
  const warm=Date.now()-warmAt
  win.webContents.removeListener('paint', inspectFrame)
  assert.ok(paint.frames > 0, 'offscreen compositor returned no wallpaper frames')
  assert.equal(paint.black, 0, 'an entirely black frame appeared during switching')
  assert.deepEqual(reads,{'8K.png':1,'16K.png':1})

  const click = async(text,selector='button')=>{
    const find="[...document.querySelectorAll("+JSON.stringify(selector)+")].find(b=>b.textContent.trim()==="+JSON.stringify(text)+")"
    await until('!!'+find,text)
    await run(find+'.click()')
  }
  async function openBulk() {
    await run("document.querySelector('.rail-item[aria-label=外观]').click()")
    await click('启动器外观')
    await until("!!document.querySelector('[aria-label=整体主题]')",'overall theme')
  }
  const picker="document.querySelector('[aria-label=整体主题] .select-value')"
  await openBulk()
  assert.equal(await run(picker+'.textContent'),'启动器默认')
  for (const [id,label] of [['starsnow','霆骇列律'],['mitia','星轨手记']]) {
    await run(picker+'.parentElement.click()')
    await click(label,'.select-option')
    await until("document.documentElement.dataset.specialTransition === "+JSON.stringify(id),'applied theme')
    await run("document.querySelector('[aria-label=点击与长按特效]').click()")
    await click(id === 'mitia' ? '星芒轨迹' : '霜晶迸发', '.select-option')
    await until("!document.querySelector('button[aria-label=预览启动器长按特效]')?.disabled && document.querySelector('[aria-label=点击与长按特效]').textContent.includes("+JSON.stringify(id === 'mitia' ? '星芒轨迹' : '霜晶迸发')+")",'selected click effect')
    await run("document.querySelector('button[aria-label=预览启动器长按特效]').click()")
    const hold = id === 'mitia' ? '.mitia-hold-star' : '.theme-click-shard'
    await until("!!document.querySelector("+JSON.stringify(hold)+")",'held theme artwork '+id)
    await click('应用外观')
    await run("document.querySelector('[aria-label=启动特效]').click()")
    await click(id === 'mitia' ? '星轨坍缩' : '星屑碎裂', '.select-option')
    await until("!!document.querySelector('button[data-preview-effect]:enabled:not([aria-busy=true])')",'ready launch preview')
    await run("document.querySelector('button[data-preview-effect]').click()")
    const launch = id === 'mitia' ? '.mitia-nova' : '.launch-burst'
    await until("!!document.querySelector("+JSON.stringify(launch)+")",'native launch preview '+id)
    await until("!document.querySelector("+JSON.stringify(launch)+")",'native preview completion '+id)
    await click('返回主页')
    await until("!!document.querySelector('.stage .home')",'home')
    // A sweep must be generated after a real stage slide on the next game switch.
    await run(`window.__slide = []
      document.querySelectorAll('.theme-text-sweep').forEach(node => node.remove())
      document.querySelector('.stage').addEventListener('animationend', event => {
        if (event.target === event.currentTarget) window.__slide.push(event.animationName)
      })`)
    await select(id === 'starsnow' ? 1 : 0)
    const slide = id === 'starsnow' ? 'sn-page-in' : 'mt-page-in'
    await until("window.__slide.includes("+JSON.stringify(slide)+") && !!document.querySelector('.theme-text-sweep')",'slide then sweep: '+id)
    await openBulk()
    assert.equal(await run(picker+'.textContent'),label)
  }
  await win.loadFile(path.join(out,'renderer/index.html'))
  await until(ready,'persistent wallpaper after reload')
  assert.deepEqual(reads,{'8K.png':1,'16K.png':1})
  // The launcher's appearance tools must remain available with an empty library.
  apps.splice(0)
  win.webContents.send('apps:changed')
  await until("!!document.querySelector('.stage .welcome')",'empty library')
  await run("document.querySelector('.rail-item[aria-label=外观]').click()")
  await until("!!document.querySelector('[data-appearance-section=launcher]')",'launcher appearance')
  await run("document.querySelector('.rail-item[aria-label=高级功能]').click()")
  await click('扩展管理')
  await until("[...document.querySelectorAll('button')].some(b => b.innerText.trim() === '导入扩展包')",'import with no apps')
  await run("document.querySelector('.rail-item[aria-label=外观]').click()")
  await until("!!document.querySelector('[aria-label=整体主题]')",'empty library appearance')
  assert.equal(await run("document.documentElement.dataset.material"), 'blur')
  assert.equal(await run("document.querySelector('.appearance-mix').innerText.includes('全局材质与动效')"), false)
  await click('选择区域主题')
  await run(`window.__previewSwept=false;window.__previewSlides=[];
    new MutationObserver((records,observer) => {
      if(document.querySelector('.appearance-effect-preview[data-preview-page=mitia] .theme-text-sweep')) {
        window.__previewSwept=true; observer.disconnect()
      }
    }).observe(document.body,{subtree:true,childList:true});
    document.addEventListener('animationend', event => {
      if(event.target.matches('.appearance-effect-preview')) {
        const span=event.target.firstElementChild, box=span.getBoundingClientRect()
        window.__previewSlides.push([event.animationName,event.pseudoElement,box.toJSON(),span.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}),
          !!span.closest('[aria-hidden="true"]'),innerHeight,event.target.className])
      }
    });document.querySelector('button[aria-label=预览切页转场]').click()`)
  await until("window.__previewSlides.some(([name]) => name === 'mt-page-in')",'native preview animation')
  await until('window.__previewSwept','native page slide and sweep preview '+JSON.stringify(await run('window.__previewSlides')))
  assert.equal(win.isVisible(),false)
  console.log(JSON.stringify({firstWidth,reads,cold16kMs:cold,coldFrames,warmSwitchMs:warm,paint,persistentCache:true,themes:['starsnow','mitia'],hidden:true}))
  win.destroy()
}

verify().then(()=>app.exit(0), error=>{console.error(error);app.exit(1)})
app.on('quit',()=>{
  const target=path.resolve(temp)
  if(path.dirname(target)===path.resolve(os.tmpdir()) && path.basename(target).startsWith('kl-ui-check-')) {
    try { fs.rmSync(target,{recursive:true,force:true}) } catch { /* Chromium can still own a cache handle. */ }
  }
})
