import { useEffect, useRef, useState, type ReactElement, type ReactNode, type RefObject } from 'react'
import Ring from './Ring'
import AtomShield from './AtomShield'
import LaunchShield from './LaunchShield'
import StarCross from './StarCross'
import StarSpiral from './StarSpiral'
import GlassPopup from './GlassPopup'
import Icon from './Icon'
import { useLongPress } from '../drag/useLongPress'
import { mountLaunchHoverRain } from '../theme/launchHoverRain'
import { useAreaTheme } from '../theme/ThemeScope'

/** Button colour tone: plain (white) / update (theme) / stop (red). */
export type DownloadTone = 'plain' | 'update' | 'stop'
/** Ring colour: pre-download = theme-coloured, update = white. */
export type RingTone = 'pre' | 'update'

interface DownloadButtonProps {
  /** Button label (启动 / 开始更新 / 停止 / 45% / 已暂停). */
  label: ReactNode
  onButtonClick: () => void
  tone?: DownloadTone
  /**
   * Progress 0…1 while a job (pre-download or update) is running; `null` when
   * idle. With `idleIcon` and `null` the cap circle shows the idle icon.
   */
  progress?: number | null
  /** Job paused → the ring shows a play (resume) icon instead of a pause one. */
  paused?: boolean
  ringTone?: RingTone
  /** Idle cap-circle icon (e.g. a pre-download is available but not started). */
  idleIcon?: ReactNode
  /** Download details shown above the ring on hover while a job is active. */
  popup?: ReactNode
  /** Bounds the popup stays within (e.g. the home stage). */
  boundsRef?: RefObject<HTMLElement>
  /** Long-press handler (opens the special launch-method picker). */
  onLongPress?: (rect: DOMRect, pointerId?: number) => void
  /** Click on the cap circle (update / pre-download control); falls back to onButtonClick. */
  onCircleClick?: () => void
  /** Highlighted as the selected choice of the launch drawer (theme colour). */
  selected?: boolean
}

/**
 * The launch button + its cap progress circle, shared by game updates and
 * pre-downloads so both look and behave identically: the ring shows real
 * progress with a pause/play icon inside, the button keeps a fixed width, and
 * hovering the ring reveals the same speed / percentage popup.
 */
