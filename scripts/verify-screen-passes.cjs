// Hidden packaged renderer and preload, with the game launch replaced by an IPC fixture.
const assert = require('node:assert/strict')
const {app,BrowserWindow,ipcMain} = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const args = process.argv.slice(process.argv.findIndex(arg => path.resolve(arg) === __filename)+1)
const out = path.resolve(args[0] || 'out')
const profile = fs.mkdtempSync(path.join(os.tmpdir(),'kl-screen-passes-'))
app.setPath('userData',profile)
app.commandLine.appendSwitch('enable-unsafe-swiftshader')
const wait = ms => new Promise(resolve => setTimeout(resolve,ms))

async function main() {
  await app.whenReady()
  const id = 'test.frame'
  const entry = {id:'one',name:'本地测试',updatedAt:'2026-12-03T00:00:00Z',launchMethods:[],linkedLaunchIds:[],
    monitorProcessNames:[],environmentVariables:{},launchEffect:'none',launchWork:id,homeModules:{},wallpapers:[],wallpaperIndex:0,
    wallpaperSettings:{},glass:{brightness:20,material:'blur',opacity:50,blur:12}}
  const pack=require('./fixtures/bundled-extensions.cjs')().find(p=>p.manifest.id==='creators.signal-deck')
  pack.manifest={...pack.manifest,id,name:'窗口截屏测试',works:['launchTransition']}
  pack.parameters=[]
  pack.launchTransition={runtime:'screen-pass',screenPass:'sobel',sweepMs:950}
  const choice={global:null,areas:{},scopes:{},materials:null,ambience:null,click:null,hold:null,pageTransition:null,
    launchTransition:null,disabled:[],params:{},snow:{},independentEffects:true}
  const fixtures={'modules:data':{version:1,instances:{},disabledPacks:[],enabledPacks:[]},'addons:list':[],'apps:list':[entry],
    'ui:getPrefs':{},'runtime:list':[],'linked:list':[],'playtime:totals':{},'launcher:getSettings':{themeAreas:{},themeLocks:{}},
    'themes:list':{packs:[pack],choice,warnings:[],safe:false},'fonts:list':[],'app:version':'3.1.0-beta.3','app:ready':null,
    'app:upgradeFeatures':null,'wallpaper:desktop':null,'dataDir:get':{},'housekeeping:usage':{},'kevinHud:updateLive':null,
    'upgrade:migrationStatus':null,'appUpdate:hostNeeded':false,'appUpdate:status':{},'appUpdate:state':{},
    'update:status':{phase:'idle'},'window:isMaximized':false,'window:activity':true}
  for(const [channel,value] of Object.entries(fixtures)) ipcMain.handle(channel,()=>value)
  const win=new BrowserWindow({width:800,height:520,frame:false,show:false,focusable:false,skipTaskbar:true,
    webPreferences:{preload:path.join(out,'preload/index.js'),sandbox:true,offscreen:true,backgroundThrottling:false}})
  let captures=0,launches=0,commits=0,refuse=false,missing=false,hud=false
  ipcMain.handle('window:captureLaunchFrame',async()=>{
    captures++
    if(missing)return null
    const frame=await win.webContents.capturePage(undefined,{stayHidden:true})
    return 'data:image/jpeg;base64,'+frame.toJPEG(88).toString('base64')
  })
  ipcMain.handle('apps:launch',()=>{
    launches++
    return {ok:!refuse,kevinHudStarted:hud,error:refuse?'测试进程未启动':undefined,pid:null,elevated:false}
  })
  ipcMain.handle('kevinHud:commitLaunch',()=>{commits++;return true})
  const run=js=>win.webContents.executeJavaScript(js)
  win.webContents.on('render-process-gone',(_event,details)=>console.error('renderer exited',details.reason))
  win.webContents.on('console-message',details=>{if(/TypeError|Uncaught/.test(details.message))console.error(details.message)})
  async function until(js,ms=3500){
    const end=Date.now()+ms
    do{if(await run(js))return;await wait(12)}while(Date.now()<end)
    throw Error(js+' | '+await run('document.body.innerText.slice(0,220)'))
  }
  const report={}
  try{
    await win.loadURL('about:blank')
    win.webContents.debugger.attach('1.3')
    console.log('offscreen test ready')
    await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true})
    const click=()=>run('document.querySelector(".start-btn").click();true')
    for(const pass of ['sobel','siphon','prism']){
      pack.launchTransition.screenPass=pass
      hud=pass==='prism'
      await win.loadFile(path.join(out,'renderer/index.html'))
      console.log('loaded',pass)
      await until('!!document.querySelector(".start-btn")')
      await run(`(()=>{const div=document.createElement('div');div.id='edges';div.style.cssText='position:fixed;inset:0;z-index:30;pointer-events:none;background:linear-gradient(90deg,#111 0 29.8%,#fff 30.2% 59.8%,#111 60.2%)';document.body.append(div);return true})()`)
      await wait(160)
      const before=captures,req=launches
      await click()
      await until(`!!document.querySelector('[data-kl-screen-pass="${pass}"] [data-kl-painted]')`,1200)
      await run('document.querySelector("#edges").style.background="#222";true')
      if(pass==='sobel'){
        // A real luminance edge in the captured plate must remain visible after the live DOM changed.
        const end=Date.now()+800
        let edge=0,flat=0
        do{
          const shot=await win.webContents.capturePage(undefined,{stayHidden:true})
          const pixels=shot.toBitmap(),{width,height}=shot.getSize()
          const score=x=>{let sum=0,n=0;for(let y=height*.42|0;y<height*.62;y++){const i=(y*width+x)*4;sum+=Math.max(...pixels.subarray(i,i+3));n++}return sum/n}
          const near=f=>Math.max(...Array.from({length:13},(_,i)=>score(Math.round(width*f)-6+i)))
          edge=Math.max(near(.30),near(.60));flat=Math.max(near(.38),near(.50))
          if(edge>flat+18)break
          await wait(24)
        }while(Date.now()<end)
        assert.ok(edge>flat+18,JSON.stringify({edge,flat}));report.sobelContrast={edge,flat}
      }
      assert.equal(captures-before,1);assert.equal(launches-req,1)
      await until('!document.querySelector("[data-kl-screen-pass]")')
      report[pass]={captures:captures-before,requests:launches-req}
    }
    assert.equal(commits,1);hud=false
    refuse=true;const before=captures;await click()
    await until('document.body.innerText.includes("测试进程未启动") && !document.querySelector("[data-kl-screen-pass]")')
    assert.equal(captures,before+1)
    refuse=false;missing=true;await click()
    await until('!document.querySelector("[data-kl-screen-pass]")')
    assert.equal(captures,before+2)
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]})
    await click();await wait(180);assert.equal(captures,before+2);assert.equal(commits,1)
    report.requests=launches;report.captures=captures;report.hudCommits=commits;report.reducedMotionSkipped=true;report.visible=win.isVisible()
    assert.equal(report.visible,false)
    if(args[1]) fs.writeFileSync(args[1],JSON.stringify(report,null,2))
    console.log(JSON.stringify(report))
  }finally{win.destroy()}
}
main().then(()=>app.quit(),e=>{console.error(e);app.exit(1)})
app.on('quit',()=>{try{fs.rmSync(profile,{recursive:true,force:true})}catch{}})
