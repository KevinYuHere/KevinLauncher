import { useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import Icon from './Icon'
import { useDraftInput } from './useDraftInput'

interface InlineEditProps {
  ariaLabel: string
  value: string
  onCommit: (value: string) => void
  placeholder?: string
  title?: string
  /** Extra class on the wrapper (e.g. to flex-grow inside a row). */
  className?: string
}

/**
 * Inline name editor: normally shows the current text with a pencil button;
 * clicking the text (or the pencil) turns it into a borderless input whose
 * underline sweeps in from the left (coloured with the current text colour).
 * The pencil becomes a check; blur or the check saves.
 */
export default function InlineEdit({
  ariaLabel,
  value,
  onCommit,
  placeholder,
  title,
  className
}: InlineEditProps): ReactElement {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  const { field, save } = useDraftInput(action => {
    restoreFocus.current = action !== 'blur'
    setEditing(false)
    const next = draft.trim()
    if (action !== 'cancel' && next !== value) onCommit(next)
  })
  const inputRef = field.ref
  useLayoutEffect(() => {
    if (editing) inputRef.current?.focus()
    else if (restoreFocus.current) {
      restoreFocus.current = false
      buttonRef.current?.focus({ preventScroll: true })
    }
  }, [editing, inputRef])

  const start = (): void => {
    setDraft(value)
    setEditing(true)
  }

  return (
    <span
      className={`inline-edit${editing ? ' editing' : ''}${className ? ' ' + className : ''}`}
      onClick={editing ? undefined : start}
    >
      {editing ? (
        <>
          <span className="inline-edit-field">
            <input
              {...field}
              className="inline-edit-input"
              aria-label={ariaLabel}
              value={draft}
              placeholder={placeholder}
              onChange={(e) => setDraft(e.target.value)}
            />
          </span>
          <button
            type="button"
            className="inline-edit-btn"
            aria-label={'保存' + ariaLabel}
            onMouseDown={(e) => e.preventDefault()}
            onClick={save}
          >
            <Icon name="check" size={16} />
          </button>
        </>
      ) : (
        <>
          <span
            className={`inline-edit-text${value ? '' : ' is-placeholder'}`}
            title={title ?? value}
          >
            {value || placeholder || '未命名'}
          </span>
          <button ref={buttonRef} type="button" className="inline-edit-btn" aria-label={'编辑' + ariaLabel}>
            <Icon name="pencil" size={16} />
          </button>
        </>
      )}
    </span>
  )
}
