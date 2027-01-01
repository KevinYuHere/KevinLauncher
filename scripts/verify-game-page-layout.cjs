// Run with Electron after building. All apps, records, OCR and paths are fixtures.
const { app, BrowserWindow, ipcMain, protocol } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const nativeHitTests = require('./fixtures/native-hit-tests.cjs')

const output = path.resolve(process.argv[2] || path.join(__dirname, '../out'))
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'kl-game-layout-'))
app.setPath('userData', temp)
app.setPath('sessionData', temp)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('force-device-scale-factor', '1')
app.disableHardwareAcceleration()
protocol.registerSchemesAsPrivileged([{
  scheme: 'kevin-media', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
}])
const longLabel = '具有很长中文名称的测试卡池'.repeat(7)
const entries = [
  'genshin',
  'nte',
  'petitplanet',
  'endfield',
  'identityv',
  'starrail',
  'zzz',
  'arknights',
].map((id) => ({
  id,
  name: id === 'genshin' ? '原神' : longLabel,
  addonId: id,
  launchMethods: [],
  linkedLaunchIds: [],
  wallpapers: [],
  wallpaperIndex: 0,
  wallpaperSettings: {},
  monitorProcessNames: [],
  environmentVariables: {},
  glass: { material: 'blur' },
  homeModules: {},
}))
const pool = {
  group: 'test',
  bannerName: longLabel,
  topRank: 5,
  secondRank: 4,
  count: 2,
  rankCounts: { 4: 1, 5: 1 },
  topPity: 0,
  topPityKnown: true,
  secondPityKnown: true,
}
const screenshot = {
  categories: [{ id: 'fork', label: longLabel }],
  preview: {
    batchId: 'example',
    sources: [{}],
    canFinalize: true,
    requiresAcknowledgement: true,
    issues: [],
    notes: [],
    completeness: { pagesSeen: [1], pagesTotal: 2, missingPages: [2] },
    rows: [
      {
        key: 'example',
        kind: 'pull',
        position: 0,
        sourceIndex: 0,
        pageNumber: 1,
        pageTotal: 2,
        count: 1,
        time: '2026-01-01 12:00:00',
        itemName: '示例',
        rankType: 5,
        poolName: longLabel,
      },
    ],
  },
}
const answers = {
  ...require('./fixtures/renderer-defaults.cjs')(),
  'apps:list': entries,
  'addons:list': entries.map(({ id }) => ({
    id,
    name: id,
    capabilities: { gacha: id !== 'identityv', update: true, gallery: true },
  })),
  'ui:getPrefs': {},
  'runtime:list': [],
  'linked:list': [],
  'playtime:totals': {},
  'archive:list': [],
  'fonts:list': [],
  'app:version': 'fixture',
  'launcher:getSettings': { themeAreas: {}, themeLocks: {} },
  'themes:list': {
    choice: { global: null, areas: {}, disabled: [], scopes: {}, params: {} },
    packs: [{
      manifest: { id: 'example.layout', name: '布局样例', version: '1.0.0', capabilities: ['modules', 'pages'] },
      modules: { details: { id: 'details', name: '布局样例', elements: [{ id: 'message', kind: 'text', text: longLabel }] } },
      pages: { records: { id: 'records', name: 'ExtensionPage'.repeat(8), modules: ['details'] } },
      light: {}, dark: {}, css: {}, patches: {}, materials: {}, areas: {}, parameters: [],
    }],
    safe: false,
    quarantined: [],
    warnings: [],
  },
  'dataDir:get': {},
  'housekeeping:usage': {},
  'gallery:screenshotSuggestion': null,
  'gacha:stats': { total: 2, topRank: 5, secondRank: 4, rankCounts: pool.rankCounts, pools: [pool] },
  'gacha:page': { matched: 0, limit: 30, offset: 0, records: [] },
  'gameHistory:screenshot:analyze': screenshot,
  'gameHistory:petit:ocr': { lines: [{ line: 1, text: longLabel }] },
  'update:status': { phase: 'idle' },
  'update:info': { currentVersion: '1', latestVersion: '2', hasUpdate: true, preDownloadVersion: '3' },
}
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function verify() {
  const fixture = require('./fixtures/interface-review.cjs')
  const review = process.argv.includes('--review') ? fixture : null
  await app.whenReady()
  const icon = fs.readFileSync(path.join(__dirname, '../resources/icon.png'))
  const bundledExtensions = require('./fixtures/bundled-extensions.cjs')
  protocol.handle('kevin-media', request => request.url === 'kevin-media://default/icon.png'
    ? new Response(icon, { headers: { 'Content-Type': 'image/png', 'Access-Control-Allow-Origin': '*' } })
    : bundledExtensions.assetResponse(request) ?? review?.media(request) ?? new Response(null, { status: 404 }))
  ipcMain.handle('annual:read', (_, year) => ({ year, firstYear: year - 1, games: [], cutoff: year + '-01-01', issues: [] }))
  // A packaged Beta can have a higher version than the development checkout.
  const manifest = path.resolve(output, '../package.json')
  const version = fs.existsSync(manifest) ? JSON.parse(fs.readFileSync(manifest, 'utf8')).version : undefined
  answers['themes:list'].packs.unshift(...bundledExtensions(version, output))
  if (review) ipcMain.handle('apps:setHomeModule', (_event, appId, moduleId, patch) => {
    const game = answers['apps:list'].find(entry => entry.id === appId)
    assert(game && game.homeModules && typeof moduleId === 'string')
    assert(Object.keys(patch).every(key => key==='x' || key==='y'), 'Unexpected home module visibility edit')
    assert([patch.x,patch.y].every(f => Number.isFinite(f) && f>=0 && f<=1))
    game.homeModules[moduleId] = {...game.homeModules[moduleId], ...patch}
    return game
  })
  if (review) review.populate(answers, entries, version)
  const checks = []
  let runtimeReads = 0
  for (const [channel, value] of Object.entries(answers)) {
    ipcMain.handle(channel, (_event, ...args) => {
      if (channel === 'runtime:list') runtimeReads++
      if (channel === 'update:info') checks.push(args)
      return value
    })
  }
  const setupReview = review && process.argv.includes('--setup-sweep')
  const existing = setupReview && process.argv.includes('--long')
  const installDir = 'C:\\Example\\KevinLauncher'
  const dataDir = 'C:\\ExampleData\\' + (setupReview && !existing ? 'kevin-launcher' : longLabel)
  const installTarget = { exists: !!existing, isInstalled: !!existing, version: existing ? '9.0.0' : null, fileCount: 0 }
  const versionLabel = setupReview ? answers['app:version'] : '1.0.0'
  const payloadSize = setupReview ? 468435456 : 100
  for (const [channel, value] of Object.entries({
    'installer:info': {
      defaultDir: installDir,
      prefillDir: installDir,
      target: installTarget,
      detected: null,
      running: existing ? [installDir + '\\KevinLauncher.exe'] : [],
      version: versionLabel,
      payloadSize,
      dataDir,
    },
    'installer:inspect': installTarget,
    'installer:freeSpace': existing ? 3200000 : setupReview ? 67890000000 : 200,
    'installer:running': [],
    'uninstaller:info': { installDir, dataDir, version: versionLabel, installSize: payloadSize, dataSize: setupReview ? 2610000000 : 10 },
    'gameDiscovery:scan': { mode: 'quick', candidates: [], warnings: [] },
    'playtime:summary': fixture.summary,
  }))
    ipcMain.handle(channel, () => value)
  let finishInstall
  ipcMain.handle(
    'installer:run',
    () =>
      new Promise((resolve) => {
        finishInstall = resolve
      }),
  )
  ipcMain.handle('uninstaller:run', () => undefined)
  const win = new BrowserWindow({
    width: 950,
    height: 680,
    frame: false,
    show: false,
    skipTaskbar: true,
    focusable: false,
    webPreferences: {
      preload: path.join(output, 'preload/index.js'),
      sandbox: true,
      offscreen: true,
      backgroundThrottling: false,
    },
  })
  win.webContents.on('console-message', event => {
    if (event.level === 'error') console.error(event.message)
  })
  const run = (expression) => win.webContents.executeJavaScript(expression)
  async function until(condition, execute = run, timeout = 6000) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      if (await execute(condition)) return
      await delay(35)
    }
    throw Error(condition + ' — ' + (await execute('document.body.innerText.slice(0,650)')))
  }
  async function click(selector) {
    const q = 'document.querySelector(' + JSON.stringify(selector) + ')'
    await until(q)
    await run(q + '.click()')
  }
  async function button(label) {
    const q =
      "[...document.querySelectorAll('button')].find(b=>b.innerText.includes(" + JSON.stringify(label) + '))'
    await until(q)
    await run(q + '.click()')
  }
  async function pickGame(index) {
    await click('.rail-item[aria-label="主页"]')
    await run('document.querySelectorAll(".game-chip")[' + index + '].click()')
    await until('document.querySelector(".home")')
  }
  async function nav(label) {
    await click('.rail-item[aria-label="' + label + '"]')
    await until('document.querySelector(".page")')
    await delay(370)
  }
  async function checkAnnualReport() {
    win.setContentSize(1440, 900)
    await run(`window.reportTransitions = []
      document.addEventListener('transitionend', function record(e) {
        if (!e.target.matches('.annual-view') || e.propertyName !== 'opacity') return
        window.reportTransitions.push(e.target.dataset.open)
        if (e.target.dataset.open === 'false') document.removeEventListener('transitionend', record)
      })`)
    await click('.rail-item[aria-label="年度游戏报告"]')
    await until('document.querySelector(".annual-view")?.dataset.open === "true"')
    const frame = win.webContents.mainFrame.frames.find(f => f.url === 'about:srcdoc')
    const report = expression => frame.executeJavaScript(expression)
    await until("document.body.dataset.page === 'cover' && !turning && document.querySelector('.brand img').naturalWidth > 0", report)
    const reduced = await report("matchMedia('(prefers-reduced-motion: reduce)').matches")
    const boxes = await report(`Array.from(document.querySelectorAll('header button'), b => ({
      name: b.dataset.action, ...b.getBoundingClientRect().toJSON()
    })).filter(box => box.width)`)
    assert.deepEqual(boxes.map(b => b.name), reduced ? ['exit', 'years', 'info', 'toc'] : ['exit', 'years', 'auto', 'info', 'toc'])
    await nativeHitTests(win, boxes, 1)
    if (!reduced) {
      await report("document.querySelector('#autoplay').click()")
      assert.equal(await report("document.querySelector('#autoplay').ariaPressed"), 'true')
      await until("document.body.dataset.page !== 'cover' && !turning", report, 9000)
    }
    await report("document.querySelector('[data-action=info]').click()")
    assert.ok(await report("document.querySelector('dialog').open"))
    assert.equal(await report("document.querySelector('#autoplay').ariaPressed"), 'false')
    await report("document.querySelector('[data-action=close]').click()")
    await report("document.querySelector('[data-action=exit]').click()")
    await until('!document.querySelector(".annual-view") && !document.querySelector(".app-anim").inert')
    assert.deepEqual(await run('window.reportTransitions'), reduced ? [] : ['true', 'false'])
    await nativeHitTests(win, await run(`[{name:'title bar', ...document.querySelector('.topbar-drag').getBoundingClientRect().toJSON()}]`), 2)
    console.log('Verified annual report controls, transitions and title bar restoration.')
  }
  function pageGeometry() {
    const page = document.querySelector('.page')
    const header = page.querySelector('.page-header').getBoundingClientRect()
    const body = page.querySelector('.page-body').getBoundingClientRect()
    const stage = page.parentElement.getBoundingClientRect()
    const overflow = []
    for (const el of page.querySelectorAll('.page-actions, .btn, [role=combobox], [role=switch], .settings-action, .panel')) {
      const box = el.getBoundingClientRect()
      if (!box.width || !box.height || el.closest('.collapse:not(.open) .collapse-body, [aria-hidden=true]')) continue
      if (box.left < body.left - 1 || box.right > body.right + 1)
        overflow.push([el.className, el.getAttribute('aria-label') || el.textContent.slice(0, 30), box.left, box.right])
    }
    return { width: innerWidth, header: [header.left,header.right], body: [body.left,body.right],
      gutters: [body.left - stage.left, stage.right - body.right], overflow }
  }
  const layoutErrors = []
  async function checkPage(label) {
    const geometry = await run('(' + pageGeometry.toString() + ')()')
    console.log(label, JSON.stringify(geometry))
    assert.deepEqual(geometry.header, geometry.body, label + ' header/body alignment')
    assert.ok(geometry.gutters[0] >= 12 && Math.abs(geometry.gutters[0] - geometry.gutters[1]) <= 1, label + ' gutters')
    if (geometry.overflow.length) layoutErrors.push([label, geometry])
  }
  function gachaEditorGeometry() {
    const row = document.querySelector('.gacha-url')
    const panel = row.parentElement
    const editor = row.querySelector('.inline-edit').getBoundingClientRect()
    const bounds = row.getBoundingClientRect()
    return {
      width: innerWidth,
      fullWidth: bounds.width > 40 && editor.height > 0 && Math.abs(editor.width - bounds.width) < 1,
      actionsBelow: [...panel.querySelectorAll(':scope > .btn')].every(button =>
        button.getBoundingClientRect().top > bounds.bottom),
      contained: panel.scrollWidth <= panel.clientWidth && row.scrollWidth <= row.clientWidth,
    }
  }
  async function checkGachaEditor() {
    const geometry = await run('(' + gachaEditorGeometry.toString() + ')()')
    assert.ok(geometry.fullWidth && geometry.actionsBelow && geometry.contained, JSON.stringify(geometry))
  }
  async function drawTab(id) {
    await click('.draw-toolbar button[data-seg="' + id + '"]')
    await until('document.querySelector(\'.draw-toolbar button[data-seg="' + id + '"]\').classList.contains("active")')
  }
  async function checkGachaLayout() {
    for (const width of [1280, 900, 600, 470]) {
      win.setContentSize(width, 650)
      await until('innerWidth === ' + width)
      await drawTab('history')
      await delay(120)
      await checkMenu('.gacha-rank-filter .select-trigger', true)
      await drawTab('manage')
      await until('document.querySelector(".gacha-url")?.offsetWidth')
      await checkGachaEditor()
    }
  }
  async function checkMenu(selector, enforceMargin = false) {
    const q = 'document.querySelector(' + JSON.stringify(selector) + ')'
    await until(q)
    await run(q + '.scrollIntoView({block:"center",inline:"nearest",behavior:"instant"})')
    await delay(100)
    await run(
      q + '.focus();' + q + '.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",bubbles:true}))',
    )
    await until('document.querySelector("[role=listbox]:not([aria-hidden=true])")')
    const measures = await run('(' + measure.toString() + ')(' + JSON.stringify(selector) + ')')
    if (enforceMargin) console.log('menu geometry', JSON.stringify(measures))
    assert.ok(measures.left >= 0 && measures.right <= measures.viewportWidth, JSON.stringify(measures))
    assert.ok(
      measures.menuLeft >= 0 && measures.menuRight <= measures.viewportWidth,
      JSON.stringify(measures),
    )
    assert.ok(
      measures.menuTop >= 0 && measures.menuBottom <= measures.viewportHeight,
      JSON.stringify(measures),
    )
    assert.ok(measures.unclipped, 'option label clipped ' + JSON.stringify(measures))
    assert.ok(measures.clickable, 'menu behind its overlay ' + JSON.stringify(measures))
    if (enforceMargin) {
      assert.ok(
        Math.abs(measures.right - measures.contentRight) < 1,
        'trigger right margin ' + JSON.stringify(measures),
      )
      assert.ok(
        Math.abs(measures.menuRight - measures.contentRight) < 1,
        'menu right margin ' + JSON.stringify(measures),
      )
    }
    await run(q + '.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))')
    await until('!document.querySelector("[role=listbox]")')
  }
  function measure(selector) {
    const page = document.querySelector('.page')
    const button = document.querySelector(selector)
    const boundary = button.closest('.theme-library') || page
    const pageBox = boundary.getBoundingClientRect()
    const trigger = button.getBoundingClientRect()
    const menu = document.querySelector('[role=listbox]')
    const rect = menu.getBoundingClientRect()
    return {
      left: trigger.left,
      right: trigger.right,
      menuLeft: rect.left,
      menuRight: rect.right,
      menuTop: rect.top,
      menuBottom: rect.bottom,
      viewportWidth: innerWidth,
      viewportHeight: innerHeight,
      contentRight:
        pageBox.left + boundary.clientLeft + boundary.clientWidth - parseFloat(getComputedStyle(boundary).paddingRight),
      clickable: menu.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + 12)),
      unclipped: [...menu.querySelectorAll('.select-option-label')].every(
        (label) => label.scrollWidth <= label.clientWidth + 1 && label.scrollHeight <= label.clientHeight + 1,
      ),
    }
  }
  if (review) {
    await review.run({ win, run, until, click, button, delay, output, answers, finishInstall: () => finishInstall() })
    win.destroy()
    return
  }
  await win.loadURL('about:blank')
  win.webContents.debugger.attach('1.3')
  await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
  await win.loadFile(path.join(output, 'renderer/index.html'))
  await until('document.querySelector(".home")')
  win.webContents.send('window:shown')
  await delay(150)
  assert.equal(runtimeReads, 1, 'startup must request the runtime once')
  assert.deepEqual(checks, entries.map(({ id }) => [id, false, false]), 'one cheap startup check per game')
  console.log('Verified automatic checks', JSON.stringify({ runtimeReads, games: checks.length }))
  await checkAnnualReport()
  for (const width of [1280, 900, 470]) {
    win.setContentSize(width, 650)
    await until('innerWidth === ' + width)
    await delay(100)
    const bar = await run(`(() => {
      const games = document.querySelector('.games')
      const controls = document.querySelector('.win-controls').getBoundingClientRect()
      const drag = document.querySelector('.topbar-drag').getBoundingClientRect()
      games.dispatchEvent(new WheelEvent('wheel', {bubbles:true,deltaY:1000}))
      const add = document.querySelector('.game-add').getBoundingClientRect()
      const right = games.getBoundingClientRect().right
      return { width: innerWidth, controls: [controls.left,controls.right], drag: drag.width,
        overflow: games.scrollWidth > games.clientWidth + 1, scrolled: games.scrollLeft, addVisible: add.right <= right + 1 }
    })()`)
    console.log('游戏栏', JSON.stringify(bar))
    assert.ok(bar.controls[1] <= width && bar.drag >= 24 && bar.addVisible)
    if (bar.overflow) assert.ok(bar.scrolled > 0)
    for (const label of ['使用时长', '图库', '更新', '关联启动', '抽卡记录', '高级功能']) {
      await nav(label)
      if (label === '高级功能') await button('模块管理')
      await checkPage(label)
    }
    await button('打开页面')
    await until('document.querySelector(".dynamic-module")')
    await delay(370)
    await checkPage('扩展页面')
    for (const label of ['设置', '外观']) {
      await nav(label)
      await checkPage('应用' + label)
      await click('button[data-seg="launcher"]')
      await delay(400)
      await checkPage('启动器' + label)
      if (label === '外观') {
        await checkMenu('.theme-library .select-trigger', true)
        await button('选择区域主题')
        await checkPage('区域混搭')
        await nav('高级功能')
        await button('扩展管理')
        await checkPage('扩展包管理')
      }
    }
  }
  assert.deepEqual(layoutErrors, [], 'controls outside the page content')
  await nav('抽卡记录')
  await checkGachaLayout()
  answers['themes:list'].choice.global = 'creators.signal-deck'
  win.webContents.send('themes:changed')
  await until('document.querySelector(".gacha-page .panel[data-kl-optical=filament]")')
  await button('更新记录')
  await until('document.querySelector("button.toast")?.innerText.includes("请先粘贴抽卡记录链接")')
  const toast = await run("document.querySelector('.toast').getBoundingClientRect().toJSON()")
  assert.ok(toast.left >= 15 && toast.right <= (await run('innerWidth')) - 15)
  await click('button.toast')
  await until('!document.querySelector(".toast")')
  await click('.gacha-url .inline-edit')
  await until('document.querySelector(".gacha-url .inline-edit-input[data-kl-optical=filament]:focus")')
  await win.webContents.insertText('https://example.invalid/' + 'x'.repeat(1200))
  await checkGachaEditor()
  await click('.gacha-url .inline-edit-btn')
  await until('document.querySelector(".gacha-url .inline-edit-text")?.textContent.length > 1200')
  await checkGachaLayout()
  await nav('更新')
  for (const width of [900, 470]) {
    win.setContentSize(width, 650)
    await until('innerWidth === ' + width)
    for (const [mainProgress, progress, message] of [[0, 0, '正在准备更新清单…'], [1, 0.42, '正在校验更新文件…']]) {
      win.webContents.send('update:progress', { appId: 'genshin', mode: 'update', phase: 'checking',
        progress, mainProgress, message, downloadedBytes: 0, totalBytes: 0 })
      await until('document.querySelectorAll(".update-page .update-progress [role=progressbar]").length === 2 && ' +
        'document.querySelector(".update-progress").textContent.includes(' + JSON.stringify(message) + ')')
      await delay(250)
      const geometry = await run(`(() => {
        const panel = document.querySelector('.update-page .update-progress')
        const bars = [...panel.querySelectorAll('[role=progressbar]')]
        const [a,b] = bars.map(el => el.getBoundingClientRect())
        return { contained: panel.scrollWidth <= panel.clientWidth && a.left === b.left && a.right === b.right &&
          a.bottom < b.top && a.left >= 0 && b.right <= innerWidth,
          values: bars.map(el => el.ariaValueNow) }
      })()`)
      assert.deepEqual(geometry, { contained: true, values: [String(mainProgress * 100), progress ? '42' : null] })
    }
  }
  console.log('Verified separate game and local progress bars in the data hacker theme at 900 and 470px.')
  win.webContents.send('update:progress', { appId: 'genshin', mode: 'update', phase: 'idle', progress: 0,
    downloadedBytes: 0, totalBytes: 0 })
  await nav('抽卡记录')
  answers['themes:list'].choice.global = null
  win.webContents.send('themes:changed')
  await until('!document.querySelector(".gacha-page .panel[data-kl-optical]")')
  await pickGame(1)
  await nav('抽卡记录')
  await checkMenu('.gacha-rank-filter .select-trigger', true)
  await drawTab('manage')
  await button('选择历史截图并识别')
  await checkMenu('#nte-batch-category')
  await checkMenu('#nte-batch-rank')
  await checkMenu('[aria-label="第 1 行星级"]')
  await checkMenu('[aria-label="第 1 行卡池类型"]')
  await click('button[aria-label="关闭截图核对"]')
  await pickGame(2)
  await nav('抽卡记录')
  await drawTab('manage')
  await button('从图片提取文字')
  await checkMenu('#petit-ocr-row')
  await checkMenu('#petit-ocr-field')
  await click('button[aria-label="关闭图片文字填表辅助"]')
  await pickGame(3)
  await nav('抽卡记录')
  await until('document.querySelector("[aria-label=终末地官方寻访页面链接]")')
  await nav('图库')
  await until('document.querySelector(".empty-title")')
  await nav('更新')
  await until('document.querySelector(".desc dd")')
  assert.ok(
    await run("document.querySelector('.page').scrollWidth <= document.querySelector('.page').clientWidth"),
  )
  await pickGame(4)
  await nav('更新')
  assert.ok(await run("document.body.innerText.includes('idv-login')"))
  for (const index of [5, 6, 7]) {
    await pickGame(index)
    await nav('抽卡记录')
    await checkMenu('.gacha-rank-filter .select-trigger', true)
  }
  await nav('使用时长')
  await until('document.querySelectorAll(".heatmap-wrap [data-day]").length === 371')
  assert.ok(await run(`!!document.querySelector('.hm-days [data-level="4"]')`))
  await nav('关联启动')
  await until('document.querySelector(".page .empty-title")?.textContent === "还没有关联启动"')
  assert.ok(await run("!![...document.querySelectorAll('.page button:not(:disabled)')].find(b=>b.textContent.includes('新增关联启动'))"))
  await click('.game-add')
  await checkMenu('[aria-label="绑定游戏模块"]')
  await click('[aria-label="关闭添加应用"]')
  async function loadRole(hash, selector) {
    await win.loadURL('about:blank')
    await win.loadFile(path.join(output, 'renderer/index.html'), { hash })
    await until('document.querySelector(' + JSON.stringify(selector) + ')')
  }
  // A critical launcher update can finish downloading just after the user
  // starts a pre-download. The game button must remain reachable underneath.
  answers['update:info'].hasUpdate = false
  const game = { appId: 'genshin', mode: 'preDownload', progress: 0.4, downloadedBytes: 40, totalBytes: 100 }
  ipcMain.handle('update:start', (_event, id, mode) => {
    assert.equal(id, game.appId)
    assert.equal(mode, game.mode)
    win.webContents.send('update:progress', { ...game, phase: 'downloading' })
  })
  ipcMain.handle('update:cancel', (_event, id) => {
    assert.equal(id, game.appId)
    win.webContents.send('update:progress', { ...game, phase: 'paused' })
  })
  const offer = { version: '9.9.9', critical: true }
  const waiting = { ...offer, phase: 'waitingForGame', percent: 100, transferred: 100, total: 100,
    bytesPerSecond: 0, installPercent: 0, message: '游戏更新和预下载全部完成或暂停后，启动器会自动安装更新。' }
  for (const width of [900, 470]) {
    win.setContentSize(width, 650)
    await loadRole('', '[aria-label="开始预下载"]')
    await click('[aria-label="开始预下载"]')
    await until('document.querySelector("[aria-label=暂停预下载]")')
    win.webContents.send('app-update:available', offer)
    win.webContents.send('app-update:state', waiting)
    await until('document.querySelector(".rail-update-btn")?.ariaLabel.includes("自动安装") && !document.querySelector(".update-modal,.critical-blocker")')
    await run('document.querySelector(".rail-update-btn").focus()')
    await until('document.querySelector(".rail-pop")?.innerText.includes("等待安装")')
    await delay(300)
    assert.ok(await run(`(() => {
      const popup = document.querySelector('.rail-pop').getBoundingClientRect()
      const pause = document.querySelector('[aria-label=暂停预下载]')
      const box = pause.getBoundingClientRect()
      return popup.left >= 0 && popup.right <= innerWidth && popup.top >= 0 && popup.bottom <= innerHeight &&
        pause.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
    })()`), 'Waiting for launcher installation should leave pre-download controls accessible at ' + width)
    await click('[aria-label="暂停预下载"]')
    await until('document.querySelector("[aria-label=继续预下载]")')
    win.webContents.send('app-update:state', { ...waiting, phase: 'installing' })
    await until('document.querySelector(".rail-update-btn")?.ariaLabel.includes("正在安装")')
  }
  console.log('Verified pre-download controls during a pending critical launcher update.')
  await loadRole('viewer=' + encodeURIComponent(installDir + '\\' + longLabel + '.png'), '.viewer-actions')
  assert.ok(
    await run("document.querySelector('.viewer-actions').getBoundingClientRect().right <= innerWidth"),
  )
  win.setContentSize(940, 620)
  await loadRole('install', '.setup-path input')
  await button('下一步')
  await until('document.querySelector(".setup-list")')
  await button('开始安装')
  await until('document.querySelector("[aria-label=安装进度]")')
  win.webContents.send('installer:progress', { phase: 'copying', done: 40, total: 100, current: longLabel })
  await until('document.querySelector("[aria-label=安装进度]").getAttribute("aria-valuenow")==="40"')
  finishInstall()
  await until('document.body.innerText.includes("安装完成")')
  await loadRole('uninstall', '[role=checkbox]')
  const check = '.setup-check [role=checkbox]'
  assert.equal(
    await run('document.querySelector(' + JSON.stringify(check) + ').getAttribute("aria-checked")'),
    'true',
  )
  await click(check)
  await until('document.querySelector(".setup-warn")')
  assert.equal(
    await run('document.querySelector(' + JSON.stringify(check) + ').getAttribute("aria-checked")'),
    'false',
  )
  await click(check)
  await until('!document.querySelector(".setup-warn")')
  await button('确认卸载')
  await until('document.querySelector("[aria-label=卸载进度]")')
  ipcMain.removeHandler('apps:list')
  ipcMain.handle('apps:list', () => [])
  await loadRole('', '.welcome-discovery')
  await button('快速查找')
  await until('document.querySelector(".game-discovery-empty")')
  win.destroy()
  console.log('Verified game pages and popup geometry with narrow, wide and long-label fixtures.')
}
verify().then(
  () => app.exit(0),
  (error) => {
    console.error(error)
    app.exit(1)
  },
)
app.on('quit', () => {
  try {
    fs.rmSync(temp, { recursive: true, force: true })
  } catch {
    /* Chromium can still own transient cache files. */
  }
})
