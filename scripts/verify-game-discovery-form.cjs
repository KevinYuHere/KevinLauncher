// Run with Electron against a built preload/renderer. All IPC, paths and volume results are fixtures.
const { app, BrowserWindow, ipcMain } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const output = path.resolve(process.argv[2] || path.join(__dirname, '../out'))
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'kl-discovery-form-'))
app.setPath('userData', temp)
app.disableHardwareAcceleration()
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const addons = [{ id:'petitplanet', name:'星布谷地' }, { id:'genshin', name:'原神' }, { id:'nte', name:'异环' }]
const bundle = { choice:{global:null,areas:{},disabled:[],scopes:{},params:{}}, packs:[],safe:false,quarantined:[],warnings:[] }
const fixtures = {
  'apps:list':[], 'addons:list':addons, 'ui:getPrefs':{}, 'runtime:list':[], 'linked:list':[], 'playtime:totals':{},
  'fonts:list':[], 'app:version':'3.1.0', 'app:ready':null, 'app:upgradeFeatures':null, 'upgrade:migrationStatus':null,
  'themes:list':bundle, 'modules:data':{disabledPacks:[],instances:{}}, 'wallpaper:desktop':null,
  'launcher:getSettings':{themeAreas:{},themeLocks:{}}, 'window:isMaximized':false, 'window:activity':true,
  'dataDir:get':{}, 'housekeeping:usage':{}, 'update:status':{phase:'idle'},
  'appUpdate:status':{}, 'appUpdate:state':{phase:'idle'}, 'appUpdate:hostNeeded':false
}
const scans = []
const cancelled = []
const added = []
const picked = 'X:\\手工选择\\个人入口.bat'
const rootFor = suffix => 'Y:\\未登记的目录\\' + suffix
function candidate(game, suffix, executable) {
  const installDirectory = rootFor(suffix)
  return {
    game, name:addons.find(item => item.id === game).name, installDirectory,
    executablePath:path.join(installDirectory, executable), executableName:executable,
    marker:'fixture markers', source:'volume', alreadyAdded:false,
    suggestedScreenshotDirectory:game === 'petitplanet' ? path.join(installDirectory,'PhotoAlbum') : null,
    monitorProcessNames:[executable]
  }
}
async function main() {
  await app.whenReady()
  for (const [channel,value] of Object.entries(fixtures)) ipcMain.handle(channel, () => value)
  ipcMain.handle('gameDiscovery:scan', (_event,request) => new Promise((resolve,reject) => {
    assert.ok(['quick','deep'].includes(request.mode))
    scans.push({request, resolve: candidates => resolve({mode:request.mode, candidates,warnings:[],scannedAt:new Date().toISOString(),
      ...(request.mode === 'deep' && {coverage:{complete:true,roots:['Y:\\'],issues:[],issueCount:0}})}), reject})
  }))
  ipcMain.handle('gameDiscovery:cancel', (_event,id) => { cancelled.push(id) })
  ipcMain.handle('apps:add', (_event,input) => { added.push(input); return {id:'created'} })
  ipcMain.handle('dialog:pickExecutable', () => picked)
  const window = new BrowserWindow({ width:700, height:600, frame:false,show:false,focusable:false,skipTaskbar:true,
    webPreferences:{preload:path.join(output,'preload/index.js'),offscreen:true,sandbox:true,backgroundThrottling:false} })
  const run = script => window.webContents.executeJavaScript(script)
  async function until(predicate, description) {
    for (let i=0;i<180;i++) { if (await predicate()) return; await wait(40) }
    throw new Error(description + ': ' + await run('document.body.innerText.slice(0,800)'))
  }
  const element = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
  const btn = (name,scope='document') => '[...'+scope+'.querySelectorAll("button")].find(el=>el.innerText.trim()==='+JSON.stringify(name)+')'
  const click = async expression => {
    await until(() => run('!!('+expression+')'), expression)
    await run('('+expression+').click()')
  }
  async function choose(label, text) {
    await click(element('button[aria-label="'+label+'"]'))
    const option = '[...document.querySelectorAll("[role=option]")].find(el=>el.textContent==='+JSON.stringify(text)+')'
    await click(option)
    await until(()=>run('!document.querySelector("[role=listbox]")'),'menu dismissed')
  }
  const contains = text => run('document.querySelector("[role=dialog]").innerText.includes('+JSON.stringify(text)+')')
  async function scanAt(index) {
    await until(()=>scans.length > index, 'scan '+index)
    return scans[index]
  }
  await window.loadFile(path.join(output,'renderer/index.html'))
  await click(btn('添加应用'))
  const names = async () => run('[...document.querySelectorAll("[role=dialog] .inline-edit-text")].map(el=>el.textContent)')
  await choose('绑定游戏模块','星布谷地')
  const first = await scanAt(0)
  const petit = candidate('petitplanet','星布谷地副本','PetitPlanet.exe')
  petit.source = 'registry'
  first.resolve([petit])
  await until(()=>contains(petit.executablePath),'autofilled launch file')
  assert.ok((await names()).includes('星布谷地'))
  assert.ok(await contains(petit.suggestedScreenshotDirectory))
  assert.deepEqual(scans.map(s => s.request.mode), ['quick'])
  const dialog = 'document.querySelector("[role=dialog]")'
  assert.equal(await run('('+btn('添加应用',dialog)+').disabled'),false)
  assert.equal(added.length,0)
  // Manually change the launch target. It must survive later module and installation changes.
  await click(element('.launch-editor .path-field'))
  await until(()=>contains(picked),'manual launch entry')
  await choose('绑定游戏模块','原神')
  const old = await scanAt(1)
  await choose('绑定游戏模块','异环')
  const current = await scanAt(2)
  await until(()=>cancelled.includes(old.request.requestId),'previous request cancelled')
  old.resolve([candidate('genshin','过期回复','YuanShen.exe')])
  const a = candidate('nte','异环的副本甲','HTGame.exe')
  const b = candidate('nte','异环的副本乙','HTGame.exe')
  a.source = 'registry'
  current.resolve([a])
  await until(()=>contains(a.installDirectory),'quick copy filled')
  assert.deepEqual(scans.map(s => s.request.mode), ['quick','quick','quick'])
  await click(btn('深度查找',dialog))
  const deep = await scanAt(3)
  assert.equal(deep.request.mode,'deep')
  deep.resolve([a,b])
  await until(()=>contains('找到 2 份安装'),'multiple installation selector')
  assert.ok(!(await names()).includes('原神'))
  assert.ok(await contains(picked))
  assert.ok(!await contains(petit.suggestedScreenshotDirectory))
  assert.ok(!await contains(b.installDirectory))
  await choose('安装副本',b.installDirectory)
  await until(()=>contains(b.installDirectory),'selected copy filled')
  assert.ok(await contains(picked))
  assert.ok((await names()).includes('异环'))
  const geometry = await run(`(() => {
    const rect = document.querySelector('.modal-body').getBoundingClientRect()
    return [...document.querySelectorAll('.modal .settings-action button')].filter(el=>{
      const box=el.getBoundingClientRect()
      return box.width && (box.left<rect.left-1 || box.right>rect.right+1)
    }).map(el=>el.textContent)
  })()`)
  assert.deepEqual(geometry,[])
  assert.equal(added.length,0)
  await click(btn('添加应用','document.querySelector("[role=dialog]")'))
  await until(()=>added.length===1,'explicit add')
  assert.equal(added[0].gameDirectory,b.installDirectory)
  assert.equal(added[0].launchMethods[0].targetPath,picked)
  assert.equal(added[0].addonId,'nte')
  await click(btn('添加应用'))
  await choose('绑定游戏模块','原神')
  const failed = await scanAt(4)
  failed.reject(new Error('测试：设备离线'))
  await until(()=>contains('查找失败'),'recoverable scan failure')
  await click(btn('快速刷新',dialog))
  const retry = await scanAt(5)
  assert.equal(retry.request.refresh,true)
  assert.equal(retry.request.mode,'quick')
  retry.resolve([])
  await until(()=>contains('安装记录和常见位置中没有找到'),'empty quick lookup')
  await click(btn('深度查找',dialog))
  const stopped = await scanAt(6)
  await click(btn('取消深度查找',dialog))
  await until(()=>cancelled.includes(stopped.request.requestId),'deep lookup cancelled')
  stopped.resolve([candidate('genshin','迟到的回复','YuanShen.exe')])
  await until(()=>contains('安装记录和常见位置中没有找到'),'cancel restored quick result')
  await click(btn('深度查找',dialog))
  const manual = await scanAt(7)
  await click(btn('继续手动填写',dialog))
  await until(()=>cancelled.includes(manual.request.requestId),'manual mode cancelled scan')
  manual.resolve([candidate('genshin','迟到的回复','YuanShen.exe')])
  assert.ok(await contains('已切换到手动填写'))
  assert.equal(added.length,1)
  await click(btn('取消',dialog))
  await until(()=>run('!document.querySelector("[role=dialog]")'),'close form')
  await click(btn('快速查找'))
  const welcome = await scanAt(8)
  assert.equal(welcome.request.mode,'quick')
  welcome.resolve([petit])
  await until(()=>run('!!document.querySelector(".game-discovery-item")'),'welcome quick result ready')
  assert.equal(await run('!!document.querySelector(".game-discovery details")'),false)
  await click(element('.game-discovery-item [role=checkbox]'))
  await click(element('.game-discovery-confirm [role=checkbox]'))
  await click(btn('添加所选（1）'))
  await until(()=>added.length===2,'quick result added directly')
  assert.equal(added[1].gameDirectory,petit.installDirectory)
  assert.equal(scans.length,9)

  const existing = {id:'existing',name:'已有应用',addonId:null,launchMethods:[],linkedLaunchIds:[],wallpapers:[],
    wallpaperIndex:0,wallpaperSettings:{},monitorProcessNames:[],environmentVariables:{},glass:{material:'blur'},homeModules:{}}
  ipcMain.removeHandler('apps:list')
  ipcMain.handle('apps:list',()=>[existing])
  const stored = {mode:'quick',candidates:[],warnings:[],scannedAt:new Date().toISOString()}
  ipcMain.removeHandler('upgrade:migrationStatus')
  ipcMain.handle('upgrade:migrationStatus',()=>({active:false,operations:[{id:'discover-games',phase:'done',attempts:1,message:'快速查找完成',result:stored}]}))
  await window.loadFile(path.join(output,'renderer/index.html'))
  await click(element('button.game-add'))
  await choose('绑定游戏模块','原神')
  const existingForm = await scanAt(9)
  existingForm.resolve([])
  await until(()=>contains('安装记录和常见位置中没有找到'),'existing app add form lookup')
  assert.equal(await run('('+btn('深度查找',dialog)+').disabled'),false)
  await click(btn('取消',dialog))
  await until(()=>run('!document.querySelector("[role=dialog]")'),'close existing app form')
  await click(element('button[aria-label="设置"]'))
  await click(btn('启动器设置'))
  await click(btn('查看结果'))
  await until(()=>run('!!document.querySelector(".game-discovery-empty")'),'empty upgrade review reachable')
  await click(btn('深度查找'))
  const upgradeDeep = await scanAt(10)
  assert.equal(upgradeDeep.request.mode,'deep')
  upgradeDeep.resolve([petit])
  await until(()=>run('!!document.querySelector(".game-discovery details")'),'deep coverage shown')
  window.destroy()
  console.log('Verified quick lookup and add, explicit deep lookup, cancellation, manual overrides, multi-copy choice and zero-result upgrade review with existing apps in a hidden Electron window.')
}
main().then(()=>app.exit(0),error=>{console.error(error);app.exit(1)})
app.on('quit',()=>{try { fs.rmSync(temp,{recursive:true,force:true}) } catch {} })
