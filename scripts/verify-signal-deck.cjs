// node scripts/verify-signal-deck.cjs [built out directory] [report file]
//
// Focused Signal Deck acceptance audit. It runs against the real packaged
// renderer entry, but only asserts the redesigned pack contract:
//   - #17468C app-level ink, square geometry, no font/material takeover
//   - tap/hold changing 01 rain
//   - shared page rain sweep and a vertical launch rain sweep
//   - game-bar rain wipe synced with the real expand/collapse class
//   - one continuous data-ribbon HUD
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const id = 'creators.signal-deck'
const title = '数据骇客'
const base = '#17468C'
const hash = bytes => createHash('sha256').update(bytes).digest('hex')

function observeRain() {
  if (window.signalRainProbe) {
    window.signalRainProbe.words.length = 0
    window.signalRainProbe.frames.length = 0
    return
  }
  const words = []
  const frames = []
  const { fillText } = CanvasRenderingContext2D.prototype
  CanvasRenderingContext2D.prototype.fillText = function (text, x, y, ...rest) {
    if (this.canvas.classList.contains('kl-weather-feedback') && /^[01]{1,4}$/.test(text)) {
      words.push(text)
      frames.push({ x, y })
    }
    return fillText.call(this, text, x, y, ...rest)
  }
  window.signalRainProbe = { words, frames }
}

async function verifyComposition(ctx) {
  const { d, win, api, wait, record, appearance, nav } = ctx
  const registry = await d.run(() => window.api.themeRegistry())
  const pack = registry.packs.find(item => item.manifest.id === id)
  assert.equal(pack?.source, 'bundled')
  assert.deepEqual(pack.warnings, [])
  assert.deepEqual(pack.materials, {})
  assert.equal(pack.manifest.capabilities.includes('materials'), false)
  assert.equal(pack.click.alphabet, '01')
  assert.equal(pack.click.glyphPaint, 'rain')
  assert.equal(pack.click.glyphLayout, 'rain')
  assert.equal(pack.hold.releaseLayout, 'rain')
  assert.equal(pack.launchTransition.runtime, 'rain-sweep')
  assert.equal(pack.launchTransition.direction, 'down')
  assert.equal(pack.launchTransition.screenPass, undefined)
  assert.equal(pack.pageTransition.runtime, 'rain-sweep')
  assert.equal(pack.pageTransition.direction, 'right')
  assert.equal(pack.pageTransition.shader, undefined)
  assert.equal(pack.hud.radius, 0)
  assert.equal(pack.hud.facets, undefined)
  assert.equal(pack.hud.opticalStyle, undefined)
  assert.equal(pack.parameters.find(parameter => parameter.scope === 'theme' && parameter.id === 'ink').storageScope, 'app')
  assert.ok(pack.areas['page.home'])
  assert.equal(Object.keys(pack.areas).length, 28)

  await appearance(d)
  await d.choose('整体主题', title)
  await d.choose('点击与长按特效', title)
  await d.button('应用外观')
  await nav(d, '主页')
  await d.until(() => {
    const rail = document.querySelector('.rail-item.active')
    return rail?.dataset.klTreatment === 'rail' && rail?.dataset.klOptical === 'filament'
  })
  const layout = await d.run(base => {
    const hosts = ['.rail-item.active', '.start-btn', '.home-info', '.select-menu']
    const radii = hosts.map(selector => {
      const node = document.querySelector(selector)
      return node ? getComputedStyle(node).borderRadius : '0px'
    })
    const rail = document.querySelector('.rail-item.active')
    return {
      ink: getComputedStyle(rail).getPropertyValue('--kl-accent').trim().toUpperCase(),
      radii,
      font: document.documentElement.hasAttribute('data-kl-font'),
      material: document.documentElement.hasAttribute('data-kl-material'),
      fontFamily: getComputedStyle(document.querySelector('.hi-title') || document.body).fontFamily,
      rain: !!document.querySelector('canvas.kl-weather[data-kl-signal-field]')
    }
  }, base)
  assert.equal(layout.ink, base)
  assert.deepEqual(layout.radii, ['0px', '0px', '0px', '0px'])
  assert.equal(layout.font, false)
  assert.equal(layout.material, false)
  assert.ok(!/Consolas|JetBrains Mono|Cascadia Mono/.test(layout.fontFamily))
  assert.equal(layout.rain, true)

  // Tap/hold are one changing binary rain, not rings or tether ribbons.
  await d.run(observeRain)
  await d.run(ctx.pointer, 'pointerdown', 410, 260)
  await wait(140)
  await d.run(ctx.pointer, 'pointermove', 428, 286)
  await wait(360)
  await d.run(ctx.pointer, 'pointerup', 438, 296)
  await wait(160)
  const rain = await d.run(() => ({
    words: window.signalRainProbe.words.slice(),
    frames: window.signalRainProbe.frames.length
  }))
  assert.ok(rain.words.length > 8, JSON.stringify(rain))
  assert.ok(new Set(rain.words).size > 2, 'the 01 rain must mutate')
  for (const word of rain.words) assert.match(word, /^[01]{1,4}$/)

  // Game-bar expand/collapse drives a real bar-local rain wipe.
  await d.run(() => document.querySelector('.games-toggle').click())
  const collapsing = await d.until(() => {
    const canvas = document.querySelector('canvas.kl-weather-games')
    return !!canvas && canvas.style.display !== 'none' && canvas.width > 0
  })
  assert.equal(collapsing, true)
  await wait(420)
  await d.run(() => document.querySelector('.games-toggle').click())
  const expanding = await d.until(() => {
    const canvas = document.querySelector('canvas.kl-weather-games')
    return !!canvas && canvas.style.display !== 'none' && canvas.width > 0
  })
  assert.equal(expanding, true)
  await wait(420)

  ctx.samples = process.argv[7] || undefined
  if (ctx.samples) {
    fs.writeFileSync(path.join(ctx.samples, 'signal-home.png'),
      (await win.webContents.capturePage(undefined, { stayHidden: true })).toPNG())
  }
  return { pack, layout, rain, launched: ctx.launched, captured: ctx.captured }
}

