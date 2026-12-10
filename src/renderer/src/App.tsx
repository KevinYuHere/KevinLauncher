import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement
} from 'react'
import type {
  AddonDescriptor,
  AppEntry,
  AppSettingsPatch,
  AppUpdateInfo,
  AppUpdateState,
  CacheKind,
  DiskCacheKind,
  FeatureIntro,
  HomeModuleId,
  IdentityVInstallerRef,
  LauncherFontScript,
  LauncherSettings,
  LaunchMethod,
  LinkedLaunch,
  NewAppEntry,
  RunningApp,
  UpdateInfo,
  UpdateStatus,
  UpdateChannel,
  UsageReport,
  WallpaperSettings
} from '@shared/types'
import { currentWallpaper, defaultLaunchMethod, isVideoFile } from '@shared/appEntry'
import { dataErrorDetails } from '@shared/dataErrors'
import Rail from './components/Rail'
import { perf } from './perfProbe'
import GamesRow from './components/GamesRow'
import LinkedLaunchRow from './components/LinkedLaunchRow'
import WindowControls from './components/WindowControls'
import Icon from './components/Icon'
import HomeView from './components/HomeView'
import GachaView from './components/GachaView'
import UpdateView from './components/UpdateView'
import SettingsView from './components/SettingsView'
import AppearanceView, { type AppearanceSection } from './components/AppearanceView'
import GameDiscovery from './components/GameDiscovery'
import { effectiveClassicGlass } from '@shared/classicAppearance'
import { ThemeRuntime, playThemeLaunch, resolveNativeLaunchEffect, useThemeLibrary } from './theme/packRuntime'
import { SceneAtmosphereLayer } from './theme/sceneAtmosphere'
import ParallaxWallpaper, {type DepthBackdrop} from './components/ParallaxWallpaper'
import ModuleManagerView from './components/ModuleManagerView'
import ThemeLibrary from './components/ThemeLibrary'
import Segmented from './components/Segmented'
import { ExtensionModulesManager, ExtensionPage, moduleFailure } from './theme/moduleRuntime'
import { ModulePatches } from './theme/modulePatches'
import LinkedLaunchView from './components/LinkedLaunchView'
import Toaster, { showToast } from './components/toast'
import ThemeClickEffect from './components/ThemeClickEffect'
import { SpecialThemeProvider } from './theme/ThemeScope'
import { sweepAfterPageSlide } from './themeTextSweep'
import { installInputSweep } from './inputSweep'
import { installNoNativeTooltips } from './noNativeTooltips'
import { installPressJelly } from './drag/pressJelly'
import GalleryView from './components/GalleryView'
import PlayTimeView from './components/PlayTimeView'
import NewAppDialog from './components/NewAppDialog'
import AppUpdateDialog from './components/AppUpdateDialog'
import UpgradeLoading from './components/UpgradeLoading'
import TaskWorkspace from './components/TaskWorkspace'
import UpdateRing from './components/UpdateRing'
import type { UpgradeMigrationState } from '@shared/upgradeMigration'
import type { BootDiscoveryState } from '@shared/bootDiscovery'
import { ConfirmHost, confirm } from './components/confirm'
import IconCropper from './components/IconCropper'
import type { ViewId } from './viewTypes'
import { backgroundUrl, brandUrl, defaultIconUrl, fileUrl } from './media'
import { directoriesOverlap } from '@shared/paths'
import { scheduleChromeContrast } from './contrast'
import { applyGlass, applyMaterialTexturePage, applyTheme } from './theme'
import { materialTexturePageKey } from './theme/textureSession'
import { extractVideoAccent } from './videoAccent'
import { usePreparedWallpaper } from './usePreparedWallpaper'
import { installWallpaperRegionUpdater, updateWallpaperRegions } from './wallpaperRegion'
import { useVisualActivity, useWindowVisible } from './useWindowVisible'
import { useDebouncedEntitySave } from './useDebouncedEntitySave'
import { linkedLaunchRuntimeKey, useKevinHudLaunch } from './useKevinHudLaunch'
import { useDialogFocus } from './components/useDialogFocus'
import { setLiquidVisible } from './liquidMaterial'
import { setSpringsActive } from './drag/spring'
import { clearThumbnailCache, thumbnailCacheUsage } from './gallery/thumbs'
import { clearWallpaperCache, wallpaperDiskUsage, wallpaperMemoryUsage } from './wallpaperPrepared'
import { formatBytes } from './format'
import { applyLauncherTypography } from './launcherTypography'
import { LatestRead } from './latestRead'

const LaunchTransition = lazy(() => import('./components/LaunchTransition'))

/** Stop a themed launch run without touching the native launch-effect path. */
function cancelThemeLaunch(run: unknown): void {
  if (!run || typeof run !== 'object' || !('cancel' in run)) return
  const cancel = (run as { cancel?: unknown }).cancel
  if (typeof cancel === 'function') cancel.call(run)
}

/** Identity V updates its selected idv-login; the game directory is optional. */
function isIdentityVEntry(entry: AppEntry | null | undefined): boolean {
  return entry?.addonId === 'identityv'
}

/**
 * Identity V's catalog entry intentionally has no bring-your-own game updater,
 * but its independent idv-login update page is still available. Other games
 * gain the page only from their add-on capability.
 */
function hasUpdatePage(entry: AppEntry | null, addon: AddonDescriptor | undefined): boolean {
  return !!addon?.capabilities.update || isIdentityVEntry(entry)
}

function updateInfoSource(entry: AppEntry): string {
  const target = defaultLaunchMethod(entry)?.targetPath
  // The idv-login executable is the update target even when a game directory is
  // configured, so changing the selected launcher must invalidate the result.
  return JSON.stringify([
    entry.addonId,
    entry.gameDirectory?.trim() || target,
    isIdentityVEntry(entry) ? target : ''
  ])
}

function infoFor(entry: AppEntry, result?: { source: string; info: UpdateInfo }): UpdateInfo | undefined {
  return result?.source === updateInfoSource(entry) ? result.info : undefined
}

/** Same versions/mode, so a cheap re-check must not discard a detailed estimate. */
function sameUpdateTarget(a: UpdateInfo, b: UpdateInfo): boolean {
  return a.game === b.game &&
    a.currentVersion === b.currentVersion &&
    a.latestVersion === b.latestVersion &&
    a.preDownloadVersion === b.preDownloadVersion &&
    a.hasUpdate === b.hasUpdate &&
    a.installerReady === b.installerReady &&
    a.mainSizeBytes === b.mainSizeBytes &&
    a.preDownloadSizeBytes === b.preDownloadSizeBytes
}

