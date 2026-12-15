import { useEffect, useRef, useState } from 'react'
import type { FeatureIntro } from '@shared/types'
import type { UpgradeMigrationState } from '@shared/upgradeMigration'
import type { BootDiscoveryState } from '@shared/bootDiscovery'
import { useDialogFocus } from './components/useDialogFocus'

function subscribeStartupStatus<T>(
  read: () => Promise<T>,
  subscribe: (notify: (state: T) => void) => () => void,
  publish: (state: T | null) => void
): () => void {
  let live = true
  const accept = (state: T | null) => {
    if (live) publish(state ?? null)
  }
  const off = subscribe(accept)
  void read().then(accept).catch((error) => {
    console.error(error)
    accept(null)
  })
  return () => {
    live = false
    off()
  }
}

export function useLauncherStartup(appsLoaded: boolean, startupError: string, windowIsVisible: boolean) {
  // `undefined` = status still being checked, `null` = no one-time migration.
  // While active the normal app bootstrap must not run so the screen cannot show
  // a half-migrated theme or an old app list.
  const [upgradeMigration, setUpgradeMigration] = useState<UpgradeMigrationState | null | undefined>(undefined)
  const upgradeMigrationActive = upgradeMigration === undefined || upgradeMigration?.active === true
  // Genuine first-use lookup. `undefined` = still checking, null = not applicable.
  const [bootDiscovery, setBootDiscovery] = useState<BootDiscoveryState | null | undefined>(undefined)
  const bootDiscoveryActive = bootDiscovery?.active === true
  /** Monotonic real foreground edge; unlike a boolean it can retry completion. */
  const [windowShowRevision, setWindowShowRevision] = useState(0)
  const [introQueue, setIntroQueue] = useState<FeatureIntro[]>([])
  const featureIntro = introQueue[0] ?? null
  const featureDialog = useRef<HTMLDivElement>(null)
  const featureRequested = useRef(false)
  const featureInFlight = useRef(false)
  useDialogFocus(featureDialog, featureIntro !== null)

  const upgradeDiscovery = upgradeMigration?.operations?.find((op) => op.id === 'discover-games')

  useEffect(() => {
    const offMigration = subscribeStartupStatus(
      window.api.upgradeMigrationStatus, window.api.onUpgradeMigrationChanged, setUpgradeMigration
    )
    const offDiscovery = subscribeStartupStatus(
      window.api.bootDiscoveryStatus, window.api.onBootDiscoveryChanged, setBootDiscovery
    )
    return () => { offMigration(); offDiscovery() }
  }, [])

  useEffect(() => {
    if (!upgradeMigrationActive && appsLoaded && !startupError) {
      void window.api.confirmAppReady().catch(console.error)
    }
  }, [appsLoaded, startupError, upgradeMigrationActive])

  useEffect(() => {
    const markShown = (): void => setWindowShowRevision((revision) => revision + 1)
    const off = window.api.onWindowShown(markShown)
    // The native foreground notification is the authoritative show/restore edge
    // on sessions where neither `window:shown` nor a DOM focus event arrives.
    // Only `true` is a real edge; `false` is a hide/blur and must not retry.
    const offActivity = window.api.onWindowActivity((foreground) => {
      if (foreground) markShown()
    })
    // A tray restore can deliver focus without a fresh "shown" notification on
    // some Windows sessions; both are real foreground edges, never a poll.
    window.addEventListener('focus', markShown)
    return () => {
      off()
      offActivity()
      window.removeEventListener('focus', markShown)
    }
  }, [])

  // Release introductions are fetched only after the durable migration state is
  // known and the normal app bootstrap has finished. A release without a batch
  // reports `null`; it must still offer its introduction. While a batch is
  // active or still running, wait for `complete` so a mid-migration answer
  // cannot be latched. Fetching does not require a visible native window: the
  // introduction is only *recorded* after the dialog was mounted and a real
  // foreground edge arrived (the effect below). A transient failure is not
  // latched; the next foreground edge or restart retries.
  useEffect(() => {
    if (upgradeMigration === undefined || upgradeMigration?.active === true ||
        upgradeMigration?.phase === 'running' || bootDiscoveryActive ||
        !appsLoaded || startupError || featureRequested.current || featureInFlight.current) return
    featureInFlight.current = true
    void window.api.consumeUpgradeFeatures().then((intro) => {
      // A resolved answer is authoritative: either an introduction was handed
      // over or this exact target has no pending introduction.
      featureRequested.current = true
      if (!intro) return
      setIntroQueue((queue) => queue.some((item) =>
        item.title === intro.title && item.body === intro.body) ? queue : [...queue, intro])
    }).catch((error) => {
      // Keep both latches open. The receipt/introduction marker is untouched on
      // the main side, so a later foreground edge or restart retries.
      console.error(error)
    }).finally(() => {
      featureInFlight.current = false
    })
  }, [appsLoaded, startupError, windowShowRevision, upgradeMigrationActive, bootDiscoveryActive, upgradeMigration])

  // The persisted marker is written only after this dialog was actually mounted
  // and rendered while the window was visible, never when the policy is merely
  // read or the theme is applied. The native visibility guard lives on the main
  // side; this effect only retries on a real show/focus edge, because Electron
  // may initially report a tray-hidden document as visible.
  useEffect(() => {
    if (!featureIntro || !windowIsVisible || bootDiscoveryActive) return
    void window.api.completeUpgradeIntro().catch(console.error)
  }, [featureIntro, windowIsVisible, windowShowRevision, bootDiscoveryActive])

  return {
    upgradeMigration, setUpgradeMigration, upgradeMigrationActive, upgradeDiscovery,
    bootDiscovery, bootDiscoveryActive, featureIntro, featureDialog,
    dismissIntro: () => setIntroQueue((queue) => queue.slice(1))
  }
}
