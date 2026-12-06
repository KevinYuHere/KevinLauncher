#!/usr/bin/env node
/**
 * KEVIN HUD announce → monitor content-handover verifier.
 *
 * This is an isolated Electron main process. It loads ONLY the built HUD entry
 * (`<out>/hud.html` or `<out>/renderer/hud.html`) with a tiny verifier preload,
 * mounts the real React overlay in an offscreen BrowserWindow, and drives the
 * real frame channel. It never starts the launcher, reads a user profile, opens
 * a visible window, samples hardware, launches a game or touches user data.
 *
 * The run proves the trajectory the user can see:
 *   1. the announcement is shown and settled;
 *   2. the main-process `monitor` deadline arrives before a live sample, so the
 *      announcement stays visible instead of switching to a placeholder bank;
 *   3. the first populated monitor frame starts exactly one finite handover;
 *   4. at start / half / end the outgoing identity and incoming bank masks are
 *      complementary (measured from real computed styles and screenshot pixels);
 *   5. a normal telemetry refresh cannot restart the stage;
 *   6. exit removes the transient copy and a late monitor cannot resurrect it.
 *
 * `--fallback` checks the bounded "no sample ever arrives" path instead.
 *
 * Usage (Node re-execs the repository Electron):
 *   node scripts/verify-hud-handover.cjs --out release-beta-x/source/out
 *   node_modules/electron/dist/electron.exe scripts/verify-hud-handover.cjs \
 *     --out out --evidence C:\temp\hud-handover
 *
 * Screenshots and a JSON evidence report are written to `--evidence` (a temp
 * directory by default). The HUD build directory is only read.
 */
'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { pathToFileURL } = require('node:url')

const SCRIPT_PATH = __filename
const ROOT = path.resolve(__dirname, '..')

let electronApi = null
try {
  const loaded = require('electron')
  if (loaded && typeof loaded === 'object' && loaded.app && loaded.BrowserWindow) {
    electronApi = loaded
  }
} catch {
  // The bootstrap below reports a missing Electron installation.
}
if (!electronApi) {
  relaunchUnderElectron()
  // relaunchUnderElectron() never returns.
}

const { app, BrowserWindow } = electronApi
app.disableHardwareAcceleration()

function relaunchUnderElectron() {
  let executable = null
  try {
    const candidate = require('electron')
    if (typeof candidate === 'string') executable = candidate
  } catch {
    // Fall through to the conventional local install.
  }
  if (!executable) {
    const binary = process.platform === 'win32' ? 'electron.exe' : 'electron'
    executable = path.join(ROOT, 'node_modules', 'electron', 'dist', binary)
  }
  if (!executable || !fs.existsSync(executable)) {
    console.error(JSON.stringify({
      ok: false,
      error: 'Electron executable not found; run npm install first.',
      script: SCRIPT_PATH
    }))
    process.exit(1)
    return
  }
  const environment = { ...process.env }
  delete environment.ELECTRON_RUN_AS_NODE
  const child = spawnSync(executable, [SCRIPT_PATH, ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: environment,
    windowsHide: false
  })
  process.exit(typeof child.status === 'number' ? child.status : 1)
}

function argument(name, fallback) {
  const index = process.argv.indexOf(name)
  if (index >= 0 && index + 1 < process.argv.length) return process.argv[index + 1]
  return fallback
}

const OUT_DIR = path.resolve(argument('--out', path.join(ROOT, 'out')))
const EVIDENCE_DIR = path.resolve(
  argument('--evidence', path.join(os.tmpdir(), `kl-hud-handover-${process.pid}`))
)
const FALLBACK_ONLY = process.argv.includes('--fallback')
const PRELOAD = path.join(__dirname, 'verify-hud-handover-preload.cjs')

const report = { stages: [], assertions: [], errors: [] }
const state = { sequence: 0 }

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function hudEntry() {
  const direct = path.join(OUT_DIR, 'hud.html')
  if (fs.existsSync(direct)) return direct
  const nested = path.join(OUT_DIR, 'renderer', 'hud.html')
  if (fs.existsSync(nested)) return nested
  throw new Error(`hud.html not found under ${OUT_DIR} (run a build first)`)
}

