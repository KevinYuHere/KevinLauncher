import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { KevinHudConfig, KevinHudFrame } from '@shared/kevinHud'
import type { LauncherFontSource } from '@shared/launcherFonts'
import { kevinHudSizingKey } from '@shared/kevinHudSizing'
import { kevinHudRevealOrigin, kevinHudTitleOrigins } from './kevinHudVisual'

type OverflowState = { overflow: boolean; distance: number }

/**
 * Read an element's settled layout offset inside the HUD surface. `offsetLeft`
 * and `offsetWidth` ignore CSS transforms, so an entrance/reverse animation
 * cannot corrupt the measured anchor origin.
 */
function measureOffsetWithin(
  element: HTMLElement,
  surface: HTMLElement
): { left: number; width: number } {
  let node: HTMLElement | null = element
  let left = 0
  while (node && node !== surface) {
    left += node.offsetLeft
    node = node.offsetParent as HTMLElement | null
  }
  if (node === surface) return { left, width: element.offsetWidth }

  // A detached/odd offset chain falls back to painted geometry. This only
  // affects the live entrance pose, never the settled layout.
  const rect = element.getBoundingClientRect()
  const surfaceRect = surface.getBoundingClientRect()
  return { left: rect.left - surfaceRect.left, width: rect.width }
}

interface HudMeasurementOptions {
  surfaceRef: RefObject<HTMLDivElement>
  config: KevinHudConfig | null
  phase: KevinHudFrame['phase'] | null
  entryEpoch: number
  appName: string
  metricKey: string
  announcement: boolean
  showBank: boolean
  memoryOnly: boolean
  fonts: LauncherFontSource
}

