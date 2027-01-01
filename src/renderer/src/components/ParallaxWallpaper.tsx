import { useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from 'react'
import { foregroundPlacement, parallaxBleed, parallaxOffsets, wallpaperParallax, type ParallaxSettings } from '@shared/parallax'
import type { Wallpaper } from '@shared/types'
import { backgroundUrl } from '../media'
import type { PreparedWallpaper } from '../wallpaperPrepared'
import { usePreparedWallpaper } from '../usePreparedWallpaper'

function useParallaxMotion(
  root: RefObject<HTMLDivElement>,
  settings: ParallaxSettings,
  active: boolean,
  bleed: number,
  single: boolean
) {
  useEffect(() => {
    const el = root.current
    if (!el || settings.mode === 'off') return
    let base: HTMLElement | null = null
    let x = 0,
      y = 0,
      vx = 0,
      vy = 0,
      targetX = 0,
      targetY = 0,
      frame = 0,
      last = 0
    const motion = matchMedia('(prefers-reduced-motion: reduce)')
    let reduced = motion.matches
    const breathing = settings.breathe && (settings.breatheAmount ?? 8) > 0
    let lastPointer = performance.now(), overscanScale = 1
    function paint() {
      if (!el) return
      const { backX: dx, backY: dy, frontX: fx, frontY: fy } = parallaxOffsets(settings, x, y)
      const rotate = ' rotateX(' + -y * settings.tilt + 'deg) rotateY(' + x * settings.tilt + 'deg)'
      el.style.setProperty('--depth-back', 'translate3d(' + dx + 'px,' + dy + 'px,0)' + rotate)
      el.style.setProperty('--depth-front', 'translate3d(' + fx + 'px,' + fy + 'px,0)' + rotate)
      if (single && base) {
        base.style.transform = 'translate3d(' + dx + 'px,' + dy + 'px,0)' + rotate + ' scale(' + overscanScale + ')'
      }
    }
    function tick(now: number) {
      frame = 0
      const dt = Math.min(0.032, Math.max(0.001, (now - (last || now - 16)) / 1000))
      last = now
      const idle = breathing ? Math.sin(now / 3200) * (settings.breatheAmount ?? 8) / 100 *
        Math.max(0, Math.min(1, (now - lastPointer - 1000) / 1200)) : 0
      vx += ((targetX + idle - x) * settings.stiffness - vx * settings.damping) * dt
      vy += ((targetY - y) * settings.stiffness - vy * settings.damping) * dt
      x = Math.max(-1, Math.min(1, x + vx * dt))
      y = Math.max(-1, Math.min(1, y + vy * dt))
      paint()
      if (
        breathing ||
        Math.abs(targetX - x) + Math.abs(targetY - y) + Math.abs(vx) + Math.abs(vy) > 0.001
      )
        start()
      else last = 0
    }
    function start() {
      if (!frame && active && !reduced && !document.hidden) frame = requestAnimationFrame(tick)
    }
    function moveTo(clientX: number, clientY: number) {
      if (reduced || !active) return
      lastPointer = performance.now()
      targetX = Math.max(-1, Math.min(1, (2 * clientX) / innerWidth - 1))
      targetY = Math.max(-1, Math.min(1, (2 * clientY) / innerHeight - 1))
      start()
    }
    function move(event: PointerEvent) {
      moveTo(event.clientX, event.clientY)
    }
    function leave() {
      if (settings.returnToCenter) {
        targetX = targetY = 0
        start()
      }
    }
    function leaveDocument(event: PointerEvent) {
      // Chromium also emits a DOM leave when the pointer crosses into the
      // native caption. Keep following an in-window crossing in either order.
      let target = document.elementFromPoint(event.clientX, event.clientY)
      while (target) {
        const region = getComputedStyle(target).getPropertyValue('-webkit-app-region')
        if (region === 'drag') return moveTo(event.clientX, event.clientY)
        if (region === 'no-drag') break
        target = target.parentElement
      }
      leave()
    }
    function reset() {
      cancelAnimationFrame(frame)
      frame = last = x = y = vx = vy = targetX = targetY = 0
      paint()
      if (breathing) start()
    }
    function syncBase() {
      base = el?.parentElement?.querySelector<HTMLElement>(':scope > .bg-layer') ?? null
      if (el) overscanScale = Math.max(1, (el.clientWidth + 2 * bleed) / (el.clientWidth + 128),
        (el.clientHeight + 2 * bleed) / (el.clientHeight + 128))
      paint()
    }
    const observer = single ? new MutationObserver(syncBase) : null
    if (el.parentElement) observer?.observe(el.parentElement, {childList: true})
    if (single) window.addEventListener('resize', syncBase)
    syncBase()
    let stopNative: (() => void) | undefined
    function syncActivity() {
      stopNative?.()
      stopNative = undefined
      if (active && !reduced && !document.hidden) {
        stopNative = window.api.onParallaxPointer(point => point ? moveTo(point.x, point.y) : leave())
      }
      reset()
    }
    function changeMotion(event: MediaQueryListEvent) {
      reduced = event.matches
      syncActivity()
    }
    syncActivity()
    if (active) {
      window.addEventListener('pointermove', move, { capture: true, passive: true })
      document.documentElement.addEventListener('pointerleave', leaveDocument)
      document.addEventListener('visibilitychange', syncActivity)
      motion.addEventListener('change', changeMotion)
    }
    return () => {
      stopNative?.()
      cancelAnimationFrame(frame)
      observer?.disconnect()
      window.removeEventListener('resize', syncBase)
      window.removeEventListener('pointermove', move, true)
      document.documentElement.removeEventListener('pointerleave', leaveDocument)
      document.removeEventListener('visibilitychange', syncActivity)
      motion.removeEventListener('change', changeMotion)
      if (base) base.style.transform = ''
    }
  }, [active, root, settings, bleed, single])
}

export type DepthBackdrop = { image: PreparedWallpaper; bleed: number }
export default function ParallaxWallpaper({
  wallpaper,
  defaults,
  width,
  height,
  dpr,
  active,
  reducedMotion = false,
  blur,
  onBackdrop
}: {
  onBackdrop: (value: DepthBackdrop | null) => void
  wallpaper: Wallpaper | null
  defaults?: ParallaxSettings
  width: number
  height: number
  dpr: number
  active: boolean
  reducedMotion?: boolean
  blur: number
}) {
  const root = useRef<HTMLDivElement>(null)
  const baseSettings = wallpaper?.depth?.settings ?? defaults
  const file = wallpaper?.file
  const settings = useMemo(() => wallpaperParallax(file, baseSettings), [file, baseSettings])
  const dual = settings.mode === 'pair' || settings.mode === 'smart'
  const front = dual ? backgroundUrl(wallpaper?.depth?.layers?.front ?? null) : null
  const back = dual ? backgroundUrl(wallpaper?.depth?.layers?.back ?? null) : null
  const bleed = parallaxBleed(width, height, { ...settings, blur: settings.blur + blur })
  const layerWidth = width + bleed * 2, layerHeight = height + bleed * 2
  const foreground = usePreparedWallpaper(back ? front : null, layerWidth, layerHeight, dpr, active)?.image
  const background = usePreparedWallpaper(front ? back : null, layerWidth, layerHeight, dpr, active)?.image
  useLayoutEffect(() => {
    onBackdrop(foreground && background ? { image: background, bleed } : null)
    return () => onBackdrop(null)
  }, [foreground, background, bleed, onBackdrop])
  useParallaxMotion(root, settings, active && !reducedMotion, bleed, !dual)
  const { scale, x, y } = foregroundPlacement(settings, width, height, bleed)
  return (
    <div ref={root} className="wallpaper-depth" data-rest={!active || reducedMotion || undefined} aria-hidden>
      {foreground && background && (
        <>
          <img
            alt=""
            src={background.url}
            style={{
              inset: -bleed,
              width: `calc(100% + ${2 * bleed}px)`,
              height: `calc(100% + ${2 * bleed}px)`,
              transform: 'var(--depth-back)',
              filter: `blur(${settings.blur + blur}px)`
            }}
          />
          <img
            alt=""
            src={foreground.url}
            style={{
              inset: -bleed,
              width: `calc(100% + ${2 * bleed}px)`,
              height: `calc(100% + ${2 * bleed}px)`,
              transform: `var(--depth-front) translate(${x}px,${y}px) scale(${scale})`,
              filter: settings.shadow ? 'drop-shadow(0 3px 7px #0004)' : undefined
            }}
          />
        </>
      )}
    </div>
  )
}
