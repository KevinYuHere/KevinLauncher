/* Lightweight code-rain ambience for the static site.
   No dependencies, no pointer handlers: the canvas is purely decorative and
   only paints while the document is visible. */
const canvas = document.createElement('canvas')
canvas.className = 'ambient-rain'
canvas.setAttribute('aria-hidden', 'true')
canvas.style.pointerEvents = 'none'
document.body.prepend(canvas)

const context = canvas.getContext('2d', { alpha: true, desynchronized: true })
if (context) {
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  const MAX_DPR = 1.35
  const MAX_FPS = 24
  const MAX_STREAMS = 30
  const MIN_STREAMS = 8
  const COLUMN_SPACING = 54
  const GLYPH_STEP = 17
  const FONT = '600 13px "IBM Plex Mono", Consolas, "Courier New", monospace'
  const BRAND = 'rgb(55, 120, 229)'
  const HEAD = 'rgb(126, 176, 255)'
  let width = 0
  let height = 0
  let dpr = 1
  let streams = []
  let frame = 0
  let lastPaint = 0
  let lastTime = 0
  let running = false
  let resizeTimer = 0

  function makeGlyphs(length) {
    const glyphs = new Array(length)
    for (let index = 0; index < length; index++) glyphs[index] = Math.random() < 0.5 ? '0' : '1'
    return glyphs
  }

  function makeStream(initial) {
    const length = 5 + Math.floor(Math.random() * 7)
    const tail = length * GLYPH_STEP
    const fade = new Array(length)
    for (let index = 0; index < length; index++) fade[index] = Math.pow(1 - index / length, 1.6)
    return {
      x: 0,
      y: initial ? Math.random() * (height + tail) - tail : -tail - Math.random() * 80,
      length,
      speed: 28 + Math.random() * 76,
      alpha: 0.3 + Math.random() * 0.22,
      shimmer: 0.6 + Math.random() * 1.5,
      phase: Math.random() * Math.PI * 2,
      flickerAt: 0,
      fade,
      glyphs: makeGlyphs(length),
    }
  }

  function resize() {
    width = Math.max(1, innerWidth)
    height = Math.max(1, innerHeight)
    dpr = Math.min(MAX_DPR, Math.max(1, devicePixelRatio || 1))
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
    canvas.style.width = width + 'px'
    canvas.style.height = height + 'px'
    context.setTransform(dpr, 0, 0, dpr, 0, 0)
    const count = Math.min(MAX_STREAMS, Math.max(MIN_STREAMS, Math.round(width / COLUMN_SPACING)))
    const gap = width / count
    streams = Array.from({ length: count }, (_, index) => {
      const stream = makeStream(true)
      stream.x = gap * (index + 0.5) + (Math.random() - 0.5) * gap * 0.28
      return stream
    })
  }

  function clear() {
    context.clearRect(0, 0, width, height)
  }

  function paint(now) {
    frame = 0
    if (!running) return
    const interval = 1000 / MAX_FPS
    if (now - lastPaint < interval) {
      frame = requestAnimationFrame(paint)
      return
    }
    const delta = Math.min(0.1, (now - lastTime) / 1000)
    lastTime = now
    lastPaint = now
    clear()
    context.font = FONT
    context.textAlign = 'center'
    context.textBaseline = 'middle'
    for (const stream of streams) {
      stream.y += stream.speed * delta
      if (stream.y - stream.length * GLYPH_STEP > height) {
        const x = stream.x
        Object.assign(stream, makeStream(false))
        stream.x = x
      }
      if (stream.flickerAt < now) {
        stream.glyphs[Math.floor(Math.random() * stream.length)] = Math.random() < 0.5 ? '0' : '1'
        stream.flickerAt = now + 320 + Math.random() * 880
      }
      const shimmer = 0.84 + 0.16 * Math.sin(now * 0.0012 * stream.shimmer + stream.phase)
      const base = stream.alpha * shimmer
      context.fillStyle = BRAND
      for (let index = stream.length - 1; index > 0; index--) {
        const y = stream.y - index * GLYPH_STEP
        if (y < -GLYPH_STEP || y > height + GLYPH_STEP) continue
        const alpha = base * stream.fade[index]
        if (alpha < 0.02) continue
        context.globalAlpha = alpha
        context.fillText(stream.glyphs[index], stream.x, y)
      }
      if (stream.y >= -GLYPH_STEP && stream.y <= height + GLYPH_STEP) {
        context.fillStyle = HEAD
        context.globalAlpha = Math.min(0.7, base * 1.55)
        context.fillText(stream.glyphs[0], stream.x, stream.y)
      }
    }
    context.globalAlpha = 1
    frame = requestAnimationFrame(paint)
  }

  function start() {
    if (running || motion.matches || document.visibilityState !== 'visible') return
    running = true
    lastPaint = 0
    lastTime = performance.now()
    frame = requestAnimationFrame(paint)
  }

  function stop() {
    running = false
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    clear()
  }

  function refresh() {
    if (motion.matches || document.visibilityState !== 'visible') {
      stop()
      return
    }
    resize()
    start()
  }

  motion.addEventListener?.('change', refresh)
  document.addEventListener('visibilitychange', refresh)
  addEventListener('pagehide', stop)
  addEventListener('pageshow', (event) => {
    if (event.persisted) refresh()
  })
  addEventListener('resize', () => {
    clearTimeout(resizeTimer)
    resizeTimer = setTimeout(refresh, 160)
  })
  refresh()
}
