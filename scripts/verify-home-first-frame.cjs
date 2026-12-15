// Run via Electron with the build directory as the argument. All IPC and
// pointer events stay in this disposable, offscreen renderer.
const { app, BrowserWindow, ipcMain, protocol, screen } = require('electron')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { Module } = require('node:module')
const { buildSync } = require('esbuild')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kl-home-frame-'))
app.setPath('userData', profile)
app.disableHardwareAcceleration()
protocol.registerSchemesAsPrivileged([{ scheme:'kevin-media', privileges:{
  standard:true, secure:true, stream:true, corsEnabled:true, supportFetchAPI:true
} }])
const out = path.resolve(process.argv[2] || path.join(__dirname, '../out'))
const custom = {
  info: { x: 0.12, y: 0.6 }, playtime: { x: 0.45, y: 0.21 }, launch: { x: 0.83, y: 0.54 },
  wallpaper: { x: 0.05, y: 0.14 }, linkedLaunch: { x: 0.46, y: 0.81 }
}
const apps = [{ name: 'Default', homeModules: {} }, { name: 'Saved', homeModules: custom },
  { name: 'Mixed', homeModules: { info: { x: 0.35, y: null }, playtime: { visible: false } } }]
  .map(item => ({ ...item, id: item.name, launchMethods: [], linkedLaunchIds: ['linked'], wallpapers: [],
    monitorProcessNames: [], environmentVariables: {}, wallpaperSettings: {trigger:'appSwitch'}, launchEffect: 'none',
    glass: { material: 'blur', brightness: 40, blur: 8 } }))

// Load the same tracker as the production window IPC into this isolated main process.
const source = buildSync({ stdin: { contents: [
  "export {setParallaxPointerTracking} from './src/main/services/parallaxPointer'",
  "export {DEFAULT_PARALLAX} from './src/shared/parallax'"
].join('\n'), resolveDir: path.join(__dirname, '..') }, platform: 'node', format: 'cjs',
  external: ['electron'], bundle: true, write: false }).outputFiles[0].text
const fixture = new Module(__filename, module)
fixture._compile(source, __filename)
const { setParallaxPointerTracking, DEFAULT_PARALLAX } = fixture.exports
apps[0].wallpaperSettings.parallax = { ...DEFAULT_PARALLAX, mode: 'single' }

async function postCaptionMove(win, x, y) {
  const bounds = win.getContentBounds()
  const point = screen.dipToScreenPoint({ x: bounds.x + x, y: bounds.y + y })
  const hwnd = win.getNativeWindowHandle()
  const handle = hwnd.length === 8 ? hwnd.readBigUInt64LE() : hwnd.readUInt32LE()
  const coords = (point.y << 16) | (point.x & 0xffff)
  const ps = `Add-Type -Namespace Fixture -Name Window -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr SetThreadDpiAwarenessContext(System.IntPtr value); [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool PostMessageW(System.IntPtr h, uint m, System.IntPtr w, System.IntPtr l);'
[void][Fixture.Window]::SetThreadDpiAwarenessContext([IntPtr](-4))
if (-not [Fixture.Window]::PostMessageW([IntPtr]::new([Int64]${handle}), 160, [IntPtr]2, [IntPtr]::new([Int64]${coords}))) { exit 1 }`
  await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true })
}

// The first DOM observation runs after the commit, before the browser paints.
// Keep recording the same new HomeView through the next two animation frames.
function observeHome() {
  window.homeFrames = []
  window.homeSlides = 0
  document.addEventListener('animationstart', event => {
    if (event.target.matches('.stage') && event.animationName === 'appIn') window.homeSlides++
  })
  let last
  function sample(home, phase) {
    if (!home.isConnected) return
    const modules = {}
    for (const node of home.querySelectorAll('.home-module')) {
      const id = node.dataset.textureId.split(':')[1]
      modules[id] = { x: node.offsetLeft, y: node.offsetTop, w: node.offsetWidth, h: node.offsetHeight }
    }
    window.homeFrames.push({ name: home.querySelector('.hi-title')?.textContent, phase,
      w: home.clientWidth, h: home.clientHeight, modules })
  }
  new MutationObserver(() => {
    const home = document.querySelector('.home')
    if (!home || home === last) return
    last = home
    sample(home, 'commit')
    requestAnimationFrame(() => {
      sample(home, 'first frame')
      requestAnimationFrame(() => sample(home, 'second frame'))
    })
  }).observe(document, { childList: true, subtree: true })
}

