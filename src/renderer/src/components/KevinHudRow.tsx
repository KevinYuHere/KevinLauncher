import { useRef, useState, type ChangeEvent, type ReactElement, type ReactNode } from 'react'
import { useDraftInput } from './useDraftInput'

export interface KevinHudRowProps {
  name: string
  desc?: string
  action?: ReactNode
  children?: ReactNode
}

/** Shared label, description and action layout for settings, launch methods and HUD. */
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

/** Shared by the HUD layout controls and the gradient stop editor. An
 * untouched rounded value must never replace its full-precision source. */
export function useHudNumberDraft(
  value: number, min: number, max: number, onChange: (value: number) => void,
  format: (value: number) => string = String
) {
  const [draft, setDraft] = useState<string | null>(null)
  const { field } = useDraftInput(action => {
    setDraft(null)
    if (action === 'cancel' || !draft?.trim()) return
    const next = clampHudNumber(Number(draft.replace(',', '.')), min, max, value)
    if (next !== value) onChange(next)
  })
  return {
    ...field,
    value: draft ?? format(value),
    onChange: (event: ChangeEvent<HTMLInputElement>) => setDraft(event.target.value)
  }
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
  const field = useHudNumberDraft(value, min, max, onChange)
  return (
    <label className="kh-num">
      <span className="kh-num-label">{label}</span>
      <span className="kh-num-box">
        <input
          className="input kh-num-input"
          type="number"
          {...field}
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          aria-label={ariaLabel ?? label}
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
            aria-valuetext={display(draft ?? value)}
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
