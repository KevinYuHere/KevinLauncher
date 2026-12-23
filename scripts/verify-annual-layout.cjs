'use strict'

// Run after npm run build: node scripts/verify-annual-layout.cjs [path to out]
// The bundled document runs offscreen, with synthetic data and no launcher preload.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { join, resolve } = require('node:path')
const { tmpdir } = require('node:os')

if (!process.versions.electron) {
  const { spawnSync } = require('node:child_process')
  const profile = fs.mkdtempSync(join(tmpdir(), 'kl-annual-test-'))
  try {
    const result = spawnSync(require('electron'), [__filename, profile, resolve(process.argv[2] || 'out')], {
      stdio: 'inherit', timeout: 35000, windowsHide: true
    })
    if (result.error) throw result.error
    process.exitCode = result.status ?? 1
  } finally {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 })
  }
  return
}

const { app, BrowserWindow } = require('electron')
const [, , profile, out] = process.argv
app.setPath('userData', profile)
app.setPath('sessionData', profile)

// These functions are executed in the same isolated document as the report.
async function openingAndPreview() {
  document.documentElement.dataset.motion = 'off'
  openYear({ year: 2026, currentYear: 2026, depth: { backX: 10, backY: 7, bleed: 12 } })
  await startReport({ year: 2026, firstYear: 2024, games: [], cutoff: '2026-12-31', issues: ['test'] })
  $('#report-year').click()
  const years = Array.from(document.querySelectorAll('[data-year]'), b => Number(b.dataset.year))
  const selected = $('.years [aria-current]').dataset.year
  const closed = new Promise(done => modal.addEventListener('close', done, { once: true }))
  modal.close()
  await closed
  preview()
  const waiting = !!$('.printing .orbit') && getComputedStyle($('#dlgactions')).display === 'none'
  while ($('.printing')) await new Promise(requestAnimationFrame)
  return {
    selected, years, waiting, note: $('#notice').textContent, selection: getComputedStyle($('h1')).userSelect,
    image: $('#poster-view img')?.naturalWidth, save: !$('#dlgactions').hidden && !$('[data-action=save]').disabled
  }
}

// Sample the side margins, outside the chapter rules. A full-width change
// there indicates an opaque background edge, even on a page with no data.
async function posterSeams() {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  function inspect(image) {
    const w = 48
    canvas.width = w * 2
    canvas.height = image.height
    ctx.drawImage(image, 0, 0, w, image.height, 0, 0, w, image.height)
    ctx.drawImage(image, image.width - w, 0, w, image.height, w, 0, w, image.height)
    const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    const lines = []
    const stride = 4 * canvas.width
    for (let y = 1; y < canvas.height; y++) {
      for (let side = 0; side < 2; side++) {
        let jumps = 0
        const start = y * stride + side * w * 4
        for (let i = start; i < start + w * 4; i += 4) {
          if ([0, 1, 2].some(k => Math.abs(px[i + k] - px[i + k - stride]) > 3)) jumps++
        }
        if (jumps > w * 0.7) lines.push(y)
      }
    }
    return lines
  }
  const empty = await createImageBitmap(posterData)
  const blank = inspect(empty)
  empty.close()
  assets.set('fixture.jpg', 'data:image/svg+xml,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><rect width="1200" height="800" fill="#fff6ce"/></svg>'))
  const photo = await createImageBitmap(await makePoster(D, 'fixture'))
  const illustrated = inspect(photo)
  photo.close()
  modal.close()
  return { blank, illustrated }
}

async function depthMotion() {
  if (motionQuery.matches) return null
  const wall = $('#wall')
  const frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
  document.documentElement.dataset.motion = 'on'
  wall.src = assets.get('fixture.jpg')
  wall.hidden = false
  await wall.decode()
  const title = stage.querySelector('h1')
  const initial = title.getBoundingClientRect()
  const samples = []
  for (const edge of [1, 0]) {
    window.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'mouse',
      clientX: edge * innerWidth, clientY: edge * innerHeight }))
    await frame()
    for (const animation of wall.getAnimations()) animation.finish()
    const { left, top, bottom, right } = wall.getBoundingClientRect()
    const current = title.getBoundingClientRect()
    const copy = freezeBackdrop()
    const frozen = copy.querySelector('img').getBoundingClientRect()
    samples.push({
      shift: getComputedStyle(wall).translate,
      covers: left <= 0 && top <= 0 && bottom >= innerHeight && right >= innerWidth,
      still: current.left === initial.left && current.top === initial.top,
      matches: Math.abs(left - frozen.left) < 1 && Math.abs(top - frozen.top) < 1
    })
    copy.remove()
  }
  document.documentElement.dispatchEvent(new PointerEvent('pointerleave'))
  await frame()
  for (const animation of wall.getAnimations()) animation.finish()
  const centered = getComputedStyle(wall).translate === 'none'
  wall.hidden = true
  document.documentElement.dataset.motion = 'off'
  return { samples, centered }
}

