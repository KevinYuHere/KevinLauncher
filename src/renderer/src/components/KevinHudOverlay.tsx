import { isExtensionMetricId } from '@shared/moduleMetrics'
import {
  useId,
  useLayoutEffect,
  useMemo,
  useState,
  type CSSProperties,
  type ReactElement
} from 'react'
import {
  DEFAULT_KEVIN_HUD,
  normalizeKevinHudConfig,
  usesKevinHudMemoryReadout,
  type KevinHudMetric
} from '@shared/kevinHud'
import type { LauncherFontSource } from '@shared/launcherFonts'
import { kevinHudGradientCss } from '@shared/kevinHudBackground'
import { parseKevinHudMemoryDisplay } from '@shared/kevinHudMemory'
import { KEVIN_HUD_ANNOUNCE_STATUS_TEXT } from '@shared/kevinHudSizing'
import { applyLauncherTypography } from '../launcherTypography'
import KevinHudMemoryReadout from './KevinHudMemoryReadout'
import { HudRainCanvas } from './HudRainCanvas'
import { HudSweepCanvas } from './HudSweepCanvas'
import {
  formatKevinHudValue,
  kevinHudAppName,
  kevinHudItemAlignment,
  kevinHudMetricAriaLabel,
  kevinHudMetricLabel,
  kevinHudPlacement,
  layoutKevinHudRows,
  orderKevinHudMetrics,
  resolveKevinHudItemVisual,
  resolveKevinHudVisual,
  type KevinHudCssVars
} from './kevinHudVisual'
import { useHudFrame, type KevinHudOverlayProps } from './useHudFrame'
import { useHudMotion } from './useHudMotion'
import { useHudMeasurements } from './useHudMeasurements'
import '../assets/kevinHudOverlay.css'

export type { KevinHudFrameBridge, KevinHudOverlayProps } from './useHudFrame'

const defaultHudGradient = kevinHudGradientCss(DEFAULT_KEVIN_HUD.gradient)

type HudStyle = CSSProperties & KevinHudCssVars & Record<string, string | number | undefined>
/**
 * `KevinHudWindow` creates a transparent window that is already exactly the
 * configured pill (the main process owns x/y/anchor and monitor placement) and
 * tags its document with `?kevinHud=1`. In that host the overlay fills the
 * window instead of applying screen percentages a second time. Other mounts
 * (preview/embedding) keep the standalone viewport positioning.
 */
const isDedicatedHudWindow = (): boolean => {
  if (typeof window === 'undefined') return false
  try {
    return new URLSearchParams(window.location.search).get('kevinHud') === '1'
  } catch {
    return false
  }
}

/** A quiet, independently drawn Kevin mark; never an app's real artwork. */
function KevinHudMark({ tint }: { tint: string | null }): ReactElement {
  return (
    <svg
      className="kevin-hud-icon-art kevin-hud-icon-mark"
      viewBox="0 0 24 24"
      aria-hidden="true"
      style={tint ? { color: tint } : undefined}
    >
      <path d="M5.4 4.5v15" stroke="currentColor" strokeWidth="2.2" strokeLinecap="square" />
      <path d="M6.2 12 13.3 4.5M6.2 12l7.1 7.5" stroke="currentColor" strokeWidth="2.2" />
      <path d="m16.2 8.4 4 3.6-4 3.6" fill="none" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  )
}

function KevinHudIcon({
  iconUrl,
  tint
}: {
  iconUrl: string | null
  tint: string | null
}): ReactElement {
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const rawId = useId()
  const filterId = `kevin-hud-tint-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`

  if (!iconUrl || failedUrl === iconUrl) {
    return <KevinHudMark tint={tint} />
  }

  if (tint) {
    return (
      <svg className="kevin-hud-icon-art" viewBox="0 0 24 24" aria-hidden="true">
        <defs>
          <filter
            id={filterId}
            x="-20%"
            y="-20%"
            width="140%"
            height="140%"
            colorInterpolationFilters="sRGB"
          >
            <feFlood floodColor={tint} result="tint" />
            <feComposite in="tint" in2="SourceAlpha" operator="in" />
          </filter>
        </defs>
        <image
          href={iconUrl}
          x="0"
          y="0"
          width="24"
          height="24"
          preserveAspectRatio="xMidYMid meet"
          filter={`url(#${filterId})`}
          onError={() => setFailedUrl(iconUrl)}
        />
      </svg>
    )
  }

  return (
    <img
      className="kevin-hud-icon-art"
      src={iconUrl}
      alt=""
      aria-hidden="true"
      draggable={false}
      onError={() => setFailedUrl(iconUrl)}
    />
  )
}

