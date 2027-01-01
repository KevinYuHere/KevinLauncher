// Hidden-window acceptance using the packaged renderer and preload with a disposable app.
const { app, BrowserWindow, ipcMain, protocol } = require('electron')
const { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const assert = require('node:assert/strict')
const repo = path.join(__dirname, '..')
const out = path.resolve(process.argv[2] || path.join(repo, 'out'))
const profile = mkdtempSync(path.join(os.tmpdir(), 'kl-mix-profile-'))
app.setPath('userData', profile)
app.commandLine.appendSwitch('use-angle', 'swiftshader')
app.commandLine.appendSwitch('enable-unsafe-swiftshader')
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'kevin-media',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
  }
])
app.on('window-all-closed', () => {})

async function verify() {
  await app.whenReady()
  const wallpaper = readFileSync(path.join(repo, 'theme-sdk/creators.signal-deck/preview.png'))
  protocol.handle('kevin-media', () => {
    return new Response(wallpaper, {
      headers: { 'Content-Type': 'image/png', 'Access-Control-Allow-Origin': '*' }
    })
  })
  const entry = {
    id: 'fixture',
    name: '画布测试',
    updatedAt: '2026-01-01T00:00:00.000Z',
    launchMethods: [],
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
  const answers = {
    'modules:data': { version: 1, instances: {}, disabledPacks: [], enabledPacks: [] },
    'addons:list': [],
    'apps:list': [entry],
    'ui:getPrefs': {},
    'runtime:list': [],
    'boot:discoveryStatus': { active: false, phase: 'inactive' },
    'modules:context': undefined,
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
    'upgrade:migrationStatus': null,
    'wallpaper:desktop': null,
    'dataDir:get': {},
    'housekeeping:usage': {},
    'kevinHud:updateLive': null,
    'appUpdate:hostNeeded': false,
    'appUpdate:status': {},
    'update:status': { phase: 'idle' },
    'appUpdate:state': { phase: 'idle' },
    'window:isMaximized': false,
    'window:activity': true
  }
  for (const [channel, value] of Object.entries(answers)) ipcMain.handle(channel, () => value)
  const choice = answers['themes:list'].choice
  const packId = 'studio.acceptance'
  const source = {
    ...structuredClone(entry),
    id: 'source',
    name: '复制来源',
    clickWork: 'off',
    launchWork: 'gravity',
    glass: { ...entry.glass, material: 'mica', brightness: 67, blur: 24 },
    wallpapers: [{ id: 'meadow', file: 'meadow.png', name: '来源壁纸' }],
    backgroundDim: 39,
    kevinHud: {
      skin: packId,
      skinSettings: { [packId]: { params: { strength: 77 }, settings: { radius: 8 } } }
    }
  }
  const sourceBefore = structuredClone(source)
  answers['apps:list'].push(source)
  const copied = []
  ipcMain.handle('apps:copyAppearance', (event, target, origin, group) => {
    assert.equal(target, entry.id)
    assert.equal(origin, source.id)
    const fields =
      group === 'glass'
        ? ['glass']
        : ['wallpapers', 'wallpaperIndex', 'wallpaperSettings', 'backgroundBlur', 'backgroundDim']
    for (const field of fields) entry[field] = structuredClone(source[field])
    entry.updatedAt = new Date().toISOString()
    copied.push(group)
    event.sender.send('apps:changed')
    return entry
  })
  const param = (scope, id, name, value, control) => ({
    scope,
    id,
    name,
    kind: 'number',
    min: 0,
    max: 100,
    step: 1,
    default: value,
    bindings: [],
    control
  })
  const pack = {
    manifest: {
      schemaVersion: 2,
      id: packId,
      name: '试验主题',
      author: 'fixture',
      version: '1.0.0',
      license: 'MIT',
      capabilities: ['parameters', 'hud', 'modules']
    },
    light: { brand: '#46748B' },
    dark: { brand: '#9ACFEA' },
    areas: {},
    materials: {},
    modules: {skin: {id: 'skin', name: '试验皮肤', home: false, floating: false, width: 240, state: {}, elements: [],
      extension: {slot: 'hud.skin', entry: {label: '试验 HUD 皮肤', control: 'button', action: 'toggleSkin'},
        settings: {parameters: 'hud'}, render: {recipe: 'hud/skin.json'}}}},
    pages: {},
    patches: {},
    css: {},
    svg: {},
    shaders: {},
    assetNames: [],
    warnings: [],
    hud: { cut: 4, standardControls: ['background', 'border', 'radius'] },
    parameters: [
      param('theme', 'x', '横向位置', 35, {
        kind: 'surface',
        width: 160,
        height: 100,
        layers: [{ shape: 'rect', x: 0, y: 0, width: 160, height: 100, fill: '#425878' }],
        handles: [{ id: 'point', label: '定位点', x: 'x', y: 'y' }]
      }),
      param('theme', 'y', '纵向位置', 45),
      param('hud', 'strength', '皮肤强度', 25)
    ]
  }
  answers['themes:list'].packs.push(...require('./fixtures/bundled-extensions.cjs')(), pack)
  let launchCount = 0,
    hudSaved = null
  ipcMain.handle('apps:launch', () => {
    launchCount++
    return null
  })
  ipcMain.handle('apps:update', (event, _id, patch) => {
    if (patch.kevinHud) hudSaved = patch.kevinHud
    Object.assign(entry, patch)
    event.sender.send('apps:changed')
    return entry
  })
  const patches = []
  ipcMain.handle('themes:choose', (e, patch) => {
    patches.push(patch)
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'enable') {
        const disabled = new Set(choice.disabled)
        if (v.enabled) disabled.delete(v.id)
        else disabled.add(v.id)
        choice.disabled = [...disabled]
      } else if (k === 'click' || k === 'hold') {
        choice.click = choice.hold = v
      } else if (k === 'scopes') {
        for (const [target, update] of Object.entries(v)) {
          if (update === null) delete choice.scopes[target]
          else choice.scopes[target] = { ...choice.scopes[target], ...update }
        }
      } else if (k === 'params') {
        for (const [key, val] of Object.entries(v)) {
          if (val === null) delete choice.params[key]
          else choice.params[key] = val
        }
      } else choice[k] = v
    }
    e.sender.send('themes:changed')
    return answers['themes:list']
  })
  const win = new BrowserWindow({
    width: 1100,
    height: 770,
    show: false,
    skipTaskbar: true,
    focusable: false,
    webPreferences: {
      preload: path.join(out, 'preload/index.js'),
      offscreen: true,
      sandbox: true,
      backgroundThrottling: false
    }
  })
  ipcMain.handle('window:captureLaunchFrame',async () => (await win.webContents.capturePage(undefined,{stayHidden:true})).toDataURL())
  try {
    await win.loadURL('about:blank')
    win.webContents.debugger.attach('1.3')
    await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
    await win.loadFile(path.join(out, 'renderer/index.html'))
    const run = (src) => win.webContents.executeJavaScript(src).catch(error => {
      throw new Error(src.slice(0, 240), {cause:error})
    })
    const until = async (cond) => {
      for (let n = 0; n < 360; n++) {
        if (await run(cond)) return
        await new Promise((r) => setTimeout(r, 25))
      }
      throw Error(cond + ' ' + (await run('document.body.innerText')).slice(-260))
    }
    async function click(label, scope = 'document') {
      const find =
        'Array.from(' +
        scope +
        ".querySelectorAll('button')).find(b=>!b.closest('[inert]')&&b.textContent.trim()===" +
        JSON.stringify(label) +
        ')'
      await until('!!(' + find + ')')
      await run(find + '.click()')
    }
    const selector = async (sel) => {
      const node = 'document.querySelector(' + JSON.stringify(sel) + ')'
      await until('!!' + node)
      await run(node + '.click()')
    }
    const input = async (label, value) => {
      const lookup =
        'document.querySelector(' +
        JSON.stringify('#kevin-hud-settings-form input[type=range][aria-label="' + label + '"]') +
        ')'
      await until('!!' + lookup)
      await run(
        '(() => {const el=' +
          lookup +
          ';Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,' +
          JSON.stringify(String(value)) +
          ');el.dispatchEvent(new Event("input",{bubbles:true}));el.dispatchEvent(new KeyboardEvent("keyup",{key:"ArrowRight",bubbles:true}))})()'
      )
    }
    const snap = async (name, node) => {
      if (!process.argv[3]) return
      await run(
        'document.querySelector(' +
          JSON.stringify(node) +
          ').scrollIntoView({block:"center",behavior:"instant"})'
      )
      await new Promise((r) => setTimeout(r, 210))
      mkdirSync(process.argv[3], { recursive: true })
      writeFileSync(path.join(process.argv[3], name + '.png'), (await win.capturePage()).toPNG())
    }
    const applyCopy = async (id) => {
      await selector('[aria-controls="' + id + '"]')
      await until('document.querySelector("#' + id + ' button.primary")?.disabled===false')
      await click('应用这套设置', 'document.querySelector("#' + id + '")')
      await until('document.querySelector("#' + id + ' .kh-copy-status")?.innerText.includes("已应用")')
    }
    const choose = async (label, value) => {
      await selector('[role=combobox][aria-label="' + label + '"]')
      await click(value, "document.querySelector('[role=listbox]')")
    }
    await until("!!document.querySelector('.stage .home')")
    await selector('.rail-item[aria-label=外观]')
    await click('启动器外观')
    await choose('整体主题', '试验主题')
    assert.equal(await run("document.querySelector('.appearance-mix').innerText.includes('全局材质与动效')"), false)
    assert.deepEqual(await run("[...document.querySelectorAll('.appearance-mix [role=combobox]')].map(el => el.ariaLabel)"), ['整体主题'])
    await until("!!document.querySelector('svg [aria-label=定位点]')")
    await run(`(() => {
      const svg=document.querySelector('svg.theme-param-surface'),handle=svg.querySelector('circle'),b=svg.getBoundingClientRect()
      const point=new DOMPoint(120,80).matrixTransform(svg.getScreenCTM())
      const send=(el,type)=>el.dispatchEvent(new PointerEvent(type,{bubbles:true,pointerId:3,buttons:1,clientX:point.x,clientY:point.y}))
      const original=svg.setPointerCapture;svg.setPointerCapture=()=>{}
      send(handle,'pointerdown');send(svg,'pointermove');send(svg,'pointerup');svg.setPointerCapture=original
    })()`)
    await until("document.querySelector('input[aria-label=横向位置]')?.value==='75'")
    assert.ok(
      patches.some((p) => p.params?.[packId + '/theme/x'] === 75 && p.params?.[packId + '/theme/y'] === 80)
    )
    await until("document.querySelector('button[aria-label=重置横向位置]')?.disabled === false")
    const rowAligned = await run(`(() => {
      const row = document.querySelector('[data-parameter-id=x] .settings-row')
      const label = row.querySelector('.settings-name').getBoundingClientRect()
      const slider = row.querySelector('input[type=range]').getBoundingClientRect()
      const number = row.querySelector('.range-value').getBoundingClientRect()
      const reset = row.querySelector('button[aria-label=重置横向位置]')
      return [label.right, slider.left, slider.right, number.left, number.right, reset.getBoundingClientRect().left]
    })()`)
    assert.ok(rowAligned.every((edge, i) => i === 0 || edge >= rowAligned[i - 1] - 1),
      'parameter label, slider, value and reset must share a row: ' + JSON.stringify(rowAligned))
    await selector('button[aria-label=重置横向位置]')
    await until("document.querySelector('input[aria-label=横向位置]').value === '35' && document.querySelector('button[aria-label=重置横向位置]').disabled")
    assert.equal(await run("document.querySelector('input[aria-label=纵向位置]').value"), '80')
    await click('选择区域主题')
    await until("document.querySelectorAll('[data-mix-region]').length === 27 && !document.querySelector('[data-mix-region=clickEffect]')")
    await choose('点击与长按特效', '霜晶迸发')
    await until("document.querySelector('[aria-label=点击与长按特效]')?.textContent.includes('霜晶迸发')")
    for (const label of ['预览点击','预览长按']) {
      await click(label)
      await until("!!document.querySelector('.theme-click-shard')")
    }
    await choose('整体主题', '星轨手记')
    await until("document.documentElement.dataset.specialTransition === 'mitia'")
    assert.equal(choice.click, 'starsnow')
    assert.equal(choice.hold, 'starsnow')
    const gesture = (type) => run(`document.querySelector('.page-title').dispatchEvent(new PointerEvent(${JSON.stringify(type)}, {
      bubbles:true, isPrimary:true, pointerType:'mouse', pointerId:1, button:0, buttons:${type === 'pointerdown' ? 1 : 0}, clientX:320, clientY:200
    }))`)
    await until("!document.querySelector('.theme-click-shard')")
    await gesture('pointerdown')
    await until("!!document.querySelector('.theme-click-shard') && !document.querySelector('.mitia-hold-star')")
    await gesture('pointerup')
    await run("window.api.themeChoose({enable:{id:'official.classics',enabled:false}})")
    await until("!document.querySelector('style[data-classic-appearance]') && !document.documentElement.hasAttribute('data-special-transition') && !document.querySelector('.theme-click-shard')")
    await gesture('pointerdown')
    assert.equal(await run("!!document.querySelector('.theme-click-shard,.mitia-hold-star')"), false)
    await gesture('pointerup')
    await run("window.api.themeChoose({enable:{id:'official.classics',enabled:true}})")
    await until("document.documentElement.dataset.specialTransition === 'mitia'")
    await gesture('pointerdown')
    await until("!!document.querySelector('.theme-click-shard')")
    await gesture('pointerup')
    await click('应用外观')
    await choose('启动特效', '数据骇客')
    await until("document.querySelector('[aria-label=启动特效]').textContent.includes('数据骇客')")
    const sweep = '[data-kl-launch-runtime=rain-sweep]'
    const playback = async () => {
      await until("!!document.querySelector('" + sweep + "')")
      await until("!document.querySelector('" + sweep + "')")
    }
    await playback()
    await until("!!document.querySelector('button[data-preview-effect]:enabled:not([aria-busy=true])')")
    await selector('button[data-preview-effect]')
    await playback()
    assert.equal(entry.launchWork, 'creators.signal-deck')
    assert.equal(await run("!!document.querySelector('[aria-label=点击与长按特效]')"), false)
    await click('启动器外观')
    // Native frost uses DOM shards. Exercise the extension canvas with the
    // actual rain pack, then restore frost for the cross-app copy checks.
    await choose('点击与长按特效', '数据骇客')
    await until("document.querySelector('[aria-label=点击与长按特效]').textContent.includes('数据骇客') && !!document.querySelector('canvas.kl-weather-feedback')")
    await run(`window.__feedbackPaints = 0;
      for (const key of ['drawImage','stroke','fill','fillText','fillRect']) {
        const draw = CanvasRenderingContext2D.prototype[key]
        CanvasRenderingContext2D.prototype[key] = function(...args) {
          const result = draw.apply(this, args)
          if (this.canvas.matches('canvas.kl-weather-feedback')) window.__feedbackPaints++
          return result
        }
      } void 0`)
    const sample = {x:285, y:165, width:70, height:70}
    const beforeFeedback = (await win.webContents.capturePage(sample,{stayHidden:true})).toBitmap()
    await gesture('pointerdown')
    await until('window.__feedbackPaints > 0')
    await new Promise(resolve => setTimeout(resolve, 350))
    assert.notDeepEqual((await win.webContents.capturePage(sample,{stayHidden:true})).toBitmap(), beforeFeedback)
    await gesture('pointerup')
    assert.equal(choice.click, 'creators.signal-deck')
    await choose('点击与长按特效', '霜晶迸发')
    await until("!document.querySelector('canvas.kl-weather-feedback')")
    assert.equal(choice.click, 'starsnow')
    assert.equal(choice.global,'mitia')
    assert.equal(launchCount, 0)
    await selector('.rail-item[aria-label=高级功能]')
    await selector('[aria-controls=kevin-hud-settings-form]')
    await choose('HUD 皮肤', '试验 HUD 皮肤')
    await until("!!document.querySelector('#kevin-hud-settings-form input[aria-label=皮肤强度]')")
    await input('皮肤强度', 64)
    await click('渐变色', "document.querySelector('#kevin-hud-settings-form')")
    await input('渐变角度', 178)
    await input('背景不透明度', 0.46)
    await input('边框宽度', 3)
    await input('圆角', 8)
    for (let i = 0; i < 120 && hudSaved?.skinSettings?.[packId]?.settings?.radius !== 8; i++)
      await new Promise((r) => setTimeout(r, 20))
    assert.equal(hudSaved?.skin, packId)
    const hud = hudSaved.skinSettings[packId]
    assert.equal(hud.params.strength, 64)
    assert.equal(hud.settings.gradient.angle, 178)
    assert.equal(hud.settings.backgroundOpacity, 0.46)
    assert.equal(hud.settings.borderWidth, 3)
    assert.equal(hud.settings.radius, 8)
    await snap('skin-gradient', '.khg-preview')
    await applyCopy('kevin-hud-copy-settings')
    assert.equal(hudSaved.skinSettings[packId].params.strength, 77)
    await selector('.rail-item[aria-label=外观]')
    await click('应用外观')
    await selector('[aria-label=调整玻璃细节]')
    await applyCopy('copy-glass')
    assert.deepEqual(entry.glass, sourceBefore.glass)
    await applyCopy('copy-wallpaper')
    assert.equal(entry.backgroundDim, sourceBefore.backgroundDim)
    assert.equal(entry.wallpapers[0].file, 'meadow.png')
    await snap('wallpaper-copy', '#copy-wallpaper')
    assert.deepEqual(copied, ['glass', 'wallpaper'])
    assert.deepEqual(source, sourceBefore)
    await click('启动器外观')
    await choose('点击与长按特效','星芒轨迹')
    await selector('.game-chip[aria-label^="复制来源"]')
    await until("document.querySelector('.game-chip.active')?.ariaLabel.startsWith('复制来源')")
    await until("document.querySelector('[aria-label=点击与长按特效]')?.textContent.includes('星芒轨迹')")
    await gesture('pointerdown')
    await until("!!document.querySelector('.mitia-hold-star')")
    await gesture('pointerup')
    await click('应用外观')
    await until("document.querySelector('[aria-label=启动特效]')?.textContent.includes('引力奇点')")
    assert.equal(entry.launchWork, 'creators.signal-deck')
    assert.equal(source.launchWork, 'gravity')
    answers['apps:list'].splice(0)
    await win.loadFile(path.join(out,'renderer/index.html'))
    await until("!!document.querySelector('.welcome-discovery')")
    await selector('.rail-item[aria-label=外观]')
    await until("document.querySelector('[aria-label=点击与长按特效]')?.textContent.includes('星芒轨迹')")
    await click('预览长按')
    await until("!!document.querySelector('.mitia-hold-star')")
    await choose('点击与长按特效','无')
    await until("document.querySelector('[aria-label=预览启动器长按特效]')?.disabled && !document.querySelector('.mitia-hold-star')")
    await gesture('pointerdown')
    assert.equal(await run("!!document.querySelector('.mitia-hold-star,.theme-click-shard,canvas.kl-weather-feedback')"),false)
    await gesture('pointerup')
    await choose('点击与长按特效','霜晶迸发')
    await until("!document.querySelector('[aria-label=预览启动器点击特效]')?.disabled")
    await gesture('pointerdown')
    await until("!!document.querySelector('.theme-click-shard')")
    await gesture('pointerup')
    console.log(
      JSON.stringify({
        point: [75, 80],
        launcherClick: choice.click,
        independentLaunch: [entry.launchWork, source.launchWork],
        emptyLibraryClick: true,
        hudParameter: 64,
        gradientAngle: 178,
        backgroundOpacity: 0.46,
        copied: ['hud', ...copied],
        realLaunches: launchCount
      })
    )
  } finally {
    win.destroy()
  }
}
const deadline = setTimeout(() => { console.error("Appearance mixing acceptance timed out"); app.exit(2) }, 90000)
verify().then(
  () => app.quit(),
  (error) => {
    console.error(error)
    app.exit(1)
  }
)
app.on('quit', () => {
  clearTimeout(deadline)
  try {
    rmSync(profile, { recursive: true, force: true })
  } catch {}
})
