// Run with Electron, a built out/ directory, and the independent tidewatch .kltheme fixture.
// Usage: electron scripts/verify-creator-capabilities.cjs <pack> [out] [report.json]
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { Module } = require('node:module')
const { build } = require('esbuild')
const electron = require('electron')
const { app, BrowserWindow, ipcMain, protocol, session } = electron

const repo = path.resolve(__dirname, '..')
const archive = path.resolve(process.argv[2] || path.join(repo, 'theme-sdk/examples/creators.tidewatch.kltheme'))
const out = path.resolve(process.argv[3] || path.join(repo, 'out'))
const report = process.argv[4] && path.resolve(process.argv[4])
const signalAudit = ['--signal-deck', '--signal-restart', '--signal-upgrade', '--signal-bundled'].includes(process.argv[5])
let importPath = archive
const profile = signalAudit ? fs.realpathSync(process.argv[6]) : fs.mkdtempSync(path.join(os.tmpdir(), 'kl-creator-profile-'))
if (signalAudit) {
  assert.equal(path.dirname(profile), fs.realpathSync(os.tmpdir()))
  assert.match(path.basename(profile), /^kl-signal-profile-[\w-]+$/)
}
const development = path.join(profile, 'developer-copy')
const owner = 'creators.tidewatch'
const evidence = {}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.setPath('crashDumps', profile)
app.disableHardwareAcceleration()
app.commandLine.appendSwitch('use-gl', 'angle')
app.commandLine.appendSwitch('use-angle', 'swiftshader')
app.commandLine.appendSwitch('enable-unsafe-swiftshader')
app.commandLine.appendSwitch('disable-accelerated-2d-canvas')
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.commandLine.appendSwitch('disable-background-timer-throttling')
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
protocol.registerSchemesAsPrivileged([{ scheme: 'kevin-media', privileges: {
  standard: true, secure: true, supportFetchAPI: true, corsEnabled: true
} }])
app.on('window-all-closed', () => {})
const record = (name, value) => { evidence[name] = value; console.log(name, JSON.stringify(value)) }

function hiddenWindow(options = {}) {
  const win = new BrowserWindow({ ...options, show: false, focusable: false, alwaysOnTop: false,
    skipTaskbar: true, webPreferences: { ...options.webPreferences, sandbox: true, contextIsolation: true,
      nodeIntegration: false, offscreen: true, backgroundThrottling: false } })
  // The product floats normally show themselves on ready-to-show. Intercept before loading any page.
  for (const method of ['show', 'showInactive', 'focus', 'restore']) win[method] = () => {}
  win.webContents.setFrameRate(20)
  win.on('show', () => { throw Error('A test window became visible') })
  return win
}

async function services() {
  const contents = [
    "export {registerThemeIpc} from './src/main/ipc/appearance'",
    "export {registerThemeModulesIpc} from './src/main/ipc/themeModules'",
    "export {bindWindowRole} from './src/main/services/windowRole'",
    "export {serveThemeAsset,beginThemeSession,finishThemeSession} from './src/main/services/themeRegistry'",
    "export {themedHudFrame} from './src/main/services/themeHudSkin'",
    "export {DEFAULT_KEVIN_HUD} from './src/shared/kevinHud'",
    ...(signalAudit ? ["export {AppStore} from './src/main/services/appStore'"] : [])
  ].join('\n')
  const result = await build({ stdin: { contents, resolveDir: repo }, bundle: true, write: false,
    platform: 'node', format: 'cjs', external: ['electron'], alias: { '@shared': path.join(repo, 'src/shared') },
    plugins: [{ name: 'isolated-launcher', setup(builder) {
      builder.onResolve({ filter: /^\.\/context$/ }, args => args.resolveDir === path.join(repo, 'src/main/ipc')
        ? { path: 'broadcast', namespace: 'fixture' } : undefined)
      builder.onResolve({ filter: /\?asset$/ }, args => ({
        path: path.resolve(args.resolveDir, args.path.slice(0, -6)), namespace: 'asset'
      }))
      builder.onLoad({ filter: /.*/, namespace: 'asset' }, args => {
        const asset = path.basename(args.path)
        if ((signalAudit && asset === 'creators.signal-deck.kltheme') ||
            (process.argv.includes('--verify-built') && asset.endsWith('.kltheme'))) {
          const chunks = path.join(out, 'main', 'chunks')
          const prefix = path.basename(asset, '.kltheme') + '-'
          const matches = fs.readdirSync(chunks).filter(file => file.startsWith(prefix) && file.endsWith('.kltheme'))
          assert.equal(matches.length, 1, 'missing or ambiguous bundled extension ' + asset)
          return { contents: 'export default ' + JSON.stringify(path.join(chunks, matches[0])) }
        }
        return { contents: 'export default ' + JSON.stringify(args.path) }
      })
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents:
        "export function broadcast(ch,v){for(const w of require('electron').BrowserWindow.getAllWindows())w.webContents.send(ch,v)}" }))
    } }] })
  const filename = path.join(out, 'main', 'verify-creator.cjs')
  const bundle = new Module(filename, module)
  bundle.filename = filename
  const controlled = new Proxy(electron, { get(target, key) {
    if (key === 'BrowserWindow') return new Proxy(BrowserWindow, { construct: (_, [opts]) => hiddenWindow(opts) })
    if (key === 'dialog') return {
      showOpenDialog: async options => ({ canceled: false,
        filePaths: [options.properties.includes('openDirectory') ? development : importPath] }),
      showSaveDialog: async options => ({canceled:false, filePath:path.join(profile, options.defaultPath)})
    }
    if (key === 'app') return new Proxy(app, { get(target, field) {
      if (field === 'getVersion') return () => signalAudit ? '3.1.0-beta.2' : require('../package.json').version
      const value = Reflect.get(target, field)
      return typeof value === 'function' ? value.bind(target) : value
    } })
    return Reflect.get(target, key)
  } })
  bundle.require = key => key === 'electron' ? controlled : require(key)
  bundle._compile(result.outputFiles[0].text, filename)
  return bundle.exports
}