/** Small, non-textual confirmation that this is a launch surface. */
function KevinHudLaunchSign(): ReactElement {
  return (
    <svg
      className="kevin-hud-launch-sign"
      viewBox="0 0 8 10"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M1.2 1.2 6.9 5l-5.7 3.8Z" fill="currentColor" />
    </svg>
  )
}

/**
 * Compact description glyphs for the optional `description: 'icon'` item
 * format. They are small independent line drawings (no icon font, sprite or
 * upstream asset) and inherit the HUD's current text colour.
 */
function KevinHudMetricGlyph({ metric }: { metric: KevinHudMetric }): ReactElement {
  let shape: ReactElement
  switch (metric) {
    case 'sessionTime':
    case 'totalTime':
      shape = (
        <>
          <circle cx="12" cy="12" r="7.2" />
          <path d="M12 8.1v4.2l2.6 1.7M9 4.2h6" />
        </>
      )
      break
    case 'fps':
      shape = <path d="M3 14h4l2-6 3 10 2.4-6H21" />
      break
    case 'gpu':
    case 'cpu':
      shape = (
        <>
          <rect x="6.4" y="6.4" width="11.2" height="11.2" rx="2" />
          <path d="M9.5 9.6h5v5h-5zM9 3.6v2.8M15 3.6v2.8M9 17.6v2.8M15 17.6v2.8M3.6 9h2.8M3.6 15h2.8M17.6 9h2.8M17.6 15h2.8" />
        </>
      )
      break
    case 'memory':
      shape = (
        <>
          <rect x="4.5" y="7" width="15" height="10" rx="2" />
          <path d="M8 10.2h8M8 13.8h5.5M7 4.5v2.5M12 4.5v2.5M17 4.5v2.5M7 17v2.5M12 17v2.5M17 17v2.5" />
        </>
      )
      break
    case 'download':
      shape = (
        <>
          <path d="M12 3.8v10.4M7.8 10.2 12 14.4l4.2-4.2M4.5 18.8h15" />
        </>
      )
      break
    case 'upload':
      shape = (
        <>
          <path d="M12 20.2V9.8M7.8 13.8 12 9.6l4.2 4.2M4.5 5.2h15" />
        </>
      )
      break
    case 'clock':
      shape = (
        <>
          <circle cx="12" cy="12" r="8" />
          <path d="M12 7.2V12l3.1 2.1" />
        </>
      )
      break
    default:
      shape = <circle cx="12" cy="12" r="5" />
  }
  return (
    <svg
      className="kevin-hud-metric-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {shape}
    </svg>
  )
}

/**
 * A compact, read-only HUD surface.
 *
 * The component derives its appearance from the supplied frame. It does not
 * poll, observe the page, sample a metric or paint a permanent pattern. The
 * dedicated native host is the settled height in every phase (the configured
 * lower bound raised when an item descriptor needs more room); the finite
 * entrance only grows from a shorter pose into that exact host height, and the
 * exit runs the same CSS timeline backwards on the same elements. Ordinary
 * value/config updates only change local custom properties, so they cannot
 * restart it.
 */