async function measure() {
  await new Promise(requestAnimationFrame)
  const over = el => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight]
  const results = []
  for (const [count, length] of [[6, 3], [6, 69], [6, 365], [12, 69], [12, 366], [25, 69]]) {
    // 2012 started on Sunday, spanning 54 Monday-based calendar columns.
    const year = length === 366 ? 2012 : 2026
    const first = year + '-01-01'
    const dates = Array.from({ length }, (_, i) => new Date(Date.parse(first) + i * 86400000).toISOString().slice(0, 10))
    const cutoff = dates.at(-1)
    const byDay = Object.fromEntries(dates.map(day => [day, 3600]))
    const games = Array.from({ length: count }, (_, i) => ({
      id: 'g' + i, name: '崩坏：星穹铁道', sec: length * 3600, byDay, bestRun: { days: length, first, last: cutoff }
    }))
    await startReport({ year, firstYear: year, cutoff, games, first, days: length, dayNet: byDay, peak: first,
      daily: byDay, more: { range: length }, sec: count * length * 3600 })
    setPage(4, true)
    const ranks = $('#ranks')
    const gap = ranks.getBoundingClientRect().left + ranks.clientWidth - $('.ranking>b').getBoundingClientRect().right
    const duration = [...over(stage), over(ranks)[0]]
    setPage(5, true)
    const calendar = [...over(stage), ...(count <= 12 ? over($('.visitors')) : []), ...over($('.visit-calendar')), ...over($('.visit-chart'))]
    results.push({ count, length, gap, duration, calendar })
  }
  return results
}

async function turns() {
  if (motionQuery.matches) return null
  const samples = []
  for (const direction of [1, -1]) {
    document.documentElement.dataset.motion = 'off'
    setPage(4 - direction, true)
    document.documentElement.dataset.motion = 'on'
    goto(4)
    const halo = $('.iris-wave')
    const wave = halo.getAnimations()[0]
    const ms = wave.effect.getTiming().duration
    const x = parseFloat(halo.style.left)
    const animations = document.getAnimations().filter(a => Number.isFinite(a.effect.getComputedTiming().endTime))
    for (const a of animations) {
      a.pause()
      a.currentTime = ms * 0.75
    }
    const text = stage.querySelector('.ranking>b')
    const rect = text.getBoundingClientRect()
    // The row's hover pseudo-element can be the top hit, above the time label.
    const hits = document.elementsFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
    const visible = hits.includes(text) && Number(getComputedStyle(text.closest('.ranking')).opacity) > 0.5
    const clip = getComputedStyle(stage.firstElementChild).clipPath
    wave.currentTime = ms
    const opacity = getComputedStyle(halo).opacity
    for (const a of animations) a.finish()
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
    const cleared = !$('.past-sky,.past-scene,.iris-wave') && !turning
    samples.push({ edge: direction > 0 ? x - innerWidth : -x, ms, opacity, visible, clip, cleared })
  }
  return samples
}

async function verify() {
  const assets = join(out, 'renderer', 'assets')
  const file = fs.readdirSync(assets).find(name => /^document-.*\.js$/.test(name))
  const source = fs.readFileSync(join(assets, file))
  const { reportDocument } = await import('data:text/javascript;base64,' + source.toString('base64'))
  const html = join(profile, 'report.html')
  fs.writeFileSync(html, reportDocument())
  const win = new BrowserWindow({ frame: false, show: false, focusable: false,
    webPreferences: { offscreen: true, backgroundThrottling: false } })
  await win.loadFile(html)
  const run = fn => win.webContents.executeJavaScript('(' + fn.toString() + ')()')
  assert.deepEqual(await run(openingAndPreview), {
    selected: '2026', years: [2026, 2025, 2024], waiting: true, note: '', selection: 'none', image: 1200, save: true
  })
  assert.deepEqual(await run(posterSeams), { blank: [], illustrated: [] })
  const depth = await run(depthMotion)
  if (depth) {
    assert.deepEqual(depth.samples.map(sample => sample.shift), ['10px 7px', '-10px -7px'])
    assert.ok(depth.centered && depth.samples.every(s => s.covers && s.still && s.matches), JSON.stringify(depth))
  }
  let cases = 0
  for (const [width, height] of [[900, 600], [1120, 680], [1280, 720], [1600, 768], [1920, 865], [2560, 861], [1366, 621], [1920, 692], [1440, 900], [1920, 650], [1920, 1080]]) {
    win.setContentSize(width, height)
    await win.webContents.executeJavaScript('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))')
    for (const m of await run(measure)) {
      const context = width + 'x' + height + ' ' + JSON.stringify(m)
      assert.ok(m.gap >= 13 && m.duration.every(x => x === 0) && m.calendar.every(x => x === 0), context)
      cases++
    }
  }
  win.setContentSize(1182, 762)
  const motion = await run(turns)
  if (motion) {
    assert.deepEqual(motion[0], motion[1])
    const { edge, opacity, visible, clip, cleared } = motion[0]
    assert.ok(edge > 0 && opacity === '0' && visible && clip === 'none' && cleared, JSON.stringify(motion))
  }
  console.log(JSON.stringify({ cases, motion, depth, preview: 'ok', seams: 'ok' }))
  win.destroy()
}

app.whenReady().then(verify).then(() => app.exit(0), error => {
  console.error(String(error).slice(0, 800))
  app.exit(1)
})
