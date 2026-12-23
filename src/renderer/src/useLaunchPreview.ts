import { useCallback, useEffect, useRef, useState } from 'react'
import {
  LaunchPreviewController,
  type LaunchPreviewPlay,
  type LaunchPreviewState
} from './launchPreview'
import { prefersReducedMotion } from './useKevinHudLaunch'

interface UseLaunchPreviewOptions {
  /** The selected effect id; `preview()` defaults to it. */
  effect: string
  /** Current option label, used by the error message. */
  label: string
  play: LaunchPreviewPlay
  onUnavailable?: (message: string) => void
}

/**
 * Owns the renderer state for one in-place launch-effect preview. The caller
 * keeps the real button (and its ref) in the existing row; this hook only
 * subscribes to the shared controller and cancels with the row's lifetime.
 */
export function useLaunchPreview({ effect, label, play, onUnavailable }: UseLaunchPreviewOptions) {
  const controllerRef = useRef<LaunchPreviewController | null>(null)
  if (!controllerRef.current) controllerRef.current = new LaunchPreviewController()
  const controller = controllerRef.current
  const [state, setState] = useState<LaunchPreviewState>(() => controller.current)
  const buttonRef = useRef<HTMLButtonElement>(null)
  // The latest props are read at call time so a slow save/refresh cannot make
  // an older option or renderer win over the user's current selection.
  const latest = useRef({ effect, label, play, onUnavailable })
  latest.current = { effect, label, play, onUnavailable }

  useEffect(() => {
    const unsubscribe = controller.subscribe(setState)
    return () => {
      unsubscribe()
      controller.cancel()
    }
  }, [controller])

  const preview = useCallback((next = latest.current.effect): void => {
    if (!next || next === 'none' || prefersReducedMotion()) {
      controller.cancel()
      return
    }
    void controller.start(next, buttonRef.current, latest.current.play).then(outcome => {
      if (outcome === 'failed') latest.current.onUnavailable?.(`无法预览「${latest.current.label}」`)
    })
  }, [controller])

  const cancel = useCallback(() => controller.cancel(), [controller])

  return {
    buttonRef,
    playing: state.phase === 'playing',
    preview,
    cancel
  }
}
