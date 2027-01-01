import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import Icon from './Icon'

export interface SelectOption {
  value: string
  label: string
}

interface SelectProps {
  id?: string
  ariaLabel: string
  value: string
  options: SelectOption[]
  onChange: (value: string) => void
  placeholder?: string
  /** Shown greyed out and non-interactive (e.g. a developer-locked theme area). */
  disabled?: boolean
}

/** A frosted, theme-aware dropdown (replaces the unstyled native <select>). */
export default function Select({
  id: triggerId,
  ariaLabel,
  value,
  options,
  onChange,
  placeholder,
  disabled = false
}: SelectProps): ReactElement {
  const [open, setOpen] = useState(false)
  const [closing, setClosing] = useState(false)
  const [pendingValue, highlight] = useState<string>()
  const id = useId()
  const closeTimer = useRef(0)
  const [rect, setRect] = useState<{
    left: number
    top?: number
    bottom?: number
    width: number
    maxHeight: number
  } | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  // Play an exit animation before unmounting the menu.
  const requestClose = useCallback((): void => {
    if (closeTimer.current) return
    setClosing(true)
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = 0
      setOpen(false)
      setClosing(false)
    }, 150)
  }, [])
  useEffect(() => () => window.clearTimeout(closeTimer.current), [])

  const showMenu = (): void => {
    const el = triggerRef.current
    if (!el || options.length === 0) return
    window.clearTimeout(closeTimer.current)
    closeTimer.current = 0
    const r = el.getBoundingClientRect()
    const below = window.innerHeight - r.bottom - 12
    const above = r.top - 12
    const up = below < 220 && above > below
    const maxHeight = Math.max(0, Math.min(300, up ? above : below))
    const width = Math.min(r.width, Math.max(0, window.innerWidth - 16))
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, r.left))
    // Anchor from the appropriate viewport edge. The exit animation owns transform.
    const anchor = up ? { bottom: window.innerHeight - r.top + 6 } : { top: r.bottom + 6 }
    setRect({ left, ...anchor, width, maxHeight })
    setClosing(false)
    highlight(value)
    setOpen(true)
  }

  const currentIndex = options.findIndex(o => o.value === value)
  const current = options[currentIndex]
  const pendingIndex = open && pendingValue !== value ? options.findIndex(o => o.value === pendingValue) : currentIndex
  const highlighted = pendingIndex < 0 ? Math.max(0, currentIndex) : pendingIndex
  const expanded = open && !closing && !disabled && options.length > 0

  // Reopening during the exit animation keeps the same DOM nodes and scroll
  // position. Always bring the chosen option back into the viewport.
  useLayoutEffect(() => {
    if (!open || closing) return
    if (disabled || !options.length) {
      requestClose()
      return
    }
    const menu = menuRef.current
    const selected = menu?.querySelector('[aria-selected="true"]') ?? menu?.querySelector('[role="option"]')
    selected?.scrollIntoView({ block: 'nearest' })
  }, [open, closing, currentIndex, disabled, options.length, requestClose])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      const target = e.target as Node
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return
      requestClose()
    }
    const close = (): void => requestClose()
    const onWheel = (e: WheelEvent): void => {
      if (!menuRef.current?.contains(e.target as Node)) requestClose()
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('resize', close)
    window.addEventListener('wheel', onWheel, { passive: true })
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('resize', close)
      window.removeEventListener('wheel', onWheel)
    }
  }, [open, requestClose])

  const choose = (next: string): void => {
    onChange(next)
    requestClose()
    triggerRef.current?.focus()
  }
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.nativeEvent.isComposing) return
    if (event.repeat && (event.key === 'Enter' || event.key === ' ' || event.key === 'Escape')) {
      event.preventDefault()
      return
    }
    if (!expanded) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        showMenu()
      }
      return
    }
    if (event.key === 'Escape' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') requestClose()
      else if (options[highlighted]) choose(options[highlighted].value)
      return
    }
    const next = event.key === 'ArrowDown' ? Math.min(options.length - 1, highlighted + 1)
      : event.key === 'ArrowUp' ? Math.max(0, highlighted - 1)
      : event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : null
    if (next === null) return
    event.preventDefault()
    highlight(options[next].value)
    menuRef.current?.querySelectorAll('[role="option"]')[next]?.scrollIntoView({ block: 'nearest' })
  }

  return (
    <div className="select-box">
      <button
        id={triggerId}
        aria-label={ariaLabel}
        ref={triggerRef}
        type="button"
        className={`select-trigger${open ? ' open' : ''}`}
        disabled={disabled}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={expanded}
        aria-controls={expanded ? id : undefined}
        aria-activedescendant={expanded ? `${id}-${highlighted}` : undefined}
        onClick={() => { if (expanded) requestClose(); else showMenu() }}
        onKeyDown={onKeyDown}
        onBlur={() => { if (expanded) requestClose() }}
      >
        <span className="select-value" title={current?.label}>{current ? current.label : (placeholder ?? '请选择')}</span>
        <span className="select-caret" aria-hidden="true"><Icon name="chevronDown" size={16} /></span>
      </button>
      {(open || closing) &&
        rect &&
        createPortal(
          <div
            ref={menuRef}
            id={id}
            role="listbox"
            aria-label={ariaLabel}
            aria-hidden={closing || undefined}
            className={`select-menu wallpaper-region${closing ? ' closing' : ''}`}
            style={{
              left: rect.left,
              top: rect.top,
              bottom: rect.bottom,
              width: rect.width,
              maxHeight: rect.maxHeight
            }}
          >
            <span className="wp-region-layer" aria-hidden="true" />
            <div className="select-options" role="presentation">
              {options.map((o, index) => (
                <button
                  key={o.value}
                  id={`${id}-${index}`}
                  tabIndex={-1}
                  role="option"
                  aria-selected={o.value === value}
                  type="button"
                  className={`select-option${o.value === value ? ' active' : ''}${highlighted === index ? ' highlighted' : ''}`}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => highlight(o.value)}
                  onClick={() => choose(o.value)}
                >
                  <span className="select-option-label">{o.label}</span>
                  {o.value === value && rect.width >= 140 && <Icon name="check" size={15} />}
                </button>
              ))}
            </div>
          </div>,
          document.body
        )}
    </div>
  )
}
