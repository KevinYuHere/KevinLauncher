import { useCallback, useRef } from 'react'
import type { AppEntry, LauncherSettings } from '@shared/types'
import { afterLaunchAction } from '@shared/launchWindowPolicy'
import { playThemeLaunch, resolveNativeLaunchEffect } from './theme/packRuntime'
import { showToast } from './components/toast'
import { advanceWallpaper } from './useWallpaperRotation'
import { linkedLaunchRuntimeKey, useKevinHudLaunch } from './useKevinHudLaunch'

/** Stop a themed launch run without touching the native launch-effect path. */
function cancelThemeLaunch(run: unknown): void {
  if (!run || typeof run !== 'object' || !('cancel' in run)) return
  const cancel = (run as { cancel?: unknown }).cancel
  if (typeof cancel === 'function') cancel.call(run)
}

async function applyWindowAction(action: LauncherSettings['afterLaunch']): Promise<void> {
  if (action === 'minimize') await window.api.windowMinimize()
  else if (action === 'tray') await window.api.hideToTray()
  else if (action === 'close') await window.api.windowClose()
}

interface AppLaunchOptions {
  apps: readonly AppEntry[]
  current: AppEntry | null
  visible: boolean
  afterLaunch: LauncherSettings['afterLaunch']
  refreshRunning: () => Promise<unknown>
}