async function verifyHud(ctx) {
  const { d, entry, wait, hiddenWindow, driver, setHudFrame } = ctx
  const frame = ctx.api.themedHudFrame({
    phase: 'monitor',
    config: { ...ctx.api.DEFAULT_KEVIN_HUD, skin: id },
    appName: entry.name,
    appGlass: null,
    iconUrl: null,
    fontFamily: null,
    values: { fps: '42' }
  })
  assert.equal(frame.themeSkin?.cssPath, 'hud/ribbon.css')
  assert.equal(frame.themeSkin.radius, 0)
  assert.equal(frame.themeSkin.facets, undefined)
  assert.equal(frame.themeSkin.opticalStyle, undefined)
  assert.equal(frame.themeSkin.accent.toUpperCase(), base)
  setHudFrame(frame)
  const hud = hiddenWindow({
    width: 520,
    height: 85,
    webPreferences: { preload: path.join(ctx.out, 'preload/kevinHud.js') }
  })
  try {
    await hud.loadFile(path.join(ctx.out, 'renderer/hud.html'), { query: { kevinHud: '1' } })
    const h = driver(hud)
    await h.until(() => {
      const art = document.querySelector('.khud-pack-art[data-theme-pkg="creators.signal-deck"]')
      const facet = art?.querySelector(':scope > .facet')
      if (!facet || !facet.getBoundingClientRect().width) return false
      const style = getComputedStyle(facet)
      const surface = art.querySelector(':scope > .surface')
      return art.dataset.packCss === 'hud/ribbon.css' &&
        style.backgroundImage.includes('linear-gradient') &&
        getComputedStyle(surface).backgroundImage.includes('linear-gradient') &&
        style.maskImage === 'none' &&
        style.animationName === 'none' &&
        getComputedStyle(document.querySelector('.kevin-hud-foreground')).borderTopColor ===
          'rgb(' + [1, 3, 5].map(i => parseInt(base.slice(i, i + 2), 16)).join(', ') + ')'
    })
    await wait(400)
    assert.equal(hud.isVisible(), false)
    if (ctx.samples) fs.writeFileSync(path.join(ctx.samples, 'signal-hud.png'),
      (await hud.webContents.capturePage(undefined, { stayHidden: true })).toPNG())
  } finally {
    hud.destroy()
  }
  return { continuousRibbon: true, square: true, accent: base }
}

exports.wallpaper = function wallpaper(light) {
  // Deterministic, locally generated topographic wallpaper for the shared
  // launcher hero without any external media.
  const width = 1024, height = 672, buf = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const u = x / width, v = y / height, grain = Math.sin(x * .83 + y * 1.2) * .6
    let value = light ? 248 - 8 * v : 23 - 12 * v
    for (let i = 0; i < 4; i++) {
      const ridge = .35 + i * .126 + .07 * Math.sin(4.8 * u + i * 1.2) + .024 * Math.sin(21 * u + i)
      if (v > ridge) value = (light ? 231 - i * 11 : 34 - i * 5) + 9 * Math.exp(-(v - ridge) * 13)
    }
    const i = 4 * (y * width + x)
    buf[i] = Math.round(value + (light ? 3 : 6) + grain)
    buf[i + 1] = Math.round(value + grain)
    buf[i + 2] = Math.round(value - (light ? 5 : 4) + grain)
    buf[i + 3] = 255
  }
  return require('electron').nativeImage.createFromBitmap(buf, { width, height }).toPNG()
}