export function KevinHudOverlay(props: KevinHudOverlayProps = {}): ReactElement | null {
  const { className } = props
  const { frame, phase } = useHudFrame(props)
  const hostFillsWindow = isDedicatedHudWindow()
  const hostMode = hostFillsWindow ? 'window' : 'viewport'

  const config = useMemo(
    () => (frame ? normalizeKevinHudConfig(frame.config) : null),
    [frame?.config]
  )
  const metrics = useMemo(() => orderKevinHudMetrics(config?.metrics), [config])
  const metricKey = metrics.join(',')

  const fontFamily = frame?.fontFamily ?? null
  const fontFamilyEn = frame?.fontFamilyEn
  const fontFamilyZh = frame?.fontFamilyZh

  // The dedicated HUD document applies the launcher's independent per-script
  // fonts through the same helper as the launcher. CSS only reads --app-font;
  // there is no inline legacy font-stack override left in this component.
  useLayoutEffect(() => {
    if (typeof document === 'undefined') return
    const source: LauncherFontSource = { fontFamily }
    if (fontFamilyEn !== undefined) source.fontFamilyEn = fontFamilyEn
    if (fontFamilyZh !== undefined) source.fontFamilyZh = fontFamilyZh
    applyLauncherTypography(document, source)
  }, [fontFamily, fontFamilyEn, fontFamilyZh])

  const {
    surfaceRef, entryEpoch, motionMode, exitClock, exitMode, exitFrom,
    visiblePhase, announcement, handover, handoverActive,
    sweepSkin, sweepReplaySuppressed, sweepRun, handleSweepProgress, handleSweepDone
  } = useHudMotion(frame, phase, config, metrics)
  const skin = frame?.themeSkin
  const phaseArt = skin?.phases?.[visiblePhase]
  const decoration = phaseArt?.decoration ?? skin?.decoration ?? skin?.glyphFlow
  const artCss = phaseArt?.css ?? skin?.css
  const artSvg = phaseArt?.svg ?? skin?.svg
  const visual = useMemo(
    () =>
      config
        ? resolveKevinHudVisual(config, frame?.appGlass ?? null, {
            phase: phase ?? 'monitor',
            host: hostMode,
            exitFrom
          })
        : null,
    [config, frame?.appGlass, phase, hostMode, exitFrom]
  )
  const nativeBackground = frame?.themeSkin?.nativeControls?.includes('background')
  const nativeBorder = frame?.themeSkin?.nativeControls?.includes('border')
  const nativeRadius = frame?.themeSkin?.nativeControls?.includes('radius')
  // Announcements always force icon + name. A settled monitor keeps every
  // selected metric, including icon/name, in the one measured track.
  const identityOnly = announcement
  const showBank = !identityOnly && metrics.length > 0
  // The dedicated memory readout is only for a config that selects memory and
  // nothing else. App icon/name plus memory is an ordinary multi-item row.
  const memoryOnly = showBank && metrics.length === 1 && metrics[0] === 'memory'
  const layout = useMemo(
    () => layoutKevinHudRows(metrics, config?.autoWidth ?? false),
    [metrics, config?.autoWidth]
  )
  const appName = frame ? kevinHudAppName(frame.appName) : 'KEVIN'
  const values = frame?.values ?? {}
  const memoryDisplay =
    metrics.includes('memory') ? parseKevinHudMemoryDisplay(values.memory) : null
  const memory = memoryOnly ? memoryDisplay : null
  const memoryUnit = memory?.unit ?? 'GB'

  const { bankRef, trackRef, overflow, effectiveAnchor } = useHudMeasurements({
    surfaceRef, config, phase, entryEpoch, appName, metricKey, announcement,
    showBank, memoryOnly, fonts: { fontFamily, fontFamilyEn, fontFamilyZh }
  })

  if (!frame || !config || !visual || !phase || !config.enabled) return null

  const placement = hostFillsWindow
    ? undefined
    : kevinHudPlacement(effectiveAnchor, config.x, config.y)
  const iconUrl =
    typeof frame.iconUrl === 'string' && frame.iconUrl.trim() ? frame.iconUrl.trim() : null
  const compact =
    (Number.parseFloat(visual.vars['--khud-content-min-height']) ||
      Number.parseFloat(visual.vars['--khud-height']) ||
      config.height) < 36
  // The dedicated BrowserWindow is the settled plate. The main process may
  // raise its height above the configured lower bound for a vertical/large
  // descriptor; fill that host exactly. Standalone previews keep the resolved
  // design height.
  const surfaceStyle: HudStyle = hostFillsWindow
    ? { ...visual.vars, '--khud-plate-height': '100%' }
    : visual.vars
  // The handover clock is content-only. It never writes a height/position token
  // and is removed with the transient layer once the run settles.
  const handoverStyle: HudStyle =
    handoverActive && handover
      ? { '--khud-handover-duration': `${handover.durationMs}ms` }
      : {}
  const overflowDuration = Math.min(
    20_000,
    Math.max(7_000, Math.round(overflow.distance * 36))
  )
  const bankStyle: HudStyle = overflow.overflow
    ? {
        '--khud-overflow-distance': `${overflow.distance}px`,
        '--khud-overflow-duration': `${overflowDuration}ms`
      }
    : {}
  const memoryHasAmounts = Boolean(memory?.used && memory?.total)
  const memoryAria = memory
    ? `内存使用：已用 ${memory.used ?? '--'} ${memoryUnit}，总量 ${
        memory.total ?? '--'
      } ${memoryUnit}，占用 ${memory.percent}`
    : '内存使用：不可用'
  const memoryItemVisual = resolveKevinHudItemVisual(config, 'memory', appName)
  // The dedicated capsule is drawn around the app-wide descriptor. The new
  // reference default is the memory chip glyph; a user who chooses the text
  // descriptor for every item still gets the compact `MEM` eyebrow here.
  const memoryDescription = memoryItemVisual.style.description
  const memoryReadoutStyle = {
    ...memoryItemVisual.style,
    description: memoryDescription
  }
  const memoryStyle: HudStyle = { ...memoryItemVisual.vars }
  const memoryAlignment = kevinHudItemAlignment(memoryItemVisual.style)
  // The gauge composition is the untouched reference default. Any customized
  // alignment reuses the ordinary item cell instead, keeping the full
  // used/total/unit/percentage text and the same alignment rules as every other
  // item. minWidth and gap still apply in both branches.
  const memoryUsesGauge =
    memoryOnly && usesKevinHudMemoryReadout(memoryItemVisual.style)

  const renderMetricCell = (
    metric: KevinHudMetric,
    options: { fullMemory?: boolean } = {}
  ): ReactElement => {
    const metricLabel = isExtensionMetricId(metric) ? frame?.metricLabels?.[metric] : undefined
    const item = resolveKevinHudItemVisual(config, metric, appName,metricLabel)
    const alignment = kevinHudItemAlignment(item.style)

    if (metric === 'appName') {
      // The monitored identity is an ordinary row item now: the description is
      // the actual app icon (or the existing fallback) and the value is the
      // real app name. The name ignores sampled `values.appName`, follows the
      // app-wide orientation/type controls, and may use the appName-specific
      // gap/description/value colours. The icon keeps its original colours when
      // no tint is configured.
      const aria = `${kevinHudMetricAriaLabel(metric)}：${appName}`
      return (
        <div
          key={metric}
          className="kevin-hud-cell kevin-hud-metric"
          data-cell={metric}
          data-khud-reveal="item"
          data-orientation={item.style.orientation}
          data-description="icon"
          data-description-bold={item.style.descriptionBold ? 'true' : 'false'}
          data-value-bold={item.style.valueBold ? 'true' : 'false'}
          data-align-mode={alignment.mode}
          data-align-center={alignment.center ?? undefined}
          data-align-reverse={alignment.reverse ? 'true' : undefined}
          data-description-align={alignment.description}
          data-value-align={alignment.value}
          data-unavailable="false"
          role="listitem"
          aria-label={aria}
          style={item.vars}
        >
          <span className="kevin-hud-copy">
            <span
              className="kevin-hud-metric-description kevin-hud-metric-description--icon"
              data-align={alignment.description}
              aria-hidden="true"
            >
              <span className="kevin-hud-metric-app-icon">
                {/*
                  The appName description colour is the per-item tint when it
                  is set; otherwise the HUD-wide icon colour still applies, and
                  with neither the real icon keeps its original colours.
                */}
                <KevinHudIcon
                  iconUrl={iconUrl}
                  tint={item.style.descriptionColor ?? visual.iconTint}
                />
              </span>
            </span>
            <span
              className="kevin-hud-metric-value"
              data-align={alignment.value}
            >
              {appName}
            </span>
          </span>
        </div>
      )
    }

    // A multi-item memory cell shows the compact percentage parsed by the
    // shared helper. When a customised memory-only layout reuses this ordinary
    // cell, the full used/total/unit readout is kept instead; only the gauge
    // composition is replaced, never the measured data.
    const value =
      metric === 'memory'
        ? options.fullMemory
          ? memoryDisplay
            ? { text: memoryDisplay.text, unavailable: false }
            : { text: '--', unavailable: true }
          : memoryDisplay
            ? { text: memoryDisplay.percent, unavailable: false }
            : { text: '--', unavailable: true }
        : formatKevinHudValue(values[metric])
    const description = item.style.description
    const aria = metricLabel ?? kevinHudMetricAriaLabel(metric)
    const ariaValue = value.unavailable ? `${aria}：不可用` : `${aria}：${value.text}`
    return (
      <div
        key={metric}
        className="kevin-hud-cell kevin-hud-metric"
        data-cell={metric}
        data-khud-reveal="item"
        data-orientation={item.style.orientation}
        data-description={description}
        data-description-bold={item.style.descriptionBold ? 'true' : 'false'}
        data-value-bold={item.style.valueBold ? 'true' : 'false'}
        data-memory-full={
          metric === 'memory' && options.fullMemory ? 'true' : undefined
        }
        data-align-mode={alignment.mode}
        data-align-center={alignment.center ?? undefined}
        data-align-reverse={alignment.reverse ? 'true' : undefined}
        data-description-align={alignment.description}
        data-value-align={alignment.value}
        data-unavailable={value.unavailable ? 'true' : 'false'}
        role="listitem"
        aria-label={ariaValue}
        style={item.vars}
      >
        <span className="kevin-hud-copy">
          <span
            className={`kevin-hud-metric-description kevin-hud-metric-description--${description}`}
            data-align={alignment.description}
            aria-hidden="true"
          >
            {description === 'icon' ? (
              <KevinHudMetricGlyph metric={metric} />
            ) : (
              <span className="kevin-hud-metric-label">
                {metricLabel ?? kevinHudMetricLabel(metric)}
              </span>
            )}
          </span>
          <span
            className="kevin-hud-metric-value"
            data-align={alignment.value}
          >
            {value.text}
          </span>
        </span>
      </div>
    )
  }

  // Announcements (and their reverse) keep the staged icon + name identity.
  // The settled monitor never renders this block as real content: selected
  // identity metrics join the measured track above in their configured order.
  // During a handover the same markup is reused once as a non-layout outgoing
  // layer, so it keeps every skin/app style while the bank truly owns layout.
  const renderIdentity = (outgoing = false): ReactElement => (
    <div
      className={`kevin-hud-identity${outgoing ? ' kevin-hud-handover-out' : ''}`}
      data-icon="true"
      data-name="true"
      data-launching="true"
      data-khud-reveal={outgoing ? undefined : 'identity'}
      aria-hidden={outgoing ? true : undefined}
    >
      {/*
        Visual order is triangle -> circular app icon -> app name. The marker
        lives inside the icon's motion wrapper, so the icon's entrance glide
        carries both shapes as one mark. The status label stays at the trailing
        edge and shares the title's entrance/exit fade.
      */}
      <span className="kevin-hud-icon-motion" aria-hidden="true">
        <KevinHudLaunchSign />
        <span className="kevin-hud-icon-cell" data-cell="appIcon">
          <span className="kevin-hud-icon-frame">
            <KevinHudIcon iconUrl={iconUrl} tint={visual.iconTint} />
          </span>
        </span>
      </span>
      <span className="kevin-hud-title-motion">
        <span className="kevin-hud-title-block">
          <span className="kevin-hud-app-name">{appName}</span>
        </span>
        <span className="kevin-hud-launching">
          {KEVIN_HUD_ANNOUNCE_STATUS_TEXT}
        </span>
      </span>
    </div>
  )
  const identityBlock = announcement ? renderIdentity() : null

  const memoryBlock = (
    <div
      className="kevin-hud-memory"
      data-khud-reveal="item"
      data-memory-amounts={memoryHasAmounts ? 'true' : 'false'}
      data-memory-percent={memory?.percent ?? ''}
      data-orientation={memoryReadoutStyle.orientation}
      data-description={memoryReadoutStyle.description}
      data-align-mode={memoryAlignment.mode}
      data-align-center={memoryAlignment.center ?? undefined}
      data-align-reverse={memoryAlignment.reverse ? 'true' : undefined}
      data-description-align={memoryAlignment.description}
      data-value-align={memoryAlignment.value}
      data-memory-mode="gauge"
      role="img"
      aria-label={memoryAria}
      style={memoryStyle}
    >
      <span className="kevin-hud-memory-visual" aria-hidden="true">
        <KevinHudMemoryReadout
          used={memory?.used ?? null}
          total={memory?.total ?? null}
          percent={memory?.percentValue ?? null}
          unit={memoryUnit}
          itemStyle={memoryReadoutStyle}
          descriptionLabel={kevinHudMetricLabel('memory')}
        />
      </span>
    </div>
  )

  return (
    <div
      className={`kevin-hud-root${className ? ` ${className}` : ''}`}
      data-phase={phase}
      data-direction={config.direction}
      data-anchor={effectiveAnchor}
      data-host={hostMode}
      aria-hidden={phase === 'exit' ? true : undefined}
    >
      <div className="kevin-hud-anchor" style={placement}>
        <div
          key={`hud-session-${entryEpoch}`}
          ref={surfaceRef}
          className="kevin-hud-surface"
          style={frame?.themeSkin ? {
            ...surfaceStyle,
            ...handoverStyle,
            '--kh-skin-cut': frame.themeSkin.cut + 'px',
            '--kh-skin-accent': frame.themeSkin.accent,
            '--kh-signal-load': Number.isFinite(parseFloat(values.cpu ?? '')) ? Math.min(1,Math.max(0,parseFloat(values.cpu!)/100)) : 0,
            '--kh-skin-outline': !nativeBorder && config.borderColor === DEFAULT_KEVIN_HUD.borderColor
              ? frame.themeSkin.accent : config.borderColor,
            '--khud-radius': !nativeRadius ? (frame.themeSkin.radius ?? config.radius)+'px' : visual.vars['--khud-radius'],
            '--khud-open-radius': !nativeRadius ? (frame.themeSkin.radius ?? config.radius)+'px' : visual.vars['--khud-open-radius'],
            '--kh-skin-snow': Math.min(5, frame.themeSkin.thickness) + 'px',
            '--kh-skin-seconds': frame.themeSkin.seconds + 's',
            '--kh-skin-rim': (!nativeBorder ? frame.themeSkin.rim ?? config.borderWidth : config.borderWidth) + 'px',
            '--kh-skin-backdrop': frame.themeSkin.backdrop,
            '--kh-skin-frost': frame.themeSkin.optics?.frost ?? 0.18,
            '--kh-skin-refraction': frame.themeSkin.optics?.refraction ?? 0.6,
            '--kh-skin-snow-shape': frame.themeSkin.snowProfile
          } as CSSProperties : { ...surfaceStyle, ...handoverStyle }}
          data-pack-skin={frame?.themeSkin ? frame.themeSkin.shape??'crystal' : undefined}
          data-pack-direction={frame?.themeSkin?.direction}
          data-pack-decoration={decoration}
          data-pack-corner-style={nativeRadius ? undefined : frame?.themeSkin?.cornerStyle}
          data-pack-glyph-flow={decoration === 'rain' ? 'rain' : undefined}
          data-pack-edge={frame?.themeSkin?.edge}
          data-pack-optics={!!frame?.themeSkin?.facets?.length || undefined}
          data-pack-optical={frame?.themeSkin?.opticalStyle}
          data-pack-native-background={nativeBackground || undefined}
          data-pack-native-radius={nativeRadius || undefined}
          data-pack-native-border={nativeBorder || undefined}
          data-pack-rim={frame?.themeSkin?.rim !== undefined || undefined}
          data-pack-ice-face={!nativeBackground && !!frame?.themeSkin && !frame.themeSkin.facets?.length && frame.themeSkin.shape!=='native' && config.backgroundMode === 'gradient' &&
            visual.vars['--khud-gradient'] === defaultHudGradient || undefined}
          data-pack-snow={frame?.themeSkin?.accumulation}
          data-pack-shimmer={!nativeBorder && frame?.themeSkin?.shimmer || undefined}
          data-pack-ripple={frame?.themeSkin?.ripple}
          data-background={config.backgroundMode}
          data-material={visual.material}
          data-gradient-kind={visual.gradient?.kind}
          data-gradient-angle={visual.gradient?.angle}
          data-auto-width={config.autoWidth ? 'true' : 'false'}
          data-monitor={config.monitor}
          data-layout={layout.layout}
          data-compact={compact ? 'true' : undefined}
          data-phase={phase}
          data-exit-from={exitFrom ?? undefined}
          data-motion={
            sweepSkin ? 'sweep' : sweepReplaySuppressed ? 'idle' : motionMode
          }
          data-hud-sweep={sweepSkin && sweepRun ? sweepRun.mode : undefined}
          data-hud-sweep-done={
            sweepRun?.done ? (sweepRun.mode === 'exit' ? 'exit' : 'enter') : undefined
          }
          data-exit-clock={exitClock ? 'true' : undefined}
          data-exit-mode={exitMode ?? undefined}
          data-khud-handover={handoverActive ? 'announce-monitor' : undefined}
          data-khud-handover-direction={
            handoverActive && handover ? handover.direction : undefined
          }
          role="group"
          aria-label={
            announcement || metrics.includes('appName')
              ? `KEVIN HUD，${appName}`
              : 'KEVIN HUD'
          }
          aria-live="off"
        >
          <div className="kevin-hud-background" aria-hidden="true">
            <span className="kevin-hud-fill" />
            {skin && (artCss || artSvg || decoration === 'rain' || decoration === 'edge-glow') && <span className="khud-pack-art" data-theme-pkg={skin.id} data-pack-css={phaseArt?.cssPath ?? skin.cssPath}>
              {artCss && <style>{artCss}</style>}
              {!nativeBackground && <span className="surface"/>}
              {!nativeBorder && <span className="rim"/>}
              {!nativeBackground && <span className="facet"/>}
              {decoration === 'rain' && (
                <HudRainCanvas
                  color={skin.accent}
                  direction={skin.direction ?? 'right'}
                  density={skin.rainDensity}
                  style={skin.rainStyle}
                  active={phase !== 'exit'}
                />
              )}
              {artSvg && <img className="mark" alt="" src={artSvg}/>}
            </span>}
            <span className="kevin-hud-material" />
          </div>

          <div className="kevin-hud-foreground">
            <div
              className="kevin-hud-content"
              data-bank={showBank ? 'true' : 'false'}
              data-identity-only={identityOnly ? 'true' : undefined}
              data-memory-only={memoryUsesGauge ? 'true' : undefined}
              data-memory-mode={
                memoryOnly ? (memoryUsesGauge ? 'gauge' : 'aligned') : undefined
              }
            >
              {identityBlock}

              {handoverActive ? renderIdentity(true) : null}

              {showBank ? (
                <div
                  ref={bankRef}
                  className="kevin-hud-bank"
                  data-layout={layout.layout}
                  data-mode={memoryOnly ? 'memory' : 'metrics'}
                  data-overflow={overflow.overflow ? 'true' : 'false'}
                  data-auto-width-fallback={
                    config.autoWidth && overflow.overflow ? 'true' : undefined
                  }
                  style={bankStyle}
                  role={memoryUsesGauge ? 'group' : 'list'}
                  aria-label={memoryOnly ? '内存使用' : '运行指标'}
                >
                  <div ref={trackRef} className="kevin-hud-track">
                    {memoryOnly
                      ? memoryUsesGauge
                        ? memoryBlock
                        : renderMetricCell('memory', { fullMemory: true })
                      : (layout.rows[0] ?? []).map((metric) => renderMetricCell(metric))}
                  </div>
                </div>
              ) : null}
            </div>

            <span className="kevin-hud-ripple" aria-hidden="true" />
          </div>

          {sweepSkin && sweepRun && !sweepRun.done && frame.themeSkin ? (
            <HudSweepCanvas
              mode={sweepRun.mode}
              token={sweepRun.token}
              from={sweepRun.from}
              skin={frame.themeSkin}
              onProgress={handleSweepProgress}
              onDone={(doneMode) => handleSweepDone(doneMode, sweepRun.token)}
            />
          ) : null}
        </div>
      </div>
    </div>
  )
}

export default KevinHudOverlay