/** Local calendar date as `YYYY-MM-DD` (used to run daily update checks). */
function localDate(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** No upgrade running (mirrors the main process' idle state). */
const IDLE_APP_UPDATE: AppUpdateState = {
  phase: 'idle',
  version: null,
  percent: 0,
  transferred: 0,
  total: 0,
  bytesPerSecond: 0,
  installPercent: 0,
  message: ''
}

export default function App(): ReactElement {
  const [apps, setApps] = useState<AppEntry[]>([])
  const [running, setRunning] = useState<RunningApp[]>([])
  const [addons, setAddons] = useState<AddonDescriptor[]>([])
  const [currentId, setCurrentId] = useState<string | null>(null)
  const themeLibrary = useThemeLibrary()
  const [view, setView] = useState<ViewId>('home')
  const [moduleGallery,setModuleGallery] = useState<{appId:string;start:number;end:number} | null>(null)
  useEffect(()=>window.api.onModuleGallery((appId,range)=>{
    setCurrentId(appId)
    setModuleGallery(range ? {appId,...range} : null)
    setView('gallery')
  }),[])
  useEffect(()=>{ if (view !== 'gallery') setModuleGallery(null) },[view])
  const [extensionPage,setExtensionPage] = useState({owner:'',id:''})
  const openExtensionPage = (owner:string,id:string) => { setExtensionPage({owner,id}); setView('extension') }
  const [showAdd, setShowAdd] = useState(false)
  const [appearanceSection, setAppearanceSection] = useState<AppearanceSection | null>(null)
  const [moduleSection, setModuleSection] = useState<HomeModuleId | null>(null)
  const [advancedTab, setAdvancedTab] = useState<'modules' | 'extensions'>('modules')
  const [linkedFocusId, setLinkedFocusId] = useState<string | null>(null)
  const [linkedLaunches, setLinkedLaunches] = useState<LinkedLaunch[]>([])
  const [totals, setTotals] = useState<Record<string, number>>({})
  const [updateInfos, setUpdateInfos] = useState<Record<string, { source: string; info: UpdateInfo }>>({})
  const [updateStatuses, setUpdateStatuses] = useState<Record<string, UpdateStatus>>({})
  const updateInfoRequests = useRef(new Map<string, symbol>())
  const updateInfoDetailPending = useRef(new Map<string, symbol>())
  const updateProgressRevisions = useRef(new Map<string, number>())
  const completedUpdateIds = useRef(new Map<string, string>())
  const viewRef = useRef(view)
  viewRef.current = view
  const currentIdRef = useRef(currentId)
  currentIdRef.current = currentId

  const [gamesHidden, setGamesHidden] = useState(false)
  const [peeking, setPeeking] = useState(false)
  const [bgDisplay, setBgDisplay] = useState<{
    src: string
    kind: 'image' | 'video'
    width?: number
    height?: number
    blur: number
    dim: number
  } | null>(null)
  const bgRaf = useRef(0)
  const saveBgTuning = useDebouncedEntitySave()
  const [launcherSettings, setLauncherSettings] = useState<LauncherSettings>({
    iconFile: null,
    fontFamily: null,
    fontFamilyEn: null,
    fontFamilyZh: null,
    closeAction: 'close',
    afterLaunch: 'none',
    autoStart: 'off',
    sidebarMaterial: true,
    sceneAtmosphere: 'none',
    updateChannel: 'stable',
    downloadLimitMbps: 0,
    themeAreas: {},
    themeLocks: {},
    themePolicyVersion: null,
    themePolicyApplied: [],
    featureIntroApplied: []
  })
  const [fonts, setFonts] = useState<string[]>([])
  const [version, setVersion] = useState('')
  const [cropSrc, setCropSrc] = useState<string | null>(null)
  const cropResolver = useRef<((value: string | null) => void) | null>(null)
  const [appsLoaded, setAppsLoaded] = useState(false)
  const [startupError, setStartupError] = useState('')
  const [startupAttempt, setStartupAttempt] = useState(0)
  // `undefined` = status still being checked, `null` = no one-time migration.
  // While active the normal app bootstrap must not run so the screen cannot show
  // a half-migrated theme or an old app list.
  const [upgradeMigration, setUpgradeMigration] = useState<UpgradeMigrationState | null | undefined>(undefined)
  const upgradeMigrationActive = upgradeMigration === undefined || upgradeMigration?.active === true
  // Genuine first-use lookup. `undefined` = still checking, null = not applicable.
  const [bootDiscovery, setBootDiscovery] = useState<BootDiscoveryState | null | undefined>(undefined)
  const bootDiscoveryActive = bootDiscovery?.active === true
  useEffect(()=>{
    if (appsLoaded && !startupError && !upgradeMigrationActive) void window.api.moduleContext(currentId).catch(moduleFailure)
  },[currentId,apps,appsLoaded,startupError,upgradeMigrationActive])
  // Continuous decoration, wallpaper depth and scene atmosphere share one
  // launcher-owned gate, so returning restores them even while a game runs.
  const visible = useVisualActivity()
  const { launchFx, playLaunchFx, finishLaunchFx, handOff } = useKevinHudLaunch({
    visible,
    commit: (runtimeKey, reducedMotion) =>
      window.api.kevinHudCommitLaunch(runtimeKey, reducedMotion)
  })
  const windowIsVisible = useWindowVisible()
  /** Monotonic real foreground edge; unlike a boolean it can retry completion. */
  const [windowShowRevision, setWindowShowRevision] = useState(0)
  const [introQueue, setIntroQueue] = useState<FeatureIntro[]>([])
  const featureIntro = introQueue[0] ?? null
  const featureDialog = useRef<HTMLDivElement>(null)
  const featureRequested = useRef(false)
  const featureInFlight = useRef(false)
  useDialogFocus(featureDialog, featureIntro !== null)
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute('data-visual-paused', !visible)
    setLiquidVisible(visible)
    setSpringsActive(visible)
    return () => {
      document.documentElement.removeAttribute('data-visual-paused')
    }
  }, [visible])
  const [gachaNotice, setGachaNotice] = useState<{
    name: string
    bannerName: string
    page: number
  } | null>(null)
  const animRef = useRef<HTMLDivElement>(null)
  const texturePageRef = useRef<HTMLElement>(null)
  const prevViewRef = useRef<ViewId>('home')
  /** Last date (local `YYYY-MM-DD`) each app was checked, so a check runs once a day. */
  const checkedUpdateDate = useRef<Map<string, string>>(new Map())
  const [appUpdate, setAppUpdate] = useState<AppUpdateInfo | null>(null)
  const [appUpdateState, setAppUpdateState] = useState<AppUpdateState>(IDLE_APP_UPDATE)
  const criticalDialog = useRef<HTMLDivElement>(null)
  const criticalUpdateError = appUpdateState.phase === 'error' && appUpdateState.critical === true
  useDialogFocus(criticalDialog, criticalUpdateError)
  const [dismissedUpdate, setDismissedUpdate] = useState<string | null>(null)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [updateCheckText, setUpdateCheckText] = useState('')
  const [hostIncomplete,setHostIncomplete]=useState(false)
  useEffect(()=>{
    let mounted=true
    void window.api.appUpdateHostNeeded().then(needed=>{
      if(!mounted || !needed)return
      setHostIncomplete(true)
      showToast('当前安装缺少内置壁纸资源，可在启动器设置中完成本次安装。')
    }).catch(console.error)
    return ()=>{mounted=false}
  },[])
  /** Newer check requests supersede older results (e.g. a quick channel switch). */
  const updateCheckRevision = useRef(0)
  /** Do not let an event from an older channel re-open the update card mid-check. */
  const suppressUpdateEvents = useRef(false)
  const [dataDir, setDataDir] = useState('')
  /** Windows desktop wallpaper — background when the launcher has no apps. */
  const [desktopWall, setDesktopWall] = useState<string | null>(null)
  const [programDir, setProgramDir] = useState('')
  const [usage, setUsage] = useState<UsageReport | null>(null)
  const [cleaningUsage, setCleaningUsage] = useState(false)
  const clearingCache = useRef(false)
  const usageRevision = useRef(0)

  const refreshApps = useCallback(async (): Promise<void> => {
    setApps(await window.api.listApps())
  }, [])
  /** The newest runtime read wins; stale "starting" snapshots must not win. */
  const runningRead = useRef<LatestRead<RunningApp[]> | null>(null)
  /** A newer launch/stop owns the post-launch work of an older request. */
  const launchSequence = useRef(new Map<string, number>())
  const refreshRunning = useCallback(async (): Promise<void> => {
    runningRead.current ??= new LatestRead<RunningApp[]>(setRunning)
    await runningRead.current.run(() => window.api.listRunning())
  }, [])
  // A minimized/tray window can miss the runtime event for a game that was
  // closed quickly. Re-read once whenever it becomes visible again so the
  // launch button never keeps a stale "starting" snapshot.
  useEffect(() => {
    if (!windowIsVisible) return
    void refreshRunning().catch(console.error)
  }, [windowIsVisible, refreshRunning])
  const refreshTotals = useCallback(async (): Promise<void> => {
    setTotals(await window.api.playTimeTotals())
  }, [])
  const refreshLinked = useCallback(async (): Promise<void> => {
    setLinkedLaunches(await window.api.listLinkedLaunches())
  }, [])

  const handleReorder = useCallback(async (ids: string[]): Promise<void> => {
    setApps(await window.api.reorderApps(ids))
  }, [])

  const toggleGames = useCallback(async (): Promise<void> => {
    const next = !gamesHidden
    setPeeking(false)
    setGamesHidden(next)
    await window.api.setGamesRowHidden(next)
  }, [gamesHidden])

  const gamesWrapRef = useRef<HTMLDivElement>(null)
  // After a chip drag settles: if the row was only peeking and the pointer is no
  // longer over it, collapse it again.
  const handleGamesDragEnd = useCallback((): void => {
    window.setTimeout(() => {
      const el = gamesWrapRef.current
      if (el && gamesHidden && !el.matches(':hover')) setPeeking(false)
    }, 120)
  }, [gamesHidden])

  useEffect(() => {
    let live = true
    const off = window.api.onUpgradeMigrationChanged(state => {
      if (live) setUpgradeMigration(state)
    })
    void window.api.upgradeMigrationStatus().then((status) => {
      if (!live) return
      setUpgradeMigration(status ?? null)
    }).catch((error) => {
      console.error(error)
      if (live) setUpgradeMigration(null)
    })
    return () => {
      live = false
      off()
    }
  }, [])

  const upgradeDiscovery = upgradeMigration?.operations?.find(op => op.id === 'discover-games')
  useEffect(() => {
    let live = true
    const off = window.api.onBootDiscoveryChanged(state => {
      if (live) setBootDiscovery(state)
    })
    void window.api.bootDiscoveryStatus().then((state) => {
      if (live) setBootDiscovery(state ?? null)
    }).catch((error) => {
      console.error(error)
      if (live) setBootDiscovery(null)
    })
    return () => {
      live = false
      off()
    }
  }, [])

  useEffect(() => {
    if (upgradeMigrationActive) return
    let current = true
    setStartupError('')
    const showLoadError = (error: unknown): void => {
      if (current) setStartupError(dataErrorDetails(error)?.message ?? (error instanceof Error ? error.message : String(error)))
    }
    void (async (): Promise<void> => {
      try {
        const [addons, prefs, settings] = await Promise.all([
          window.api.listAddons(), window.api.getUiPrefs(), window.api.getLauncherSettings(),
          refreshApps(), refreshRunning(), refreshTotals(), refreshLinked()
        ])
        if (!current) return
        setAddons(addons)
        setGamesHidden(prefs.gamesRowHidden)
        setLauncherSettings(settings)
        setAppsLoaded(true)
      } catch (error) {
        showLoadError(error)
      }
    })()
    const offApps = window.api.onAppsChanged(() => {
      void Promise.all([refreshApps(), refreshLinked()]).catch((error) =>
        showToast(`刷新应用列表失败：${dataErrorDetails(error)?.message ?? (error as Error).message}`)
      )
    })
    const offRunning = window.api.onRunningChanged(() => void refreshRunning().catch(console.error))
    const offPlayTime = window.api.onPlayTimeChanged(() => void refreshTotals().catch(console.error))
    return () => {
      current = false
      offApps()
      offRunning()
      offPlayTime()
    }
  }, [refreshApps, refreshRunning, refreshTotals, refreshLinked, startupAttempt, showToast, upgradeMigrationActive])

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

  useEffect(() => {
    void window.api.listFonts().then(setFonts)
    void window.api.appVersion().then(setVersion)
    void window.api.desktopWallpaper().then(setDesktopWall)
    void window.api.dataDirGet().then((info) => {
      setDataDir(info.current)
      setProgramDir(info.programDir)
    })
    return window.api.onLauncherChanged(() =>
      void window.api.getLauncherSettings().then(setLauncherSettings)
    )
  }, [])

  // Launcher self-update: adopt the result of the startup / 24h check (the main
  // process runs it) and of any later check.
  useEffect(() => {
    let alive = true
    let received = false
    const revision = updateCheckRevision.current
    const off = window.api.onAppUpdateAvailable((info) => {
      received = true
      if (!suppressUpdateEvents.current) setAppUpdate(info)
    })
    void window.api.appUpdateStatus().then((status) => {
      if (alive && revision === updateCheckRevision.current && !received &&
          !suppressUpdateEvents.current && status.info) setAppUpdate(status.info)
    }).catch(console.error)
    return () => { alive = false; off() }
  }, [])

  // Download / install progress for the rail indicator.
  useEffect(() => {
    let alive = true
    let received = false
    const off = window.api.onAppUpdateState((state) => {
      received = true
      setAppUpdateState(state)
    })
    void window.api.appUpdateState().then((state) => {
      if (alive && !received) setAppUpdateState(state)
    }).catch(console.error)
    return () => { alive = false; off() }
  }, [])

  // Once the download has taken over, the dialog steps aside; the rail ring shows
  // progress. This also handles a critical update auto-starting without a click.
  // A critical failure closes the normal dialog and shows the blocking retry card.
  useEffect(() => {
    if (!appUpdate) return
    const phase = appUpdateState.phase
    const sameVersion = appUpdateState.version === appUpdate.version
    if (
      sameVersion &&
      (phase === 'downloading' ||
        phase === 'paused' ||
        phase === 'installing' ||
        phase === 'done' ||
        (phase === 'error' && appUpdateState.critical))
    ) {
      setAppUpdate(null)
    }
  }, [appUpdate, appUpdateState])

  const handleUpdateStart = useCallback((): void => {
    // The dialog steps aside; the rail ring shows the progress from now on.
    setAppUpdate(null)
    void window.api.appUpdateStart()
  }, [])

  const handleUpdateToggle = useCallback((): void => {
    void window.api.appUpdateToggle()
  }, [])


  // Resolve the legacy single font and the independent English/Chinese choices
  // into one controlled font-face pair plus the existing `--app-font` token.
  useEffect(() => {
    applyLauncherTypography(document, launcherSettings)
  }, [
    launcherSettings.fontFamily,
    launcherSettings.fontFamilyEn,
    launcherSettings.fontFamilyZh
  ])

  // Non-blocking gacha fetch notification (survives page switches).
  useEffect(() => {
    return window.api.onGachaProgress((progress) => {
      if (progress.phase === 'done') {
        setGachaNotice(null)
        return
      }
      const app = apps.find((a) => a.id === progress.appId)
      setGachaNotice({
        name: app?.name ?? '',
        bannerName: progress.bannerName ?? '',
        page: progress.page ?? 1
      })
    })
  }, [apps])

  useEffect(() => {
    if (apps.length === 0) {
      setCurrentId(null)
      return
    }
    if (!currentId || !apps.some((a) => a.id === currentId)) setCurrentId(apps[0].id)
  }, [apps, currentId])

  const current = useMemo(() => apps.find((a) => a.id === currentId) ?? null, [apps, currentId])
  const currentAddon = useMemo(
    () => (current ? addons.find((a) => a.id === current.addonId) : undefined),
    [current, addons]
  )
  const currentRunning = useMemo(
    () => (current ? running.find((r) => r.appId === current.id) : undefined),
    [current, running]
  )



  /**
   * Manual check, or the forced refresh after an update-channel change. A newer
   * request supersedes an older one so a slow answer for the previous channel
   * cannot re-open a stale availability card.
   */
  const handleCheckUpdate = useCallback(async (expectedChannel?: UpdateChannel): Promise<void> => {
    const revision = ++updateCheckRevision.current
    suppressUpdateEvents.current = true
    setCheckingUpdate(true)
    setUpdateCheckText('正在检查…')
    try {
      let status = await window.api.appUpdateCheck()
      // The updater shares an in-flight check. If that one belongs to the
      // previous channel, wait for it and ask again instead of showing its offer.
      for (let retry = 0; retry < 2 && expectedChannel && status.channel &&
        status.channel !== expectedChannel && revision === updateCheckRevision.current; retry++) {
        status = await window.api.appUpdateCheck()
      }
      if (revision !== updateCheckRevision.current) return
      if (expectedChannel && status.channel && status.channel !== expectedChannel) {
        setAppUpdate(null)
        setUpdateCheckText('更新通道已切换，请稍后重新检查')
        return
      }
      if (status.hasUpdate && status.info) {
        // Same dialog as the automatic startup check.
        setDismissedUpdate(null)
        setAppUpdate(status.info)
        setUpdateCheckText(`发现新版本 ${status.info.version}`)
        showToast(`发现新版本 ${status.info.version}`)
      } else if (status.error) {
        setUpdateCheckText(`检查更新失败：${status.error}`)
        showToast(`检查更新失败：${status.error}`)
      } else {
        setAppUpdate(null)
        setUpdateCheckText('已是最新版本')
        showToast('已是最新版本')
      }
    } catch (error) {
      if (revision === updateCheckRevision.current) {
        const message = dataErrorDetails(error)?.message ?? (error instanceof Error ? error.message : String(error))
        setUpdateCheckText(`检查更新失败：${message}`)
        showToast(`检查更新失败：${message}`)
      }
    } finally {
      if (revision === updateCheckRevision.current) {
        suppressUpdateEvents.current = false
        setCheckingUpdate(false)
      }
    }
  }, [showToast])

  const refreshUsage = useCallback(async (): Promise<void> => {
    const revision = ++usageRevision.current
    const [disk, wallpaperDisk] = await Promise.all([
      window.api.housekeepingUsage(), wallpaperDiskUsage().catch(() => null)
    ])
    if (revision === usageRevision.current) {
      setUsage({ ...disk, wallpaperDisk, thumbnailMemory: thumbnailCacheUsage(),
        wallpaperMemory: wallpaperMemoryUsage() })
    }
  }, [])

  useEffect(() => {
    if (view === 'settings') void refreshUsage().catch(console.error)
  }, [view, refreshUsage])

  const handleCleanUsage = useCallback(async (kinds: CacheKind[]): Promise<void> => {
    if (clearingCache.current) return
    clearingCache.current = true
    setCleaningUsage(true)
    const failures: string[] = []
    let memory = kinds.includes('thumbs') ? clearThumbnailCache() : 0
    let disk = 0
    try {
      const diskKinds = kinds.filter((kind): kind is DiskCacheKind => kind !== 'wallpaper')
      if (diskKinds.length) {
        try {
          const result = await window.api.housekeepingClean(diskKinds)
          disk += result.diskBytes
          failures.push(...result.failures)
        } catch (error) {
          failures.push(dataErrorDetails(error)?.message ?? (error as Error).message)
        }
      }
      if (kinds.includes('wallpaper')) {
        const result = await clearWallpaperCache()
        memory += result.memory
        disk += result.disk
        if (result.failure) failures.push(result.failure)
      }
      await refreshUsage().catch((error) => {
        failures.push(dataErrorDetails(error)?.message ?? (error as Error).message)
      })
      showToast(`清理完成，释放磁盘 ${formatBytes(disk)}、内存 ${formatBytes(memory)}` +
        (failures.length ? `。以下内容未能清理：${failures.join('；')}` : ''))
    } finally {
      clearingCache.current = false
      setCleaningUsage(false)
    }
  }, [refreshUsage])

  /** Moves every setting to a new data directory (the launcher restarts). */
  const handleChangeDataDir = useCallback(async (): Promise<void> => {
    const picked = await window.api.dataDirPick(dataDir)
    if (!picked) return
    if (directoriesOverlap(picked, programDir)) {
      showToast('数据目录不能与程序目录相同或互相包含，请选择其它位置')
      return
    }
    if (!(await confirm(
      `将把现有数据迁移到：\n${picked}\n\n迁移成功后会重启启动器并清理原目录；` +
      '失败时会保留原数据。'
    ))) return
    showToast('正在迁移数据，请不要关闭启动器…')
    try {
      await window.api.dataDirSet(picked)
    } catch (error) {
      showToast(`数据迁移失败：${dataErrorDetails(error)?.message ?? (error as Error).message}`)
    }
  }, [dataDir, programDir, showToast])

  // When switching games, keep the current page if the new game supports it;
  // otherwise fall back to the home page.
  useEffect(() => {
    if (!current) return
    const caps = currentAddon?.capabilities
    if ((view === 'gacha' && !caps?.gacha) || (view === 'update' && !hasUpdatePage(current, currentAddon))) {
      setView('home')
    }
  }, [current, currentAddon, view])

  // The "jump to a module section" hint is one-shot: clear it once we leave the
  // module manager so entering it normally shows every section collapsed.
  useEffect(() => {
    if (view !== 'modules') setModuleSection(null)
    if (view !== 'appearance') setAppearanceSection(null)
    if (view !== 'linkedLaunch') setLinkedFocusId(null)
  }, [view])

  /** Latest app list, so the window-shown handler always sees fresh data. */
  const appsRef = useRef<AppEntry[]>([])
  appsRef.current = apps
  const checkUpdate = useCallback(async (appId: string, detail = false, fresh = false): Promise<UpdateInfo | null> => {
    const entry = appsRef.current.find((app) => app.id === appId)
    if (!entry) return null
    // A cheap background check never supersedes the detailed scan in flight.
    if (!detail && updateInfoDetailPending.current.has(appId)) return null
    const source = updateInfoSource(entry)
    const request = Symbol()
    const detailRequest = detail ? Symbol() : undefined
    updateInfoRequests.current.set(appId, request)
    if (detailRequest) updateInfoDetailPending.current.set(appId, detailRequest)
    try {
      const info = await window.api.updateInfo(appId, detail, fresh)
      const latest = appsRef.current.find((app) => app.id === appId)
      if (updateInfoRequests.current.get(appId) !== request || !latest || updateInfoSource(latest) !== source) return null
      setUpdateInfos((prev) => {
        const previous = prev[appId]
        let nextInfo = info
        // A daily/visibility re-check may land after the user already viewed
        // the accurate numbers. Keep them while the target is unchanged; a new
        // version, mode or audio selection correctly invalidates the estimate.
        if (!detail && previous?.source === source && previous.info.localReuseChecked &&
            sameUpdateTarget(previous.info, info)) {
          const repair = previous.info.preDownloadFinished === false &&
            (previous.info.preDownloadRemainingBytes ?? 0) > 0
          nextInfo = {
            ...info,
            mainRemainingBytes: previous.info.mainRemainingBytes,
            preDownloadRemainingBytes: previous.info.preDownloadRemainingBytes,
            mainRemainingUnknown: previous.info.mainRemainingUnknown,
            localReuseChecked: true,
            preDownloadFinished: previous.info.preDownloadFinished === false ? false : info.preDownloadFinished,
            message: repair ? previous.info.message : info.message
          }
        }
        return { ...prev, [appId]: { source, info: nextInfo } }
      })
      return info
    } finally {
      if (updateInfoRequests.current.get(appId) === request) updateInfoRequests.current.delete(appId)
      if (detailRequest && updateInfoDetailPending.current.get(appId) === detailRequest) {
        updateInfoDetailPending.current.delete(appId)
      }
    }
  }, [])

  // Check every supported game for updates once per day. Runs when the app list
  // loads/changes and whenever the window becomes visible (startup or tray).
  const runDailyChecks = useCallback(
    (list?: AppEntry[]): void => {
      const date = localDate()
      for (const app of list ?? appsRef.current) {
        if (!app.addonId) continue
        const key = JSON.stringify([date, updateInfoSource(app)])
        if (checkedUpdateDate.current.get(app.id) === key) continue
        checkedUpdateDate.current.set(app.id, key)
        void checkUpdate(app.id).catch(console.error)
      }
    },
    [checkUpdate]
  )

  useEffect(() => {
    runDailyChecks(apps)
  }, [apps, runDailyChecks])

  useEffect(() => window.api.onWindowShown(() => runDailyChecks()), [runDailyChecks])
  useEffect(() => window.api.onShutdownFailed((message) => {
    showToast(`数据保存失败，启动器会继续运行以免丢失；详情：${message}`)
  }), [])

  const handleAddApp = useCallback(
    async (input: NewAppEntry, iconDataUrl: string | null): Promise<void> => {
      const created = await window.api.addApp(input)
      if (iconDataUrl) await window.api.setIconData(created.id, iconDataUrl)
      setCurrentId(created.id)
      setView('home')
      setShowAdd(false)
      showToast('应用已添加')
    },
    [showToast]
  )

  /** Merge a partial change into an app (settings page edits it in place). */
  const handlePatchEntry = useCallback(
    async (appId: string, patch: AppSettingsPatch): Promise<void> => {
      try {
        await window.api.updateApp(appId, patch)
      } catch (error) {
        const detail = dataErrorDetails(error)?.message ??
          (error instanceof Error ? error.message : '请稍后重试')
        showToast(`应用设置保存失败：${detail}`)
      }
    },
    []
  )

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

  /** The launcher's existing post-launch window action. */
  const runAfterLaunchAction = useCallback(async (): Promise<void> => {
    const action = launcherSettings.afterLaunch
    if (action === 'minimize') await window.api.windowMinimize()
    else if (action === 'tray') await window.api.hideToTray()
    else if (action === 'close') await window.api.windowClose()
  }, [launcherSettings.afterLaunch])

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
      if (entry?.wallpaperSettings?.trigger === 'appLaunch') {
        await window.api.wallpaperAdvance(id)
      }
      // `kevinHudStarted` means this launch prepared a HUD request, not that the
      // HUD already started. With a prepared request, commit it exactly once
      // after this launch's transition; otherwise keep the legacy timing.
      const hudPrepared = result.kevinHudStarted === true
      if(hudPrepared && entry?.kevinHud?.absorbLauncher!==false && effectRun && 'prepareHud' in effectRun && typeof effectRun.prepareHud === 'function')effectRun.prepareHud()
      const hudOwned = await handOff(effectRun, id, hudPrepared)
      if (!hudOwned) await runAfterLaunchAction()
    },
    [apps, showToast, presentLaunchFx, handOff, runAfterLaunchAction, refreshRunning]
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

  // Live update/download progress (feeds the home-screen controls).
  useEffect(() => {
    return window.api.onUpdateProgress((status) => {
      updateProgressRevisions.current.set(status.appId, (updateProgressRevisions.current.get(status.appId) ?? 0) + 1)
      setUpdateStatuses((prev) => ({ ...prev, [status.appId]: status }))
      const clearEstimate = (): void => setUpdateInfos((prev) => {
        const cur = prev[status.appId]
        if (!cur) return prev
        const info = { ...cur.info }
        delete info.mainRemainingBytes
        delete info.preDownloadRemainingBytes
        delete info.mainRemainingUnknown
        delete info.localReuseChecked
        delete info.message
        return { ...prev, [status.appId]: { ...cur, info } }
      })
      if (status.phase === 'done' || status.phase === 'error') {
        const key = `${status.taskId ?? ''}:${status.phase}`
        if (status.taskId && completedUpdateIds.current.get(status.appId) === key) return
        if (status.taskId) completedUpdateIds.current.set(status.appId, key)
        // Supersede a pre-completion version lookup that's still in flight.
        updateInfoRequests.current.delete(status.appId)
        clearEstimate()
        const identityv = isIdentityVEntry(appsRef.current.find((app) => app.id === status.appId))
        setUpdateInfos((prev) => {
          const cur = prev[status.appId]
          if (!cur) return prev
          const info = { ...cur.info }
          if (status.phase === 'done') {
            if (identityv) {
              // A downloaded installer is not an installed one; keep the
              // explicit installerReady flag so the page can open it again.
              info.hasUpdate = false
              info.installerReady = true
              info.preDownloadVersion = null
              info.preDownloadFinished = undefined
            } else if (status.mode === 'update') {
              info.hasUpdate = false
              info.preDownloadFinished = undefined
            } else {
              info.preDownloadFinished = true
            }
          } else if (status.mode === 'preDownload') {
            // A failed repair must offer the retry button even if an old marker
            // still claimed the pre-download was complete.
            info.preDownloadFinished = false
          }
          return { ...prev, [status.appId]: { ...cur, info } }
        })
        // Detailed rescan only while the user is looking at this game's update
        // page; elsewhere the cheap marker/version check is enough. `fresh`
        // discards a total computed before the task changed the install.
        void checkUpdate(status.appId,
          viewRef.current === 'update' && currentIdRef.current === status.appId, true).catch(console.error)
      } else if (status.phase === 'paused') {
        clearEstimate()
      }
    })
  }, [checkUpdate])

  useEffect(() => {
    if (!currentId) return
    let alive = true
    const revision = updateProgressRevisions.current.get(currentId)
    void window.api.updateStatus(currentId).then((status) => {
      if (!alive || revision !== updateProgressRevisions.current.get(currentId)) return
      setUpdateStatuses((prev) => ({ ...prev, [currentId]: status }))
    }).catch(console.error)
    return () => { alive = false }
  }, [currentId])

  const handleUpdate = useCallback(
    async (id: string, mode: 'update' | 'preDownload', installerRef?: IdentityVInstallerRef): Promise<void> => {
      const status = updateStatuses[id]
      if (status && (status.phase === 'checking' ||
          status.phase === 'downloading' ||
          status.phase === 'extracting')) {
        await window.api.updateCancel(id)
        return
      }
      try {
        // A ready reference reopens exactly the cached package the UI showed.
        // The main process re-validates it; it is never a path or URL.
        await window.api.updateStart(id, mode, mode === 'update' ? installerRef : undefined)
      } catch (error) {
        const label = installerRef ? '打开安装包' : mode === 'preDownload' ? '预下载' : '更新'
        const detail = dataErrorDetails(error)?.message ?? (error as Error).message
        showToast(`${label}失败：${detail}`)
      }
    },
    [updateStatuses, showToast]
  )

  const handleRemove = useCallback(
    async (entry: AppEntry): Promise<void> => {
      if (!(await confirm(
        `确定从启动器移除「${entry.name}」吗？磁盘上的文件和游戏数据不会被删除。`
      ))) return
      await window.api.removeApp(entry.id)
      setView('home')
      showToast('已从启动器移除，磁盘文件仍然保留')
    },
    [showToast]
  )

  const cropIcon = useCallback(async (): Promise<{ dataUrl: string; sourcePath: string } | null> => {
    const picked = await window.api.pickIconSource()
    if (!picked) return null
    const dataUrl = await new Promise<string | null>((resolve) => {
      cropResolver.current = resolve
      setCropSrc(picked.dataUrl)
    })
    return dataUrl ? { dataUrl, sourcePath: picked.path } : null
  }, [])

  const finishCrop = useCallback((result: string | null): void => {
    setCropSrc(null)
    const resolve = cropResolver.current
    cropResolver.current = null
    resolve?.(result)
  }, [])

  const handlePickAppIcon = useCallback(async (): Promise<void> => {
    if (!currentId) return
    const res = await cropIcon()
    if (res) await window.api.setIconData(currentId, res.dataUrl)
  }, [currentId, cropIcon])

  const handleResetAppIcon = useCallback(async (): Promise<void> => {
    if (currentId) await window.api.resetIcon(currentId)
  }, [currentId])

  const pickLauncherIcon = useCallback(async (): Promise<void> => {
    const res = await cropIcon()
    if (res) setLauncherSettings(await window.api.setLauncherIcon(res.dataUrl))
  }, [cropIcon])

  const clearLauncherIcon = useCallback(async (): Promise<void> => {
    setLauncherSettings(await window.api.setLauncherIcon(null))
  }, [])

  const setLauncherFont = useCallback(async (
    script: LauncherFontScript,
    family: string | null
  ): Promise<void> => {
    const patch = script === 'en' ? { en: family } : { zh: family }
    setLauncherSettings(await window.api.setLauncherFonts(patch))
  }, [])

  // -------------------------------------------------------------- wallpapers
  const handleWallpaperAdd = useCallback(async (): Promise<void> => {
    if (!currentId) return
    const paths = await window.api.pickWallpapers()
    for (const path of paths) await window.api.wallpaperAdd(currentId, path)
  }, [currentId])

  const handleWallpaperRemove = useCallback(
    async (id: string): Promise<void> => {
      if (currentId) await window.api.wallpaperRemove(currentId, id)
    },
    [currentId]
  )

  const handleWallpaperReorder = useCallback(
    async (ids: string[]): Promise<void> => {
      if (currentId) await window.api.wallpaperReorder(currentId, ids)
    },
    [currentId]
  )

  const handleWallpaperSettings = useCallback(
    async (patch: Partial<WallpaperSettings>): Promise<void> => {
      if (currentId) await window.api.wallpaperSettings(currentId, patch)
    },
    [currentId]
  )

  const handleWallpaperStep = useCallback(
    async (delta: number): Promise<void> => {
      if (currentId) await window.api.wallpaperStep(currentId, delta)
    },
    [currentId]
  )

  const handleWallpaperSelect = useCallback(
    async (index: number): Promise<void> => {
      if (currentId) await window.api.wallpaperSelect(currentId, index)
    },
    [currentId]
  )

  const handleWallpaperView = useCallback(
    async (index: number): Promise<void> => {
      if (currentId) await window.api.wallpaperOpenViewer(currentId, index)
    },
    [currentId]
  )

  const handleSetLaunchMethods = useCallback(
    async (appId: string, methods: LaunchMethod[], defaultId: string): Promise<void> => {
      await window.api.setLaunchMethods(appId, methods, defaultId)
    },
    []
  )

  const handleSetAppLinked = useCallback(
    async (appId: string, ids: string[], defaultId: string | null): Promise<void> => {
      await window.api.setAppLinkedLaunches(appId, ids, defaultId)
    },
    []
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
      const hudPrepared = result.kevinHudStarted === true
      if(hudPrepared && current?.kevinHud?.absorbLauncher!==false && effectRun && 'prepareHud' in effectRun && typeof effectRun.prepareHud === 'function')effectRun.prepareHud()
      await handOff(effectRun, linkedLaunchRuntimeKey(id), hudPrepared)
    },
    [current, showToast, presentLaunchFx, handOff]
  )

  const handleStopLinked = useCallback(
    async (id: string): Promise<void> => {
      const result = await window.api.stopApp(`linked:${id}`)
      if (!result.ok) showToast(result.error ? `未能停止：${result.error}` : '未能停止，请稍后重试')
    },
    []
  )

  const linkedRunningKeys = useMemo(
    () => running.filter((r) => r.appId.startsWith('linked:')).map((r) => r.appId),
    [running]
  )

  const gamesRowLinked = useMemo(
    () => linkedLaunches.filter((item) => item.showInGamesRow),
    [linkedLaunches]
  )

  const handleLinkedReorder = useCallback(async (ids: string[]): Promise<void> => {
    setLinkedLaunches(await window.api.reorderLinkedLaunches(ids))
  }, [])

  const handleLinkedAdd = useCallback(async (): Promise<void> => {
    await window.api.addLinkedLaunch({
      name: '新建关联启动',
      targetPath: '',
      arguments: '',
      workingDirectory: '',
      runAsAdmin: true,
      showInGamesRow: true
    })
    setLinkedLaunches(await window.api.listLinkedLaunches())
  }, [])

  const handleLinkedUpdate = useCallback(async (entry: LinkedLaunch): Promise<void> => {
    await window.api.updateLinkedLaunch(entry)
  }, [])

  const handleLinkedRemove = useCallback(
    async (id: string): Promise<void> => {
      if (!(await confirm(
        '确定删除这条关联启动吗？只删除启动配置，不会删除磁盘上的文件。'
      ))) return
      await window.api.removeLinkedLaunch(id)
    },
    []
  )

  const exportData = useCallback(async (includeThemes = false): Promise<void> => {
    try {
      const path = await window.api.exportData(includeThemes)
      if (path) showToast(`设置备份已导出到 ${path}`)
    } catch (error) {
      const detail = dataErrorDetails(error)?.message ?? (error as Error).message
      showToast(`导出设置备份失败：${detail}`)
    }
  }, [showToast])

  const importData = useCallback(async (): Promise<void> => {
    if (
      !(await confirm(
        '导入备份会覆盖当前的应用、使用时长、抽卡记录、图标、壁纸和启动器设置，且不能撤销。确定继续？'
      ))
    ) {
      return
    }
    try {
      const result = await window.api.importData()
      if (result) {
        const warning = result.warnings.length
          ? `。部分系统设置未能应用：${result.warnings.join('、')}`
          : ''
        showToast(`已导入 ${result.apps} 个应用${warning}`)
      }
    } catch (error) {
      showToast(`导入设置备份失败：${dataErrorDetails(error)?.message ?? (error as Error).message}`)
    }
  }, [showToast])

  const setBehavior = (patch: Parameters<typeof window.api.setLauncherBehavior>[0]): void => {
          void window.api.setLauncherBehavior(patch).then((settings) => {
            setLauncherSettings(settings)
            if (patch.updateChannel) {
              // The channel change is committed: drop the old channel's card and
              // hint, then force a fresh check. A running download is untouched.
              setAppUpdate(null)
              setDismissedUpdate(null)
              setUpdateCheckText('')
              void handleCheckUpdate(settings.updateChannel)
            }
          }).catch((error) => showToast(
            `启动器设置保存失败：${dataErrorDetails(error)?.message ?? (error as Error).message}`
          ))
  }

  const renderSubView = (entry: AppEntry | null): ReactElement => {
    const back = (): void => setView('home')
    if (view === 'extension') return <ExtensionPage {...extensionPage} back={() => setView('modules')} />
    if (view === 'playtime' && entry) {
      return <PlayTimeView key={entry.id} entry={entry} onBack={back} />
    }
    if (view === 'gacha' && entry) {
      return (
        <GachaView
          key={`${entry.id}:${entry.addonId ?? ''}`}
          entry={entry}
          addon={addons.find((a) => a.id === entry.addonId)}
          onBack={back}
          onToast={showToast}
          updating={gachaNotice !== null}
        />
      )
    }
    if (view === 'gallery' && entry) {
      return <GalleryView key={entry.id} active={windowIsVisible} entry={entry}
        range={moduleGallery?.appId === entry.id ? moduleGallery : undefined}
        onClearRange={() => setModuleGallery(null)} onBack={back} onEdit={() => setView('settings')} />
    }
    if (view === 'update' && entry) {
      return (
        <UpdateView
          key={entry.id}
          entry={entry}
          info={infoFor(entry, updateInfos[entry.id])}
          status={updateStatuses[entry.id]}
          onCheck={checkUpdate}
          onBack={back}
          onToast={showToast}
        />
      )
    }
    if (view === 'linkedLaunch') {
      return (
        <LinkedLaunchView
          linkedLaunches={linkedLaunches}
          apps={apps}
          initialExpandedId={linkedFocusId}
          onBack={back}
          onAdd={() => void handleLinkedAdd()}
          onUpdate={(item) => void handleLinkedUpdate(item)}
          onRemove={(id) => void handleLinkedRemove(id)}
          onReorder={(ids) => void handleLinkedReorder(ids)}
          onSetAppLinked={(appId, ids, defaultId) => void handleSetAppLinked(appId, ids, defaultId)}
        />
      )
    }
    if (view === 'modules') {
      return (
        <div className="page">
          <div className="page-header">
            <div>
              <h1 className="page-title">高级功能</h1>
              {advancedTab === 'modules' && entry && <p className="page-subtitle">{entry.name}</p>}
            </div>
            <div className="page-actions"><button className="btn ghost" onClick={back}>返回主页</button></div>
          </div>
          <div className="page-body">
          <Segmented variant="tab" title="高级功能" value={advancedTab}
            options={[{ value: 'modules', label: '模块管理' }, { value: 'extensions', label: '扩展管理' }]}
            onChange={value => setAdvancedTab(value === 'extensions' ? 'extensions' : 'modules')} />
          {advancedTab === 'extensions' ? <ThemeLibrary /> : entry ? <ModuleManagerView
          onExtensionPage={openExtensionPage}
          entry={entry}
          linkedLaunches={linkedLaunches}
          initialExpanded={moduleSection}
          onSetModule={(moduleId, patch) =>
            void window.api.setHomeModule(entry.id, moduleId, patch)
          }
          onResetModulePosition={(moduleId) =>
            void window.api.setHomeModule(entry.id, moduleId, { x: null, y: null })
          }
          onSetModuleLabel={(label) => void window.api.setModuleLabel(entry.id, label)}
          onOpenAppearance={(section) => { setAppearanceSection(section); setView('appearance') }}
          onSetLaunchMethods={(methods, defaultId) =>
            handleSetLaunchMethods(entry.id, methods, defaultId)
          }
          onSetAppLinked={(ids, defaultId) => void handleSetAppLinked(entry.id, ids, defaultId)}
          onEditLinkedLaunch={(id) => {
            setLinkedFocusId(id)
            setView('linkedLaunch')
          }}
        /> : <ExtensionModulesManager onPage={openExtensionPage} emptyMessage="添加应用后，可以在这里调整它的模块。" />}
          </div>
        </div>
      )
    }
    if (view === 'appearance') {
      return (
        <AppearanceView
          entry={entry}
          launcher={launcherSettings}
          initialSection={appearanceSection}
          onBack={back}
          onSetBehavior={setBehavior}
          onSetLaunchEffect={work => { if (entry) void handlePatchEntry(entry.id, {launchWork: work || null}) }}
          onPreviewLaunchEffect={(effect, origin) =>
            previewLaunchEffect(effect, origin ?? null, entry?.themeWorkParams)
          }
          onPickIcon={() => void handlePickAppIcon()}
          onResetIcon={() => void handleResetAppIcon()}
          fonts={fonts}
          onPickLauncherIcon={() => void pickLauncherIcon()}
          onClearLauncherIcon={() => void clearLauncherIcon()}
          onSetLauncherFont={(script, family) => void setLauncherFont(script, family)}
          onWallpaperAdd={() => void handleWallpaperAdd()}
          onWallpaperRemove={(id) => void handleWallpaperRemove(id)}
          onWallpaperReorder={(ids) => void handleWallpaperReorder(ids)}
          onWallpaperSettings={(patch) => void handleWallpaperSettings(patch)}
          onWallpaperSelect={(index) => void handleWallpaperSelect(index)}
          onWallpaperView={(index) => void handleWallpaperView(index)}
          onBgTuning={handleBgTuning}
          flushBgTuning={entry ? () => saveBgTuning.flush(entry.id) : undefined}
        />
      )
    }
    return (
      <SettingsView
        upgradeDiscovery={upgradeDiscovery}
        entry={entry}
        addons={addons}
        onBack={back}
        onPatchEntry={(patch) => { if (entry) void handlePatchEntry(entry.id, patch) }}
        onRemove={() => { if (entry) void handleRemove(entry) }}
        onOpenModuleSettings={(section) => {
          setAdvancedTab('modules')
          setModuleSection(section)
          setView('modules')
        }}
        launcher={launcherSettings}
        version={version}
        onSetBehavior={setBehavior}
        onExportData={include => void exportData(include)}
        onImportData={() => void importData()}
        dataDir={dataDir}
        onChangeDataDir={() => void handleChangeDataDir()}
        usage={usage}
        cleaningUsage={cleaningUsage}
        onCleanUsage={(kinds) => void handleCleanUsage(kinds)}
        onCheckUpdate={() => void handleCheckUpdate(launcherSettings.updateChannel)}
        incompleteHost={hostIncomplete}
        completingHost={['downloading','installing'].includes(appUpdateState.phase)}
        onCompleteHost={()=>void window.api.appUpdateCompleteHost().catch(e=>showToast(String(e)))}
        checkingUpdate={checkingUpdate}
        updateCheckText={updateCheckText}
        onExportLogs={() =>
          void window.api.exportLogs().then((p) => {
            if (p) showToast(`日志已导出到 ${p}`)
          })
        }
      />
    )
  }

  const wallpaper = current ? currentWallpaper(current) : null
  // With no apps, fall back to the Windows desktop wallpaper (never a black window).
  const desktopBg = !current && desktopWall ? fileUrl(desktopWall) : null
  const bg = desktopBg ?? backgroundUrl(wallpaper?.file ?? null)
  const isVideo = desktopBg ? isVideoFile(desktopWall) : isVideoFile(wallpaper?.file)

  // Layout timing: the scene atmosphere reads the host `--brand` in a passive
  // effect. Reset the previous app's inline brand before that effect runs so an
  // app without a custom colour never inherits the previous app's red.
  useLayoutEffect(() => {
    applyTheme(current?.themeColor ?? null)
  }, [current?.themeColor])

  // Video wallpapers cannot be sampled by the main process, so decode the first
  // frame here and update the auto theme colour when the video changes.
  useEffect(() => {
    if (!visible || !current || !current.autoTheme || !isVideo || !bg) return undefined
    const controller = new AbortController()
    const appId = current.id
    void extractVideoAccent(bg, controller.signal).then((color) => {
      if (!controller.signal.aborted && color && color !== current.themeColor) {
        void window.api.setThemeColor(appId, color)
      }
    })
    return () => {
      controller.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bg, isVideo, current?.autoTheme, current?.id, visible])

  // Viewport in CSS px + device pixel ratio. Background preparation depends on
  // it: a wallpaper is rasterised once per size, so resizing waits for the drag
  // to settle instead of re-encoding on every frame.
  const [winSize, setWinSize] = useState({
    w: window.innerWidth,
    h: window.innerHeight,
    dpr: window.devicePixelRatio || 1
  })
  useEffect(() => {
    let timer = 0
    const onResize = (): void => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        setWinSize({
          w: window.innerWidth,
          h: window.innerHeight,
          dpr: window.devicePixelRatio || 1
        })
      }, 180)
    }
    window.addEventListener('resize', onResize)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('resize', onResize)
    }
  }, [])

  const prepared = usePreparedWallpaper(isVideo ? null : bg, winSize.w + 128, winSize.h + 128, winSize.dpr, visible)
  useLayoutEffect(() => {
    if (!bg) { setBgDisplay(null); return }
    const tuning = { blur: current?.backgroundBlur ?? 0, dim: current?.backgroundDim ?? 0 }
    if (isVideo) setBgDisplay({ src: bg, kind: 'video', ...tuning })
    else if (prepared?.source === bg) {
      const { url: src, width, height } = prepared.image
      setBgDisplay({ src, width, height, kind: 'image', ...tuning })
    }
  }, [bg, prepared, isVideo, current?.backgroundBlur, current?.backgroundDim])

  // Wallpaper rotation triggers: on app switch, once on launcher start (first
  // time an app is shown) and on an interval. `appLaunch` is handled in
  // `handleLaunch`.
  const startedApps = useRef<Set<string>>(new Set())
  const switchedWallpaperFor = useRef<string | null>(null)
  useEffect(() => {
    if (!current) {
      switchedWallpaperFor.current = null
      return undefined
    }
    const settings = current.wallpaperSettings
    const trigger = settings?.trigger
    if (trigger === 'appSwitch') {
      if (switchedWallpaperFor.current !== current.id) {
        switchedWallpaperFor.current = current.id
        void window.api.wallpaperAdvance(current.id)
      }
      return undefined
    }
    switchedWallpaperFor.current = null
    if (trigger === 'launcherStart') {
      if (!startedApps.current.has(current.id)) {
        startedApps.current.add(current.id)
        void window.api.wallpaperAdvance(current.id)
      }
      return undefined
    }
    if (trigger === 'interval') {
      if (!visible) return undefined
      if (!startedApps.current.has(current.id)) {
        startedApps.current.add(current.id)
        void window.api.wallpaperAdvance(current.id)
      }
      const minutes = Math.max(1, settings?.intervalMinutes ?? 30)
      const timer = window.setInterval(
        () => void window.api.wallpaperAdvance(current.id),
        minutes * 60_000
      )
      return () => window.clearInterval(timer)
    }
    return undefined
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.id, current?.wallpaperSettings?.trigger, current?.wallpaperSettings?.intervalMinutes, visible])

  // Live background tuning from the settings sliders: update instantly, persist
  // debounced.
  const handleBgTuning = useCallback(
    (blur: number, dim: number): void => {
      const id = current?.id
      if (!id) return
      cancelAnimationFrame(bgRaf.current)
      bgRaf.current = requestAnimationFrame(() => {
        setBgDisplay((prev) => (prev ? { ...prev, blur, dim } : prev))
      })
      saveBgTuning(id, 180, () => {
        void window.api.setBgTuning(id, { blur, dim }).catch((error) => {
          const detail = dataErrorDetails(error)?.message ?? (error as Error).message
          showToast(`壁纸模糊和压暗保存失败：${detail}`)
        })
      })
    },
    [current?.id, saveBgTuning]
  )
  useLayoutEffect(() => () => cancelAnimationFrame(bgRaf.current), [currentId])

  // Apply the current app's glass. Live edits in the settings page call
  // `applyGlass` themselves (immediate, no App re-render); this keeps other
  // views / app switches in sync.
  useEffect(() => {
    applyGlass(effectiveClassicGlass(current?.glass, themeLibrary))
  }, [current?.glass, themeLibrary])

  // The material texture is anchored to a logical page (app + route), not to the
  // current DOM nodes: switching back to a page restores its first layout, and
  // newly mounted surfaces inherit the same CSS variables without a DOM scan.
  useLayoutEffect(() => {
    applyMaterialTexturePage(
      materialTexturePageKey(currentId, view),
      texturePageRef.current
    )
  }, [view, currentId])

  // Plan-A popup backgrounds: publish the wallpaper image + its centre-cropped
  // geometry so every `.wallpaper-region` popup can paint the exact region under
  // it, then keep those offsets in sync. The display-resolution copy (not the
  // original file) is used so popups match the background pixel for pixel.
  const [depthBackdrop,setDepthBackdrop]=useState<DepthBackdrop|null>(null)
  const popupBleed=depthBackdrop?.bleed??64
  const displaySrc = depthBackdrop?.image.url ?? (bgDisplay?.kind === 'image' ? bgDisplay.src : null)
  const imageWidth = depthBackdrop?.image.width ?? bgDisplay?.width
  const imageHeight = depthBackdrop?.image.height ?? bgDisplay?.height
  useLayoutEffect(() => {
    const root = document.documentElement
    if (displaySrc && imageWidth && imageHeight) {
      const vw = winSize.w + 2*popupBleed
      const vh = winSize.h + 2*popupBleed
      const scale = Math.max(vw / imageWidth, vh / imageHeight)
      const dw = imageWidth * scale
      const dh = imageHeight * scale
      root.style.setProperty('--wallpaper-image', `url("${displaySrc}")`)
      root.style.setProperty('--wallpaper-display-w', `${dw}px`)
      root.style.setProperty('--wallpaper-display-h', `${dh}px`)
      root.style.setProperty('--wallpaper-cx', `${(vw - dw) / 2 + 64 - popupBleed}px`)
      root.style.setProperty('--wallpaper-cy', `${(vh - dh) / 2 + 64 - popupBleed}px`)
      root.dataset.wallpaperRegion = 'image'
    } else {
      root.style.setProperty('--wallpaper-image', 'none')
      root.dataset.wallpaperRegion = 'video'
    }
    updateWallpaperRegions()
  }, [displaySrc, imageWidth, imageHeight, winSize, popupBleed])

  useEffect(() => visible ? installWallpaperRegionUpdater() : undefined, [visible])

  const videoLayer = useRef<HTMLVideoElement>(null)
  const videoSource = bgDisplay?.kind === 'video' ? bgDisplay.src : null
  useEffect(() => {
    const video = videoLayer.current
    if (!video) return
    if (visible) void video.play().catch(() => undefined)
    else video.pause()
    return () => video.pause()
  }, [videoSource, visible])
  // Publish the current app's wallpaper blur / dim so popups and dialogs can
  // show the same wallpaper appearance.
  useEffect(() => {
    const root = document.documentElement
    root.style.setProperty('--wallpaper-blur', `${current?.backgroundBlur ?? 0}px`)
    root.style.setProperty('--wallpaper-dim', String((current?.backgroundDim ?? 0) / 100))
  }, [current?.backgroundBlur, current?.backgroundDim])

  // The sidebar material is a launcher-wide setting.
  useEffect(() => {
    document.documentElement.dataset.sidebarMaterial = launcherSettings.sidebarMaterial
      ? 'true'
      : 'false'
  }, [launcherSettings.sidebarMaterial])

  // Expose the user-facing background dimming for the contrast calculation.
  useEffect(() => {
    const dim = (bgDisplay?.dim ?? current?.backgroundDim ?? 0) / 100
    document.documentElement.style.setProperty('--bg-dim', dim.toFixed(3))
  }, [bgDisplay, current?.backgroundDim])

  // Global press-jelly for plain controls (buttons / selects / fonts / …).
  useEffect(() => installPressJelly(), [])
  // The launcher shows no hover tooltips (native or custom).
  useEffect(() => installNoNativeTooltips(), [])
  // 霆骇列律 text-field sweep (native inputs cannot own pseudo-elements).
  useEffect(() => installInputSweep(), [])

  // Remember where the last click was (offset from the window centre) so dialogs
  // can expand-in from it.
  useEffect(() => {
    const onDown = (event: PointerEvent): void => {
      const root = document.documentElement.style
      root.setProperty('--dx', `${Math.round(event.clientX - window.innerWidth / 2)}px`)
      root.setProperty('--dy', `${Math.round(event.clientY - window.innerHeight / 2)}px`)
    }
    window.addEventListener('pointerdown', onDown, true)
    return () => window.removeEventListener('pointerdown', onDown, true)
  }, [])

  // Over-background text/icons: black or white from the local background colour.
  // The shared scheduler coalesces resize bursts and brightness slider drags.
  useEffect(() => {
    const run = (): void => scheduleChromeContrast()
    run()
    const settle = window.setTimeout(run, 150)
    const video = document.querySelector('.bg-layer')
    video?.addEventListener('loadeddata', run)
    window.addEventListener('resize', run)
    return () => {
      window.clearTimeout(settle)
      video?.removeEventListener('loadeddata', run)
      window.removeEventListener('resize', run)
    }
  }, [bgDisplay, view, currentId, launcherSettings.sidebarMaterial, current?.backgroundDim])

  // The themed page curve is a fixed layer (the stage clips overflow, which
  // used to cut its peak): keep it aligned with the page header's bottom edge.
  const [curveTop, setCurveTop] = useState<number | null>(null)
  useLayoutEffect(() => {
    const measure = (): void => {
      const header = document.querySelector('.page-header')
      setCurveTop(header ? Math.round(header.getBoundingClientRect().bottom) : null)
    }
    measure()
    const timer = window.setTimeout(measure, 160)
    window.addEventListener('resize', measure)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('resize', measure)
    }
  }, [view, currentId])

  // Navigation and app changes share a single transition lifecycle. Only
  // `.stage` (inside this wrapper) animates: a transform on `.app-anim` makes
  // its fixed rail/topbar and every backdrop-filter surface re-composite, which
  // flashed the whole window grey at the start of each switch.
  useLayoutEffect(() => {
    const el = animRef.current
    if (!el) return
    const order: ViewId[] = [
      'home',
      'playtime',
      'gacha',
      'gallery',
      'update',
      'modules',
      'linkedLaunch',
      'settings'
    ]
    const direction = order.indexOf(view) >= order.indexOf(prevViewRef.current) ? 1 : -1
    prevViewRef.current = view
    el.style.setProperty('--anim-x', `${direction * 26}px`)
    el.classList.remove('app-anim-run')
    void el.offsetWidth
    el.classList.add('app-anim-run')
    return sweepAfterPageSlide(el)
  }, [view, currentId])

  // Diagnostics: mark when a render commits and when its first frame is painted
  // (used to compare app switches with page switches; see `perfProbe`).
  useEffect(() => {
    perf('render')
    const raf = requestAnimationFrame(() => perf('paint'))
    return () => cancelAnimationFrame(raf)
  })

  if (upgradeMigration === undefined) return <div className="welcome glass" role="status">正在读取启动器设置…</div>
  if (upgradeMigration?.active) {
    return (
      <SpecialThemeProvider assignments={launcherSettings.themeAreas}>
        <UpgradeLoading
          initial={upgradeMigration ?? null}
          onDone={setUpgradeMigration}
        />
      </SpecialThemeProvider>
    )
  }
  // A genuinely fresh profile keeps the first-use card up until the user has
  // reviewed the quick lookup. Adding one game must not hide the remaining
  // candidates behind a normal home page.
  if (bootDiscoveryActive && !startupError && bootDiscovery) {
    return (
      <SpecialThemeProvider assignments={launcherSettings.themeAreas}>
        <TaskWorkspace
          label="首次使用"
          className="welcome-discovery"
          wide
          review
          head={
            <>
              <div className="welcome-logo">
                <img
                  src={
                    launcherSettings.iconFile
                      ? (brandUrl(launcherSettings.iconFile) ?? '')
                      : defaultIconUrl()
                  }
                  alt=""
                />
              </div>
              <h2>欢迎使用 KevinLauncher</h2>
              <p>首次使用会快速核对系统安装记录和常见安装位置。只有勾选并确认的项目才会添加。</p>
            </>
          }
        >
          <GameDiscovery
            firstUse={bootDiscovery}
            autoOpen
            onAdded={() => void refreshApps()}
          />
        </TaskWorkspace>
      </SpecialThemeProvider>
    )
  }

  return (
    <SpecialThemeProvider assignments={launcherSettings.themeAreas}>
      <div className="app" data-appearance-target="app" data-appearance-name="启动器">
      {/* The wallpaper stays outside `.app-anim` and the sliding stage: a
          full-window layer inside the page transition forced the compositor to
          re-composite the background (and every glass surface above it) on
          each frame — much heavier with a large wallpaper. */}
      {bgDisplay && bgDisplay.kind === 'image' && (
        // No `key`: the same <img> swaps sources, so Chromium keeps painting the
        // previous wallpaper until the new bitmap is ready (a remount painted a
        // black frame first).
        <img
          className="bg-layer"
          src={bgDisplay.src}
          crossOrigin="anonymous"
          alt=""
          style={bgDisplay.blur > 0 ? { filter: `blur(${bgDisplay.blur}px)` } : undefined}
        />
      )}
      {bgDisplay && bgDisplay.kind === 'video' && (
        <video
          key={bgDisplay.src}
          ref={videoLayer}
          className="bg-layer"
          src={bgDisplay.src}
          crossOrigin="anonymous"
          preload={visible ? 'auto' : 'none'}
          muted
          loop
          playsInline
          style={bgDisplay.blur > 0 ? { filter: `blur(${bgDisplay.blur}px)` } : undefined}
        />
      )}
      <ParallaxWallpaper onBackdrop={setDepthBackdrop} wallpaper={wallpaper} defaults={current?.wallpaperSettings?.parallax}
        width={winSize.w} height={winSize.h} dpr={winSize.dpr} active={visible} blur={bgDisplay?.blur ?? 0} />
      <div className="bg-scrim" style={{ opacity: bgDisplay ? bgDisplay.dim / 100 : 1 }} />
      {bgDisplay && <div className="bg-dim" style={{ opacity: (bgDisplay.dim / 100) * 0.7 }} />}
      <div className="app-anim" ref={animRef}>
      <Rail
        view={view}
        onNavigate={(next) => {
          perf('nav-select', next)
          if (next === 'gallery') setModuleGallery(null)
          setView(next)
        }}
        showGacha={!!currentAddon?.capabilities.gacha}
        showUpdate={hasUpdatePage(current, currentAddon)}
        updateSlot={
          <UpdateRing
            info={appUpdate}
            state={appUpdateState}
            onStart={handleUpdateStart}
            onToggle={handleUpdateToggle}
          />
        }
      />

      <div className="topbar" data-appearance-target="chrome.topbar" data-appearance-name="顶部工具栏">
        <div
          ref={gamesWrapRef}
          className={`games-wrap${gamesHidden && !peeking ? ' collapsed' : ''}`}
          onMouseEnter={() => {
            if (gamesHidden) {
              setPeeking(true)
            }
          }}
          onMouseLeave={() => {
            if (gamesHidden) {
              setPeeking(false)
            }
          }}
        >
          <div className={`games-collapser${!gamesHidden || peeking ? '' : ' collapsed'}`}
            ref={(el) => { if (el) el.inert = gamesHidden && !peeking }}>
            <GamesRow
              apps={apps}
              currentId={currentId}
              onSelect={(id) => {
                perf('app-select', id)
                if (id !== currentId) setModuleGallery(null)
                setCurrentId(id)
              }}
              onAdd={() => setShowAdd(true)}
              onReorder={(ids) => void handleReorder(ids)}
              onDragEnd={handleGamesDragEnd}
            />
            <LinkedLaunchRow
              items={gamesRowLinked}
              visible={view === 'home'}
              runningKeys={linkedRunningKeys}
              onLaunch={(id, el) => void handleLinkedLaunch(id, el)}
              onStop={(id) => void handleStopLinked(id)}
              onReorder={(ids) => void handleLinkedReorder(ids)}
            />
          </div>
          <button
            className="games-toggle"
            aria-label={gamesHidden ? '固定展开游戏栏' : '收起游戏栏'}
            aria-expanded={!gamesHidden || peeking}
            title={gamesHidden ? '固定展开游戏栏' : '收起游戏栏'}
            onClick={() => void toggleGames()}
          >
            <Icon name={gamesHidden ? 'chevronRight' : 'chevronLeft'} size={18} />
          </button>
        </div>
        <div className="topbar-drag" />
        <WindowControls />
      </div>

      {curveTop !== null && (
        <div
          key={`curve-${view}-${currentId}`}
          className="page-curve"
          style={{ top: curveTop - 130 }}
          aria-hidden="true"
        />
      )}

      <main className="stage" ref={texturePageRef} data-appearance-target={view === 'extension' ? 'page.'+extensionPage.owner+'.'+extensionPage.id : 'page.'+view}>
          {view === 'extension' || view === 'modules' || view === 'settings' || view === 'appearance' || view === 'linkedLaunch' ? renderSubView(current) :
          startupError && (!appsLoaded || apps.length === 0) ? (
            <div className="welcome glass" role="alert">
              <h2>读取启动器数据失败</h2>
              <p>错误信息：{startupError}</p>
              <button className="btn" onClick={() => setStartupAttempt((attempt) => attempt + 1)}>重试</button>
            </div>
          ) : !appsLoaded ? <div className="welcome glass" role="status">正在读取应用…</div> : apps.length === 0 ? (
            <div className="welcome welcome-discovery glass">
              <div className="welcome-logo">
                <img
                  src={
                    launcherSettings.iconFile
                      ? (brandUrl(launcherSettings.iconFile) ?? '')
                      : defaultIconUrl()
                  }
                  alt=""
                />
              </div>
              <h2>KevinLauncher</h2>
              <p>还没有添加应用。可添加程序、脚本或其它启动器，也可以先查找已安装的游戏。</p>
              <button className="start-btn" onClick={() => setShowAdd(true)}>
                添加应用
              </button>
              <GameDiscovery upgrade={upgradeDiscovery} onAdded={() => void refreshApps()} />
            </div>
          ) : !current ? (
            <div className="welcome glass" role="status">正在切换应用…</div>
          ) : view === 'home' ? (
            <HomeView
              key={current.id}
              entry={current}
              addon={currentAddon}
              running={!!currentRunning && currentRunning.confirmed !== false}
              starting={currentRunning?.starting === true}
              startedAt={currentRunning?.startedAt}
              elapsedSec={currentRunning?.elapsedSec}
              activeSince={currentRunning?.activeSince}
              totalSec={totals[current.id] ?? 0}
              updateInfo={infoFor(current, updateInfos[current.id])}
              updateStatus={updateStatuses[current.id] ?? null}
              linkedLaunches={linkedLaunches}
              runningKeys={running.map((r) => r.appId)}
              onLaunch={(methodId) => void handleLaunch(current.id, methodId)}
              onStop={() => void handleStop(current.id)}
              onUpdateToggle={(installerRef) => void handleUpdate(current.id, 'update', installerRef)}
              onPreDownloadToggle={() => void handleUpdate(current.id, 'preDownload')}
              onShowStats={() => setView('playtime')}
              onWallpaperStep={(delta) => void handleWallpaperStep(delta)}
              onLaunchLinked={(id, el) => void handleLinkedLaunch(id, el)}
              onStopLinked={(id) => void handleStopLinked(id)}
              onMoveModule={(moduleId, x, y) =>
                void window.api.setHomeModule(current.id, moduleId, { x, y })
              }
              onModuleUnplaceable={(moduleId) =>
                void window.api.setHomeModule(current.id, moduleId, { visible: false })
              }
            />
          ) : (
            renderSubView(current)
          )}
      </main>
      </div>

      {showAdd && (
        <NewAppDialog
          addons={addons}
          onClose={() => setShowAdd(false)}
          onSubmit={handleAddApp}
          pickIconCropped={cropIcon}
        />
      )}

      {cropSrc && (
        <IconCropper
          key={cropSrc}
          source={cropSrc}
          onCancel={() => finishCrop(null)}
          onConfirm={(dataUrl) => finishCrop(dataUrl)}
        />
      )}

      <Toaster />
      <ModulePatches route={view + '/' + currentId + '/' + extensionPage.id} />
      <ThemeClickEffect active={visible} />
      <ThemeRuntime active={visible} materialWork={current?.glass?.work}
        appId={current?.id ?? null} appParams={current?.themeWorkParams ?? null}
        manualBrand={!!current?.themeColor}
        nativeBrand={current?.themeColor ?? null}
        manualMaterial={effectiveClassicGlass(current?.glass, themeLibrary).material !== 'blur'} />
      <SceneAtmosphereLayer
        active={visible}
        selection={launcherSettings.sceneAtmosphere}
        brand={current?.themeColor ?? null}
      />

      <ConfirmHost />

      {visible && launchFx && <Suspense fallback={null}>
        <LaunchTransition
          key={launchFx.key}
          trigger={launchFx}
          onDone={() => finishLaunchFx(launchFx.key)}
        />
      </Suspense>}

      {gachaNotice && (
        <div className="gacha-toast">
          <span className="gacha-toast-spinner" />
          {`正在获取${gachaNotice.name ? `「${gachaNotice.name}」` : ''} ${gachaNotice.bannerName} 第 ${gachaNotice.page} 页…`}
        </div>
      )}

      {criticalUpdateError && (
        <div ref={criticalDialog} className="critical-blocker" role="alertdialog" aria-modal="true"
          aria-label="重要更新未能完成" tabIndex={-1}>
          <div className="critical-card glass">
            <span className="critical-icon" aria-hidden="true">
              !
            </span>
            <h2>重要更新未能完成</h2>
            <p>更新失败原因：{appUpdateState.error || appUpdateState.message || '暂时无法确定，请检查网络后重试。'}</p>
            <p className="critical-note">更新会在下次启动时继续重试，期间仍可正常启动应用。</p>
            <div className="critical-actions">
              <button className="btn primary" onClick={handleUpdateStart}>
                重试
              </button>
              <button
                className="btn"
                onClick={() =>
                  void window.api.exportLogs().then((path) => {
                    if (path) showToast(`日志已导出到 ${path}`)
                  })
                }
              >
                导出日志
              </button>
            </div>
          </div>
        </div>
      )}

      {featureIntro && (
        <div className="modal-mask">
          <div
            ref={featureDialog}
            role="dialog"
            aria-modal="true"
            aria-labelledby="feature-intro-title"
            tabIndex={-1}
            className="modal update-modal wallpaper-region"
            onClick={(e) => e.stopPropagation()}
          >
            <span className="wp-region-layer" aria-hidden="true" />
            <div className="modal-header">
              <h2 id="feature-intro-title">{featureIntro.title}</h2>
            </div>
            <div className="modal-body">
              <div className="update-notes">
                {[featureIntro.body, ...featureIntro.features.map((line) => `· ${line}`)]
                  .filter(Boolean)
                  .join('\n')}
              </div>
            </div>
            <div className="modal-footer">
              <button
                className="btn primary"
                data-dialog-first
                onClick={() => setIntroQueue((queue) => queue.slice(1))}
              >
                {featureIntro.buttonLabel || '开始使用'}
              </button>
            </div>
          </div>
        </div>
      )}

      {appUpdate && !featureIntro && appUpdate.version !== dismissedUpdate && (
        <AppUpdateDialog
          info={appUpdate}
          onStart={handleUpdateStart}
          onDismiss={() => setDismissedUpdate(appUpdate.version)}
        />
      )}
      </div>
    </SpecialThemeProvider>
  )
}