export function useHudMeasurements({
  surfaceRef, config, phase, entryEpoch, appName, metricKey, announcement,
  showBank, memoryOnly, fonts: { fontFamily, fontFamilyEn, fontFamilyZh }
}: HudMeasurementOptions) {
  const bankRef = useRef<HTMLDivElement | null>(null)
  const trackRef = useRef<HTMLDivElement | null>(null)
  const [overflow, setOverflow] = useState<OverflowState>({ overflow: false, distance: 0 })
  const sizingKey = useMemo(
    () => kevinHudSizingKey(config),
    [config]
  )
  // The preset is top-centre; it owns the alignment even when a manual anchor
  // remains stored from a previous custom placement.
  const effectiveAnchor =
    config?.positionMode === 'preset' ? 'center' : (config?.anchor ?? 'center')

  // Measure the settled geometry once per layout/open, never on a value sample.
  // Each visible item receives one bounded signed origin and stagger; the
  // reverse exit reuses the exact same values on the exact same elements.
  const revealKey = [
    effectiveAnchor,
    config?.direction ?? '',
    config?.width ?? 0,
    config?.height ?? 0,
    showBank ? 1 : 0,
    announcement ? 1 : 0,
    metricKey,
    sizingKey,
    appName,
    phase === 'announce' ? 'a' : phase === 'exit' ? 'x' : 'b',
    entryEpoch
  ].join('|')

  useLayoutEffect(() => {
    const surface = surfaceRef.current
    if (!surface || !config || !phase || phase === 'exit') return

    const surfaceWidth = surface.offsetWidth
    if (!Number.isFinite(surfaceWidth) || surfaceWidth <= 0) return

    const identityElement = surface.querySelector<HTMLElement>(
      '.kevin-hud-identity[data-khud-reveal="identity"]'
    )
    const itemElements = Array.from(
      surface.querySelectorAll<HTMLElement>('[data-khud-reveal="item"]')
    )
    const count = itemElements.length

    if (identityElement) {
      const measured = measureOffsetWithin(identityElement, surface)
      // The announcement identity block uses absolute children, so a very
      // narrow/empty layout box falls back to a calm leading-block estimate.
      const width = measured.width > 8 ? measured.width : Math.min(360, surfaceWidth * 0.45)
      const centerX = measured.width > 8 ? measured.left + width / 2 : width / 2
      const origin = kevinHudRevealOrigin({
        anchor: effectiveAnchor,
        direction: config.direction,
        centerX,
        surfaceWidth,
        index: 0,
        count,
        leading: true
      })
      identityElement.style.setProperty('--khud-origin-x', `${origin.x}px`)
      identityElement.style.setProperty('--khud-origin-y', `${origin.y}px`)
      identityElement.style.setProperty('--khud-reveal-delay', `${origin.delayMs}ms`)
      identityElement.style.setProperty(
        '--khud-reveal-exit-delay',
        `${origin.exitDelayMs}ms`
      )

      // The title wrapper stays still; each label owns its own signed origin so
      // a centred name can glide left while the status glides right. Measurement
      // uses settled layout offsets, so a running entrance cannot feed back into
      // the values and the reverse reuses the same trajectories.
      const titleBlock = identityElement.querySelector<HTMLElement>(
        '.kevin-hud-title-block'
      )
      const launching = identityElement.querySelector<HTMLElement>(
        '.kevin-hud-launching'
      )
      if (titleBlock && launching) {
        const nameMeasured = measureOffsetWithin(titleBlock, surface)
        const statusMeasured = measureOffsetWithin(launching, surface)
        const titleOrigins = kevinHudTitleOrigins({
          anchor: effectiveAnchor,
          direction: config.direction,
          surfaceWidth,
          nameCenterX: nameMeasured.left + Math.max(8, nameMeasured.width) / 2,
          statusCenterX: statusMeasured.left + Math.max(8, statusMeasured.width) / 2
        })
        titleBlock.style.setProperty(
          '--khud-title-origin-x',
          `${titleOrigins.name.x}px`
        )
        titleBlock.style.setProperty(
          '--khud-title-origin-y',
          `${titleOrigins.name.y}px`
        )
        launching.style.setProperty(
          '--khud-title-origin-x',
          `${titleOrigins.status.x}px`
        )
        launching.style.setProperty(
          '--khud-title-origin-y',
          `${titleOrigins.status.y}px`
        )
      }
    }

    itemElements.forEach((element, index) => {
      const measured = measureOffsetWithin(element, surface)
      const width = Math.max(8, measured.width)
      const origin = kevinHudRevealOrigin({
        anchor: effectiveAnchor,
        direction: config.direction,
        centerX: measured.left + width / 2,
        surfaceWidth,
        index,
        count
      })
      element.style.setProperty('--khud-origin-x', `${origin.x}px`)
      element.style.setProperty('--khud-origin-y', `${origin.y}px`)
      element.style.setProperty('--khud-reveal-delay', `${origin.delayMs}ms`)
      element.style.setProperty(
        '--khud-reveal-exit-delay',
        `${origin.exitDelayMs}ms`
      )
    })
  }, [revealKey])

  // Detect real overflow at layout and whenever a layout input changes: the
  // configuration, the selected launcher font, or the host/content size. The
  // animation itself is pure CSS; ordinary samples do not recreate the track or
  // restart a running scroll.
  useLayoutEffect(() => {
    if (!showBank) {
      setOverflow((previous) =>
        previous.overflow ? { overflow: false, distance: 0 } : previous
      )
      return undefined
    }
    const bank = bankRef.current
    const track = trackRef.current
    if (!bank || !track) return undefined

    let disposed = false
    const measure = (): void => {
      if (disposed) return
      const available = bank.clientWidth
      // Measure layout extents, not painted/scroll extents: `scrollWidth`
      // includes each cell's transient reveal translation and can report a
      // permanent overflow after the animation has already returned home.
      // The track is position:relative, so direct-child offsetLeft/offsetWidth
      // give untransformed cell edges relative to its content box.
      let content = track.clientWidth
      for (const child of Array.from(track.children)) {
        const cell = child as HTMLElement
        content = Math.max(content, cell.offsetLeft + cell.offsetWidth)
      }
      const distance = Math.max(0, Math.ceil(content - available))
      const nextOverflow = distance > 1
      setOverflow((previous) => {
        if (
          previous.overflow === nextOverflow &&
          Math.abs(previous.distance - distance) <= 1
        ) {
          return previous
        }
        return nextOverflow
          ? { overflow: true, distance }
          : { overflow: false, distance: 0 }
      })
    }

    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(measure)
    observer.observe(bank)
    observer.observe(track)
    for (const child of Array.from(track.children)) observer.observe(child)

    // Deliberately no MutationObserver on the sampled text: a normal value
    // update must never trigger a re-measure/reflow. The shared sizing helper
    // already reserves the widest legal value format, each cell has that
    // stable min-width, and ResizeObserver only reacts when layout actually
    // changes (config, font loading or host size).

    return () => {
      disposed = true
      observer.disconnect()
    }
  }, [
    showBank,
    memoryOnly,
    metricKey,
    sizingKey,
    entryEpoch,
    appName,
    fontFamily,
    fontFamilyEn,
    fontFamilyZh
  ])

  return { bankRef, trackRef, overflow, effectiveAnchor }
}
