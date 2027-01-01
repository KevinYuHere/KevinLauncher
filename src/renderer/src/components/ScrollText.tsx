import { useEffect, useRef, useState, type CSSProperties, type ReactElement } from 'react'

interface ScrollTextProps {
  text: string
  /** Max visible width (px). Defaults to the container's own width. */
  maxWidth?: number
  className?: string
  /** Keep page and editor captions still until hovered or focused. */
  revealOnFocus?: boolean
}

/**
 * Shows a label; when it is wider than the available space it scrolls in a
 * **continuous loop** (the text is duplicated so the wrap-around is seamless)
 * with a soft fade on both sides instead of clipping.
 */
export default function ScrollText({ text, maxWidth, className, revealOnFocus }: ScrollTextProps): ReactElement {
  const wrapRef = useRef<HTMLSpanElement>(null)
  const copyRef = useRef<HTMLSpanElement>(null)
  const [dist, setDist] = useState(0)

  useEffect(() => {
    const wrap = wrapRef.current
    const copy = copyRef.current
    if (!wrap || !copy) return
    const measure = (): void => {
      const copyWidth = copy.offsetWidth
      const excess = copyWidth - wrap.clientWidth
      setDist(excess > 2 ? (revealOnFocus ? excess : copyWidth + 40) : 0)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(wrap)
    ro.observe(copy)
    return () => ro.disconnect()
  }, [text, revealOnFocus])

  const overflow = dist > 0
  const style = overflow
    ? ({
        '--scroll-dist': `-${dist}px`,
        animationDuration: `${revealOnFocus ? Math.max(2.4, dist / 56) : Math.max(3, dist / 28)}s`
      } as CSSProperties)
    : undefined

  // A single copy keeps the text background stationary across a dark/light
  // boundary. Only the letters move, so the sampled colour stays aligned.
  if (revealOnFocus) {
    return (
      <span
        ref={wrapRef}
        className={`scroll-text scroll-reveal${className ? ' ' + className : ''}`}
        tabIndex={overflow ? 0 : undefined}
        aria-label={overflow ? text : undefined}
        style={{ ...style, maxWidth }}
      >
        <span ref={copyRef} className="scroll-text-copy">{text}</span>
      </span>
    )
  }

  return (
    <span
      ref={wrapRef}
      className={`scroll-text${overflow ? ' overflow' : ''}${className ? ' ' + className : ''}`}
      style={maxWidth ? { maxWidth: `${maxWidth}px` } : undefined}
    >
      <span className="scroll-text-track" style={style}>
        <span ref={copyRef} className="scroll-text-copy">
          {text}
        </span>
        {overflow && <span aria-hidden="true" className="scroll-text-copy">{text}</span>}
      </span>
    </span>
  )
}
