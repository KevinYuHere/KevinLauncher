import { useRef, type KeyboardEvent } from 'react'

type Exit = 'blur' | 'save' | 'cancel'

/** Record the user's intent before blur, which can fire within the same
 * event as the key. A pending React state update is too late for this. */
export function useDraftInput(onExit: (action: Exit) => void) {
  const ref = useRef<HTMLInputElement>(null)
  const request = useRef<Exit>('blur')
  const finish = (action: Exit): void => {
    request.current = action
    ref.current?.blur()
  }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return
    event.preventDefault()
    event.stopPropagation()
    finish(event.key === 'Enter' ? 'save' : 'cancel')
  }
  const onBlur = (): void => {
    const action = request.current
    request.current = 'blur'
    onExit(action)
  }
  return { field: { ref, onKeyDown, onBlur }, save: () => finish('save') }
}
