import type { ThemeAmbience, ThemeEffect } from '@shared/themePack'
import { signalField } from './signalField'
import { visualBudget } from './shaderSurface'
import { glyphFeedback } from './glyphFeedback'
import { axisAlignedTransform, snowTopSpan } from './snowGeometry'
import { snowControls, snowLedge, snowLedgeKey, snowLedgeSelector as capSelector } from './snowLedges'
import {
  acquireSnowField,
  addSnowToColumn,
  growSnow,
  shaveSnow,
  snowPeak,
  type SnowField
} from './snowField'

type Particle = {
  x: number
  y: number
  vx: number
  vy: number
  r: number
  angle: number
  life: number
  layer: number
  burst: boolean
  color?: string
  near?: boolean
}
type Cap = {
  el: HTMLElement
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D
  field: SnowField
  rect: DOMRect
  /** Actual visible flat-top segment on screen (not the full element box). */
  left: number
  width: number
  top: number
  visible: boolean
  exposed: boolean
  nextSpill: number
  /** Pixels reserved under the lip for a local hanging lobe. */
  hang: number
  dirty: boolean
}
/**
 * Whether pointerdown owns a pressed gesture. Click-only hack rain must keep
 * the pressed anchor so a drag works even when the package/config enables no
 * hold effect; ordinary click spells keep the previous rule.
 */
export function pointerPressActive(effect?: ThemeEffect, holdEffect?: ThemeEffect): boolean {
  return !!holdEffect || effect?.trail === true || (effect?.kind === 'glyphs' && effect.glyphPaint === 'rain')
}