exports.verify = async ctx => {
  const { d, win, api, wait, record, appearance, nav } = ctx
  const { ipcMain } = require('electron')
  ctx.launched = 0
  ctx.captured = 0
  ipcMain.handle('window:captureLaunchFrame', async event => {
    assert.equal(event.sender, win.webContents)
    assert.equal(win.isVisible(), false)
    ctx.captured++
    const source = await win.webContents.capturePage(undefined, { stayHidden: true })
    return 'data:image/jpeg;base64,' + source.toJPEG(88).toString('base64')
  })
  ipcMain.handle('apps:launch', () => {
    ctx.launched++
    return { ok: true }
  })

  if (ctx.prior) {
    assert.deepEqual(fs.readFileSync(path.join(ctx.profile, 'theme-packs', id + '.kltheme')),
      fs.readFileSync(ctx.prior))
    record('upgrade', { legacyArchiveRetained: true })
    return
  }
  if (ctx.restart) {
    const choice = await d.run(() => window.api.themeRegistry().then(result => result.choice))
    assert.equal(choice.global, id)
    assert.equal(choice.click, id)
    assert.equal(choice.hold, id)
    const entries = (await api.AppStore.load()).apps
    const first = entries.find(item => item.id === 'audit')
    assert.equal(first?.themeWorkParams?.[id + '/theme/ink']?.toUpperCase(), '#E7395C')
    record('restored', { pid: process.pid, click: choice.click, hold: choice.hold,
      appInk: first?.themeWorkParams?.[id + '/theme/ink'] })
    return
  }
  if (ctx.bundledOnly) {
    await appearance(d)
    await d.choose('整体主题', title)
    await d.button('应用外观')
    await nav(d, '主页')
    const bundled = await d.run(() => {
      const rail = document.querySelector('.rail-item.active')
      return { treatment: rail?.dataset.klTreatment, optical: rail?.dataset.klOptical,
        rain: !!document.querySelector('canvas.kl-weather[data-kl-signal-field]') }
    })
    assert.deepEqual(bundled, { treatment: 'rail', optical: 'filament', rain: true })
    record('bundledSignalDeck', { official: true, manuallyImported: false, ...bundled })
    return
  }

  const evidence = await verifyComposition(ctx)
  const hud = await verifyHud(ctx)
  evidence.hud = hud

  // Application-level ink: the signal colour is stored on the app work profile,
  // not only in the launcher-wide choice.
  const key = id + '/theme/ink'
  await d.run(key => window.api.updateApp('audit', { themeWorkParams: { [key]: '#E7395C' } }), key)
  await d.until(() => {
    const rail = document.querySelector('.rail-item.active')
    return rail && getComputedStyle(rail).getPropertyValue('--kl-accent').trim().toUpperCase() === '#E7395C'
  })
  await nav(d, '主页')
  await wait(260)

  // Launch must paint the package's vertical rain sweep without a screenshot.
  const launchedAt = ctx.launched
  const capturesBeforeLaunch = ctx.captured
  await d.click('.start-btn')
  await d.until(() => !!document.querySelector('.kl-transition[data-kl-launch-runtime="rain-sweep"] canvas.kl-launch-sweep'))
  await wait(120)
  assert.ok(ctx.launched > launchedAt)
  assert.equal(ctx.captured, capturesBeforeLaunch, 'the launch sweep must not capture the window')
  await wait(1450)
  assert.equal(await d.run(() => !!document.querySelector('.kl-transition')), false)

  // Page navigation uses the shared rain sweep, also without a capture.
  const capturesBeforePage = ctx.captured
  await nav(d, '图库')
  await d.until(() => !!document.querySelector('.stage .kl-page-sweep'))
  await nav(d, '主页')
  await wait(260)
  assert.equal(ctx.captured, capturesBeforePage, 'page transitions must not capture the window')

  await appearance(d)
  const choice = await d.run(() => window.api.themeRegistry().then(result => result.choice))
  assert.equal(choice.global, id)
  assert.equal(choice.click, id)
  assert.equal(choice.hold, id)
  assert.equal(win.isVisible(), false)
  record('signalDeck', {
    ...evidence,
    pid: process.pid,
    appLevelInk: true,
    launchPainted: true,
    launchRainSweep: 'down',
    pageRainSweep: 'right',
    pageScreenshotFree: true,
    gameBarWipe: true,
    hud
  })
}

if (require.main === module) {
  const repo = path.resolve(__dirname, '..')
  const out = path.resolve(process.argv[2] || path.join(repo, 'out'))
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kl-signal-profile-'))
  const archive = path.join(repo, 'theme-sdk', id + '.kltheme')
  const samples = process.argv[3] ? path.join(path.dirname(path.resolve(process.argv[3])), 'signal-samples') : undefined
  if (samples) fs.mkdirSync(samples, { recursive: true })
  try {
    const reports = []
    for (const scenario of ['--signal-deck', '--signal-restart']) {
      const report = path.join(profile, scenario + '.json')
      const child = spawnSync(require('electron'), [path.join(__dirname, 'verify-creator-capabilities.cjs'), archive, out,
        report, scenario, profile, samples || ''],
        { windowsHide: true, stdio: 'inherit', timeout: 155000 })
      if (child.error) throw child.error
      assert.equal(child.status, 0, scenario)
      reports.push(JSON.parse(fs.readFileSync(report, 'utf8')))
    }
    assert.notEqual(reports[0].signalDeck.pid, reports[1].restored.pid)
    if (process.argv[3]) fs.writeFileSync(process.argv[3], JSON.stringify(reports, null, 2))
  } finally {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 140 })
  }
}