export function useAppLaunch({ apps, current, visible, afterLaunch, refreshRunning }: AppLaunchOptions) {
  const { launchFx, playLaunchFx, finishLaunchFx, handOff } = useKevinHudLaunch({
    visible,
    commit: (runtimeKey, reducedMotion) =>
      window.api.kevinHudCommitLaunch(runtimeKey, reducedMotion)
  })
  /** A newer launch/stop owns the post-launch work of an older request. */
  const launchSequence = useRef(new Map<string, number>())

  /** Play an app's launch effect, radiating from `el` (defaults to window centre). */
  const presentLaunchFx = useCallback(
    (effect: AppEntry['launchEffect'], el?: HTMLElement | null, work?: string | null, params?: AppEntry['themeWorkParams']) => {
      const button = (el ?? document.querySelector<HTMLElement>('.home .start-btn'))?.getBoundingClientRect()
      const themed = playThemeLaunch(
        button ? [(button.left + button.width / 2) / innerWidth, 1 - (button.top + button.height / 2) / innerHeight] : [.5, .5],
        el ?? document.querySelector<HTMLElement>('.home .start-btn'), work, params
      )
      if (themed) return themed
      effect = resolveNativeLaunchEffect(el ?? null, effect ?? 'none', work)
      if (effect === 'none') return null
      // Only the gravity effect is anchored to the launch button's atom; every
      // other effect starts at the clicked element.
      const atom = document.querySelector<HTMLElement>('.home .start-atom')
      const anchor = effect === 'gravity' || effect === 'nova' ? (atom ?? el) : el
      const r = anchor?.getBoundingClientRect()
      return playLaunchFx(effect, {
        x: r && r.width ? (r.left + r.width / 2) / window.innerWidth : 0.5,
        y: r && r.height ? 1 - (r.top + r.height / 2) / window.innerHeight : 0.4
      })
    },
    [playLaunchFx]
  )

  /**
   * Start an in-place visual preview. It uses the same themed/native renderer
   * as a launch but returns a cancellable handle and never prepares a HUD.
   */
  const previewLaunchEffect = useCallback(
    (effect: string, origin: HTMLElement | null, params?: AppEntry['themeWorkParams']) => {
      if (!effect || effect === 'none' ||
        matchMedia('(prefers-reduced-motion: reduce)').matches) return null
      const run = presentLaunchFx('none', origin, effect, params)
      if (!run) return null
      const themedCancel = (run as { cancel?: unknown }).cancel
      if (typeof themedCancel === 'function') {
        return { done: run.done, cancel: () => (themedCancel as () => void)() }
      }
      // Native LaunchTransition runs are cancelled through the hook that owns
      // their key; this prevents a fast selector change from stacking the old
      // native overlay under a newly selected themed transition.
      const key = (run as { key?: number }).key
      return { done: run.done, cancel: () => finishLaunchFx(key) }
    },
    [presentLaunchFx, finishLaunchFx]
  )

  const handOffHud = useCallback((
    entry: AppEntry | null | undefined,
    effectRun: ReturnType<typeof presentLaunchFx>,
    runtimeKey: string,
    hudPrepared: boolean
  ) => {
    if (hudPrepared && entry?.kevinHud?.absorbLauncher !== false &&
        effectRun && 'prepareHud' in effectRun && typeof effectRun.prepareHud === 'function') {
      effectRun.prepareHud()
    }
    return handOff(effectRun, runtimeKey, hudPrepared)
  }, [handOff])

  const handleLaunch = useCallback(
    async (id: string, methodId?: string): Promise<void> => {
      const entry = apps.find((a) => a.id === id)
      const sequence = (launchSequence.current.get(id) ?? 0) + 1
      launchSequence.current.set(id, sequence)
      const effectRun = presentLaunchFx(
        entry?.launchEffect ?? 'none',
        document.querySelector('.home .start-btn') as HTMLElement | null, entry?.launchWork, entry?.themeWorkParams
      )
      let result: Awaited<ReturnType<typeof window.api.launchApp>>
      try {
        result = await window.api.launchApp(id, methodId)
      } catch (error) {
        void refreshRunning().catch(console.error)
        cancelThemeLaunch(effectRun)
        if (launchSequence.current.get(id) === sequence) {
          showToast(`未能启动：${error instanceof Error && error.message ? error.message : '请稍后重试'}`)
        }
        return
      }
      // Reconcile after every resolved launch/window action: an event may have
      // been missed while the IPC promise was pending (or a later state arrived
      // first), and the button must not keep an old "starting" snapshot.
      void refreshRunning().catch(console.error)
      if (!result.ok) {
        cancelThemeLaunch(effectRun)
        if (launchSequence.current.get(id) === sequence) {
          showToast(result.error ? `未能启动：${result.error}` : '未能启动，请检查启动文件是否正确')
        }
        return
      }
      if (launchSequence.current.get(id) !== sequence) {
        // A newer launch or stop superseded this request. Do not run its
        // wallpaper/HUD/after-launch work against the newer state.
        cancelThemeLaunch(effectRun)
        return
      }
      if (result.message) showToast(result.message)
      // A launch may be a wallpaper-rotation trigger.
      if (entry?.wallpaperSettings?.trigger === 'appLaunch' && entry.wallpapers.length > 1) {
        await advanceWallpaper(id)
        if (launchSequence.current.get(id) !== sequence) {
          cancelThemeLaunch(effectRun)
          return
        }
      }
      // `kevinHudStarted` means this launch prepared a HUD request, not that the
      // HUD already started. With a prepared request, commit it exactly once
      // after this launch's transition; otherwise keep the legacy timing.
      const hudOwned = await handOffHud(entry, effectRun, id, result.kevinHudStarted === true)
      const action = afterLaunchAction(afterLaunch, hudOwned)
      if (action !== 'none') await applyWindowAction(action)
    },
    [apps, showToast, presentLaunchFx, handOffHud, afterLaunch, refreshRunning]
  )

  const handleStop = useCallback(
    async (id: string): Promise<void> => {
      launchSequence.current.set(id, (launchSequence.current.get(id) ?? 0) + 1)
      const result = await window.api.stopApp(id)
      void refreshRunning().catch(console.error)
      if (!result.ok) showToast(result.error ? `未能停止：${result.error}` : '未能停止，请稍后重试')
      else showToast(result.killed > 0 ? `已停止，并结束了 ${result.killed} 个相关进程` : '已停止')
    },
    [showToast, refreshRunning]
  )

  // ---------------------------------------------------------- linked launches
  const handleLinkedLaunch = useCallback(
    async (id: string, origin?: HTMLElement | null): Promise<void> => {
      // A linked launch is not bound to a single app: play the launch effect of
      // the app you are currently viewing, radiating from the clicked control.
      const effectRun = presentLaunchFx(current?.launchEffect ?? 'none', origin, current?.launchWork, current?.themeWorkParams)
      // The optional owner lets the main process verify that this app really
      // owns the linked launch before it prepares the app's HUD.
      let result: Awaited<ReturnType<typeof window.api.launchLinkedLaunch>>
      try {
        result = await window.api.launchLinkedLaunch(id, current?.id)
      } catch (error) {
        cancelThemeLaunch(effectRun)
        showToast(`未能启动关联项：${error instanceof Error && error.message ? error.message : '请稍后重试'}`)
        return
      }
      if (!result.ok) {
        cancelThemeLaunch(effectRun)
        showToast(result.error ? `未能启动关联项：${result.error}` : '未能启动关联项，请检查启动文件是否正确')
        return
      }
      await handOffHud(current, effectRun, linkedLaunchRuntimeKey(id), result.kevinHudStarted === true)
    },
    [current, showToast, presentLaunchFx, handOffHud]
  )

  const handleStopLinked = useCallback(
    async (id: string): Promise<void> => {
      const result = await window.api.stopApp(linkedLaunchRuntimeKey(id))
      if (!result.ok) showToast(result.error ? `未能停止：${result.error}` : '未能停止，请稍后重试')
    },
    []
  )

  return {
    launchFx, finishLaunchFx, previewLaunchEffect,
    handleLaunch, handleStop, handleLinkedLaunch, handleStopLinked
  }
}
