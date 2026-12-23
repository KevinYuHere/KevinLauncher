import { useEffect } from 'react'
import { useThemeLibrary } from '../theme/packRuntime'
import { classicCatalog } from '@shared/classicAppearance'
import { burstMitiaMolecules, burstThemeTriangles, startMitiaHoldStar } from '../themeParticles'

/**
 * Themed click effect.
 *
 * - 霆骇列律: triangles burst out of the pointer in the app's theme colour.
 * - 星轨手记: a cross star pops open with a jelly wobble and spits molecules.
 *
 * Holding keeps repeating the effect. The games-bar toggle is excluded: it has
 * its own molecule trail (without a star).
 */
export default function ThemeClickEffect({ active = true }: { active?: boolean }): null {
  const library = useThemeLibrary()

  useEffect(() => {
    if (!active || !library || library.safe || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const work = classicCatalog(library)?.clicks.find(item => item.id === library.choice.click)?.id
    if (work !== 'mitia' && work !== 'starsnow') return

    let trailFrame = 0
    let holdTimer = 0
    let held = false
    let holdX = 0
    let holdY = 0
    let mitiaStar: ReturnType<typeof startMitiaHoldStar> | null = null
    const stop = (): void => {
      held = false
      if (holdTimer) {
        window.clearInterval(holdTimer)
        holdTimer = 0
      }
      if (mitiaStar) {
        mitiaStar.stop()
        mitiaStar = null
      }
    }
    const onDown = (event: PointerEvent): void => {
      if (event.button !== 0) return
      const target = event.target as HTMLElement | null
      if (target?.closest('.appearance-effect-preview,[aria-label^="预览"]')) return
      if (target?.closest('.games-toggle')) return
      // Dragging a home module / sortable row is not a click: no star, no trail.
      if (target?.closest('.home-module.draggable, .sortable-row')) return
      stop()
      held = true
      holdX = event.clientX
      holdY = event.clientY
      if (work === 'mitia') {
        burstMitiaMolecules(holdX,holdY,{count:1,distance:70})
        mitiaStar=startMitiaHoldStar(holdX,holdY)
      } else {
        burstThemeTriangles(holdX,holdY,{count:12})
        holdTimer = window.setInterval(() => {
          if (held) burstThemeTriangles(holdX, holdY, { count: 5, size: 9 })
        }, 160)
      }
    }
    const games = document.querySelector('.games-wrap')
    const followGamesToggle = () => {
      const toggle = games?.querySelector('.games-toggle')
      if (!toggle) return
      cancelAnimationFrame(trailFrame)
      const start = performance.now()
      let last = 0
      function tick(now: number) {
        if (!toggle || !toggle.isConnected) return
        if (now - last > 100) {
          const rect = toggle.getBoundingClientRect()
          const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2
          if (work === 'mitia') burstMitiaMolecules(x, y, {count:1, distance:72})
          else burstThemeTriangles(x, y, {count:1, size:10, distance:58, duration:650})
          last = now
        }
        if (now - start < 460) trailFrame = requestAnimationFrame(tick)
      }
      trailFrame = requestAnimationFrame(tick)
    }
    const onMove = (event: PointerEvent): void => {
      if (!held) return
      holdX = event.clientX
      holdY = event.clientY
      mitiaStar?.move(holdX, holdY)
    }
    const onUp = (): void => stop()
    const onBlur = (): void => stop()
    const gamesObserver = new MutationObserver(followGamesToggle)
    if (games) gamesObserver.observe(games, {attributes:true, attributeFilter:['class']})
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('pointermove', onMove, true)
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onUp, true)
    window.addEventListener('blur', onBlur)
    return () => {
      stop()
      cancelAnimationFrame(trailFrame)
      gamesObserver.disconnect()
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('pointermove', onMove, true)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointercancel', onUp, true)
      window.removeEventListener('blur', onBlur)
    }
  }, [library, active])

  return null
}
