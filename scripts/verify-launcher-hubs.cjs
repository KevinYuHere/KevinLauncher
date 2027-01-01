// Standalone renderer validation. No launcher boot, user profile, network, tray, focus or visible window.
const electron = require('electron')
const { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { tmpdir } = require('node:os')
const { buildSync } = require('esbuild')
const assert = require('node:assert/strict')
const root = resolve(__dirname, '..')
const snapshots = join(root, 'logs', process.argv.includes('--baseline') ? 'ui-baseline' : 'hubs-beta11')
if (!process.versions.electron) {
  const dir = mkdtempSync(join(tmpdir(), 'kl-offscreen-'))
  try {
    const child = require('node:child_process').spawnSync(electron, [__filename, dir, ...process.argv.slice(2)],
      { stdio:'inherit', timeout:1200000, windowsHide:true })
    if (child.error) throw child.error
    process.exitCode = child.status ?? 1
  } finally {
    rmSync(dir, {recursive:true,force:true,maxRetries:4})
  }
  return
}
const { app, BrowserWindow, protocol } = electron
const bundledExtensions = require('./fixtures/bundled-extensions.cjs')
protocol.registerSchemesAsPrivileged([{
  scheme: 'kevin-media', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
}])
const dir = process.argv[2]
app.setPath('userData',dir)
app.disableHardwareAcceleration()
app.commandLine.appendSwitch('disable-background-networking')
app.on('window-all-closed',()=>{})

async function verify() {
  const save = process.argv.includes('--capture')
  if (save) mkdirSync(snapshots,{recursive:true})
  const themeSource = join(dir,'theme-library.cjs')
  const alias = {'@shared':join(root,'src/shared')}
  buildSync({
    stdin:{contents:`export {validateReportPng} from './src/main/services/annualReport'`, resolveDir: root},
    alias, platform:'node', bundle:true, outfile:themeSource
  })
  const {validateReportPng} = require(themeSource)
  const packs = bundledExtensions()
  const profiles = [
    ['default','blur',5], ['starsnow','starfrost',10], ['mitia','astral',10], ['creators.signal-deck','liquid',8],
    ['default','mica',93], ['starsnow','shine',85], ['mitia','blur',90], ['creators.signal-deck','mica',88],
    ['official.qinglan','blur',7], ['official.qinglan','mica',92]
  ]
  const options = process.argv.slice(3)
  const choice = options.find(arg=>arg.startsWith('--theme='))?.slice(8)
  const themes = choice ? profiles.filter(([id,,b])=>id===choice && b<50) : options.includes('--themes') ? profiles : profiles.slice(0,1)
  assert(themes.length)
  buildSync({
    entryPoints:[join(__dirname,'fixtures','launcher-hubs.jsx')], bundle:true, jsx:'automatic',
    alias, define:{'process.env.NODE_ENV':'"production"','import.meta.env.DEV':'false','import.meta.url':'"file:///fixture/"','__fixturePacks':JSON.stringify(packs)},
    outfile:join(dir,'test.js')
  })
  const css = ['main','kevin-hud-settings'].map(name =>
    readFileSync(join(root,'src/renderer/src/assets',name+'.css'),'utf8')).join('\n')
  writeFileSync(join(dir,'index.html'),'<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'self\'; style-src \'self\' \'unsafe-inline\'; img-src data: blob: kevin-media:; connect-src data: blob:"><style>'+css+
    '#root {background:linear-gradient(126deg,#111f3c,#46405c 55%,#172b44)} .page{height:100vh} *{scroll-behavior:auto!important}</style>'+
    '<link rel="stylesheet" href="test.css"><div id="root"></div><script src="test.js"></script>')
  await app.whenReady()
  protocol.handle('kevin-media',request=>bundledExtensions.assetResponse(request) ?? new Response(null,{status:404}))
  const selectedWidth = Number(options.find(arg=>arg.startsWith('--width='))?.slice(8))
  const widths = selectedWidth ? [selectedWidth] : options.includes('--quick') ? [1100,420] : [1100,780,600,420,350]
  const failed = []
  for (const [id,material,brightness] of themes) for (const width of widths) {
    const theme = id==='default' && brightness<50 ? '' : id+'-'+material+'-'
    const win = new BrowserWindow({ show:false, width, height:730, useContentSize:true,
      webPreferences:{sandbox:true,contextIsolation:true,backgroundThrottling:false,offscreen:true} })
    const contents = win.webContents
    contents.session.setPermissionRequestHandler((_w,_p,respond)=>respond(false))
    contents.setWindowOpenHandler(()=>({action:'deny'}))
    const errors = []
    contents.on('console-message',details=>{
      if (details.level === 'error' && !/Content Security Policy|violates the following|not allowed to load/i.test(details.message)) errors.push(details.message)
    })
    await win.loadFile(join(dir,'index.html'))
    const call = async (method,...args) => {
      const result=await contents.executeJavaScript('(async()=>{try{return await window.tests.' + method + '(...' + JSON.stringify(args) +
        ')}catch(e){return {failed:e.stack || String(e)}}})()')
      if(result?.failed) throw new Error([method,args,result.failed,...errors].join(' '))
      return result
    }
    await call('theme',id,material,brightness)
    if (options.includes('--edges')) {
      const pages = ['radiance','ep','chronicle','crossover','echo','stableFirst','double','rebuild','joint','arsenal','standardBoard','arc']
      for (const page of pages) {
        await call('edge',page)
        if (save) {
          await new Promise(done=>setTimeout(done,300))
          const shot=await contents.capturePage()
          assert(!shot.isEmpty())
          writeFileSync(join(snapshots,theme+'edge-'+page+'-'+width+'.png'),shot.toPNG())
        }
      }
      const result=await call('edgeResult')
      win.destroy()
      console.log(JSON.stringify({theme,width,...result,errors:errors.slice(0,4)}))
      assert.deepEqual(errors, [])
      assert(result.checks>=pages.length && result.menus>=3)
      if (result.failures.length) failed.push({theme,width,failures:result.failures})
      continue
    }
    if (options.includes('--pools')) {
      const result=await call('poolOptions')
      win.destroy()
      console.log(JSON.stringify({theme,width,...result,errors:errors.slice(0,4)}))
      assert.deepEqual(errors, [])
      assert(result.count>=42 && result.menus===result.count)
      if (result.failures.length) failed.push({theme,width,failures:result.failures})
      continue
    }
    for (const page of ['history','plan','ticket','sync','empty','daily','manage','archive','updates','activity','home','settings','shelve','extras']) {
      await call('render',page)
      if (['settings','shelve'].includes(page)) await new Promise(done=>setTimeout(done,550))
      if(['sync','manage','plan','ticket','daily'].includes(page))await new Promise(done=>setTimeout(done,350))
      if (save && (selectedWidth || width===1100 || width===420) && page!=='extras') {
        await new Promise(done=>setTimeout(done,250))
        const shot = await contents.capturePage()
        assert(!shot.isEmpty())
        writeFileSync(join(snapshots,theme+page+'-'+width+'.png'), shot.toPNG())
      }
      await call('inspect',page)
    }
    const result = await call('result')
    const ticket = validateReportPng(2026, await call('ticket'))
    assert.equal(ticket.readUInt32BE(20),720)
    if (save && width===1100) writeFileSync(join(snapshots, theme+'print.png'),ticket)
    win.destroy()
    console.log(JSON.stringify({theme,width,...result,errors:errors.slice(0,4)}))
    assert.deepEqual(errors, [])
    if(result.failures.length) failed.push({ theme, width, failures:result.failures })
    assert(result.menus > 4 && result.pngBytes > 20000 && result.clicks >= 3)
  }
  assert.deepEqual(failed, [])
}
verify().then(()=>app.exit(0),e=>{ console.error(e);app.exit(1) })
