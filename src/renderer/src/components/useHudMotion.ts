import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { KevinHudConfig, KevinHudFrame, KevinHudMetric } from '@shared/kevinHud'
import {
  HUD_HANDOVER_SETTLE_MS,
  HUD_MONITOR_READY_TIMEOUT_MS,
  advanceHudHandover,
  createHudHandoverState,
  expireHudHandover,
  hudMonitorValuesReady,
  type HudHandoverRun
} from './hudHandover'
import {
  hudSweepEdgePx,
  usesHudRainSweep,
  nextHudSweepRun,
  type HudSweepMode,
  type HudSweepRun
} from './hudSweep'

type VisiblePhase = 'announce' | 'monitor'
type MotionMode = 'enter' | 'exit' | 'idle'
type ExitMode = 'clock' | 'restart' | 'reduced' | null

// Exact entrance names only. In particular, the overflow marquee
// (`kevin-hud-scroll`) must keep running (or CSS-pause) independently of the
// reversible entrance clock.
const ENTRANCE_ANIMATION_NAMES = new Set([
  'kevin-hud-plate',
  'kevin-hud-icon',
  'kevin-hud-title',
  'kevin-hud-reveal',
  'kevin-hud-ripple'
])

const prefersReducedMotion = (): boolean => {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

export function useHudMotion(
  frame: KevinHudFrame | null,
  phase: KevinHudFrame['phase'] | null,
  config: KevinHudConfig | null,
  metrics: readonly KevinHudMetric[]
) {
  const lastVisiblePhase = useRef<VisiblePhase>('monitor')
  const phaseRef = useRef<KevinHudFrame['phase'] | null>(null)
  const surfaceRef = useRef<HTMLDivElement | null>(null)

  // Fresh documents keep this at zero; a later announcement in the same
  // recycled preview document increments it so a new entrance may mount.
  const [entryEpoch, setEntryEpoch] = useState(0)
  const [motionMode, setMotionMode] = useState<MotionMode>('enter')
  const [exitClock, setExitClock] = useState(false)
  const [exitMode, setExitMode] = useState<ExitMode>(null)
  // The built-in Signal Deck HUD opts into the game-bar rain sweep as its real
  // entrance/exit. This state is deliberately separate from the existing
  // plate/icon/title entrance so every other skin keeps its current behavior.
  const [sweepRun, setSweepRun] = useState<HudSweepRun | null>(null)
  const sweepProgress = useRef(0)
  const sweepPhase = useRef<KevinHudFrame['phase'] | null>(null)
  const sweepRunRef = useRef<HudSweepRun | null>(null)
  // Entry epoch in which this surface used the sweep. Leaving the skin while
  // that same show is already visible must not replay an unrelated plate
  // entrance; a genuinely new show gets its own normal path.
  const sweepEpoch = useRef(-1)
  sweepRunRef.current = sweepRun

  // The announce → monitor content handover lives entirely inside the already
  // shown surface. The reducer records the renderer's phase stream so ordinary
  // monitor samples and a direct first monitor can never restart it.
  const handoverMachine = useRef(createHudHandoverState())
  const handoverSequence = useRef(0)
  const [handover, setHandover] = useState<HudHandoverRun | null>(null)
  // True once this show entered `monitor` from a real announcement. While the
  // first live sample is still missing, the announcement remains the visible
  // content instead of handing over to a bank of placeholders.
  const monitorArmedRef = useRef(false)
  const [monitorReadyFallback, setMonitorReadyFallback] = useState(false)

  // The main process moves the frame to `monitor` on the fixed announcement
  // deadline, before its first live sample. Keep the settled announcement as
  // the visible content until a real sampled value exists (bounded by the
  // fallback below) so the one handover never reveals a bank of placeholders.
  const monitorValuesReady = hudMonitorValuesReady(frame?.values, metrics)
  const monitorPreparing =
    phase === 'monitor' &&
    !monitorValuesReady &&
    !monitorReadyFallback &&
    (phaseRef.current === 'announce' || monitorArmedRef.current)
  // While preparing, the last visible content is still the announcement. This
  // also makes an exit during that short wait reverse the announcement it is
  // actually showing rather than the not-yet-revealed bank.
  if (phase === 'announce' || (phase === 'monitor' && !monitorPreparing)) {
    lastVisiblePhase.current = phase
  }
  const exitFrom = phase === 'exit' ? lastVisiblePhase.current : null
  const sweepSkin = usesHudRainSweep(frame?.themeSkin)
  // A skin edit while the settled HUD is already on screen is not an entrance.
  // If this session used the sweep before, drop the old entrance animations
  // instead of replaying them when the selection moves to another skin.
  const sweepReplaySuppressed =
    !sweepSkin &&
    sweepEpoch.current === entryEpoch &&
    (phase === 'announce' || phase === 'monitor')
  const announcement =
    phase === 'announce' ||
    monitorPreparing ||
    (phase === 'exit' && exitFrom === 'announce')
  // A settled monitor may still be handing over from its own announcement. The
  // outgoing identity is a transient, non-layout overlay; the real measured
  // content is already the monitor bank underneath it.
  const handoverActive = phase === 'monitor' && handover !== null

  // Phase transitions are decided before paint so a transient announcement
  // that is closed mid-flight reverses its existing CSS animations in place
  // instead of remounting/resetting them. A settled exit uses fresh reverse
  // aliases on the same DOM nodes, preserving their identity.
  useLayoutEffect(() => {
    if (!phase) {
      phaseRef.current = null
      monitorArmedRef.current = false
      setMotionMode('enter')
      setExitClock(false)
      setExitMode(null)
      return
    }

    const previous = phaseRef.current
    phaseRef.current = phase

    if (phase === 'exit') {
      monitorArmedRef.current = false
      if (previous === 'exit') return
      if (prefersReducedMotion()) {
        setExitClock(false)
        setExitMode('reduced')
        return
      }
      const surface = surfaceRef.current

      // A transient close keeps the entrance alive and flips the real Web
      // Animations playback clock. `reverse()` preserves each animation's
      // current time, so a close at progress p continues from p rather than
      // seeking to 1 - p. CSS must keep `animation-direction: normal` here;
      // its own reverse would double-invert this negative playbackRate.
      // Snapshot all entrance CSSAnimations once: surface + descendants, exact
      // entrance names only, so the overflow marquee is never reversed.
      let reversed = false
      if (surface) {
        try {
          const animations = surface.getAnimations({ subtree: true })
          const entrances =
            typeof CSSAnimation === 'undefined'
              ? []
              : animations.filter(
                  (animation): animation is CSSAnimation =>
                    animation instanceof CSSAnimation &&
                    ENTRANCE_ANIMATION_NAMES.has(animation.animationName)
                )
          if (entrances.some((animation) => animation.playState === 'running')) {
            for (const animation of entrances) animation.reverse()
            reversed = true
          }
        } catch {
          reversed = false
        }
      }

      if (reversed) {
        setExitClock(true)
        setExitMode('clock')
      } else {
        // No reversible Web Animations clock: fall back to the fresh reverse
        // aliases instead of leaving the entrance running through the exit.
        setExitClock(false)
        setExitMode('restart')
        setMotionMode('exit')
      }
      return
    }

    if (phase === 'monitor' && previous === 'announce') {
      monitorArmedRef.current = true
      // The content handover replaces the old generic item reveal for the rest
      // of this show. Keeping the surface at `idle` means removing the transient
      // handover attribute can never start a second entrance on the settled
      // bank; the next real re-entry restores `enter` explicitly.
      setMotionMode('idle')
      return
    }

    if (phase === 'announce') monitorArmedRef.current = false

    if (previous === 'exit' || previous === null) {
      if (previous === 'exit') setEntryEpoch((value) => value + 1)
      setMotionMode('enter')
      setExitClock(false)
      setExitMode(null)
    }
  }, [phase])

  // A metric helper that never starts, or a genuinely unsupported metric, must
  // not leave the launch announcement on screen forever. This is the only
  // fallback: one deadline per shown monitor phase, reset by a new session or
  // by the first real sample. It never starts a second timeline.
  useLayoutEffect(() => {
    setMonitorReadyFallback(false)
    if (phase !== 'monitor' || monitorValuesReady || !monitorArmedRef.current) {
      return undefined
    }
    const timer = setTimeout(() => setMonitorReadyFallback(true), HUD_MONITOR_READY_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [entryEpoch, phase, monitorValuesReady])

  const handleSweepProgress = useCallback(
    (progress: number, mode: HudSweepMode, width: number) => {
      sweepProgress.current = progress
      const surface = surfaceRef.current
      if (!surface) return
      if (!(width > 0)) return
      const edge = hudSweepEdgePx(mode, progress, width)
      // The reveal edge and the rain band share this exact progress. Setting the
      // properties directly avoids one React render per animation frame. The
      // feather shrinks to zero once the edge reaches the far side, so sampled
      // values are never left sitting under the soft wipe edge.
      const feather = Math.max(0, 1 - edge / width) * 20
      surface.style.setProperty('--khud-sweep-edge', `${edge}px`)
      surface.style.setProperty('--khud-sweep-feather', `${feather.toFixed(1)}px`)
    },
    []
  )

  const handleSweepDone = useCallback((mode: HudSweepMode, token: number) => {
    // A run that was replaced by a newer one must never clear the new mask.
    const current = sweepRunRef.current
    if (!current || current.token !== token || current.mode !== mode) return
    if (mode === 'enter') {
      // The appearance is complete: remove the mask so every sampled value is
      // fully readable and unmount the transient canvas.
      sweepProgress.current = 1
      surfaceRef.current?.style.removeProperty('--khud-sweep-edge')
      surfaceRef.current?.style.removeProperty('--khud-sweep-feather')
      setSweepRun(null)
      return
    }
    // A finished close keeps its closed edge until the native host is destroyed;
    // clearing the mask here would flash the settled HUD back into view.
    setSweepRun((previous) =>
      previous?.mode === 'exit' ? { ...previous, done: true } : previous
    )
  }, [])

  // The Signal Deck HUD's real appear/disappear gesture. A first visible frame
  // or an actual re-entry starts one sweep; live settings changes while the HUD
  // is already visible never replay it. Other skins and reduced motion take the
  // untouched existing path.
  useLayoutEffect(() => {
    const previousPhase = sweepPhase.current
    sweepPhase.current = phase
    if (!phase) {
      sweepProgress.current = 0
      if (sweepRunRef.current) setSweepRun(null)
      return
    }
    const current = sweepRunRef.current
    const next = nextHudSweepRun({
      skin: frame?.themeSkin,
      phase,
      previousPhase,
      reducedMotion: prefersReducedMotion(),
      current,
      progress: sweepProgress.current
    })
    if (!next) {
      if (current) setSweepRun(null)
      return
    }
    if (current && current.mode === next.mode && current.token === next.token) {
      if (current.done !== next.done) setSweepRun(next)
      return
    }
    sweepProgress.current = next.from
    sweepEpoch.current = entryEpoch
    // Before the first animation frame, a close starts fully revealed and an
    // appearance starts fully hidden; otherwise the transparent host could
    // flash the previous state for one paint.
    surfaceRef.current?.style.setProperty(
      '--khud-sweep-edge',
      next.mode === 'exit' ? '100%' : '0px'
    )
    surfaceRef.current?.style.setProperty(
      '--khud-sweep-feather',
      next.mode === 'exit' ? '0px' : '20px'
    )
    setSweepRun(next)
  }, [entryEpoch, sweepSkin, phase])

  // The already visible HUD's separate content stage: announce → monitor. This
  // runs on the same surface and inside the same host/measurement lifetime. It
  // never starts a new entrance, never runs for a direct first monitor frame or
  // a plain sample refresh, and an exit clears it before another paint so a
  // fast close cannot resurrect the outgoing announcement.
  useLayoutEffect(() => {
    const token = ++handoverSequence.current
    // Once the monitor content has been presented to the state machine (a real
    // sample arrived, the bounded fallback fired, or reduced motion skipped the
    // run), a later sample that temporarily loses every value must not put the
    // launch announcement back over the bank.
    if (!monitorPreparing) monitorArmedRef.current = false
    // While the first real sample is still missing, present the state machine
    // with the phase the user can actually see (`announce`). The run therefore
    // starts on the sample that makes the monitor bank readable, never on the
    // empty placeholder frame the main process emits at the phase deadline.
    const next = advanceHudHandover(handoverMachine.current, {
      phase: monitorPreparing ? 'announce' : phase,
      session: entryEpoch,
      token,
      reducedMotion: prefersReducedMotion(),
      skinDirection: frame?.themeSkin?.direction,
      motion: frame?.themeSkin?.handoverMotion,
      configDirection: config?.direction
    })
    handoverMachine.current = next
    setHandover(next.run)
    const run = next.run
    if (!run) return undefined
    const timer = setTimeout(() => {
      handoverMachine.current = expireHudHandover(handoverMachine.current, run.token)
      setHandover((current) => (current?.token === run.token ? null : current))
    }, run.durationMs + HUD_HANDOVER_SETTLE_MS)
    return () => clearTimeout(timer)
    // Direction/skin edits while the settled HUD is visible must not start or
    // restart this stage; only a real phase change, the first real sample, or a
    // new shown session can.
  }, [entryEpoch, phase, monitorPreparing])

  return {
    surfaceRef, entryEpoch, motionMode, exitClock, exitMode, exitFrom,
    visiblePhase: lastVisiblePhase.current, announcement, handover, handoverActive,
    sweepSkin, sweepReplaySuppressed, sweepRun, handleSweepProgress, handleSweepDone
  }
}