function baseConfig(overrides = {}) {
  return {
    enabled: true,
    alwaysVisible: true,
    absorbLauncher: false,
    displaySeconds: 6,
    sampleSeconds: 1,
    direction: 'left',
    bounce: 0.275,
    ripple: 1,
    positionMode: 'preset',
    anchor: 'center',
    x: 50,
    y: 3,
    width: 448,
    maxWidth: 1600,
    height: 48,
    radius: 24,
    borderWidth: 0,
    borderColor: '#00000000',
    backgroundMode: 'solid',
    material: 'blur',
    backgroundColor: '#000000',
    backgroundOpacity: 0,
    foregroundOpacity: 1,
    textColor: '#ffffff',
    iconColor: null,
    textOffsetX: 0,
    textOffsetY: 0,
    iconOffsetX: 0,
    iconOffsetY: 0,
    fontScale: 1,
    itemGap: 8,
    contentPadding: 12,
    monitor: 'primary',
    autoWidth: false,
    restoreLauncher: false,
    hotkey: null,
    metrics: ['fps', 'cpu', 'gpu'],
    ...overrides
  }
}

function frame(phase, config, values = {}) {
  state.sequence += 1
  return {
    phase,
    config,
    appName: 'Handover Trace',
    iconUrl: null,
    fontFamily: null,
    appGlass: null,
    values,
    __sequence: state.sequence
  }
}

async function evaluate(window, expression) {
  return window.webContents.executeJavaScript(expression, true)
}

async function waitFor(window, expression, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await evaluate(window, expression)) return
    await sleep(16)
  }
  throw new Error(`timeout waiting for ${expression}`)
}

function pass(message) {
  report.assertions.push(message)
}

const STATE_EXPR = `(() => {
  const root = document.querySelector('.kevin-hud-root')
  const surface = document.querySelector('.kevin-hud-surface')
  const content = document.querySelector('.kevin-hud-content')
  const bank = document.querySelector('.kevin-hud-bank')
  const ghost = document.querySelector('.kevin-hud-handover-out')
  const identity = ghost || document.querySelector('.kevin-hud-identity')
  const style = (element) => element ? getComputedStyle(element) : null
  const css = (element, property) => element ? getComputedStyle(element).getPropertyValue(property) : null
  return {
    phase: root?.dataset.phase ?? null,
    handover: surface?.dataset.khudHandover ?? null,
    direction: surface?.dataset.khudHandoverDirection ?? null,
    front: css(content, '--khud-handover-front'),
    timing: style(content)?.animationTimingFunction ?? null,
    bankMask: style(bank)?.maskImage ?? null,
    ghostMask: style(ghost)?.maskImage ?? null,
    ghostPresent: Boolean(ghost),
    bankPresent: Boolean(bank),
    oldName: identity?.querySelector('.kevin-hud-app-name')?.textContent ?? null,
    oldStatus: identity?.querySelector('.kevin-hud-launching')?.textContent ?? null,
    bankText: bank?.textContent ?? null,
    animations: (content?.getAnimations?.() ?? []).map((animation) => ({
      name: animation.animationName ?? null,
      playState: animation.playState,
      currentTime: Math.round(Number(animation.currentTime) || 0)
    }))
  }
})()`

async function snapshot(window, name, captureImage = false) {
  const result = {
    name,
    state: await evaluate(window, STATE_EXPR),
    pixels: captureImage ? await capture(window, name) : null
  }
  report.stages.push(result)
  return result
}