function driver(win) {
  const run = async (fn, ...args) => {
    const result = await win.webContents.executeJavaScript('(async()=>{try{return {value:await (' +
      fn.toString() + ')(...' + JSON.stringify(args) + ')}}catch(e){return {failure:String(e.stack || e)}}})()')
    if (result.failure) throw Error(result.failure)
    return result.value
  }
  const until = async (fn, ...args) => {
    const deadline = Date.now() + 10000
    while (Date.now() < deadline) {
      const result = await run(fn, ...args)
      if (result) return result
      await wait(40)
    }
    throw Error(fn.toString() + ' ' + JSON.stringify(args) + '\n' +
      await run(() => document.body.innerText.slice(0, 700)))
  }
  const click = s => until(selector => { const el = document.querySelector(selector); if (!el) return false; el.click(); return true }, s)
  const button = (name, selector = 'body') => until((name, selector) => {
    const b = Array.from(document.querySelector(selector)?.querySelectorAll('button') || [])
      .find(el => el.textContent.trim() === name && !el.disabled)
    if (!b) return false
    b.click()
    return true
  }, name, selector)
  const choose = async (label, item) => {
    await click('[role="combobox"][aria-label="' + label + '"]')
    await until(name => {
      const o = Array.from(document.querySelectorAll('[role="option"]')).find(el => el.textContent.trim() === name)
      if (!o) return false
      o.click(); return true
    }, item)
    await until(() => !document.querySelector('[role="listbox"]'))
  }
  return { run, until, click, button, choose }
}

const target = id => '[data-appearance-target="' + id + '"]'
const card = target('module.station')
const count = target('module.station.total') + ' output'
const chart = target('module.station.chart')
const visibleImage = selector => {
  const img = document.querySelector(selector)
  return img?.complete && img.naturalWidth > 0 && img.getBoundingClientRect().width > 0 && img.naturalWidth
}
const readText = (selector, expected) => document.querySelector(selector)?.textContent === expected
const has = s => !!document.querySelector(s)
const nav = (d, label) => d.click('.rail-item[aria-label="' + label + '"]')
async function appearance(d) {
  await nav(d, '外观')
  await d.button('启动器外观')
}
async function advanced(d, tab) {
  await nav(d, '高级功能')
  await d.button(tab)
}
const keyPress = (s, key) => document.querySelector(s).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
const getChoice = () => JSON.parse(fs.readFileSync(path.join(profile, 'theme-choice.json'), 'utf8'))
const getModuleState = () => JSON.parse(fs.readFileSync(path.join(profile, 'theme-modules.json'), 'utf8'))
const pointer = (type, x, y) => {
  const el = document.elementFromPoint(x, y) || document.body
  el.dispatchEvent(new PointerEvent(type, { bubbles: true, isPrimary: true, pointerType: 'mouse', pointerId: 13,
    button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y }))
}
function inkNear(x, y, expected) {
  for (const canvas of document.querySelectorAll('canvas.kl-weather-feedback')) {
    const ratio = canvas.width / innerWidth
    const bytes = canvas.getContext('2d').getImageData(Math.floor((x - 20) * ratio),
      Math.floor((y - 20) * ratio), Math.ceil(40 * ratio), Math.ceil(40 * ratio)).data
    for (let i = 0; i < bytes.length; i += 4) {
      if (bytes[i + 3] > 45 && expected.every((v, channel) => Math.abs(v - bytes[i + channel]) < 9)) return true
    }
  }
  return false
}

const scenarios = {
  'page-preview': ['pageTransition', '预览切页转场', '.appearance-effect-preview .kl-preview-shader'],
  'launch-preview': ['launchTransition', null, '.kl-transition'],
  'page-navigation': ['pageTransition', '主页', '.stage .kl-page-mist']
}

async function verifyTransition(d, win, scenario) {
  const [slot, label, layer] = scenarios[scenario]
  const launch = slot === 'launchTransition'
  await d.button(launch ? '应用外观' : '选择区域主题')
  const title = launch ? '启动特效' : '区域 · 页面过渡 / 启动画面'
  await d.choose(title, '潮汐观测站')
  await d.until(title => document.querySelector('[role="combobox"][aria-label="' + title + '"]')?.textContent.includes('潮汐观测站'), title)
  const selector = launch ? 'button[data-preview-effect]:enabled:not([aria-busy=true])' : label === '主页' ? '.rail-item[aria-label="主页"]' : '[aria-label="' + label + '"]'
  await d.until(s => {
    const button = document.querySelector(s)
    if (!button) return false
    for (let el = button.parentElement; el; el = el.parentElement) {
      if (!['scroll','auto'].includes(getComputedStyle(el).overflowY) || el.scrollHeight <= el.clientHeight) continue
      const box = el.getBoundingClientRect(), rect = button.getBoundingClientRect()
      el.scrollTop += rect.top - box.top - box.height * 0.4
    }
    const rect = button.getBoundingClientRect()
    return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
  }, selector)
  await wait(350)
  const completed = await d.run((selector, layer) => new Promise(resolve => {
    const observer = new MutationObserver(() => {
      if (document.querySelector(layer + ' canvas[data-kl-painted]')) finish(true)
    })
    const limit = setTimeout(() => finish(false), 4200)
    function finish(ok) { clearTimeout(limit); observer.disconnect(); resolve(ok) }
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-kl-painted'] })
    document.querySelector(selector).click()
  }), selector, layer)
  assert.equal(completed, true, label + ' did not produce a completed WebGL draw')
  record('transition', { scenario, source: slot, completedDraw: true, visible: win.isVisible() })
}

