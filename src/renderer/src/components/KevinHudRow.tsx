import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'

export interface KevinHudRowProps {
  name: string
  desc?: string
  action?: ReactNode
  children?: ReactNode
}

/** Shared setting row for every KEVIN HUD section, including the copy panel. */
export default function KevinHudRow({ name, desc, action, children }: KevinHudRowProps): ReactElement {
  return (
    <div className="settings-row">
      <div className="settings-main">
        <div className="settings-name">{name}</div>
        {desc && <div className="settings-desc">{desc}</div>}
      </div>
      {(action ?? children) && <div className="settings-action">{action ?? children}</div>}
    </div>
  )
}

/** Clamp a numeric field, falling back to `fallback` only for non-finite input. */
export function clampHudNumber(value: number, min: number, max: number, fallback = min): number {
  if (!Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

export function NumericField({
  label,
  value,
  min,
  max,
  step = 1,
  unit,
  disabled,
  ariaLabel,
  onChange
}: {
  label: string
  value: number
  min: number
  max: number
  step?: number
  unit?: string
  disabled?: boolean
  ariaLabel?: string
  onChange: (value: number) => void
}): ReactElement {
  const dirty = useRef(false)
  const [text, setText] = useState(String(value))
  const [editing, setEditing] = useState(false)

  useEffect(() => {
    if (!editing || !dirty.current) setText(String(value))
  }, [value, editing])

  const commit = (): void => {
    const parsed = text.trim() ? Number(text.replace(',', '.')) : NaN
    const next = clampHudNumber(parsed, min, max, value)
    setText(String(next))
    if (next !== value) onChange(next)
  }

  return (
    <label className="kh-num">
      <span className="kh-num-label">{label}</span>
      <span className="kh-num-box">
        <input
          className="input kh-num-input"
          type="number"
          value={text}
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          aria-label={ariaLabel ?? label}
          onFocus={() => setEditing(true)}
          onChange={(event) => {
            dirty.current = true
            setText(event.target.value)
          }}
          onBlur={() => {
            setEditing(false)
            if (dirty.current) commit()
            dirty.current = false
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.currentTarget.blur()
            } else if (event.key === 'Escape') {
              dirty.current = false
              setText(String(value))
              event.currentTarget.blur()
            }
          }}
        />
        {unit && <span className="kh-num-unit">{unit}</span>}
      </span>
    </label>
  )
}

export function RangeRow({
  name,
  desc,
  value,
  min,
  max,
  step = 1,
  disabled,
  display = String,
  trailing,
  onChange,
  onCommit
}: {
  name: string
  desc?: string
  value: number
  min: number
  max: number
  step?: number
  disabled?: boolean
  display?: (value: number) => string
  trailing?: ReactNode
  onChange?: (value: number) => void
  onCommit?: (value: number) => Promise<unknown>
}): ReactElement {
  const [draft, setDraft] = useState<number | null>(null)
  const pending = useRef<number | null>(null)
  const sequence = useRef(0)
  const commit = () => {
    if (!onCommit || pending.current === null) return
    const next = pending.current
    pending.current = null
    const id = ++sequence.current
    void onCommit(next).finally(() => {
      if (id === sequence.current) setDraft(null)
    })
  }
  return (
    <KevinHudRow
      name={name}
      desc={desc}
      action={<>
        <div className="range-row">
          <span className="range-value">{display(draft ?? value)}</span>
          <input
            className="slider"
            type="range"
            min={min}
            max={max}
            step={step}
            value={draft ?? value}
            disabled={disabled}
            aria-label={name}
            onChange={(event) => {
              const next = Number(event.target.value)
              onChange?.(next)
              if (onCommit) {
                sequence.current++
                pending.current = next
                setDraft(next)
              }
            }}
            onKeyUp={commit}
            onPointerUp={commit}
            onPointerCancel={commit}
            onBlur={commit}
          />
        </div>
        {trailing}
      </>}
    />
  )
}