async function capture(window, name) {
  const image = await window.webContents.capturePage()
  const file = path.join(EVIDENCE_DIR, `${name}.png`)
  fs.writeFileSync(file, image.toPNG())
  // NativeImage bitmaps are BGRA on Windows. The verifier injects red for the
  // outgoing identity and green for the incoming bank, so a simple strong-colour
  // count measures how much of each side is actually painted.
  const bitmap = image.toBitmap()
  let red = 0
  let green = 0
  for (let index = 0; index + 3 < bitmap.length; index += 4) {
    const blue = bitmap[index]
    const greenChannel = bitmap[index + 1]
    const redChannel = bitmap[index + 2]
    const alpha = bitmap[index + 3]
    if (alpha <= 32) continue
    if (redChannel > 150 && greenChannel < 110 && blue < 110) red += 1
    if (greenChannel > 150 && redChannel < 110 && blue < 110) green += 1
  }
  return { file, width: image.getSize().width, height: image.getSize().height, red, green }
}

function maskStops(mask, direction = 'to right') {
  if (typeof mask !== 'string') return null
  const body = new RegExp(`^linear-gradient\\(${direction},\\s*(.*)\\)$`).exec(mask)?.[1]
  if (!body) return null
  const parts = [...body.matchAll(/(?:rgb\(0, 0, 0\)|rgba\(0, 0, 0, 0\))\s+(-?[\d.]+)%/g)]
    .map((match) => Number.parseFloat(match[1]))
  return parts.length === 2 ? parts : null
}

function assertComplementary(stage, label) {
  const bank = maskStops(stage.state.bankMask)
  const ghost = maskStops(stage.state.ghostMask)
  assert.ok(bank, `${label}: bank must have a directional mask`)
  assert.ok(ghost, `${label}: outgoing identity must have its own inverse mask`)
  assert.equal(bank[0], ghost[0], `${label}: both masks share the same leading stop`)
  assert.equal(bank[1], ghost[1], `${label}: both masks share the same trailing stop`)
  assert.ok(bank[0] < bank[1], `${label}: the feather must travel forward`)
  return { bank, ghost }
}

async function seek(window, ms) {
  const animations = await evaluate(window, `(() => {
    const content = document.querySelector('.kevin-hud-content')
    const animations = content?.getAnimations?.() ?? []
    for (const animation of animations) {
      animation.pause()
      animation.currentTime = ${ms}
    }
    return animations.map((animation) => ({
      name: animation.animationName,
      currentTime: Math.round(Number(animation.currentTime) || 0),
      playState: animation.playState
    }))
  })()`)
  await sleep(40)
  return animations
}

async function runFallbackOnly(window, monitorConfig) {
  window.webContents.send('kevinHud:frame', frame('monitor', monitorConfig, {}))
  await waitFor(window, `document.querySelector('.kevin-hud-root')?.dataset.phase === 'monitor'`)
  await sleep(80)
  const waiting = await snapshot(window, 'fallback-waiting', true)
  assert.equal(waiting.state.phase, 'monitor')
  assert.equal(waiting.state.handover, null, 'fallback: no handover before the deadline')
  assert.equal(waiting.state.bankPresent, false, 'fallback: bank must stay hidden while waiting')
  assert.equal(waiting.state.oldName, 'Handover Trace', 'fallback: announcement remains visible')
  pass('fallback: the announcement remains visible while no sample is available')

  await waitFor(
    window,
    `document.querySelector('.kevin-hud-surface')?.dataset.khudHandover === 'announce-monitor'`,
    3_500
  )
  await sleep(16)
  await seek(window, 0)
  const start = await snapshot(window, 'fallback-start', true)
  assert.ok(Number.parseFloat(start.state.front) <= -19, 'fallback: the run starts at the hidden edge')
  pass('fallback: the bounded deadline still starts exactly one handover')

  await waitFor(
    window,
    `document.querySelector('.kevin-hud-surface')?.dataset.khudHandover !== 'announce-monitor'`,
    3_500
  )
  await sleep(60)
  const settled = await snapshot(window, 'fallback-settled', true)
  assert.equal(settled.state.handover, null)
  assert.equal(settled.state.ghostPresent, false, 'fallback: the transient copy is removed')
  assert.ok(String(settled.state.bankText).includes('FPS--'), 'fallback: the placeholder bank is readable')
  pass('fallback: the placeholder bank settles and the transient copy is removed')
}

