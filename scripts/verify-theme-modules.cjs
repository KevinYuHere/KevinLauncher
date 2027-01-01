// Run with Electron against a built launcher. All user data and game records are temporary.
const {app,BrowserWindow,ipcMain,dialog} = require('electron')
const {build} = require('esbuild')
const {Module} = require('node:module')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const root = path.resolve(__dirname,'..'), output = path.resolve(process.argv[2] || path.join(root,'out'))
const temporary = fs.mkdtempSync(path.join(os.tmpdir(),'kl-module-verify-'))
app.setPath('userData',temporary)
app.disableHardwareAcceleration()
const delay = ms => new Promise(r=>setTimeout(r,ms))

async function fixture() {
  // Use the production registry, IPC guards, state writer and floating window factory.
  const source = await build({stdin:{contents:[
    "export {AppStore} from './src/main/services/appStore'",
    "export {normalizeLauncherConfig} from './src/main/services/configValidation'",
    "export {registerThemeModulesIpc} from './src/main/ipc/themeModules'",
    "export {registerThemeIpc} from './src/main/ipc/appearance'",
    "export {readThemeArchive} from './src/main/services/settingsBackupArchive'",
    "export {bindWindowRole} from './src/main/services/windowRole'",
    "export {zipTheme} from './src/main/services/themeRegistry'"
  ].join('\n'),resolveDir:root},bundle:true,platform:'node',format:'cjs',write:false,external:['electron'],
    alias:{'@shared':path.join(root,'src/shared')},plugins:[{name:'fixture',setup(b){
      b.onResolve({filter:/^\.\/context$/},()=>({path:'broadcast',namespace:'fixture'}))
      b.onResolve({filter:/\?asset$/},args=>({path:path.resolve(args.resolveDir,args.path.replace(/\?asset$/,'')),namespace:'asset'}))
      b.onLoad({filter:/.*/,namespace:'asset'},args=>({contents:'export default '+JSON.stringify(args.path)}))
      b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:
        "export function broadcast(channel){for(const w of require('electron').BrowserWindow.getAllWindows())w.webContents.send(channel)}",resolveDir:root}))
    }}]})
  const filename = path.join(output,'main','test-module.cjs')
  const bundle = new Module(filename,module)
  bundle.filename=filename
  const runtime = require('electron')
  const fixtureWindows = new Proxy(BrowserWindow, {
    construct(_target, [options]) {
      const win = new BrowserWindow({...options, show:false, focusable:false, alwaysOnTop:false, skipTaskbar:true,
        webPreferences:{...options.webPreferences,offscreen:true,backgroundThrottling:false}})
      for (const action of ['show','showInactive','focus','restore']) win[action] = () => {}
      return win
    }
  })
  const isolated = new Proxy(runtime, {get(target,key) {
    return key === 'BrowserWindow' ? fixtureWindows : Reflect.get(target,key)
  }})
  bundle.require = key => key === 'electron' ? isolated : require(key)
  bundle._compile(source.outputFiles[0].text,filename)
  return bundle.exports
}
async function verify() {
  await app.whenReady()
  const api=await fixture()
  api.registerThemeModulesIpc()
  api.registerThemeIpc()
  let chosenArchive=path.join(temporary,'work.kltheme')
  dialog.showSaveDialog=async()=>({canceled:false,filePath:chosenArchive})
  dialog.showOpenDialog=async()=>({canceled:false,filePaths:[chosenArchive]})
  // The renderer and the real module IPC must operate on the same temporary app.
  const entry=api.normalizeLauncherConfig({apps:[{id:'demo',name:'演示'}]}).apps[0]
  await api.AppStore.mutate(config=>{config.apps.push(entry)})
  const replies={'apps:list':[entry],
    'boot:discoveryStatus':{active:false,phase:'inactive'},'upgrade:migrationStatus':null,'addons:list':[],'ui:getPrefs':{},
    'runtime:list':[],'linked:list':[],'playtime:totals':{},'fonts:list':[],'app:version':'3.0.0','app:ready':null,
    'app:upgradeFeatures':null,'wallpaper:desktop':null,'launcher:getSettings':{themeAreas:{},themeLocks:{}},
    'dataDir:get':{},'housekeeping:usage':{},'appUpdate:status':{},'appUpdate:state':{phase:'idle'},
    'window:isMaximized':false,'window:activity':true,'apps:setHomeModule':null,'update:status':{phase:'idle'},'appUpdate:hostNeeded':false,
    'playtime:summary':{daily:[],totalSec:0,todaySec:0,weekSec:0,monthSec:0}}
  for(const [channel,result] of Object.entries(replies)) ipcMain.handle(channel,()=>result)
  ipcMain.handle('window:close',e=>BrowserWindow.fromWebContents(e.sender)?.close())
  const win = new BrowserWindow({width:950,height:680,show:false,skipTaskbar:true,webPreferences:{
    preload:path.join(output,'preload/index.js'),sandbox:true,offscreen:true,backgroundThrottling:false}})
  const run=(w,s)=>w.webContents.executeJavaScript(s)
  async function until(w,expression) {
    const limit=Date.now()+10000
    do {try{if(await run(w,expression))return}catch{} await delay(40)}while(Date.now()<limit)
    throw Error(expression+' — '+await run(w,'document.body.innerText.slice(0,850)'))
  }
  const el=selector=>'document.querySelector('+JSON.stringify(selector)+')'
  async function click(w,selector){const q=el(selector);await until(w,q);await run(w,q+'.click()')}
  async function button(w,label){const q='[...document.querySelectorAll("button")].find(b=>b.innerText.trim()==='+JSON.stringify(label)+')';await until(w,q);await run(w,q+'.click()')}
  const target=id=>'[data-appearance-target="'+id+'"]'
  const count=target('module.focus.count')+' output'
  const data=()=>JSON.parse(fs.readFileSync(path.join(temporary,'theme-modules.json'),'utf8'))
  await win.loadURL(api.bindWindowRole(win.webContents,'app').href)
  await click(win,'button[aria-label="高级功能"]')
  await button(win,'扩展管理')
  const timerArchive=path.join(root,'theme-sdk/examples/creators.timer.kltheme')
  for (const archive of [timerArchive, path.join(root,'theme-sdk/examples/creators.fieldnotes.kltheme')]) {
    chosenArchive=archive
    await button(win,'导入扩展包')
    await until(win,el('[data-extension-id="'+path.basename(archive,'.kltheme')+'"]'))
  }
  await click(win,'button[aria-label="主页"]')
  await click(win,target('module.focus.mark'))
  await until(win,el(count)+'.textContent==="1"')
  await click(win,target('module.focus.toggle'))
  const grip=target('module.focus')+' .ll-grip'
  await until(win,el(grip))
  await run(win,el(grip)+'.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowRight",bubbles:true}))')
  await until(win,'window.api.moduleData().then(s=>!!s.instances["creators.timer/focus"].position)')
  const position=data().instances['creators.timer/focus'].position
  await run(win,'window.api.themeChoose({global:"mitia"}).then(()=>true)')
  await until(win,el(count)+'.textContent==="1"')
  assert.deepEqual(data().instances['creators.timer/focus'].position,position)
  await click(win,'button[aria-label="使用时长"]')
  await until(win,el('[data-extension-mount="playtime"] '+count)+'.textContent==="1"')
  await click(win,'button[aria-label="高级功能"]')
  await button(win,'模块管理')
  await button(win,'打开页面')
  await until(win,el(target('page.creators.timer.focus')+' '+count)+'.textContent==="1"')
  await button(win,'返回模块管理')
  await button(win,'打开悬浮窗')
  let floating
  for(let i=0;i<160&&!floating;i++){floating=BrowserWindow.getAllWindows().find(w=>w!==win);await delay(25)}
  assert.ok(floating)
  await click(floating,target('module.focus.mark'))
  await until(floating,el(count)+'.textContent==="2"')
  await click(win,'button[aria-label="主页"]')
  await until(win,el(count)+'.textContent==="2"')
  await until(win,el(target('module.focus.elapsed')+' output')+'.textContent!=="00:00:00"')
  await click(floating,target('module.focus.toggle'))
  await until(win,'window.api.moduleData().then(d=>!d.instances["creators.timer/focus"].started.elapsed)')
  const rejected = await run(floating,'window.api.moduleEdit({type:"act",pack:"creators.fieldnotes",module:"caption",element:"record"}).then(()=>false,()=>true)')
  assert.equal(rejected,true)
  // Replacing / removing the original native module and moving it must be reversible.
  const sourceFiles=await api.readThemeArchive(timerArchive)
  async function applyPatch(patch) {
    if (patch) sourceFiles.set('patches/native.json',Buffer.from(JSON.stringify(patch)))
    else sourceFiles.delete('patches/native.json')
    chosenArchive=path.join(temporary,'work.kltheme')
    fs.writeFileSync(chosenArchive,api.zipTheme(sourceFiles))
    await run(win,'window.api.themeInstall().then(()=>true)')
  }
  await applyPatch({target:'home.info',op:'before',module:'focus'})
  await until(win,el(target('home.info'))+'.previousElementSibling?.matches(\'[data-extension-mount="native"]\')')
  await applyPatch({target:'home.info',op:'replace',module:'focus'})
  await until(win,el(target('home.info'))+'.hasAttribute("data-extension-hidden")')
  assert.ok(await run(win,el('[data-extension-mount="native"] '+count)+'.textContent==="2"'))
  await applyPatch({target:'home.info',op:'remove'})
  await until(win,el(target('home.info'))+'.hasAttribute("data-extension-hidden") && !'+el('[data-extension-mount="native"]'))
  await applyPatch({target:'home.info',op:'move',destination:'home.launch'})
  await until(win,el(target('home.info'))+'.matches(":popover-open")')
  await until(win,'(()=>{const a='+el(target('home.info'))+'.getBoundingClientRect(),b='+el('[data-extension-mount="native"]')+'.getBoundingClientRect(),c='+el(target('home.launch'))+'.getBoundingClientRect();return Math.abs(a.x-b.x)<1&&Math.abs(a.y-b.y)<1&&a.width>0&&a.bottom<=c.top+1})()')
  await applyPatch(null)
  await until(win,'!'+el(target('home.info'))+'.hasAttribute("popover")')
  await run(win,'window.api.moduleEdit({type:"pack",pack:"creators.timer",enabled:false})')
  await until(win,'!'+el(target('module.focus')))
  for(let i=0;i<60&&!floating.isDestroyed();i++)await delay(30)
  assert.equal(floating.isDestroyed(),true)
  assert.equal(data().instances['creators.timer/focus'].values.count,2)
  await click(win,'button[aria-label="高级功能"]')
  await button(win,'扩展管理')
  chosenArchive=timerArchive
  const installed=path.join(temporary,'theme-packs','creators.timer.kltheme')
  for(let i=0;i<100&&!fs.existsSync(installed);i++)await delay(30)
  const expected=await api.readThemeArchive(chosenArchive)
  assert.deepEqual(await api.readThemeArchive(installed), expected)
  chosenArchive=path.join(temporary,'exported.kltheme')
  assert.equal(await run(win,'window.api.themeExport("creators.timer")'),true)
  assert.deepEqual(await api.readThemeArchive(chosenArchive), expected)
  win.destroy()
  console.log('Verified native routing and patch geometry, cross-window timer and state, external package installation and source-preserving export.')
}
verify().then(()=>app.exit(0),error=>{console.error(error);app.exit(1)})