function checkLayout(frame, expectedApp) {
  const { name, phase, w, h, modules } = frame
  assert.equal(name, expectedApp.name)
  assert.ok(w > 0 && h > 0)
  const saved = expectedApp.homeModules
  const { launch, playtime } = modules
  for (const id of ['info', 'launch', 'wallpaper', 'playtime', 'linkedLaunch']) {
    const box = modules[id]
    if (saved[id]?.visible === false) {
      assert.equal(box, undefined)
      continue
    }
    assert.ok(box.w > 0 && box.h > 0)
    const maxX = w - box.w
    const maxY = h - box.h
    let x = 26
    let y = maxY - 26
    if (id === 'wallpaper') y = 26
    if (id === 'launch') x = maxX - 26
    if (id === 'playtime' || id === 'linkedLaunch') {
      x = maxX - 26 - launch.w - 12
      if (id === 'linkedLaunch' && playtime) x -= playtime.w + 12
      y -= (launch.h - box.h) / 2
    }
    if (saved[id]?.x != null) x = saved[id].x * maxX
    if (saved[id]?.y != null) y = saved[id].y * maxY
    assert.deepEqual([box.x, box.y], [Math.round(x), Math.round(y)], name + ' ' + phase + ' ' + id)
  }
}

async function verify() {
  await app.whenReady()
  const clip = fs.readFileSync(path.join(__dirname, '../tests/fixtures/single-depth.webm'))
  const depthImage = fs.readFileSync(path.join(__dirname, '../resources/icon.png'))
  const requestedMedia = new Set()
  protocol.handle('kevin-media', req => {
    const file = new URL(req.url).pathname
    requestedMedia.add(file)
    if (/^\/depth-(first|next)-(base|front|back)\.png$/.test(file))
      return new Response(depthImage, {headers:{'Content-Type':'image/png','Access-Control-Allow-Origin':'*'}})
    if (file !== '/single-depth.webm') return new Response(null, {status:404})
    return new Response(clip, {headers:{'Content-Type':'video/webm','Content-Length':String(clip.length),'Access-Control-Allow-Origin':'*'}})
  })
  const writes = []
  const rotations = []
  ipcMain.handle('wallpaper:advance', (_event, id) => { rotations.push(id) })
  const answers = {
    ...require('./fixtures/renderer-defaults.cjs')(),
    'apps:list': apps, 'addons:list': [], 'ui:getPrefs': {}, 'runtime:list': [], 'linked:list': [{ id: 'linked', name: '联动' }],
    'playtime:totals': {}, 'launcher:getSettings': { themeAreas: {}, themeLocks: {} }, 'fonts:list': [],
    'app:version': 'test', 'dataDir:get': {}, 'housekeeping:usage': {},
    'update:status': { phase: 'idle' }
  }
  for (const [channel, value] of Object.entries(answers)) ipcMain.handle(channel, () => value)
  ipcMain.handle('wallpaper:depth', (event, id, wallpaperId, settings) => {
    const item = apps.find(app => app.id === id).wallpapers.find(wall => wall.id === wallpaperId)
    item.depth.settings = settings
    event.sender.send('apps:changed')
  })
  ipcMain.handle('apps:setHomeModule', (_event, ...args) => { writes.push(args) })
  ipcMain.handle('window:trackParallax', (event, enabled) => {
    setParallaxPointerTracking(BrowserWindow.fromWebContents(event.sender), enabled)
  })
  const win = new BrowserWindow({ width: 1000, height: 660, frame: false, show: false, focusable: false, skipTaskbar: true,
    webPreferences: { preload: path.join(out, 'preload/index.js'), sandbox: true, offscreen: true, backgroundThrottling: false } })
  const run = expression => win.webContents.executeJavaScript(expression)
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
  async function until(expression) {
    const deadline = Date.now() + 10000
    while (Date.now() < deadline) {
      if (await run(expression)) return
      await delay(15)
    }
    throw new Error('Timed out waiting for ' + expression + ' — ' + await run('document.body.innerText.slice(0, 500)'))
  }
  await win.loadURL('about:blank')
  win.webContents.debugger.attach('1.3')
  await win.webContents.debugger.sendCommand('Page.enable')
  await win.webContents.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: '(' + observeHome + ')()' })
  await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
  await win.loadFile(path.join(out, 'renderer/index.html'))
  const order = [0, 1, 2, 0, 2, 1, 0, 1, 2, 0]
  let frames = 0
  const failures = []
  for (const index of order) {
    if (frames === 15) win.setSize(1120, 720)
    if (frames) await run("document.querySelectorAll('.game-chip')[" + index + "].click()")
    await until('window.homeFrames.length >= ' + (frames + 3))
    const samples = await run('window.homeFrames.slice(' + frames + ', ' + (frames + 3) + ')')
    assert.deepEqual(samples.map(s => s.phase), ['commit', 'first frame', 'second frame'])
    for (const sample of samples) {
      try { checkLayout(sample, apps[index]) } catch (error) { failures.push(error.message) }
    }
    frames += samples.length
  }
  assert.equal(failures.length, 0, failures.join('\n'))
  await delay(350)
  assert.ok(await run('window.homeSlides > 0'), 'the stage slide should still play')
  assert.deepEqual(rotations, [], 'opening a game with no alternate wallpaper must not request a write')
  assert.deepEqual(writes, [], 'opening games must preserve their saved layouts')

  await run(`(() => {
    const node = document.querySelector('[data-texture-id="home-module:wallpaper"]')
    node.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, clientX: 50, clientY: 50 }))
    window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 100, clientY: 110 }))
  })()`)
  await until("document.querySelector('.home-module.dragging')?.offsetLeft === 76")
  await until("document.querySelector('.home-module.dragging')?.style.transform.includes('scale(')")
  await run("window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 100, clientY: 110 }))")
  await until("!document.querySelector('.home-module.dragging')")
  const drop = writes.find(([appId, id]) => appId === 'Default' && id === 'wallpaper')
  assert.ok(drop)
  const final = await run(`(() => {
    const el = document.querySelector('[data-texture-id="home-module:wallpaper"]')
    return [el.offsetLeft, el.offsetTop, el.parentElement.clientWidth - el.offsetWidth, el.parentElement.clientHeight - el.offsetHeight]
  })()`)
  assert.deepEqual(final.slice(0, 2), [76, 86])
  assert.deepEqual(drop[2], { x: 76 / final[2], y: 86 / final[3] })
  if (process.platform === 'win32') {
    assert.ok(win.isWindowMessageHooked(0xa0), 'native parallax tracking is active')
    // Deliver only to the fixture HWND. The real desktop cursor never moves.
    const point = await run(`(() => {
      const box = document.querySelector('.topbar-drag').getBoundingClientRect()
      return { x: Math.round(box.right - 8), y: Math.round(box.top + 12) }
    })()`)
    assert.equal(await run("getComputedStyle(document.querySelector('.topbar')).webkitAppRegion"), 'drag')
    assert.equal(await run("getComputedStyle(document.querySelector('.win-controls')).webkitAppRegion"), 'no-drag')
    // The OS may emit NCLEAVE immediately for the hidden HWND. Supply the
    // fixture's virtual cursor to that read; never sample the desktop mouse.
    const bounds = win.getContentBounds()
    screen.getCursorScreenPoint = () => ({ x: bounds.x + point.x, y: bounds.y + point.y })
    const normalized = []
    const send = win.webContents.send.bind(win.webContents)
    win.webContents.send = (channel, ...args) => {
      if (channel === 'window:parallaxPointer') normalized.push(args[0])
      send(channel, ...args)
    }
    await postCaptionMove(win, point.x, point.y)
    const first = normalized[0]
    win.webContents.send = send
    assert.ok(first && Math.abs(first.x - point.x) < 1 && Math.abs(first.y - point.y) < 1,
      'physical native message should reach the renderer at its CSS position: ' + JSON.stringify({first, point}))
    const offset = "new DOMMatrix(getComputedStyle(document.querySelector('.wallpaper-depth')).getPropertyValue('--depth-back')).m42"
    await until(offset + ' < -3')
    await run('document.documentElement.dispatchEvent(new PointerEvent("pointerleave",{ clientX:' + point.x + ', clientY:' + point.y + '}))')
    await delay(400)
    assert.ok(await run(offset + ' < -3'), 'crossing into the caption keeps its cursor position')
    await run("document.querySelector('.home').dispatchEvent(new PointerEvent('pointermove', {bubbles:true, clientX:200, clientY:innerHeight-30}))")
    await until(offset + ' > 3')
    await run("document.documentElement.dispatchEvent(new PointerEvent('pointerleave', {clientX:innerWidth+1, clientY:innerHeight+1}))")
    await until('Math.abs(' + offset + ') < 0.1')
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [
      { name: 'prefers-reduced-motion', value: 'reduce' }
    ] })
    for (let i = 0; i < 100 && win.isWindowMessageHooked(0xa0); i++) await delay(20)
    assert.equal(win.isWindowMessageHooked(0xa0), false, 'reducing motion releases native tracking')
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] })
    for (let i = 0; i < 100 && !win.isWindowMessageHooked(0xa0); i++) await delay(20)
    assert.ok(win.isWindowMessageHooked(0xa0), 'native tracking resumes')
    await run("document.querySelectorAll('.game-chip')[1].click()")
    await until("document.querySelector('.hi-title').textContent === 'Saved'")
    await delay(80)
    assert.equal(win.isWindowMessageHooked(0xa0), false, 'static wallpaper releases the native hook')
  }
  // A legacy two-layer override may still be present after copying wallpaper settings.
  const videoApp = apps[1]
  videoApp.wallpaperIndex = 0
  videoApp.wallpapers = [{ id:'clip', name:'视频', file:'single-depth.webm', depth:{
    settings:{...DEFAULT_PARALLAX, mode:'pair'}, layers:{front:'unused-front.png',back:'unused-back.png',mask:'unused-mask.png'}
  }}]
  win.webContents.send('apps:changed')
  if (await run("document.querySelector('.hi-title')?.textContent !== 'Saved'"))
    await run("document.querySelectorAll('.game-chip')[1].click()")
  const video = "document.querySelector('video.bg-layer')"
  await until(video+"?.videoWidth === 64 && !"+video+".paused && "+video+".currentTime > 0")
  await run("document.querySelector('.home').dispatchEvent(new PointerEvent('pointermove',{bubbles:true,clientX:innerWidth-5,clientY:innerHeight-10}))")
  await until("Math.abs(new DOMMatrix(getComputedStyle("+video+").transform).m41) > 2")
  assert.equal(await run("document.querySelectorAll('.wallpaper-depth img, video.bg-layer').length"),1)
  win.webContents.send('window:activity', false)
  await until(video+".paused")
  win.webContents.send('window:activity', true)
  await until("!"+video+".paused")
  await run("document.querySelector('.rail-item[aria-label=外观]').click()")
  await until("!!document.querySelector('.wl-row')")
  await run("[...document.querySelectorAll('.wl-row button')].find(b => b.textContent.trim() === '2.5D 视差').click()")
  const modes = "document.querySelector('.depth-settings [aria-label=显示方式]')"
  await until(modes+"?.textContent.includes('单层景深')")
  await run(modes+".click()")
  assert.deepEqual(await run("[...document.querySelectorAll('[role=option]')].map(el=>el.textContent.trim())"),['关闭景深','单层景深'])
  await run("document.querySelector('[role=option]').click()")
  await run("[...document.querySelectorAll('.depth-settings button')].find(b=>b.textContent.trim()==='保存视差').click()")
  await until(video+" && !"+video+".paused && !"+video+".style.transform")
  assert.equal([...requestedMedia].some(file=>file.startsWith('/unused-')),false)
  const installPair = (tag, name) => {
    videoApp.wallpapers = [{id:tag, name, file:'depth-'+tag+'-base.png', depth:{
      settings:{...DEFAULT_PARALLAX,mode:'pair'},
      layers:{front:'depth-'+tag+'-front.png',back:'depth-'+tag+'-back.png'}
    }}]
    win.webContents.send('apps:changed')
  }
  const layers = "document.querySelectorAll('.wallpaper-depth img').length"
  installPair('first', '第一张景深')
  await until(layers+' === 2')
  win.webContents.send('window:activity', false)
  await until("document.documentElement.hasAttribute('data-visual-paused')")
  installPair('next', '第二张景深')
  await until("document.querySelector('.wl-row')?.textContent.includes('第二张景深')")
  assert.equal(await run(layers), 0, 'a paused view must not show the previous wallpaper layers')
  win.webContents.send('window:activity', true)
  await until(layers+' === 2')
  assert.ok(requestedMedia.has('/depth-next-front.png') && requestedMedia.has('/depth-next-back.png'))
  assert.deepEqual(rotations, [], 'single-image and single-video entries must not auto-rotate')
  await run("document.querySelector('.rail-item[aria-label=主页]').click()")
  await until("document.querySelector('.hi-title')?.textContent === 'Saved'")
  videoApp.name = 'Two wallpapers'
  videoApp.wallpapers.push({id:'second',name:'另一张',file:'second.png'})
  win.webContents.send('apps:changed')
  await until("document.querySelector('.hi-title')?.textContent === 'Two wallpapers'")
  assert.deepEqual(rotations, [], 'editing the wallpaper list is not an app switch')
  await run("document.querySelectorAll('.game-chip')[0].click()")
  await until("document.querySelector('.hi-title')?.textContent === 'Default'")
  await run("document.querySelectorAll('.game-chip')[1].click()")
  await until("document.querySelector('.hi-title')?.textContent === 'Two wallpapers'")
  await delay(100)
  assert.deepEqual(rotations, [videoApp.id], 'one real app switch requests one rotation')
  console.log('Verified ' + order.length + ' home mounts, ' + frames + ' layout samples, zero writes on switch, a jelly drag/drop and wallpaper pointer input. Video decoded and moved as one layer, paused and resumed, and continued playing with parallax disabled.')
  win.destroy()
}

verify().then(() => app.exit(0), error => { console.error(error); app.exit(1) })
app.on('quit', () => {
  try { fs.rmSync(profile, { recursive: true, force: true }) } catch { /* Chromium may still hold its cache. */ }
})