async function runMain(window, monitorConfig) {
  window.webContents.send('kevinHud:frame', frame('monitor', monitorConfig, {}))
  await waitFor(window, `document.querySelector('.kevin-hud-root')?.dataset.phase === 'monitor'`)
  await sleep(140)
  const waiting = await snapshot(window, 'monitor-waiting-for-sample', true)
  assert.equal(waiting.state.phase, 'monitor', 'the main process deadline is real')
  assert.equal(waiting.state.handover, null, 'no handover may start on the empty deadline frame')
  assert.equal(waiting.state.bankPresent, false, 'no placeholder bank is rendered while waiting')
  assert.equal(waiting.state.oldName, 'Handover Trace', 'the announcement remains the visible content')
  assert.equal(waiting.state.oldStatus, '启动中', 'the launch status remains readable')
  assert.equal(waiting.pixels.red > 0, true, 'the outgoing identity is actually painted')
  assert.equal(waiting.pixels.green, 0, 'the incoming bank is not painted before its data arrives')
  pass('empty monitor deadline keeps the announcement and paints no placeholder bank')

  window.webContents.send(
    'kevinHud:frame',
    frame('monitor', monitorConfig, { fps: '144', cpu: '31%', gpu: '72%' })
  )
  await waitFor(
    window,
    `document.querySelector('.kevin-hud-surface')?.dataset.khudHandover === 'announce-monitor'`,
    2_000
  )
  await sleep(16)
  const liveStart = await evaluate(window, STATE_EXPR)
  const liveTime = liveStart.animations.find((animation) => animation.name === 'kevin-hud-handover-front')?.currentTime ?? 0
  assert.ok(liveTime >= 0, 'the handover uses a real Web Animations clock')
  await sleep(80)
  const liveProgress = await evaluate(window, STATE_EXPR)
  const progressTime = liveProgress.animations.find((animation) => animation.name === 'kevin-hud-handover-front')?.currentTime ?? 0
  assert.ok(progressTime > liveTime, 'the handover clock advances between real frames')
  assert.equal(liveProgress.handover, 'announce-monitor', 'the run stays active while advancing')
  pass(`live handover clock advances (${liveTime}ms → ${progressTime}ms) without restarting`)

  // A telemetry sample that lands while the run is active may update the bank
  // text, but it must not recreate the stage or seek its clock.
  window.webContents.send(
    'kevinHud:frame',
    frame('monitor', monitorConfig, { fps: '144', cpu: '32%', gpu: '72%' })
  )
  await sleep(40)
  const duringRefresh = await evaluate(window, STATE_EXPR)
  const duringTime = duringRefresh.animations
    .find((animation) => animation.name === 'kevin-hud-handover-front')?.currentTime ?? 0
  assert.equal(duringRefresh.handover, 'announce-monitor', 'a sample during the run keeps the run')
  assert.ok(duringTime > progressTime, 'a sample during the run does not restart its clock')
  assert.ok(String(duringRefresh.bankText).includes('32%'), 'the sample updates the incoming values')
  pass(`telemetry refresh during the run updates text without restarting (${progressTime}ms → ${duringTime}ms)`)

  await seek(window, 0)
  const start = await snapshot(window, 'handover-start', true)
  const startMasks = assertComplementary(start, 'start')
  assert.ok(Number.parseFloat(start.state.front) <= -19, 'start: the bank is still fully hidden')
  assert.ok(start.pixels.red > 100, 'start: the outgoing identity is painted')
  assert.equal(start.pixels.green, 0, 'start: the incoming bank is not painted')
  pass(`start masks are complementary at ${start.state.front} (${startMasks.bank.join('–')}%)`)

  await seek(window, 260)
  const middle = await snapshot(window, 'handover-mid', true)
  const middleMasks = assertComplementary(middle, 'half')
  const front = Number.parseFloat(middle.state.front)
  assert.ok(front >= 45 && front <= 55, `half: the frontier is near the middle (got ${middle.state.front})`)
  assert.ok(middleMasks.bank[0] < front && front < middleMasks.bank[1], 'half: the feather straddles the frontier')
  assert.ok(middle.pixels.red > 0, 'half: the outgoing identity is still painted')
  assert.ok(middle.pixels.green > 0, 'half: the incoming bank is already painted')
  assert.ok(middle.pixels.red < start.pixels.red, 'half: the outgoing identity is being consumed')
  assert.ok(middle.pixels.green > start.pixels.green, 'half: the incoming bank is being revealed')
  pass(`half masks meet at ${middle.state.front}; old slot ${middleMasks.bank[0]}%–${middleMasks.bank[1]}%`)
  pass(`half pixels are complementary (old ${start.pixels.red}→${middle.pixels.red}, new ${start.pixels.green}→${middle.pixels.green})`)

  await seek(window, 519)
  const end = await snapshot(window, 'handover-end', true)
  const endMasks = assertComplementary(end, 'end')
  assert.ok(Number.parseFloat(end.state.front) >= 119, 'end: the bank is fully revealed')
  assert.equal(end.pixels.red, 0, 'end: the outgoing identity is fully consumed')
  assert.ok(end.pixels.green > 0, 'end: the incoming bank is painted')
  pass(`end masks are complementary at ${end.state.front} (${endMasks.bank.join('–')}%)`)
  pass(`end pixels are complementary (old ${middle.pixels.red}→0, new ${middle.pixels.green}→${end.pixels.green})`)

  await evaluate(window, `(() => {
    for (const animation of document.querySelector('.kevin-hud-content')?.getAnimations?.() ?? []) {
      animation.play()
    }
  })()`)
  await waitFor(
    window,
    `document.querySelector('.kevin-hud-surface')?.dataset.khudHandover !== 'announce-monitor'`,
    3_000
  )
  await sleep(80)
  const settled = await snapshot(window, 'handover-settled', true)
  assert.equal(settled.state.handover, null, 'the run is removed after its finite clock')
  assert.equal(settled.state.ghostPresent, false, 'the transient identity is unmounted')
  assert.equal(settled.state.bankMask, 'none', 'the settled bank has no residual mask')
  assert.ok(String(settled.state.bankText).includes('144'), 'the settled bank keeps the real sampled values')
  pass('settled bank is unmasked and readable after the finite run')

  window.webContents.send(
    'kevinHud:frame',
    frame('monitor', monitorConfig, { fps: '155', cpu: '35%', gpu: '71%' })
  )
  await sleep(120)
  const refreshed = await snapshot(window, 'monitor-refresh', true)
  assert.equal(refreshed.state.handover, null, 'a normal telemetry refresh cannot replay the handover')
  assert.equal(refreshed.state.ghostPresent, false, 'a normal telemetry refresh cannot mount the ghost')
  assert.ok(String(refreshed.state.bankText).includes('155'), 'the refresh updates the real values in place')
  pass('ordinary realtime refresh updates values without replaying the stage')

  // A later sample may temporarily lose every value (helper restart, game
  // transition). It must not put the launch announcement back over the bank.
  window.webContents.send(
    'kevinHud:frame',
    frame('monitor', monitorConfig, { fps: null, cpu: null, gpu: null })
  )
  await sleep(120)
  const emptied = await snapshot(window, 'monitor-empty-after-settle', true)
  assert.equal(emptied.state.handover, null, 'a later empty sample cannot restart the handover')
  assert.equal(emptied.state.ghostPresent, false, 'a later empty sample cannot mount the ghost')
  assert.equal(emptied.state.oldName, null, 'a later empty sample cannot bring the announcement back')
  assert.equal(emptied.state.bankPresent, true, 'the settled bank remains the visible content')
  pass('a later empty sample keeps the settled bank and cannot bring the announcement back')

  window.webContents.send(
    'kevinHud:frame',
    frame('exit', monitorConfig, { fps: '155', cpu: '35%', gpu: '71%' })
  )
  await sleep(40)
  const exiting = await snapshot(window, 'exit', true)
  assert.equal(exiting.state.handover, null, 'exit clears the run before another paint')
  assert.equal(exiting.state.ghostPresent, false, 'exit removes the transient identity')

  window.webContents.send(
    'kevinHud:frame',
    frame('monitor', monitorConfig, { fps: '160', cpu: '37%', gpu: '72%' })
  )
  await sleep(80)
  const late = await snapshot(window, 'late-monitor-after-exit', true)
  assert.equal(late.state.handover, null, 'a late monitor after exit cannot resurrect the handover')
  assert.equal(late.state.ghostPresent, false, 'a late monitor after exit cannot mount the ghost')
  pass('exit cleans the stage and a late monitor cannot resurrect it')
}

