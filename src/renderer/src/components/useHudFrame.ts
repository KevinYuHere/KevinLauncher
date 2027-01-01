import { useEffect, useState } from 'react'
import type { KevinHudFrame } from '@shared/kevinHud'

/**
 * Narrow contract exposed by `src/preload/kevinHud.ts`. Kept structural so the
 * renderer can be mounted on its own (tests / a dedicated HUD window) without
 * importing a preload module that needs Electron's isolated world.
 */
export interface KevinHudFrameBridge {
  onFrame(listener: (frame: KevinHudFrame) => void): () => void
  /**
   * Pull the latest cached frame. The owner should also re-send its cache after
   * the HUD page loads; that repeated send covers a frame produced before the
   * renderer subscribed and makes this optional pull a recovery path.
   */
  ready?(handshake?: { token?: string }): Promise<KevinHudFrame | null>
}

export interface KevinHudOverlayProps {
  /**
   * Controlled frame. Leave undefined to let the overlay consume frames from
   * `window.kevinHud`. Pass null to explicitly render nothing.
   */
  frame?: KevinHudFrame | null
  /** Override (or disable, with null) the auto-detected preload bridge. */
  bridge?: KevinHudFrameBridge | null
  /**
   * Optional owner-defined handshake material. The overlay forwards it to the
   * preload's recovery pull; the HUD window owner remains responsible for
   * authenticating the sender.
   */
  readyToken?: string
  className?: string
}

const isPhase = (value: unknown): value is KevinHudFrame['phase'] =>
  value === 'announce' || value === 'monitor' || value === 'exit'

const isFrame = (value: unknown): value is KevinHudFrame => {
  if (value === null || typeof value !== 'object') return false
  const candidate = value as Partial<KevinHudFrame>
  return (
    isPhase(candidate.phase) &&
    candidate.config !== null &&
    typeof candidate.config === 'object'
  )
}

const detectBridge = (): KevinHudFrameBridge | null => {
  if (typeof window === 'undefined') return null
  const candidate = (window as Window & { kevinHud?: unknown }).kevinHud
  if (candidate === null || typeof candidate !== 'object') return null
  const bridge = candidate as Partial<KevinHudFrameBridge>
  return typeof bridge.onFrame === 'function' ? (bridge as KevinHudFrameBridge) : null
}

function subscribeHudFrame(
  bridge: KevinHudFrameBridge,
  readyToken: string | undefined,
  publish: (frame: KevinHudFrame) => void
): () => void {
  let alive = true
  let receivedPush = false
  let unsubscribe: (() => void) | undefined

  const acceptPush = (candidate: unknown): void => {
    if (!alive || !isFrame(candidate)) return
    receivedPush = true
    publish(candidate)
  }

  try {
    const stop = bridge.onFrame(acceptPush)
    if (typeof stop === 'function') unsubscribe = stop
  } catch {
    // A missing subscription must not prevent the first-frame recovery pull.
  }

  const ready = bridge.ready
  if (typeof ready === 'function') {
    void Promise.resolve()
      .then(() => ready.call(bridge, readyToken ? { token: readyToken } : undefined))
      .then((first) => {
        // A push that arrived while the handshake was in flight is fresher.
        if (!alive || receivedPush || !isFrame(first)) return
        publish(first)
      })
      .catch(() => {
        // No handler yet simply means the owner has not wired the handshake;
        // the repeated cached push remains the fallback.
      })
  }

  return () => {
    alive = false
    unsubscribe?.()
  }
}

export function useHudFrame({
  frame: controlledFrame, bridge: bridgeOverride, readyToken
}: KevinHudOverlayProps) {
  const [bridgedFrame, setBridgedFrame] = useState<KevinHudFrame | null>(null)
  const isControlled = controlledFrame !== undefined

  useEffect(() => {
    if (isControlled) return undefined
    const bridge = bridgeOverride === undefined ? detectBridge() : bridgeOverride
    if (!bridge) return undefined
    return subscribeHudFrame(bridge, readyToken, setBridgedFrame)
  }, [bridgeOverride, isControlled, readyToken])

  const frame = isControlled ? controlledFrame : bridgedFrame
  const phase = frame && isPhase(frame.phase) ? frame.phase : null
  return { frame, phase }
}