export function ambienceSurface(
  host: HTMLElement,
  recipe: ThemeAmbience | undefined,
  effect: ThemeEffect | undefined,
  active: boolean,
  spriteUrl?: string,
  effectSpriteUrl?: string,
  resolveFx?: (target:EventTarget|null,kind:'click'|'hold')=>{effect:ThemeEffect;url?:string}|undefined,
  accepts?: (el:Element|null)=>boolean,
  preview?: {kind:'click'|'hold';host:HTMLElement}
) {
  if (!active && (!recipe || recipe.accumulation === 'off' || !recipe.thickness)) return () => {}
  const canvas = document.createElement('canvas')
  canvas.className = recipe?'kl-weather':'kl-weather-feedback'
  canvas.ariaHidden = 'true'
  if (active) host.append(canvas)
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    canvas.remove()
    return () => {}
  }
  const overlay = recipe?document.createElement('canvas'):canvas
  overlay.className = 'kl-weather-feedback'
  overlay.ariaHidden = 'true'
  const ink = overlay.getContext('2d') ?? ctx
  // Pointer rain keeps its head bloom on a separate additive-only layer. The
  // normal feedback canvas must stay source-over so glyph colours and the
  // non-rain feedback effects keep their exact authored appearance.
  let glow: HTMLCanvasElement | null = null
  let glowInk: CanvasRenderingContext2D | null = null
  function ensureGlow(): CanvasRenderingContext2D | null {
    if (glowInk) return glowInk
    const layer = document.createElement('canvas')
    layer.className = 'kl-weather-feedback'
    layer.ariaHidden = 'true'
    const brush = layer.getContext('2d')
    if (!brush) {
      layer.remove()
      return null
    }
    // `screen` can only add light: it cannot darken a light wallpaper or leave
    // the gray ring that source-over theme alpha used to produce.
    layer.style.mixBlendMode = 'screen'
    layer.style.zIndex = preview ? '2147482999' : '10000'
    if (preview) layer.style.clipPath = overlay.style.clipPath
    layer.width = canvas.width
    layer.height = canvas.height
    brush.setTransform(renderScale, 0, 0, renderScale, 0, 0)
    host.append(layer)
    glow = layer
    glowInk = brush
    return brush
  }
  function dropGlow() {
    glow?.remove()
    glow = null
    glowInk = null
  }
  const glyphs = glyphFeedback(
    recipe?.signalField
      ? { density: recipe.density, style: recipe.signalField, spotlight: recipe.spotlight === true }
      : undefined
  )
  let previewReleaseAt = 0
  function glyph(phase:'tap'|'hold'|'release', fx:ThemeEffect, x:number, y:number, now:number) {
    glyphs.start(phase,fx,x,y,now)
    if (phase !== 'release' && fx.kind === 'glyphs' && fx.glyphPaint === 'rain') ensureGlow()
    if (!preview) overlay.style.zIndex = '10001'
    wake()
  }
  if (active&&overlay!==canvas) host.append(overlay)
  if(preview) {
    const rect=preview.host.getBoundingClientRect()
    const clip='inset('+rect.top+'px '+(innerWidth-rect.right)+'px '+(innerHeight-rect.bottom)+'px '+rect.left+'px)'
    canvas.style.clipPath=clip;overlay.style.clipPath=clip
    overlay.style.zIndex='2147483000'
  }
  let countedParticles=0
  let width = innerWidth,
    height = innerHeight,
    renderScale = 1,
    raf = 0,
    last = 0,
    dust = 0,
    elapsed = 0,
    geometryDirty = true,
    structureDirty = true
  let mx = -1000,
    my = -1000,
    pressed: number | null = null,
    downAt = 0,
    markX = 0,
    markY = 0,
    trailAt = 0,
    nextCapDraw = 0,
    lastCapAt = 0,
    feedbackPainted = false
  const caps = new Map<HTMLElement, Cap>(),
    particles: Particle[] = []
  const sprite = spriteUrl ? new Image() : null
  // A snow contribution with its own flake art keeps the full three-depth flake
  // sizes. This is generic: the host does not know which package supplied it.
  const flakeSnow = recipe?.kind === 'snow' && !!spriteUrl
  if (sprite && spriteUrl) sprite.src = spriteUrl
  function spriteImage(url?: string) {
    if (!url) return null
    const img = new Image()
    img.src = url
    return img
  }
  let holdEffect = effect
  let mark = spriteImage(effectSpriteUrl)
  let holdSpriteUrl = preview?.kind === 'hold' ? effectSpriteUrl : undefined
  let holdMark = preview?.kind === 'hold' ? mark : null
  let holdStarted = false
  const tintedMarks = new WeakMap<HTMLImageElement, { color: string; tile: HTMLCanvasElement }>()
  function drawMark(recipe: ThemeEffect, image: HTMLImageElement | null, size: number) {
    if (image?.complete && image.naturalWidth) {
      let sprite: CanvasImageSource = image
      if (recipe.tintSvg) {
        let cached = tintedMarks.get(image)
        if (!cached || cached.color !== recipe.color) {
          const tile = document.createElement('canvas')
          tile.width = tile.height = 96
          const brush = tile.getContext('2d')
          if (brush) {
            brush.drawImage(image, 0, 0, tile.width, tile.height)
            brush.globalCompositeOperation = 'source-in'
            brush.fillStyle = recipe.color
            brush.fillRect(0, 0, tile.width, tile.height)
            cached = {color: recipe.color, tile}
            tintedMarks.set(image, cached)
          }
        }
        if (cached) sprite = cached.tile
      }
      ink.drawImage(sprite, -size, -size, size * 2, size * 2)
      return
    }
    ink.beginPath()
    if (recipe.kind === 'ring') ink.arc(0, 0, size, 0, Math.PI * 2)
    else for (let j = 0; j < 6; j++) {
      ink.moveTo(0, -size * 0.22)
      ink.lineTo(0, -size)
      if (recipe.kind === 'frost') {
        ink.moveTo(-size * 0.22, -size * 0.76)
        ink.lineTo(0, -size * 0.55)
        ink.lineTo(size * 0.22, -size * 0.76)
      }
      ink.rotate(Math.PI / 3)
    }
    ink.stroke()
  }
  const trail: { x: number; y: number; at: number; color: string; duration: number }[] = []
  const weights = recipe?.depth ?? [0.5, 0.35, 0.15]
  const staticField = recipe?.field === 'dots' || recipe?.field === 'scanlines'
  const signals = recipe?.signalField && !staticField && recipe.density>0 ? signalField(recipe.signalField,recipe.color!,recipe.spotlight===true,recipe.density) : undefined
  if(signals)canvas.dataset.klSignalField=recipe!.signalField
  const fieldInk = recipe?.color && /^#[0-9a-f]{6}$/i.test(recipe.color)
    ? 'rgb('+[1,3,5].map(i=>Math.round(parseInt(recipe.color!.slice(i,i+2),16)*.55+255*.45)).join(',')+')' : '#e5f8ff'
  const totalWeight = weights.reduce((sum, w) => sum + w, 0) || 1
  function wake() {
    if (active && !document.hidden && !raf) raf = requestAnimationFrame(tick)
  }
  function visibility() {
    if (document.hidden) {blur();return}
    last = 0
    wake()
  }
  function resize() {
    width = innerWidth
    height = innerHeight
    const scale = Math.min(1.5, devicePixelRatio)
    renderScale = scale
    canvas.width = Math.round(width * scale)
    canvas.height = Math.round(height * scale)
    if(overlay!==canvas){overlay.width=canvas.width;overlay.height=canvas.height}
    ctx!.setTransform(scale, 0, 0, scale, 0, 0)
    ink.setTransform(scale, 0, 0, scale, 0, 0)
    if(glow&&glowInk){glow.width=canvas.width;glow.height=canvas.height;glowInk.setTransform(scale, 0, 0, scale, 0, 0)}
    geometryDirty = true
    if (staticField) wake()
  }
  function spawn(initial = false): Particle {
    const n = Math.random() * totalWeight,
      layer = n < weights[0] ? 0 : n < weights[0] + (weights[1] ?? 0) ? 1 : 2
    return {
      x: Math.random() * width,
      y: initial ? Math.random() * height : -10,
      vx: 0,
      vy: (12 + layer * 15) * (0.6 + Math.random()),
      r: flakeSnow ? [0.8,2,3.7][layer]+Math.random()*[.7,1.5,1.7][layer] : (0.5 + Math.random()) * (1 + layer * 0.8),
      angle: Math.random() * 6.28,
      life: 1,
      layer,
      near: layer === 2 && Math.random() < 0.12,
      burst: false
    }
  }
  function burst(x: number, y: number, count: number, color = effect?.color) {
    wake()
    for (let i = 0; i < count && particles.length < 420; i++) {
      const a = Math.random() * Math.PI * 2,
        s = 12 + Math.random() * 65
      particles.push({
        x,
        y,
        vx: Math.cos(a) * s,
        vy: Math.sin(a) * s - 16,
        r: 0.7 + Math.random() * 2,
        angle: a,
        life: 0.4 + Math.random() * 0.5,
        layer: 2,
        color,
        burst: true
      })
    }
  }
  function drawCap(c: Cap) {
    const w = c.canvas.width,
      h = c.canvas.height
    c.ctx.clearRect(0, 0, w, h)
    const heights = c.field.heights
    if (recipe?.attachment === 'petals' || recipe?.attachment === 'drops') {
      c.ctx.fillStyle = recipe.attachment === 'petals' ? '#efbdcacc' : '#a4d3e6bb'
      for (let j = 1; j < heights.length - 1; j++) {
        const radius = heights[j] * (0.35 + 0.18 * Math.sin(j + c.field.phase))
        c.ctx.beginPath()
        c.ctx.ellipse(
          (j * w) / (heights.length - 1),
          2,
          radius,
          radius * 0.68,
          Math.sin(j + c.field.phase),
          0,
          Math.PI * 2
        )
        c.ctx.fill()
      }
      return
    }
    const base = h - c.hang - 1
    const control = c.el.matches(snowControls)
    const scale = control ? Math.min(1, (c.rect.height * 0.11) / Math.max(1, recipe?.thickness ?? 1)) : 1
    const points: { x: number; y: number }[] = []
    for (let i = 0; i < heights.length; i++) {
      const t = heights.length <= 1 ? 0 : i / (heights.length - 1)
      // Rounded corners own less snow than the middle. A slow per-field phase
      // and a short sway keep the top line irregular without becoming noise.
      const taper = Math.min(1, t * 10, (1 - t) * 10)
      const sway =
        0.93 +
        0.05 * Math.sin(t * (6 + w / 70) + c.field.phase) +
        0.02 * Math.cos(t * 23 + c.field.phase)
      points.push({ x: t * w, y: base - heights[i] * scale * taper * sway })
    }
    const fill = c.ctx.createLinearGradient(0, base - Math.max(0.5, snowPeak(c.field) * scale), 0, base + Math.max(1, c.hang))
    fill.addColorStop(0, '#ffffff')
    fill.addColorStop(0.28, '#f2faff')
    fill.addColorStop(0.68, '#cbe8fa')
    fill.addColorStop(1, '#8ebbe0')
    function outline() {
      c.ctx.beginPath()
      c.ctx.moveTo(0, base)
      c.ctx.lineTo(points[0].x, points[0].y)
      for (let i = 1; i < points.length; i++) {
        const previous = points[i - 1]
        const current = points[i]
        c.ctx.quadraticCurveTo(
          previous.x,
          previous.y,
          (previous.x + current.x) / 2,
          (previous.y + current.y) / 2
        )
      }
      const last = points[points.length - 1]
      c.ctx.quadraticCurveTo(last.x, last.y, w, base)
      c.ctx.lineTo(w, base)
      c.ctx.lineTo(0, base)
      c.ctx.closePath()
    }
    c.ctx.fillStyle = fill
    c.ctx.save()
    c.ctx.shadowColor = 'rgba(8,28,56,.28)'
    c.ctx.shadowBlur = 3
    c.ctx.shadowOffsetY = 1.5
    outline()
    c.ctx.fill()
    // Local hanging lobes sit under the lip and break the perfectly level
    // bottom edge. They are part of the same field, so they persist too.
    if (c.hang > 0) {
      for (const lobe of c.field.lobes) {
        const lobeIndex = Math.round(lobe.at * (heights.length - 1))
        const settled = heights[lobeIndex] / Math.max(0.01, c.field.target[lobeIndex])
        const depth = Math.min(c.hang - 0.4, lobe.depth * scale * Math.min(1, settled))
        if (depth <= 0.1) continue
        const centre = lobe.at * w
        const radius = Math.max(1.5, lobe.width * w * 0.5)
        c.ctx.beginPath()
        c.ctx.moveTo(centre - radius, base - 0.4)
        c.ctx.bezierCurveTo(
          centre - radius * 0.35,
          base + depth,
          centre + radius * 0.35,
          base + depth,
          centre + radius,
          base - 0.4
        )
        c.ctx.closePath()
        c.ctx.fill()
      }
    }
    c.ctx.restore()
    c.ctx.beginPath()
    c.ctx.moveTo(points[0].x, points[0].y)
    for (let i = 1; i < points.length; i++) {
      const previous = points[i - 1]
      const current = points[i]
      c.ctx.quadraticCurveTo(previous.x, previous.y, (previous.x + current.x) / 2, (previous.y + current.y) / 2)
    }
    c.ctx.strokeStyle = 'rgba(255,255,255,.72)'
    c.ctx.lineWidth = 0.9
    c.ctx.stroke()
    // Subtle crystalline glints across sunlit ridge peaks
    c.ctx.fillStyle = 'rgba(255,255,255,.92)'
    for (let k = 0; k < 4; k++) {
      const idx = Math.min(points.length - 2, Math.max(1, Math.floor(((Math.sin(c.field.phase * (k + 1) * 2.13) * 0.5 + 0.5) * 0.76 + 0.12) * points.length)))
      const pt = points[idx]
      if (base - pt.y > 1.4) c.ctx.fillRect(Math.round(pt.x), Math.round(pt.y + 0.5), 1.5, 1.5)
    }
    c.dirty = false
  }
  let layoutFrame = 0
  function scheduleLayout() {
    geometryDirty = true
    if (!layoutFrame) layoutFrame = requestAnimationFrame(() => {
      layoutFrame = 0
      if (structureDirty) discover()
      placeCaps()
    })
  }
  function updateCap(cap: Cap) {
    const r = cap.el.getBoundingClientRect()
    cap.rect = r
    const style = getComputedStyle(cap.el)
    const layoutWidth = cap.el.offsetWidth
    const layoutHeight = cap.el.offsetHeight
    // Read the actual CSS top edge instead of estimating one inset from the
    // left radius. Rounded corners, capsules with no flat section and pointed
    // clip paths have no ledge and therefore no snow.
    const span =
      r.width >= 12 && r.height >= 10 && layoutWidth > 0 && layoutHeight > 0 &&
      axisAlignedTransform(style.transform, style.getPropertyValue('rotate'))
        ? snowTopSpan({
            width: layoutWidth,
            height: layoutHeight,
            topLeftRadius: style.borderTopLeftRadius,
            topRightRadius: style.borderTopRightRadius,
            bottomRightRadius: style.borderBottomRightRadius,
            bottomLeftRadius: style.borderBottomLeftRadius,
            clipPath: style.clipPath
          })
        : null
    if (!span) {
      cap.exposed = false
      cap.canvas.hidden = true
      return
    }
    const scaleX = r.width / layoutWidth
    const scaleY = r.height / layoutHeight
    const left = r.left + span.left * scaleX
    const w = Math.max(1, Math.round((span.right - span.left) * scaleX))
    const edgeTop = r.top + span.top * scaleY
    cap.left = left
    cap.width = w
    cap.top = edgeTop
    // Fixed canvases work for replaced inputs and clipped/avatar buttons.
    // A scrolled-off or occluded top edge cannot catch or display snow.
    const y = edgeTop + Math.min(3, r.height / 2)
    cap.exposed = cap.visible && y >= 0 && y < height &&
      [0.5, 0.25, 0.75].some(t => cap.el.contains(document.elementFromPoint(left + w * t, y)))
    cap.canvas.hidden = !cap.exposed
    if (!cap.exposed) return
    cap.canvas.style.left = left + 'px'
    // Snow extends above the lip and a little below it for the hanging
    // lobes. Petals/drops keep the original compact strip.
    cap.canvas.style.top =
      recipe?.attachment === 'snow'
        // drawCap puts the snow base at height - hang - 1; subtract exactly
        // that so the base sits on the real top edge, including a clipped
        // top edge that is inset from the border box.
        ? edgeTop - (cap.canvas.height - cap.hang - 1) + 'px'
        : edgeTop - cap.canvas.height + 3 + 'px'
    if (w !== cap.canvas.width) {
      cap.canvas.width = w
      drawCap(cap)
    }
  }
  function placeCaps() {
    height = innerHeight
    width = innerWidth
    signals?.layout(host,accepts)
    for (const cap of caps.values()) updateCap(cap)
    geometryDirty = false
  }
  // A button may move or scale on hover/press (translate/scale/transform).
  // Follow only that element's cap for the short transition window instead of
  // reading the whole page layout on every animation frame.
  let motionFrame = 0
  let motionUntil = 0
  let motionTarget: Element | null = null
  const motionProperty =
    /^(?:transform|translate|scale|rotate|width|height|min-|max-|top|right|bottom|left|inset|margin|padding|border|block-size|inline-size)/i
  function trackMotion(target?: Element) {
    motionTarget = target ?? null
    motionUntil = Math.max(motionUntil, performance.now() + 360)
    if (motionFrame) return
    const step = () => {
      motionFrame = 0
      const watched = motionTarget
      if (watched) {
        for (const cap of caps.values())
          if (cap.el === watched || cap.el.contains(watched) || watched.contains(cap.el))
            updateCap(cap)
      } else placeCaps()
      if (performance.now() < motionUntil) motionFrame = requestAnimationFrame(step)
      else {
        motionTarget = null
        scheduleLayout()
      }
    }
    motionFrame = requestAnimationFrame(step)
  }
  function motion(e: TransitionEvent) {
    if (!motionProperty.test(e.propertyName)) return
    trackMotion(e.target instanceof Element ? e.target : undefined)
  }
  // Hover/focus may change the top edge without a CSS transition. Re-measure
  // once per frame at most, and only when the pointer enters a snow ledge.
  function hoverLayout(e: PointerEvent) {
    if (!caps.size || !(e.target instanceof Element)) return
    for (const cap of caps.values())
      if (cap.el === e.target || cap.el.contains(e.target)) {
        scheduleLayout()
        return
      }
  }
  const observer = new IntersectionObserver((records) => {
    for (const rec of records) {
      const cap = caps.get(rec.target as HTMLElement)
      if (cap) {
        cap.visible = rec.isIntersecting
        scheduleLayout()
      }
    }
  })
  const sizes = new ResizeObserver(scheduleLayout)
  function discover() {
    for (const [el, c] of caps)
      if (!el.isConnected || !snowLedge(el) || (accepts&&!accepts(el))) {
        observer.unobserve(el)
        sizes.unobserve(el)
        c.canvas.remove()
        caps.delete(el)
      }
    structureDirty = false
    if (!recipe || recipe.accumulation === 'off' || recipe.thickness <= 0) return
    for (const el of host.querySelectorAll<HTMLElement>(capSelector)) {
      if (
        caps.has(el) || !snowLedge(el) || (accepts&&!accepts(el))
      )
        continue
      const rect = el.getBoundingClientRect()
      const node = document.createElement('canvas')
      node.className = 'kl-snow-cap'
      node.ariaHidden = 'true'
      const context = node.getContext('2d')
      if (!context) continue
      node.width = Math.max(1, Math.round(rect.width))
      node.hidden = true
      const hang = recipe.attachment === 'snow' ? Math.min(4, Math.max(1, recipe.thickness * 0.45)) : 0
      node.height = Math.max(2, Math.ceil(recipe.thickness + hang + 2))
      const field = acquireSnowField(
        snowLedgeKey(el),
        36,
        recipe.thickness,
        recipe.accumulation === 'static' ? 'static' : 'dynamic'
      )
      node.dataset.klSnowKey = field.key.slice(0, 180)
      const cap = {
        el,
        canvas: node,
        ctx: context,
        field,
        rect,
        left: rect.left,
        width: Math.max(1, Math.round(rect.width)),
        top: rect.top,
        visible: true,
        exposed: true,
        nextSpill: 0,
        hang,
        dirty: true
      }
      caps.set(el, cap)
      host.append(node)
      observer.observe(el)
      sizes.observe(el)
      drawCap(cap)
    }
    structureDirty = false
    scheduleLayout()
  }
  function pointer(e: PointerEvent) {
    if ((accepts&&!accepts(e.target instanceof Element?e.target:null))||!e.isPrimary || (e.type === 'pointerdown' && e.button !== 0)) return
    if (document.documentElement.hasAttribute?.('data-visual-paused')) {
      glyphs.cancel()
      ink.clearRect(0, 0, width, height)
      glowInk?.clearRect(0, 0, width, height)
      dropGlow()
      feedbackPainted = false
      if (!preview) overlay.style.removeProperty('z-index')
      return
    }
    mx = e.clientX
    my = e.clientY
    if (e.buttons) geometryDirty = true
    if (e.type === 'pointerdown') {
      glyphs.endHold()
      if(resolveFx) {
        const click=resolveFx(e.target,'click')
        effect=click?.effect
        const hold = resolveFx(e.target,'hold')
        holdEffect = hold?.effect
        if (click?.url !== effectSpriteUrl) { effectSpriteUrl = click?.url; mark = spriteImage(effectSpriteUrl) }
        if (hold?.url !== holdSpriteUrl) { holdSpriteUrl = hold?.url; holdMark = spriteImage(holdSpriteUrl) }
        if(!effect){dust=0}
        trail.length=0
      }
      pressed = pointerPressActive(effect, holdEffect) ? e.pointerId : null
      holdStarted = false
      downAt = performance.now()
      if (holdEffect) wake()
      if (effect) {
        markX = mx
        markY = my
        if (effect.kind === 'glyphs') {
          glyph('tap',effect,mx,my,downAt)
          dust = effect.svg ? 1 : 0
        } else {burst(mx, my, effect.count);dust=1;wake()}
      }
    } else if (pressed === e.pointerId) {
      const now = performance.now()
      // Reuse this existing pressed pointermove state only to update the rain
      // emitter region. The shared time beat owns every post-press emission;
      // moving must not add a batch, reset the interval or accumulate a buffer.
      const rainActive =
        effect?.kind === 'glyphs' && effect.glyphPaint === 'rain'
          ? true
          : holdStarted && holdEffect?.kind === 'glyphs' && holdEffect.glyphPaint === 'rain'
      if (rainActive && glyphs.drag(mx, my, now)) wake()
      const dragging = now - downAt >= 300 && holdEffect ? holdEffect : effect
      if (dragging?.trail && dragging.kind !== 'glyphs' && now - trailAt >= 20) {
        trailAt = now
        trail.push({x:mx, y:my, at:now, color:dragging.color, duration:dragging.sweepMs ?? 560})
        burst(mx, my, 1, dragging.color)
      }
    }
    if (recipe?.accumulation !== 'dynamic' || !recipe.mouse) return
    for (const c of caps.values()) {
      const shake =
        (e.type === 'pointerdown' || !!e.buttons) && e.target instanceof Node && c.el.contains(e.target)
      if (!c.exposed || mx < c.left || mx > c.left + c.width || (!shake && Math.abs(my - c.top) > 12)) continue
      const i = Math.max(
        0,
        Math.min(
          c.field.heights.length - 1,
          Math.floor(((mx - c.left) * c.field.heights.length) / c.width)
        )
      )
      if (c.field.heights[i] > 1.2 && shaveSnow(c.field, i, 2, .35)) {
        burst(mx, c.top, 4)
        c.dirty = true
        drawCap(c)
      }
    }
  }
  function chips(e: PointerEvent) {
    const target = e.target
    if (!(target instanceof Element)) return
    const button = target.closest('[data-kl-faceted]')
    if ((accepts&&!accepts(target))||!button || button.contains(e.relatedTarget as Node | null)) return
    const rect = button.getBoundingClientRect()
    burst(rect.left + rect.width * 0.72, rect.top + 3, 6)
  }
  function release(e?: PointerEvent) {
    if (e?.type==='pointerup' && flakeSnow && downAt && performance.now()-downAt>=300) {
      for (const flake of particles) {
        const dx=flake.x-e.clientX, dy=flake.y-e.clientY, d=Math.hypot(dx,dy)
        if (d>0 && d<100) { const impulse=(1-d/100)*78/d;flake.vx+=dx*impulse;flake.vy+=dy*impulse }
      }
    }
    if (e && 'pointerId' in e && pressed !== e.pointerId) return
    const now = performance.now()
    // A normal release stops sampling but lets every emitted column finish;
    // pointercancel/blur are aborted gestures and clear immediately.
    if (e?.type === 'pointercancel') {
      glyphs.cancel()
      ink.clearRect(0, 0, width, height)
      glowInk?.clearRect(0, 0, width, height)
      dropGlow()
      feedbackPainted = false
      if (!preview) overlay.style.removeProperty('z-index')
    } else glyphs.endPointer(now)
    if (e?.type === 'pointerup' && pressed !== null && now-downAt >= 300) {
      if (holdEffect?.kind === 'glyphs') glyph('release',holdEffect,e.clientX,e.clientY,now)
    } else glyphs.endHold()
    pressed = null
    downAt = 0
  }
  function blur(){
    release()
    trail.length=0
    previewReleaseAt=0
    if (glyphs.active || effect?.kind === 'glyphs' || holdEffect?.kind === 'glyphs') {
      glyphs.clear()
      dust=0
      ink.clearRect(0,0,width,height)
      glowInk?.clearRect(0,0,width,height)
      if (!preview) overlay.style.removeProperty('z-index')
    }
    dropGlow()
  }
  function scroll() {
    scheduleLayout()
  }
  function tick(now: number) {
    raf = 0
    // A hidden window keeps its field exactly as it was. No timer or rAF is
    // scheduled until visibility returns, so backgrounding cannot burn CPU.
    if (document.hidden) return
    if (!preview && glyphs.active && document.documentElement.hasAttribute?.('data-visual-paused'))
      glyphs.cancel()
    const dt = Math.min(0.05, Math.max(0.001, (now - (last || now - 16)) / 1000))
    last = now
    elapsed += dt
    if (structureDirty) discover()
    if (geometryDirty) placeCaps()
    ctx!.clearRect(0, 0, width, height)
    signals?.paint(ctx!,elapsed,width,height)
    if (staticField) {
      const scan=recipe?.field === 'scanlines'
      ctx!.fillStyle=fieldInk
      ctx!.globalAlpha=scan ? .11 : .32
      const step=scan ? 32 : 23
      for (let y=5;y<height;y+=scan?8:23) {
        for (let x=0;x<width;x+=step) {
          if (!accepts || accepts(document.elementFromPoint(x+1,y))) ctx!.fillRect(x,y,scan?step:1.25,1)
        }
      }
      ctx!.globalAlpha=1
    }
    if (feedbackPainted) {
      ink.clearRect(0, 0, width, height)
      glowInk?.clearRect(0, 0, width, height)
    }
    feedbackPainted =
      particles.some((p) => p.burst || p.near) || dust > 0 || pressed !== null || trail.length > 0 || glyphs.active
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i],
        oldY = p.y
      if (p.burst) {
        p.life -= dt
        if (p.life <= 0) {
          particles.splice(i, 1)
          continue
        }
        p.vy += dt * 55
      } else if (recipe) {
        const distance = Math.hypot(mx - p.x, my - p.y)
        const gust =
          recipe.mouse && distance < 90
            ? (p.x - mx + (my - p.y) * 0.3) * (1 - distance / 90) * (recipe.swirl ?? 1)
            : 0
        p.vx = recipe.wind * 18 + Math.sin(elapsed * 0.4 + p.angle) * (6 + p.layer * 3) + gust
      }
      p.x += p.vx * dt
      p.y += p.vy * dt * (p.burst ? 1 : (recipe?.gravity ?? 1))
      p.angle += dt * 0.35 * (recipe?.rotation ?? 1)
      if (!p.burst && (p.y > height + 10 || p.x < -14 || p.x > width + 14)) {
        particles[i] = spawn()
        continue
      }
      const open =
        p.near &&
        !document
          .elementFromPoint(p.x, p.y)
          ?.closest(
            '.modal-mask,.panel,.settings,.stat-card,.pool-col,.home-module,.page-header,button,input,textarea,.rail,.critical-blocker'
          )
      if (!p.burst && accepts && !accepts(document.elementFromPoint(p.x,p.y))) continue
      const brush = p.burst || open ? ink : ctx!
      brush.globalAlpha = p.burst
        ? Math.min(1, p.life * 2)
        : (open ? 0.12 : [0.27, 0.54, 0.76][p.layer]) *
          (1 - (Math.min(0.85, (recipe?.twinkle ?? 0) * 0.25) * (1 + Math.sin(elapsed + p.angle * 9))) / 2)
      brush.fillStyle = p.burst
        ? (p.color ?? '#e1f6ff')
        : recipe?.kind === 'petals'
          ? '#f0c2d8'
          : recipe?.kind === 'leaves'
            ? '#bda36b'
            : recipe?.kind === 'fireflies'
              ? '#c9ed83'
              : '#e5f8ff'
      if (!p.burst && p.layer === 2 && sprite?.complete && sprite.naturalWidth) {
        brush.save()
        brush.translate(p.x, p.y)
        brush.rotate(p.angle)
        brush.drawImage(sprite, -p.r, -p.r, p.r * 2, p.r * 2)
        brush.restore()
      } else if (!p.burst && recipe?.kind === 'digital') {
        const rows=recipe.digitalRows ?? 1
        const opacity=brush.globalAlpha
        const cell=Math.round(8+p.r*2)
        brush.font=cell+'px Consolas, monospace'
        brush.fillStyle=fieldInk
        for (let row=0;row<rows;row++) {
          brush.globalAlpha=opacity*(1-row/(rows+.5))
          const phase=Math.floor(elapsed*1.2+p.angle*11)+row*5
          brush.fillText(Math.sin(phase*3.87)>0?'1':'0',p.x,p.y-row*(cell+2))
        }
      } else if (!p.burst && recipe?.kind === 'stars') {
        brush.fillRect(p.x - p.r, p.y - 0.5, p.r * 2, 1)
        brush.fillRect(p.x - 0.5, p.y - p.r, 1, p.r * 2)
      } else if (!p.burst && recipe?.kind === 'snow') {
        const soft = brush.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 1.45)
        soft.addColorStop(0, '#ffffff')
        soft.addColorStop(0.5, '#e8f8ff')
        soft.addColorStop(1, 'rgba(216,244,255,0)')
        brush.fillStyle = soft
        brush.beginPath()
        brush.arc(p.x, p.y, p.r * 1.45, 0, Math.PI * 2)
        brush.fill()
      } else {
        brush.beginPath()
        const length =
          recipe?.kind === 'rain' ? 4 : recipe?.kind === 'leaves' || recipe?.kind === 'petals' ? 2 : 1
        brush.ellipse(p.x, p.y, p.r, p.r * length, p.angle, 0, Math.PI * 2)
        brush.fill()
      }
      if (!p.burst && recipe?.accumulation === 'dynamic') {
        for (const c of caps.values())
          if (
            c.visible &&
            c.exposed &&
            oldY <= c.top &&
            p.y >= c.top &&
            p.x >= c.left &&
            p.x <= c.left + c.width
          ) {
            const n = Math.min(
              c.field.heights.length - 1,
              Math.floor(((p.x - c.left) * c.field.heights.length) / c.width)
            )
            if (addSnowToColumn(c.field, n, Math.min(1.1, recipe.thickness * 0.22))) c.dirty = true
            particles[i] = spawn()
            break
          }
      }
    }
    if (trail.length || holdEffect) {
      while (trail.length && now - trail[0].at >= trail[0].duration) trail.shift()
      ink.save()
      ink.lineCap = 'round'
      for (let j = 1; j < trail.length; j++) {
        const fade = Math.max(0, 1 - (now - trail[j].at) / trail[j].duration)
        ink.strokeStyle = trail[j].color
        ink.globalAlpha = fade * 0.42
        ink.lineWidth = 0.7 + fade * 3
        ink.beginPath()
        ink.moveTo(trail[j - 1].x, trail[j - 1].y + (1 - fade) * 7)
        ink.lineTo(trail[j].x, trail[j].y + (1 - fade) * 7)
        ink.stroke()
      }
      if (holdEffect && pressed !== null && now - downAt >= 300) {
        if (!holdStarted) {
          holdStarted = true
          if (holdEffect.kind === 'glyphs') glyph('hold',holdEffect,mx,my,now)
          else burst(mx, my, holdEffect.count, holdEffect.color)
        }
        if (holdEffect.kind !== 'glyphs' || holdEffect.svg) {
          ink.translate(mx, my)
          ink.rotate((now - downAt) / (holdEffect.sweepMs ?? 560))
          ink.strokeStyle = holdEffect.color
          ink.globalAlpha = 0.9
          ink.lineWidth = 1.1
          drawMark(holdEffect, holdMark, holdEffect.kind === 'glyphs' ? 6 : 12)
        }
      }
      ink.restore()
    }
    if (dust > 0 && effect) {
      ink.save()
      ink.translate(markX, markY)
      ink.rotate((1 - dust) * 0.2)
      ink.strokeStyle = effect.color
      ink.globalAlpha = dust
      const size = effect.kind === 'glyphs' ? 4 + (1-dust)*3 : (1-dust)*15+5
      drawMark(effect, mark, size)
      ink.restore()
      dust = Math.max(0, dust - (dt * 1000) / (effect.sweepMs ?? 560))
    }
    if (previewReleaseAt && now >= previewReleaseAt && holdEffect) {
      previewReleaseAt=0
      pressed=null
      glyph('release',holdEffect,mx,my,now)
    }
    if (glyphs.active) {
      const still = glyphs.paint(ink, now, width, height, mx, my, glowInk ?? undefined)
      if (!still && !preview) {
        overlay.style.removeProperty('z-index')
        dropGlow()
      }
    } else if (glowInk) {
      // pointercancel / visual pause can cancel the gesture without the paint
      // loop running a final frame; never leave a stale additive patch behind.
      glowInk.clearRect(0, 0, width, height)
      dropGlow()
    }
    ctx!.globalAlpha = 1
    if (recipe && now >= nextCapDraw) {
      const capDt = lastCapAt ? (now - lastCapAt) / 1000 : 0.016
      lastCapAt = now
      const dynamic = recipe.accumulation === 'dynamic' && recipe.density > 0
      for (const c of caps.values()) {
        if (!c.visible || !c.exposed) continue
        if (dynamic && growSnow(c.field, recipe.seconds, capDt)) c.dirty = true
        if (c.dirty) drawCap(c)
        if (
          dynamic &&
          recipe.attachment === 'snow' &&
          snowPeak(c.field) >= recipe.thickness * 0.82 &&
          now >= c.nextSpill
        ) {
          c.nextSpill = now + 1400 + Math.random() * 2600
          const direction = Math.random() < 0.5 ? -1 : 1
          const x = direction < 0 ? c.left + 2 : c.left + c.width - 2
          if (particles.length < 420)
            particles.push({
              x,
              y: c.top + 1,
              vx: direction * (4 + Math.random() * 10),
              vy: 12 + Math.random() * 11,
              r: 0.7 + Math.random(),
              angle: 0,
              life: 0.6 + Math.random() * 0.55,
              layer: 2,
              burst: true
            })
        }
      }
      nextCapDraw = now + 120
    }
    visualBudget.particles+=particles.length-countedParticles
    countedParticles=particles.length
    if (
      signals || particles.length ||
      pressed !== null ||
      trail.length ||
      dust ||
      glyphs.active ||
      (recipe?.accumulation === 'dynamic' && recipe.density > 0)
    )
      wake()
  }
  if (active) resize()
  discover()
  const mutation = new MutationObserver((records) => {
    if (
      records.some((rec) => rec.type === 'attributes' && (rec.target as Element).matches(capSelector) ||
        [...rec.addedNodes, ...rec.removedNodes].some(
          (n) =>
            n instanceof Element &&
            (n.matches(capSelector + ',.modal-mask') || !!n.querySelector(capSelector))
        )
      )
    ) {
      structureDirty = true
      scheduleLayout()
    }
  })
  mutation.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ['class','aria-hidden','inert'] })
  if (!preview && recipe) {
    window.addEventListener('resize', scheduleLayout)
    window.addEventListener('scroll', scroll, true)
    window.addEventListener('pointerover', hoverLayout, true)
    window.addEventListener('pointerout', hoverLayout, true)
    window.addEventListener('focusin', scheduleLayout, true)
    window.addEventListener('focusout', scheduleLayout, true)
    host.addEventListener('transitionrun', motion, true)
    host.addEventListener('transitioncancel', motion, true)
    host.addEventListener('transitionend', scheduleLayout)
  }
  // The pointer runtime is also used by short-lived previews that do not go
  // through the React reduced-motion gate. Drop its local trail immediately
  // when the OS setting changes mid-gesture.
  const reducedMotion = (resolveFx || preview) && typeof matchMedia === 'function'
    ? matchMedia('(prefers-reduced-motion: reduce)')
    : null
  const stopForReducedMotion = () => {
    if (!reducedMotion?.matches) return
    glyphs.cancel()
    // The overlay may be the scene canvas itself (pointer-only surfaces), so
    // clear the actual brush rather than only the separate feedback layer.
    ink.clearRect(0, 0, width, height)
    glowInk?.clearRect(0, 0, width, height)
    dropGlow()
    feedbackPainted = false
  }
  if (reducedMotion) {
    reducedMotion.addEventListener('change', stopForReducedMotion)
    stopForReducedMotion()
  }
  if (active) {
    document.addEventListener('visibilitychange', visibility)
    if (!staticField && !signals) for (let i = 0; i < (recipe?.density ?? 0); i++) particles.push(spawn(true))
    if(preview) {
      const rect=preview.host.getBoundingClientRect()
      mx=markX=rect.left+rect.width/2;my=markY=rect.top+rect.height/2
      if (preview.kind==='click' && effect) {
        if (effect.kind==='glyphs') {glyph('tap',effect,mx,my,performance.now());dust=effect.svg?1:0}
        else {burst(mx,my,effect.count);dust=1}
      }
      if(preview.kind==='hold'){
        pressed=1;downAt=performance.now()-300
        if (effect?.kind==='glyphs') previewReleaseAt=performance.now()+720
      }
    } else {
    window.addEventListener('resize', resize)
    window.addEventListener('pointermove', pointer, { passive: true, capture: true })
    window.addEventListener('pointerdown', pointer, { passive: true, capture: true })
    window.addEventListener('pointerover', chips, { passive: true })
    window.addEventListener('pointerup', release, true)
    window.addEventListener('pointercancel', release, true)
    window.addEventListener('blur', blur)
    }
    wake()
  }
  return () => {
    cancelAnimationFrame(raf)
    cancelAnimationFrame(layoutFrame)
    cancelAnimationFrame(motionFrame)
    glyphs.clear()
    reducedMotion?.removeEventListener('change', stopForReducedMotion)
    mutation.disconnect()
    observer.disconnect()
    sizes.disconnect()
    canvas.remove()
    overlay.remove()
    dropGlow()
    window.removeEventListener('resize', resize)
    window.removeEventListener('resize', scheduleLayout)
    window.removeEventListener('pointerover', hoverLayout, true)
    window.removeEventListener('pointerout', hoverLayout, true)
    window.removeEventListener('focusin', scheduleLayout, true)
    window.removeEventListener('focusout', scheduleLayout, true)
    host.removeEventListener('transitionrun', motion, true)
    host.removeEventListener('transitioncancel', motion, true)
    host.removeEventListener('transitionend', scheduleLayout)
    document.removeEventListener('visibilitychange', visibility)
    window.removeEventListener('scroll', scroll, true)
    window.removeEventListener('pointermove', pointer, true)
    window.removeEventListener('pointerdown', pointer, true)
    window.removeEventListener('pointerover', chips)
    window.removeEventListener('pointerup', release, true)
    window.removeEventListener('pointercancel', release, true)
    window.removeEventListener('blur', blur)
    for (const cap of caps.values()) cap.canvas.remove()
    visualBudget.particles-=countedParticles
    countedParticles=0
  }
}