export default function DownloadButton({
  label,
  onButtonClick,
  tone = 'plain',
  progress = null,
  paused = false,
  ringTone = 'pre',
  idleIcon,
  popup,
  boundsRef,
  onLongPress,
  onCircleClick,
  selected
}: DownloadButtonProps): ReactElement {
  const circleRef = useRef<HTMLButtonElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const [hover, setHover] = useState(false)
  const [shieldBurst, setShieldBurst] = useState(false)
  const shieldTimer = useRef(0)
  const active = progress != null
  const percent = Math.floor(Math.min(1, Math.max(0, progress ?? 0)) * 100)
  const hasCircle = active || !!idleIcon
  const jobName = ringTone === 'update' ? '更新' : '预下载'
  const circleLabel = active
    ? `${paused ? '继续' : '暂停'}${jobName}`
    : `开始${jobName}`
  const suppressUntil = useRef(0)
  const pressedPointer = useRef<number | null>(null)
  const longPress = useLongPress((rect, pointerId) => {
    // A long press opens the picker: swallow the release and the click after it.
    suppressUntil.current = performance.now() + 1000
    onLongPress?.(rect, pointerId)
  })
  // Launch on pointerup as well as click: Windows can swallow the first click
  // after the launcher window gains focus, which used to make the first press
  // do nothing. Deduped, so a normal click never launches twice.
  const fireLaunch = (): void => {
    pulseShield()
    onButtonClick()
  }
  // The left mark follows the launch-button assignment; the cap progress circle
  // stays the stock ring (only its colour differs per tone). 霆骇列律 uses the
  // atom core + shield, 星轨手记 the tilted star.
  const launchTheme = useAreaTheme('launchButton')
  const launchThemed = launchTheme !== 'default'
  // Signal Deck's hover rain is attached to the real launch button. The module
  // checks the installed area ornament itself, so mixed/other themes keep the
  // stock hover and this component never reaches into the HUD implementation.
  useEffect(() => {
    const button = buttonRef.current
    if (!button) return
    const rain = mountLaunchHoverRain(button)
    return () => rain.dispose()
  }, [])
  const pulseShield = (): void => {
    if (launchTheme !== 'starsnow') return
    setShieldBurst(true)
    window.clearTimeout(shieldTimer.current)
    shieldTimer.current = window.setTimeout(() => setShieldBurst(false), 900)
  }
  useEffect(() => () => window.clearTimeout(shieldTimer.current), [])

  return (
    <span className="start-wrap">
      {launchTheme === 'starsnow' && <LaunchShield burst={shieldBurst} />}
      <button
        ref={buttonRef}
        className={`start-btn${tone !== 'plain' ? ` ${tone}` : ''}${hasCircle ? ' has-circle' : ''}${selected ? ' selected' : ''}`}
        data-kl-paused={paused ? true : undefined}
        aria-keyshortcuts={onLongPress ? 'Alt+ArrowDown' : undefined}
        aria-description={onLongPress ? '长按按钮，或按 Alt+向下键，可选择启动方式。' : undefined}
        onKeyDown={(event) => {
          if (event.altKey && event.key === 'ArrowDown' && onLongPress) {
            event.preventDefault()
            onLongPress(event.currentTarget.getBoundingClientRect())
          }
        }}
        onPointerDown={(event) => {
          if (event.button !== 0 || pressedPointer.current !== null) return
          pressedPointer.current = event.pointerId
          if (onLongPress) longPress.onPointerDown(event)
        }}
        onPointerLeave={() => { pressedPointer.current = null }}
        onPointerCancel={(event) => {
          if (pressedPointer.current === event.pointerId) pressedPointer.current = null
        }}
        onPointerUp={(event) => {
          // Fallback launch: if the browser dropped the click (first press after
          // the window gained focus), the pointerup still arrives.
          if (event.button !== 0 || pressedPointer.current !== event.pointerId) return
          pressedPointer.current = null
          if (performance.now() < suppressUntil.current) return
          if (longPress.consumeClick()) return
          fireLaunch()
        }}
        onClick={(event) => {
          if (event.detail !== 0) return
          if (performance.now() < suppressUntil.current) return
          if (longPress.consumeClick()) return
          fireLaunch()
        }}
      >
        {active && <svg className="kl-progress" viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true">
          <polygon points="1,20 8,5 24,1 78,2 92,7 99,20 90,35 73,39 18,38 6,31 1,20" pathLength="100"
            strokeDasharray={`${percent} 100`} /></svg>}
        <span className="start-label">{label}</span>
        {active && (ringTone === 'pre' || paused) && <small className="kl-download-percent">{percent}%</small>}
      </button>
      {launchThemed && (
        <span className={`start-atom${hasCircle ? ' has-progress' : ''}`} aria-hidden="true">
          {launchTheme === 'mitia' ? (
            <>
              <StarSpiral />
              <StarCross size={88} />
            </>
          ) : (
            <AtomShield state="idle" progress={0} size={88} />
          )}
        </span>
      )}

      {hasCircle && (
        <div
          className="pre-wrap"
          onMouseEnter={() => setHover(true)}
          onMouseLeave={() => setHover(false)}
        >
          <button
            ref={circleRef}
            className={`pre-circle${ringTone === 'update' ? ' update-circle' : ''}`}
            onClick={() => {
              pulseShield()
              ;(onCircleClick ?? onButtonClick)()
            }}
            aria-label={circleLabel}
            title={circleLabel}
            onFocus={() => setHover(true)}
            onBlur={() => setHover(false)}
          >
            {active ? (
              <>
                <span className="ring-layer">
                  <Ring value={progress ?? 0} />
                </span>
                <span className="pre-state">
                  <Icon name={paused ? 'play' : 'pause'} size={16} />
                </span>
              </>
            ) : (
              <>
                <svg className="pre-ring" width={36} height={36} viewBox="0 0 36 36">
                  <circle
                    cx={18}
                    cy={18}
                    r={16.5}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={3}
                  />
                </svg>
                <span className="pre-icon">{idleIcon}</span>
              </>
            )}
          </button>

          {popup && (
            <GlassPopup
              anchorRef={circleRef}
              boundsRef={boundsRef}
              visible={hover && active}
              className="dl-pop-glass"
            >
              {popup}
            </GlassPopup>
          )}
        </div>
      )}
    </span>
  )
}