async function transitionChildren() {
  const { spawn } = require('node:child_process')
  const transitions = []
  for (const scenario of Object.keys(scenarios)) {
    const result = path.join(profile, scenario + '.json')
    const child = spawn(process.execPath, [__filename, archive, out, result, scenario],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let logs = ''
    child.stdout.on('data', bytes => { logs += bytes.toString() })
    child.stderr.on('data', bytes => { logs += bytes.toString() })
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve) })
    assert.equal(code, 0, scenario + '\n' + logs)
    transitions.push(JSON.parse(fs.readFileSync(result, 'utf8')).transition)
  }
  record('transitions', transitions)
}

async function verify() {
  await app.whenReady()
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_details, callback) => callback({ cancel: true }))
  const api = await services()
  if (process.argv[5] === '--recovery') {
    fs.mkdirSync(path.join(profile, 'theme-packs'))
    fs.copyFileSync(archive, path.join(profile, 'theme-packs', owner + '.kltheme'))
    fs.writeFileSync(path.join(profile, 'theme-session.json'), '{"crashes":2}')
  }
  await api.beginThemeSession()
  api.registerThemeIpc()
  api.registerThemeModulesIpc()
  protocol.handle('kevin-media', request => {
    const url = new URL(request.url)
    if(signalAudit && url.hostname==='bg' && ['/signal-dark.png','/signal-light.png'].includes(url.pathname))
      return new Response(require('./verify-signal-deck.cjs').wallpaper(url.pathname.includes('light')), {headers:{'Content-Type':'image/png'}})
    if (url.hostname !== 'theme-asset') return new Response(null, { status: 404 })
    const [, id, ...file] = url.pathname.split('/').map(decodeURIComponent)
    return api.serveThemeAsset(id, file.join('/'))
  })
  const entry = { id: 'audit', name: '观测台', launchMethods: [], linkedLaunchIds: [], wallpapers: [],
    wallpaperIndex: 0, wallpaperSettings: {}, monitorProcessNames: [], environmentVariables: {}, homeModules: {} }
  const auditApps=[entry]
  if (signalAudit) {
    entry.wallpapers=[{id:'signal-dark',file:'signal-dark.png',name:'验收暗壁纸'}]
    entry.backgroundDim=0
    entry.launchMethods.push({id:'primary',name:'默认',targetPath:''},{id:'secondary',name:'备用',targetPath:''})
    const second={...entry,id:'audit-two',name:'第二观测台',launchWork:'creators.signal-deck',
      wallpapers:[{id:'signal-light',file:'signal-light.png',name:'验收亮壁纸'}]}
    auditApps.push(second)
    if (process.argv[5] !== '--signal-restart') await api.AppStore.mutate(config => {config.apps.push(entry,second)})
    const saved=(await api.AppStore.load()).apps
    for (const item of auditApps) Object.assign(item,saved.find(app=>app.id===item.id))
  }
  const defaults = require('./fixtures/renderer-defaults.cjs')()
  const answers = { 'apps:list': auditApps, 'addons:list': [], 'ui:getPrefs': {}, 'runtime:list': [], 'linked:list': [],
    'playtime:totals': {}, 'fonts:list': [], 'app:version': signalAudit ? '3.1.0-beta.2' : '3.0.0-beta.24',
    'app:ready': defaults['app:ready'], 'app:upgradeFeatures': defaults['app:upgradeFeatures'],
    'upgrade:migrationStatus': defaults['upgrade:migrationStatus'], 'boot:discoveryStatus': defaults['boot:discoveryStatus'],
    'wallpaper:desktop': null, 'launcher:getSettings': { themeAreas: {}, themeLocks: {} }, 'dataDir:get': {}, 'gallery:list': [],
    ...(signalAudit ? {'wallpaper:advance': null} : {}),
    'housekeeping:usage': {}, 'appUpdate:status': {}, 'appUpdate:state': { phase: 'idle' }, 'window:activity': true,
    'window:isMaximized': false, 'apps:setHomeModule': null, 'update:status': { phase: 'idle' },
    'appUpdate:hostNeeded': false, 'kevinHud:updateLive': false, 'playtime:summary': { daily: [], totalSec: 0, todaySec: 0, weekSec: 0, monthSec: 0 } }
  for (const [ch, result] of Object.entries(answers)) ipcMain.handle(ch, () => result)
  ipcMain.handle('window:close', e => BrowserWindow.fromWebContents(e.sender)?.close())
  ipcMain.handle('apps:update', async (event, id, patch) => {
    const app=auditApps.find(item=>item.id===id)
    assert.ok(app)
    assert.ok(Object.keys(patch).every(key => ['kevinHud','launchWork','themeWorkParams'].includes(key)))
    Object.assign(app, signalAudit ? await api.AppStore.patchApp(id, patch) : patch)
    event.sender.send('apps:changed')
    return app
  })
  let hudFrame
  ipcMain.handle('kevinHud:ready', () => hudFrame)
  const win = hiddenWindow({ width: 950, height: 680, webPreferences: { preload: path.join(out, 'preload/index.js') } })
  const url = api.bindWindowRole(win.webContents, 'app').href
  await win.loadURL(url)
  const d = driver(win)
  win.webContents.debugger.attach('1.3')
  await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
  const graphics = await d.run(() => {
    const c = document.createElement('canvas').getContext('webgl2')
    const ext = c?.getExtension('WEBGL_debug_renderer_info')
    return ext && c.getParameter(ext.UNMASKED_RENDERER_WEBGL)
  })
  assert.match(graphics, /swiftshader/i)
  assert.equal(win.isVisible(), false)
  const sha256 = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  record('environment', {
    renderer: graphics, visibleWindows: 0, electron: process.versions.electron, out, archive,
    archiveSha256: sha256(archive), preloadSha256: sha256(path.join(out, 'preload/index.js')),
    mainServices: 'workspace import, registry, module and HUD services; unrelated app/game replies isolated'
  })
  if (signalAudit) {
    await require('./verify-signal-deck.cjs').verify({
      d, win, api, entry, archive, out, profile, record, wait, appearance, advanced, nav, pointer, keyPress,
      hiddenWindow, driver, restart: process.argv[5] === '--signal-restart', setHudFrame: frame => {hudFrame = frame},
      prior:process.argv[5] === '--signal-upgrade' ? process.argv[8] : undefined, bundledOnly: process.argv[5] === '--signal-bundled'
    })
    await api.finishThemeSession()
    win.destroy()
    return
  }
  await advanced(d, '扩展管理')
  if (process.argv[5] === '--recovery') {
    const toggle = '[data-extension-id="' + owner + '"] [role="switch"]'
    await d.until(() => document.body.innerText.includes('本次使用安全模式'))
    await d.until(has, toggle)
    await d.run(keyPress, toggle, 'Enter')
    await d.until(s => document.querySelector(s)?.getAttribute('aria-checked') === 'false', toggle)
    assert.deepEqual(getChoice().disabled, [owner])
    const view = await d.run(() => window.api.themeRegistry())
    assert.equal(view.safe, true)
    assert.ok(!view.packs.some(p => p.manifest.id === owner))
    assert.equal(sha256(path.join(profile,'theme-packs',owner + '.kltheme')), sha256(archive))
    record('recovery', { disabledThroughManager: true, retainedArchive: true, quarantined: view.quarantined })
    await api.finishThemeSession()
    win.destroy()
    return
  }
  await d.button('导入扩展包')
  if (process.argv[5] === '--settings-placement') {
    await d.until(() => window.api.themeRegistry().then(s => s.packs.some(p => p.manifest.id === 'creators.fieldnotes')))
    await d.button('保存创作手册与模板')
    const sdkName = 'KevinLauncher-Theme-SDK.zip', saved = path.join(profile, sdkName)
    for (let i = 0; i < 100 && !fs.existsSync(saved); i++) await wait(40)
    const chunks = path.join(out, 'main', 'chunks')
    const bundledSdk = fs.readdirSync(chunks).find(name => /^KevinLauncher-Theme-SDK-.+\.zip$/.test(name))
    assert.ok(bundledSdk)
    assert.equal(sha256(saved), sha256(path.join(chunks,bundledSdk)))
    assert.equal(sha256(saved), sha256(path.join(repo,'website','assets','downloads',sdkName)))
    record('savedSdk', {sha256:sha256(saved), matchesPayload:true, matchesWebsite:true})
    await nav(d, '图库')
    const slider = '[data-extension-mount="settings"] input[aria-label="目标组数"]'
    const goal = target('module.caption.goal') + ' output'
    await d.until(s => document.querySelector('[data-appearance-target="module.caption.record"]')?.nextElementSibling?.contains(document.querySelector(s)), slider)
    await d.until(readText, goal, '8')
    await d.until(() => {
      const rim = document.querySelector('[data-extension-mount="settings"] [data-parameter-id="goal"] .rim')
      return rim && getComputedStyle(rim).borderTopColor === 'rgb(82, 153, 139)' && rim.getBoundingClientRect().width > 0
    })
    await d.run(s => {
      const el = document.querySelector(s)
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '13')
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', bubbles: true }))
    }, slider)
    await d.until(readText, goal, '13')
    await nav(d, '主页')
    await nav(d, '图库')
    await d.until(s => document.querySelector(s)?.value === '13', slider)
    assert.equal(getChoice().params['creators.fieldnotes/module.caption/goal'], 13)
    record('placedSettings', { location: 'after module.caption.record', control: 'RangeRow', decoratedWithoutLauncherTheme:true, saved: 13, reopened: true })
    await api.finishThemeSession()
    win.destroy()
    return
  }
  const article = '.theme-pack-grid article:has(img[src*="creators.tidewatch"])'
  await d.until(visibleImage, article + ' img')
  assert.equal(fs.existsSync(path.join(profile, 'theme-packs', owner + '.kltheme')), true)
  const scenario = process.argv[5]
  if (scenario === '--official') {
    async function reloadWindow() {
      const reloaded = require('node:events').once(win.webContents, 'did-finish-load')
      win.reload()
      await reloaded
    }
    const ids = Object.keys(require('../theme-sdk/bundled-packs.json'))
    const official = await d.run(() => Array.from(document.querySelectorAll('[data-extension-id]')).filter(card =>
      card.querySelector('small')?.textContent.startsWith('官方扩展')).map(
      card => ({id:card.dataset.extensionId, name:card.querySelector('h4')?.textContent, description:card.querySelector('p')?.textContent,
        canRemove:[...card.querySelectorAll('button')].some(b => b.textContent.trim() === '卸载')})))
    assert.deepEqual(official.map(item => item.id).sort(), [...ids].sort())
    for (const item of official) {
      assert.ok(item.name && item.description && !item.canRemove)
      assert.equal(await d.run(id => window.api.themeUninstall(id).then(() => false, () => true), item.id), true)
    }
    async function toggle(id, on) {
      const selector = '[data-extension-id="' + id + '"] [role="switch"]'
      await d.until(s => document.querySelector(s)?.getAttribute('aria-disabled') !== 'true' && !!document.querySelector(s), selector)
      await d.run(keyPress, selector, 'Enter')
      await d.until((s,on) => document.querySelector(s)?.getAttribute('aria-checked') === String(on), selector, on)
    }
    const hud = 'official.kevinhud'
    await toggle(hud, false)
    await advanced(d, '模块管理')
    await d.until(() => !!document.querySelector('[data-module-id="launch"]'))
    assert.equal(await d.run(() => document.body.innerText.includes('KEVIN HUD')), false)
    await reloadWindow()
    await advanced(d, '扩展管理')
    await d.until(() => document.querySelector('[data-extension-id="official.kevinhud"] [role=switch]')?.getAttribute('aria-checked') === 'false')
    await toggle(hud, true)
    await advanced(d, '模块管理')
    await d.until(() => document.body.innerText.includes('KEVIN HUD'))
    await appearance(d)
    await d.click('[role=combobox][aria-label="整体主题"]')
    const choices = await d.run(() => [...document.querySelectorAll('[role=option]')].map(el=>el.textContent.trim()))
    assert.ok(choices.includes('霆骇列律') && choices.includes('星轨手记') && choices.includes('数据骇客') && choices.includes('青岚'))
    assert.ok(choices.every(name => !name.includes('HUD')))
    await advanced(d, '扩展管理')
    await toggle('official.classics', false)
    await appearance(d)
    await d.click('[role=combobox][aria-label="整体主题"]')
    const disabledChoices = await d.run(() => [...document.querySelectorAll('[role=option]')].map(el=>el.textContent.trim()))
    assert.ok(!disabledChoices.includes('霆骇列律') && !disabledChoices.includes('星轨手记'))
    await advanced(d, '扩展管理')
    await toggle('official.classics', true)
    await appearance(d)
    await d.choose('点击与长按特效', '星芒轨迹')
    await d.until(() => window.api.themeRegistry().then(state=>state.choice.click==='mitia'))
    await d.button('应用外观')
    await d.choose('启动特效', '引力奇点')
    await d.until(() => window.api.listApps().then(apps => apps.some(app => app.launchWork === 'gravity')))
    await appearance(d)
    await d.choose('整体主题', '青岚')
    await d.choose('主页山水', '薄雾')
    const landscapeKey = 'official.qinglan/theme/landscape'
    await d.until(key => window.api.themeRegistry().then(s => s.choice.params[key] === 'mist'), landscapeKey)
    await reloadWindow()
    const art = '.stage > [data-kl-css="areas/mist.css"] .surface'
    await d.until(s => document.querySelector(s) && getComputedStyle(document.querySelector(s)).backgroundImage.includes('theme-asset'), art)
    assert.equal(getChoice().params[landscapeKey], 'mist')
    await advanced(d, '扩展管理')
    await toggle('official.qinglan', false)
    await nav(d, '主页')
    await d.until(() => document.querySelector('.home') && !document.querySelector('.stage > [data-kl-css]'))
    await advanced(d, '扩展管理')
    await toggle('official.qinglan', true)
    await nav(d, '主页')
    await d.until(has, art)
    await appearance(d)
    await d.choose('主页山水', '留白')
    await d.until(key => window.api.themeRegistry().then(s => s.choice.params[key] === 'clear'), landscapeKey)
    await nav(d, '主页')
    await d.until(() => document.querySelector('.home') && !document.querySelector('.stage > [data-kl-css]'))
    record('qinglan', { persistedAfterReload:true, disabledAndRestored:true, clearHasNoArt:true })
    await appearance(d)
    await d.choose('整体主题', '数据骇客')
    const works = [await d.run(() => document.querySelector('[role=combobox][aria-label=点击与长按特效]').textContent)]
    await d.button('应用外观')
    works.push(await d.run(() => document.querySelector('[role=combobox][aria-label=启动特效]').textContent))
    assert.ok(works[0].includes('星芒轨迹') && works[1].includes('引力奇点'))
    await d.choose('启动特效', '数据骇客')
    assert.equal(getChoice().click, 'mitia')
    await advanced(d, '扩展管理')
    await toggle('creators.signal-deck', false)
    await toggle('creators.signal-deck', true)
    await d.button('卸载', article)
    await d.button('确定')
    await d.until(s => !document.querySelector(s), article)
    record('officialExtensions', {official, choices, disabledChoices, independentWorks:works, persistedAfterReload:true, thirdPartyRemoved:true})
    await api.finishThemeSession()
    win.destroy()
    return
  }
  await appearance(d)
  if (scenario) {
    assert.ok(Object.hasOwn(scenarios, scenario))
    await verifyTransition(d, win, scenario)
    win.destroy()
    return
  }
  await d.choose('整体主题', '潮汐观测站')
  await d.until(() => document.documentElement.hasAttribute('data-kl-palette'))
  assert.equal(getChoice().global, owner)
  const defs = await d.run(id => window.api.themeRegistry().then(s => s.packs.find(p => p.manifest.id === id)), owner)
  assert.deepEqual(defs.warnings, [])
  const renderedPalette = await d.run(() => {
    const app = getComputedStyle(document.querySelector('.app'))
    const root = document.documentElement.style
    return { glass: app.getPropertyValue('--glass').trim(), rim: app.getPropertyValue('--glass-rim').trim(),
      expectedGlass: root.getPropertyValue('--kl-glass'), expectedRim: root.getPropertyValue('--kl-rim') }
  })
  assert.equal(renderedPalette.glass, renderedPalette.expectedGlass)
  assert.equal(renderedPalette.rim, 'inset 0 1px 0 ' + renderedPalette.expectedRim)
  record('glassPalette', renderedPalette)
  record('importAndSelect', { id: defs.manifest.id, version: defs.manifest.version, capabilities: defs.manifest.capabilities })
  const handle = 'svg [aria-label="海图坐标"]'
  await d.until(has, handle)
  await d.run(keyPress, handle, 'ArrowRight')
  await d.until(() => document.documentElement.style.getPropertyValue('--kl-backdrop').includes('blur(10px)'))
  await d.run(keyPress, handle, 'ArrowDown')
  await d.until(() => document.querySelector('input[aria-label="玻璃圆角"]')?.value === '15')
  record('surface', { blur: getChoice().params[owner + '/theme/mist'], radius: getChoice().params[owner + '/theme/radius'] })
  await d.choose('点击与长按特效', '潮汐观测站')
  await d.until(() => window.api.themeRegistry().then(state => state.choice.click === 'creators.tidewatch'))
  await d.until(() => document.querySelector('.kl-weather') && document.querySelector('.kl-weather-feedback'))
  await nav(d, '主页')
  await d.until(visibleImage, chart)
  const launch = '.start-btn[data-kl-area="launchButton"]'
  await d.until(s => document.querySelector(s)?.style.getPropertyValue('--kl-radius') === '15px', launch)
  await d.until(visibleImage, launch + ' .mark')
  await d.until(s => getComputedStyle(document.querySelector(s + ' .rim')).borderTopColor === 'rgb(102, 222, 195)', launch)
  await d.until(s => {
    const el = document.querySelector(s), rim = getComputedStyle(el.querySelector('.rim'))
    el.dispatchEvent(new PointerEvent('pointerdown', {button:0,isPrimary:true}))
    return rim.borderTopWidth === '2px' && rim.animationName === 'none' && el.querySelector('.surface').getAnimations().length > 0
  }, launch)
  record('materialAndArea', { inheritedMaterial: Object.keys(defs.materials)[0], launchRadius: 15, asset: 'assets/buoy.svg' })
  const info = target('home.info')
  await d.until(s => document.querySelector(s)?.dataset.klArea === 'home.info', info)
  await d.run(() => window.api.themeChoose({ scopes: { 'home.info': { theme: 'default', materials: 'default' } } }).then(() => true))
  await d.until(s => !document.querySelector(s).hasAttribute('data-kl-area'), info)
  assert.equal(await d.run(s => document.querySelector(s).style.getPropertyValue('--kl-radius'), launch), '15px')
  await d.run(() => window.api.themeChoose({ scopes: { 'home.info': null } }).then(() => true))
  await d.until(s => document.querySelector(s)?.dataset.klArea === 'home.info', info)
  record('localMix', { target: 'home.info', siblingRadius: 15, restoredInheritance: true })
  await wait(700)
  assert.equal(await d.run(() => document.hasFocus() && !document.hidden), true)
  const area = { x: 382, y: 245, width: 40, height: 40 }
  const capture = async () => (await win.webContents.capturePage(area, { stayHidden: true })).toBitmap()
  const before = await capture()
  await d.run(() => {
    const original = CanvasRenderingContext2D.prototype.drawImage
    window.tideSpriteDraws = 0
    CanvasRenderingContext2D.prototype.drawImage = function(image, ...args) {
      const result = original.call(this, image, ...args)
      if (this.canvas.matches('canvas.kl-weather-feedback') && image.src?.includes('/assets/buoy.svg'))
        window.tideSpriteDraws++
      return result
    }
  })
  await d.until(() => {
    const c = document.querySelector('.kl-weather')
    return c && c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some((v, i) => i % 4 === 3 && v > 10)
  })
  // A stationary press must paint the package's hold recipe.
  await d.run(pointer, 'pointerdown', 402, 265)
  // Read the initial click before the held package SVG is drawn to the feedback canvas.
  await d.until(inkNear, 402, 265, [236, 116, 38])
  await d.until(() => window.tideSpriteDraws > 0)
  let changed = false
  for (let attempt = 0; attempt < 15 && !changed; attempt++) {
    await wait(60)
    changed = !(await capture()).equals(before)
  }
  assert.ok(changed, 'The held SVG was drawn but produced no changed pixels')
  await d.run(pointer, 'pointerup', 402, 265)
  record('hold', { interaction: owner, paintedAsset: 'assets/buoy.svg', changedPixels: true })
  record('clickAndAmbience', { ink: '#EC7426', particlePixels: true })
  await d.click(target('module.station.mark'))
  await d.until(readText, count, '1')
  assert.equal(await d.run(s => document.querySelector(s).value, target('module.station.level')), 1)
  await d.run(keyPress, card + ' .ll-grip', 'ArrowRight')
  await d.until(() => window.api.moduleData().then(s => !!s.instances['creators.tidewatch/station']?.position))
  const savedPosition = getModuleState().instances[owner + '/station'].position
  await nav(d, '使用时长')
  await d.until(readText, '[data-extension-mount="shore"] ' + count, '1')
  await advanced(d, '模块管理')
  await d.button('模块参数')
  const goalDial = 'svg[aria-label="观测目标旋钮"]'
  await d.until(has, goalDial)
  await d.run(keyPress, goalDial, 'ArrowRight')
  await d.until(s => document.querySelector(s)?.getAttribute('aria-valuenow') === '13', goalDial)
  await d.button('打开页面')
  await d.until(readText, count, '1')
  await d.until(readText, target('module.station.goal') + ' output', '13')
  await d.click(target('module.ledger.note') + ' .inline-edit-text')
  const note = target('module.ledger.note') + ' input'
  await d.until(has, note)
  await d.run(s => {
    const input = document.querySelector(s); input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '东岸涨潮')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }, note)
  await d.run(s => document.querySelector(s).blur(), note)
  await d.until(readText, target('module.ledger.note') + ' .inline-edit-text', '东岸涨潮')
  await d.click(target('module.ledger.watch'))
  await d.until(s => document.querySelector(s)?.textContent === '00:00:01', target('module.ledger.elapsed') + ' output')
  await d.click(target('module.ledger.watch'))
  await d.button('返回模块管理')
  await d.button('打开悬浮窗')
  const findFloat = () => BrowserWindow.getAllWindows().find(w => w !== win && w.webContents.getURL().includes('#module='))
  let floating
  for (let n = 0; n < 150 && !floating; n++) { floating = findFloat(); if (!floating) await wait(40) }
  assert.ok(floating)
  assert.equal(floating.isVisible(), false)
  const f = driver(floating)
  await f.until(has, chart)
  await wait(300)
  const imageResponse = await f.run(async s => {
    const img = document.querySelector(s)
    const r = await fetch(img.src)
    return [r.status, r.headers.get('content-type')]
  }, chart)
  assert.deepEqual(imageResponse, [200, 'image/svg+xml'])
  const imageWidth = await f.until(visibleImage, chart)
  await f.until(readText, target('module.station.goal') + ' output', '13')
  await f.click(target('module.station.mark'))
  await f.until(readText, count, '2')
  const keys = await f.run(() => window.api.moduleData().then(s => Object.keys(s.instances)))
  assert.deepEqual(keys, [owner + '/station'])
  await nav(d, '主页')
  await d.until(readText, count, '2')
  await win.loadURL(url)
  await d.until(readText, count, '2')
  assert.deepEqual(getModuleState().instances[owner + '/station'].position, savedPosition)
  assert.equal(getModuleState().instances[owner + '/ledger'].values.note, '东岸涨潮')
  record('modules', { homepage: true, playtimePatch: 'append', page: '海岸日志', note: '东岸涨潮', clockTick: true,
    position: savedPosition, floatImageWidth: imageWidth, floatAssetResponse: imageResponse, floatingModuleParameter: 13,
    floatInstances: keys, countAfterReload: 2 })
  const skinFrame = config => api.themedHudFrame({ phase: 'monitor', config, appName: '观测台', appGlass: null,
    iconUrl: null, fontFamily: null, values: { fps: '42' } })
  const launcherChoice = structuredClone(getChoice())
  assert.equal(skinFrame(api.DEFAULT_KEVIN_HUD).themeSkin, undefined)
  await advanced(d, '模块管理')
  await d.click('[aria-controls="kevin-hud-settings-form"]')
  const skinButton = '[data-hud-extension="creators.tidewatch"] button[aria-pressed]'
  await d.click(skinButton)
  await d.until(s => document.querySelector(s)?.getAttribute('aria-pressed') === 'true', skinButton)
  for (let i = 0; i < 100 && entry.kevinHud?.skin !== owner; i++) await wait(25)
  assert.equal(entry.kevinHud?.skin, owner)
  assert.deepEqual(getChoice(), launcherChoice)
  const savedHud = {...entry.kevinHud, skinSettings: {[owner]: {params: {bend: 18}}}}
  await d.run(id => window.api.moduleEdit({type:'enable',pack:id,module:'chartHud',enabled:false}), owner)
  await d.until(s => !document.querySelector(s), skinButton)
  assert.equal(skinFrame(savedHud).themeSkin, undefined)
  assert.equal(entry.kevinHud.skin, owner)
  await d.run(id => window.api.moduleEdit({type:'enable',pack:id,module:'chartHud',enabled:true}), owner)
  await d.until(has, skinButton)
  hudFrame = skinFrame(savedHud)
  const hud = hiddenWindow({ width: 530, height: 85, webPreferences: { preload: path.join(out, 'preload/kevinHud.js') } })
  await hud.loadFile(path.join(out, 'renderer/hud.html'), { query: { kevinHud: '1' } })
  const h = driver(hud)
  await h.until(el => document.querySelector(el)?.style.getPropertyValue('--kh-skin-cut') === '18px', '[data-pack-skin]')
  await h.until(visibleImage, '.khud-pack-art .mark')
  record('hud', { cut: 18, shape: hudFrame.themeSkin.shape, material: hudFrame.themeSkin.backdrop,
    artworkDecoded: true, authorEntry: true, independentLauncherChoice: true, disabledModuleDetached: true })
  hud.destroy()
  await advanced(d, '扩展管理')
  await d.button('卸载', article)
  await d.button('确定')
  await d.until(s => !document.querySelector(s), article)
  for (let i = 0; i < 100 && !floating.isDestroyed(); i++) await wait(40)
  assert.equal(floating.isDestroyed(), true)
  await nav(d, '主页')
  await d.until(s => !document.querySelector(s), card)
  assert.equal(fs.existsSync(path.join(profile, 'theme-packs', owner + '.kltheme')), false)
  assert.equal(getModuleState().instances[owner + '/station'].values.count, 2)
  await advanced(d, '扩展管理')
  await d.button('导入扩展包')
  await d.until(visibleImage, article + ' img')
  await nav(d, '主页')
  await d.until(readText, count, '2')
  record('uninstallReinstall', { archiveRemoved: true, windowClosed: true, restoredCount: 2, selection: getChoice().global })
  await d.run(id => window.api.moduleEdit({type:'pack',pack:id,enabled:false}), owner)
  assert.equal(skinFrame(savedHud).themeSkin, undefined)
  await d.run(id => window.api.moduleEdit({type:'pack',pack:id,enabled:true}), owner)
  assert.equal(skinFrame(savedHud).themeSkin.cut, 18)
  record('hudPackToggle', { disabledDetached: true, restoredCut: 18 })
  await advanced(d, '扩展管理')
  const source = require('fflate').unzipSync(fs.readFileSync(archive))
  for (const [file, content] of Object.entries(source)) {
    const name = path.join(development, file)
    fs.mkdirSync(path.dirname(name), { recursive: true })
    fs.writeFileSync(name, content)
  }
  await d.button('预览本地开发目录')
  const devName = '测试潮牌'
  const manifestFile = path.join(development, 'manifest.json')
  const manifest = { ...JSON.parse(Buffer.from(source['manifest.json']).toString()), name: devName }
  const beforeRevision = await d.run(id => window.api.themeRegistry().then(s => s.packs.find(p => p.manifest.id === id).assetRevision), owner)
  fs.writeFileSync(manifestFile, JSON.stringify(manifest))
  await d.until((s, name) => document.querySelector(s + ' h4')?.textContent === name, article, devName)
  const palette = JSON.parse(Buffer.from(source['tokens.json']).toString())
  palette.light.brand = palette.dark.brand = '#DD7755'
  fs.writeFileSync(path.join(development, 'tokens.json'), JSON.stringify(palette))
  await d.until(() => document.documentElement.style.getPropertyValue('--kl-brand') === '#DD7755')
  const afterRevision = await d.run(id => window.api.themeRegistry().then(s => s.packs.find(p => p.manifest.id === id).assetRevision), owner)
  assert.notEqual(beforeRevision, afterRevision)
  record('developerReload', { libraryName: devName, appliedBrand: '#DD7755', revisionChanged: true })
  const clickFile = path.join(development, 'effects', 'click.json')
  fs.writeFileSync(clickFile, JSON.stringify({...JSON.parse(fs.readFileSync(clickFile,'utf8')), trail:true, sweepMs:1800}))
  await d.until(id => window.api.themeRegistry().then(s => s.packs.find(p => p.manifest.id === id)?.click.sweepMs === 1800), owner)
  await nav(d, '主页')
  await d.until(has, card)
  await wait(350)
  // Check a point far from either burst while the short drag crosses it.
  await d.run(pointer, 'pointerdown', 220, 265)
  await d.run(pointer, 'pointermove', 260, 265)
  await wait(45)
  await d.run(pointer, 'pointermove', 470, 265)
  await d.until(inkNear, 360, 265, [236,116,38])
  await d.run(pointer, 'pointerup', 470, 265)
  await wait(690)
  await d.until(inkNear, 360, 265, [236,116,38])
  record('feedbackDuration', {trail:true, configuredMs:1800, retainedAfterMs:690})
  assert.equal(BrowserWindow.getAllWindows().some(w => w.isVisible()), false)
  await api.finishThemeSession()
  win.destroy()
  await transitionChildren()
}
const timeout = setTimeout(() => { fs.writeSync(2, 'Creator acceptance timed out\n'); app.exit(2) }, 150000)
verify().then(() => { if (report) fs.writeFileSync(report, JSON.stringify(evidence, null, 2)); app.exit(0) },
  error => { fs.writeSync(2, String(error.stack || error) + '\n'); app.exit(1) }).finally(() => clearTimeout(timeout))
app.once('quit', () => {
  if (signalAudit) return
  try { fs.rmSync(profile, { recursive: true, force: true }) } catch {}
})