async function main() {
  const entry = hudEntry()
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true })
  await app.whenReady()
  // The corrected main process pre-lays out the union of the announcement and
  // monitor widths, so the host is already at the monitor width before the
  // announcement is shown. This verifier keeps that stable host for both frames.
  const hostWidth = 640
  const window = new BrowserWindow({
    width: hostWidth,
    height: 48,
    x: 40,
    y: 40,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: false,
      sandbox: false,
      nodeIntegration: false,
      offscreen: true,
      backgroundThrottling: false
    }
  })
  window.webContents.on('console-message', (_event, level, message) => {
    if (level >= 2) report.errors.push(String(message))
  })

  const url = pathToFileURL(entry)
  url.searchParams.set('kevinHud', '1')
  await window.loadURL(url.href)
  await waitFor(window, `document.getElementById('root') !== null`)
  await sleep(80)

  // Test instrumentation only: colour the two sides so screenshots can count
  // old and new ink. The product CSS is untouched.
  await window.webContents.insertCSS(`
    .kevin-hud-identity .kevin-hud-app-name,
    .kevin-hud-identity .kevin-hud-launching { color: rgb(255, 0, 0) !important; }
    .kevin-hud-bank .kevin-hud-metric-value,
    .kevin-hud-bank .kevin-hud-metric-label { color: rgb(0, 255, 0) !important; }
  `)

  const announceConfig = baseConfig({ width: hostWidth })
  const monitorConfig = baseConfig({ width: hostWidth, autoWidth: true })
  window.webContents.send('kevinHud:frame', frame('announce', announceConfig))
  await waitFor(window, `document.querySelector('.kevin-hud-root')?.dataset.phase === 'announce'`)
  await sleep(1_200)
  const announce = await snapshot(window, 'announce-settled', true)
  assert.equal(announce.state.handover, null)
  assert.equal(announce.state.bankPresent, false)
  assert.equal(announce.state.oldName, 'Handover Trace')
  pass('announcement settles before the monitor deadline')

  if (FALLBACK_ONLY) await runFallbackOnly(window, monitorConfig)
  else await runMain(window, monitorConfig)

  report.ok = true
  report.entry = entry
  report.evidence = EVIDENCE_DIR
  window.destroy()
  app.quit()
}

main().then(
  () => {
    fs.writeFileSync(
      path.join(EVIDENCE_DIR, 'handover-trace.json'),
      JSON.stringify(report, null, 2)
    )
    console.log(JSON.stringify({
      ok: true,
      evidence: EVIDENCE_DIR,
      entry: report.entry,
      assertions: report.assertions.length
    }))
  },
  (error) => {
    report.ok = false
    report.fatal = String(error && error.stack ? error.stack : error)
    try {
      fs.writeFileSync(
        path.join(EVIDENCE_DIR, 'handover-trace.json'),
        JSON.stringify(report, null, 2)
      )
    } catch {
      // Best effort when the failure happened before the evidence directory.
    }
    console.error(JSON.stringify({ ok: false, fatal: report.fatal }))
    app.exit(1)
  }
)
