// Hidden-window acceptance using the packaged renderer and preload with a disposable app.
const { app, BrowserWindow, ipcMain, protocol, screen } = require('electron')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { Module } = require('node:module')
const { pathToFileURL } = require('node:url')
const { build } = require('esbuild')
const {
  mkdtempSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  createReadStream,
  statSync
} = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const assert = require('node:assert/strict')
const repo = path.join(__dirname, '..')
const out = path.resolve(process.argv[2] || path.join(repo, 'out'))
const artifacts = path.resolve(process.argv[3] || mkdtempSync(path.join(os.tmpdir(), 'kl-cutout-layout-')))
const profile = mkdtempSync(path.join(os.tmpdir(), 'kl-cutout-profile-'))
app.commandLine.appendSwitch('disable-gpu')
app.setPath('userData', profile)
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'kevin-media',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
  }
])
app.on('window-all-closed', () => {})
mkdirSync(artifacts, { recursive: true })
// DOM clicks bypass the frameless window's native title-bar hit test.
async function nativeHitTests(win, boxes, expected) {
  if (process.platform !== 'win32') return
  const bounds = win.getContentBounds()
  const handle = win.getNativeWindowHandle()
  const hwnd = handle.length === 8 ? handle.readBigUInt64LE() : handle.readUInt32LE()
  const coordinates = boxes.map(box => {
    const point = screen.dipToScreenPoint({
      x: bounds.x + Math.round(box.x + box.width / 2),
      y: bounds.y + Math.round(box.y + box.height / 2)
    })
    return (point.y << 16) | (point.x & 0xffff)
  })
  const script = `Add-Type -Namespace Cutout -Name Window -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr SendMessageW(System.IntPtr h, uint m, System.IntPtr w, System.IntPtr l);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr SetThreadDpiAwarenessContext(System.IntPtr value);'
[void][Cutout.Window]::SetThreadDpiAwarenessContext([IntPtr](-4))
$h=[IntPtr]::new([Int64]${hwnd})
foreach ($point in @(${coordinates.join(',')})) {
  [Cutout.Window]::SendMessageW($h, 132, [IntPtr]::Zero, [IntPtr]::new([Int64]$point)).ToInt64()
}`
  const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide:true })
  const results = stdout.trim().split(/\s+/).map(Number)
  for (const [index, box] of boxes.entries()) assert.equal(results[index], expected, box.name + ' native hit test')
}
async function verify() {
  await app.whenReady()
  const wallpaper = readFileSync(path.join(repo, 'theme-sdk/creators.signal-deck/preview.png'))
  const bundled = process.argv.includes('--model')
  const modelRoot = path.resolve(process.env.KEVIN_WALLPAPER_MODEL_ROOT || path.join(repo, 'resources/wallpaper-models')),
    modelReads = new Set()
  const bg = path.join(profile, 'bg')
  mkdirSync(bg)
  writeFileSync(path.join(bg,'frost.png'), wallpaper)
  writeFileSync(path.join(bg,'sample-mask.png'), wallpaper)
  const {outputFiles} = await build({ stdin: {contents: [
    "export {registerWallpaperIpc} from './src/main/ipc/wallpaper'",
    "export {bindWindowRole} from './src/main/services/windowRole'",
    "export {AppStore} from './src/main/services/appStore'"
  ].join('\n'), resolveDir:repo}, bundle:true, platform:'node', format:'cjs', external:['electron'],
    tsconfig:path.join(repo,'tsconfig.node.json'), write:false, plugins:[{
      name:'fixture-window-broadcast',
      setup(builder) {
        builder.onResolve({filter:/^\.\/context$/}, () => ({path:'broadcast',namespace:'fixture'}))
        builder.onLoad({filter:/.*/,namespace:'fixture'}, () => ({contents:
          "import {BrowserWindow} from 'electron'; export const notifyAppsChanged = () => BrowserWindow.getAllWindows().forEach(win => win.webContents.send('apps:changed'))"
        }))
      }
    }] })
  const fixture = new Module(__filename, module)
  fixture._compile(outputFiles[0].text, __filename)
  const {registerWallpaperIpc, bindWindowRole, AppStore} = fixture.exports
  registerWallpaperIpc()
  ipcMain.removeHandler('wallpaper:desktop')
  ipcMain.removeHandler('wallpaper:model')
  let savedLayers = []
  function checkSavedLayers() {
    const depth = JSON.parse(readFileSync(AppStore.file(), 'utf8')).apps[0].wallpapers[0].depth
    assert.equal(depth.settings.mode, 'smart')
    const files = ['front','back','mask'].map(key => {
      const file = path.join(bg, depth.layers[key])
      const png = readFileSync(file)
      assert.equal(png.subarray(0,8).toString('hex'), '89504e470d0a1a0a')
      assert.ok(png.readUInt32BE(16) > 0 && png.readUInt32BE(20) > 0)
      return file
    })
    assert.equal(new Set(files).size, 3)
    return files
  }
  protocol.handle('kevin-media', (request) => {
    const url = new URL(request.url)
    if (url.hostname === 'wallpaper-model') {
      const name = url.pathname.slice(1)
      if (!/^[a-zA-Z0-9.-]+$/.test(name)) return new Response(null, { status: 404 })
      const file = path.join(modelRoot, name),
        size = statSync(file).size
      modelReads.add(name)
      return new Response(require('node:stream').Readable.toWeb(createReadStream(file)), {
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Content-Length': String(size),
          'Content-Type': name.endsWith('mjs')
            ? 'text/javascript'
            : name.endsWith('wasm')
              ? 'application/wasm'
              : 'application/octet-stream'
        }
      })
    }
    const name = decodeURIComponent(url.pathname.slice(1))
    if (url.hostname !== 'bg' || name !== path.basename(name)) return new Response(null, {status:404})
    return new Response(readFileSync(path.join(bg,name)), {
      headers: { 'Content-Type': 'image/png', 'Access-Control-Allow-Origin': '*' }
    })
  })
  ipcMain.handle('wallpaper:model', (_event, task) => {
    statSync(path.join(modelRoot, task === 'subject' ? 'subject-int8.onnx' : 'fill-cpu.onnx'))
  })
  const entry = {
    id: 'fixture',
    name: '画布测试',
    launchMethods: [{id:'game', name:'默认', targetPath:''}],
    linkedLaunchIds: [],
    monitorProcessNames: [],
    environmentVariables: {},
    homeModules: {},
    autoTheme: false,
    launchEffect: 'none',
    wallpapers: [{ id: 'frost', file: 'frost.png', name: '测试壁纸' }],
    wallpaperIndex: 0,
    wallpaperSettings: {},
    backgroundBlur: 0,
    backgroundDim: 0,
    glass: { material: 'blur', brightness: 32, blur: 12 }
  }
  if (!bundled) entry.wallpapers[0].depth = { layers: { mask: 'sample-mask.png' } }
  writeFileSync(AppStore.file(), JSON.stringify({version:14,apps:[entry]}))
  ipcMain.handle('apps:list', async () => (await AppStore.load()).apps)
  const answers = {
    'modules:data': { version: 1, instances: {}, disabledPacks: [], enabledPacks: [] },
    'addons:list': [],
    'ui:getPrefs': {},
    'runtime:list': [],
    'linked:list': [],
    'playtime:totals': {},
    'launcher:getSettings': {
      themeAreas: {},
      themeLocks: {},
      sidebarMaterial: false,
      updateChannel: 'stable'
    },
    'themes:list': {
      packs: [],
      warnings: [],
      safe: false,
      choice: {
        global: null,
        areas: {},
        scopes: {},
        materials: null,
        ambience: null,
        disabled: [],
        params: {}
      }
    },
    'fonts:list': [],
    'app:version': 'trial',
    'app:ready': null,
    'app:upgradeFeatures': null,
    'wallpaper:desktop': null,
    'dataDir:get': {},
    'housekeeping:usage': {},
    'appUpdate:hostNeeded': false,
    'appUpdate:status': {},
    'update:status': { phase: 'idle' },
    'appUpdate:state': { phase: 'idle' },
    'window:isMaximized': false,
    'window:activity': true,
    'window:trackParallax': null
  }
  for (const [channel, value] of Object.entries(answers)) ipcMain.handle(channel, () => value)
  const reports = []
  for (const [mode, width, height] of [
    ['wide', 1440, 900],
    ['narrow', 580, 760]
  ]) {
    if (mode === 'narrow' && bundled)
      await AppStore.mutateApp(entry.id, appEntry => { delete appEntry.wallpapers[0].depth })
    const win = new BrowserWindow({
      width,
      height,
      useContentSize: true,
      show: false,
      frame: false,
      focusable: false,
      skipTaskbar: true,
      webPreferences: {
        preload: path.join(out, 'preload/index.js'),
        sandbox: true,
        offscreen: true,
        backgroundThrottling: false
      }
    })
    try {
      bindWindowRole(win.webContents, 'app', pathToFileURL(path.join(out,'renderer/index.html')).href)
      await win.loadFile(path.join(out, 'renderer/index.html'))
      const run = async (source) => {
        try {
          return await win.webContents.executeJavaScript(source)
        } catch (error) {
          throw Error('Window ' + mode + ': ' + source.slice(0, 180), { cause: error })
        }
      }
      const until = async (source, timeout = 10000) => {
        const end = Date.now() + timeout
        while (Date.now() < end) {
          if (await run(source)) return
          await new Promise((r) => setTimeout(r, 25))
        }
        throw Error('Timed out: ' + source + ' ' + (await run('document.body.innerText')).slice(-350))
      }
      const boxes = selector => run(`[...document.querySelectorAll(${JSON.stringify(selector)})].map(e => ({...e.getBoundingClientRect().toJSON(), name:e.textContent || e.className}))`)
      const saveByMouse = async () => {
        if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach('1.3')
        const [save] = await boxes('.cutout-workbench header .primary')
        const point = {x:save.x + save.width/2, y:save.y + save.height/2, button:'left', clickCount:1}
        await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {type:'mousePressed', ...point, buttons:1})
        await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {type:'mouseReleased', ...point, buttons:0})
        await until("!document.querySelector('.cutout-workbench')", bundled ? 180000 : 10000)
      }
      const click = async (label) => {
        const node =
          "[...document.querySelectorAll('button')].find(b=>!b.closest('[inert]') && b.textContent.trim()===" +
          JSON.stringify(label) +
          ')'
        await until('!!(' + node + ')')
        await run(node + '.click()')
      }
      await until("!!document.querySelector('.stage .home')")
      await run("document.querySelector('.rail-item[aria-label=外观]').click()")
      await click('2.5D 视差')
      await run("document.querySelector('.depth-settings [aria-label=显示方式]').click()")
      await click('智能抠图双层')
      if (!process.argv.includes('--baseline')) await nativeHitTests(win, await boxes('.topbar-drag'), 2)
      await click('打开抠图工作台')
      await until(
        "!!document.querySelector('.cutout-area canvas') && !document.querySelector('.cutout-tools .primary').disabled"
      )
      await until(
        "document.querySelector('.cutout-area canvas').getContext('2d').getImageData(160,80,1,1).data[3]>0"
      )
      await new Promise((resolve) => setTimeout(resolve, 180))
      const geometry = () =>
        run(`(() => {
        const box = sel => { const b=document.querySelector(sel)?.getBoundingClientRect(); return b && {x:b.x,y:b.y,w:b.width,h:b.height} }
        return {viewport:{w:innerWidth,h:innerHeight},dialog:box('.cutout-workbench'), canvas:box('.cutout-area canvas'),area:box('.cutout-area'),tools:box('.cutout-workbench aside'),parent:document.querySelector('.cutout-workbench').parentElement.className||document.querySelector('.cutout-workbench').parentElement.tagName}
      })()`)
      const measure = await geometry()
      writeFileSync(path.join(artifacts, mode + '.png'), (await win.webContents.capturePage(undefined,{stayHidden:true})).toPNG())
      if (!process.argv.includes('--baseline')) {
        const header = await boxes('.cutout-workbench header button')
        assert.deepEqual(header.map(button => button.name), ['保存双层壁纸','适应画布','收起工具','关闭'])
        await nativeHitTests(win, header, 1)
        assert.ok(
          Math.abs(measure.dialog.w - measure.viewport.w) < 2 &&
            Math.abs(measure.dialog.h - measure.viewport.h) < 2
        )
        assert.ok(measure.canvas.w / measure.area.w > 0.87 || measure.canvas.h / measure.area.h > 0.87)
        assert.ok(measure.tools.w > 0 && measure.tools.h > 0)
        await click('收起工具')
        await until("!document.querySelector('.cutout-workbench aside')?.getBoundingClientRect().height")
        const expanded = await geometry()
        assert.ok(
          mode === 'wide' ? expanded.area.w > measure.area.w + 100 : expanded.area.h > measure.area.h + 100
        )
        await click('展开工具')
        await until("document.querySelector('.cutout-workbench aside')?.getBoundingClientRect().height>0")
        assert.equal(await run("document.querySelector('.cutout-workbench [data-seg=lasso]')?.getAttribute('aria-pressed')"), 'true')
      }
      if (mode === 'wide' && !process.argv.includes('--baseline')) {
        const capture = () => run("document.querySelector('.cutout-area canvas').toDataURL()")
        await until("document.querySelector('.cutout-tools [data-seg=markKeep]')?.getAttribute('aria-pressed') === 'true'")
        await run("document.querySelector('.cutout-tools [aria-label=查看]').click()")
        await click('透明棋盘')
        await new Promise((r) => setTimeout(r, 100))
        const before = await capture()
        const board = await run(
          "document.querySelector('.cutout-area canvas').getBoundingClientRect().toJSON()"
        )
        win.webContents.debugger.attach('1.3')
        async function mark(x, y, polygon = []) {
          const point = { x: board.x + board.width * x, y: board.y + board.height * y }
          await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            ...point,
            button: 'left',
            buttons: 1,
            clickCount: 1
          })
          for (const [px,py] of polygon) await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
            type:'mouseMoved', x:board.x+board.width*px, y:board.y+board.height*py, button:'left', buttons:1
          })
          await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            ...point,
            button: 'left',
            buttons: 0,
            clickCount: 1
          })
        }
        const centre = () => run("(()=>{const c=document.querySelector('.cutout-area canvas');return [...c.getContext('2d').getImageData(Math.floor(c.width*.5),Math.floor(c.height*.48),1,1).data]})()")
        const initial = await centre()
        await mark(0.40, 0.38, [[0.60,0.38],[0.60,0.58],[0.40,0.58]])
        await new Promise(r=>setTimeout(r,120))
        assert.notDeepEqual(await centre(), initial, 'closed keep lasso fills the middle of the outline')
        await click('移除')
        await mark(0.09, 0.2)
        await click('按标记重新识别')
        if (bundled) {
          await until("!!document.querySelector('.cutout-status')")
          // A user may refine a mark while the model is running. Only the latest strokes may be applied.
          await mark(0.16, 0.12)
          const expiry = Date.now() + 180000
          while (Date.now() < expiry && (await run("!!document.querySelector('.cutout-status')")))
            await new Promise((r) => setTimeout(r, 100))
          assert.ok(
            await run(
              "document.querySelector('.cutout-tools [aria-label=查看]').textContent.includes('红色蒙版')"
            ),
            'outdated inference changed the current edit'
          )
          await click('按标记重新识别')
        }
        const limit = Date.now() + (bundled ? 180000 : 20000)
        while (
          Date.now() < limit &&
          !(await run(
            "document.querySelector('.cutout-tools [aria-label=查看]')?.textContent.includes('透明棋盘')&&!document.querySelector('.cutout-status')"
          ))
        )
          await new Promise((r) => setTimeout(r, 100))
        assert.equal(
          await run(
            "document.querySelector('.cutout-tools [aria-label=查看]')?.textContent.includes('透明棋盘')"
          ),
          true,
          await run("document.querySelector('.toast')?.textContent||'guided recognition failed'")
        )
        await new Promise((r) => setTimeout(r, 130))
        const after = await capture()
        assert.notEqual(after, before, 'guided result must change the actual canvas')
        await click('撤销')
        await new Promise((r) => setTimeout(r, 100))
        assert.equal(await capture(), before)
        await click('重做')
        await new Promise((r) => setTimeout(r, 100))
        assert.equal(await capture(), after)
        writeFileSync(
          path.join(artifacts, 'marked-result.png'),
          (await win.webContents.capturePage(undefined,{stayHidden:true})).toPNG()
        )
        if (bundled) assert.ok(modelReads.has('subject-int8.onnx'), 'read the bundled INT8 subject model')
        await saveByMouse()
        savedLayers = checkSavedLayers()
        await click('打开抠图工作台')
        await until("document.querySelector('.cutout-workbench header .primary')?.disabled === false")
        await saveByMouse()
        assert.deepEqual(checkSavedLayers(), savedLayers, 'unchanged saved images must be reusable')
      }
      if (mode === 'narrow' && !process.argv.includes('--baseline')) {
        await click('边缘与构图')
        await run("document.querySelector('.cutout-tools [role=checkbox]').click()")
        await saveByMouse()
        savedLayers = checkSavedLayers()
        const persisted = JSON.parse(readFileSync(AppStore.file(), 'utf8')).apps[0].wallpapers[0].depth
        assert.equal(persisted.settings.locks.top, true)
      }
      if (!process.argv.includes('--baseline')) await nativeHitTests(win, await boxes('.topbar-drag'), 2)
      reports.push({ mode, ...measure })
    } finally {
      win.destroy()
    }
  }
  const results={ artifacts, reports, modelFiles: [...modelReads], savedLayers: savedLayers.map(file=>path.basename(file)) }
  writeFileSync(path.join(artifacts, 'results.json'), JSON.stringify(results,null,2))
  console.log(JSON.stringify(results))
}
verify().then(
  () => app.quit(),
  (error) => {
    console.error(error)
    app.exit(1)
  }
)
app.on('quit', () => {
  try {
    rmSync(profile, { recursive: true, force: true })
  } catch {}
})
