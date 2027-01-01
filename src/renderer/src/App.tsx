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
  CacheKind,
  DiskCacheKind,
  HomeModuleId,
  IdentityVInstallerRef,
  LauncherFontScript,
  LauncherSettings,
  LaunchMethod,
  LinkedLaunch,
  NewAppEntry,
  RunningApp,
  UsageReport,
  WallpaperSettings
} from '@shared/types'
import { useWallpaperRotation } from './useWallpaperRotation'
import { useGameUpdates } from './useGameUpdates'
import { infoFor, updateInfoSource } from './gameUpdateChecks'
import { currentWallpaper, isVideoFile } from '@shared/appEntry'
import { dataErrorDetails } from '@shared/dataErrors'
import AnnualReportView from './components/AnnualReportView'
import ArchiveView from './components/ArchiveView'
import DailyCenter from './components/DailyCenter'
import Rail from './components/Rail'
import { perf, perfEnabled } from './perfProbe'
import GamesRow from './components/GamesRow'
import LinkedLaunchRow from './components/LinkedLaunchRow'
import WindowControls from './components/WindowControls'
import Icon from './components/Icon'
import HomeView from './components/HomeView'
import GachaView from './components/GachaView'
import UpdateView from './components/UpdateView'
import UpdateCenter from './components/UpdateCenter'
import SettingsView from './components/SettingsView'
import AppearanceView, { type AppearanceSection } from './components/AppearanceView'
import GameDiscovery from './components/GameDiscovery'
import { effectiveClassicGlass } from '@shared/classicAppearance'
import { ThemeRuntime, useThemeLibrary } from './theme/packRuntime'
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
import { ConfirmHost, confirm } from './components/confirm'
import IconCropper from './components/IconCropper'
import type { ViewId } from './viewTypes'
import { backgroundUrl, brandUrl, defaultIconUrl, fileUrl } from './media'
import { programDataOverlap } from '@shared/paths'
import { scheduleChromeContrast } from './contrast'
import { applyGlass, applyMaterialTexturePage, applyTheme } from './theme'
import { materialTexturePageKey } from './theme/textureSession'
import { extractVideoAccent } from './videoAccent'
import { usePreparedWallpaper } from './usePreparedWallpaper'
import { installWallpaperRegionUpdater, updateWallpaperRegions } from './wallpaperRegion'
import { useVisualActivity, useWindowVisible } from './useWindowVisible'
import { useDebouncedEntitySave } from './useDebouncedEntitySave'
import { useAppLaunch } from './useAppLaunch'
import { useLauncherStartup } from './useLauncherStartup'
import { useLauncherUpdate } from './useLauncherUpdate'
import { setLiquidVisible } from './liquidMaterial'
import { setSpringsActive } from './drag/spring'
import { clearThumbnailCache, thumbnailCacheUsage } from './gallery/thumbs'
import { clearWallpaperCache, wallpaperDiskUsage, wallpaperMemoryUsage } from './wallpaperPrepared'
import { failureText, formatBytes } from './format'
import { applyLauncherTypography } from './launcherTypography'
import { LatestRead } from './latestRead'

const LaunchTransition = lazy(() => import('./components/LaunchTransition'))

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

export default function App(): ReactElement {
  const [apps, setApps] = useState<AppEntry[]>([])
  const [running, setRunning] = useState<RunningApp[]>([])
  const [addons, setAddons] = useState<AddonDescriptor[]>([])
  const [reportOpen, setReportOpen] = useState(false)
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
  const [reminderRequest, requestReminder] = useState(0)
  const openReminder = useCallback((id: string) => {
    setCurrentId(id)
    setAdvancedTab('modules')
    setModuleSection('playtime')
    requestReminder(n => n + 1)
    setView('modules')
  }, [])
  useEffect(() => window.api.onReminder?.(event => {
    if (event.kind === 'open') openReminder(event.id)
    if (event.kind === 'toast' && document.hasFocus() && !document.hidden) showToast(event.text)
  }), [openReminder])
  const [linkedFocusId, setLinkedFocusId] = useState<string | null>(null)
  const [linkedLaunches, setLinkedLaunches] = useState<LinkedLaunch[]>([])
  const [totals, setTotals] = useState<Record<string, number>>({})
  const { updateInfos, updateStatuses, checkUpdate } = useGameUpdates(apps, view, currentId)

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
  const windowIsVisible = useWindowVisible()
  const {
    upgradeMigration, setUpgradeMigration, upgradeMigrationActive, upgradeDiscovery,
    bootDiscovery, bootDiscoveryActive, featureIntro, featureDialog, dismissIntro
  } = useLauncherStartup(appsLoaded, startupError, windowIsVisible)
  useEffect(()=>{
    if (appsLoaded && !startupError && !upgradeMigrationActive) void window.api.moduleContext(currentId).catch(moduleFailure)
  },[currentId,apps,appsLoaded,startupError,upgradeMigrationActive])
  // Continuous decoration, wallpaper depth and scene atmosphere share one
  // launcher-owned gate, so returning restores them even while a game runs.
  const visible = useVisualActivity()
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
    retryAfterSeconds?: number
  } | null>(null)
  const animRef = useRef<HTMLDivElement>(null)
  const texturePageRef = useRef<HTMLElement>(null)
  const prevViewRef = useRef<ViewId>('home')
  const {
    appUpdate, appUpdateState, criticalDialog, criticalUpdateError, updateOffer, dismissUpdate,
    checkingUpdate, updateCheckText, hostIncomplete, completingHost, completeHost,
    handleUpdateStart, handleUpdateToggle, handleCheckUpdate, changeUpdateChannel
  } = useLauncherUpdate()
  const [dataDir, setDataDir] = useState('')
  /** Windows desktop wallpaper — background when the launcher has no apps. */
  const [desktopWall, setDesktopWall] = useState<string | null>(null)
  const [programDir, setProgramDir] = useState('')
  const [usage, setUsage] = useState<UsageReport | null>(null)
  const [cleaningUsage, setCleaningUsage] = useState(false)
  const clearingCache = useRef(false)
  const usageRevision = useRef(0)

  const [reads] = useState(() => ({
    apps: new LatestRead<AppEntry[]>(setApps),
    running: new LatestRead<RunningApp[]>(setRunning),
    totals: new LatestRead<Record<string, number>>(setTotals),
    linked: new LatestRead<LinkedLaunch[]>(setLinkedLaunches)
  }))
  const refreshApps = useCallback(() => reads.apps.run(() => window.api.listApps()), [reads])
  const refreshRunning = useCallback(() => reads.running.run(() => window.api.listRunning()), [reads])
  const refreshTotals = useCallback(() => reads.totals.run(() => window.api.playTimeTotals()), [reads])
  const refreshLinked = useCallback(() => reads.linked.run(() => window.api.listLinkedLaunches()), [reads])
  // Startup already reads the runtime. Refresh only on an actual return from the tray.
  const wasVisible = useRef(windowIsVisible)
  useEffect(() => {
    const restored = windowIsVisible && !wasVisible.current
    wasVisible.current = windowIsVisible
    if (restored) void refreshRunning().catch(console.error)
  }, [windowIsVisible, refreshRunning])

  const handleReorder = useCallback((ids: string[]) =>
    reads.apps.run(() => window.api.reorderApps(ids)), [reads])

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
        page: progress.page ?? 1,
        retryAfterSeconds: progress.retryAfterSeconds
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
    if (programDataOverlap(programDir, picked)) {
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

  const {
    launchFx, finishLaunchFx, previewLaunchEffect,
    handleLaunch, handleStop, handleLinkedLaunch, handleStopLinked
  } = useAppLaunch({ apps, current, visible, afterLaunch: launcherSettings.afterLaunch, refreshRunning })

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
    async (entry: AppEntry, includePhotos: boolean): Promise<void> => {
      if (!(await confirm(
        '将「' + entry.name + '」移入游戏档案馆？会取消它的更新预约并解除关联启动，保留原文件和游玩记录。' +
        (includePhotos ? '同时复制图库中最近的最多 3000 张照片，可能占用较多空间。' : '本次只保留原图库路径，不复制照片。')
      ))) return
      try {
        if (includePhotos) showToast('正在备份照片，请稍候…')
        await window.api.removeApp(entry.id, includePhotos)
        setView('archive')
        showToast('已移入游戏档案馆')
      } catch (error) { showToast(failureText(error, '归档失败，原应用仍然保留')) }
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

  const linkedRunningKeys = useMemo(
    () => running.filter((r) => r.appId.startsWith('linked:')).map((r) => r.appId),
    [running]
  )

  const gamesRowLinked = useMemo(
    () => linkedLaunches.filter((item) => item.showInGamesRow),
    [linkedLaunches]
  )

  const handleLinkedReorder = useCallback((ids: string[]) =>
    reads.linked.run(() => window.api.reorderLinkedLaunches(ids)), [reads])

  const handleLinkedAdd = useCallback(async (): Promise<void> => {
    await window.api.addLinkedLaunch({
      name: '新建关联启动',
      targetPath: '',
      arguments: '',
      workingDirectory: '',
      runAsAdmin: true,
      showInGamesRow: true
    })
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
            if (patch.updateChannel) changeUpdateChannel(settings.updateChannel)
          }).catch((error) => showToast(
            `启动器设置保存失败：${dataErrorDetails(error)?.message ?? (error as Error).message}`
          ))
  }

  const renderSubView = (entry: AppEntry | null): ReactElement => {
    const back = (): void => setView('home')
    if (view === 'downloads') return <UpdateCenter apps={apps} currentId={currentId} back={back}
      infos={updateInfos} statuses={updateStatuses} check={checkUpdate} limit={launcherSettings.downloadLimitMbps}
      active={windowIsVisible} open={id => { setCurrentId(id); setView('update') }} />
    if (view === 'archive') return <ArchiveView addons={addons} active={windowIsVisible} back={back}
      restore={id => { setCurrentId(id); back() }} />
    if (view === 'daily') return <DailyCenter apps={apps} active={windowIsVisible} back={back}
      running={running.filter(r => r.confirmed !== false).map(r => r.appId)}
      launch={id => void handleLaunch(id)} reminder={openReminder} />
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
          key={entry.id + updateInfoSource(entry)}
          entry={entry}
          info={infoFor(entry, updateInfos[entry.id])}
          status={updateStatuses[entry.id]}
          onCheck={checkUpdate}
          onCenter={() => setView('downloads')}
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
            <div className="page-actions">
              <Segmented variant="tab" title="高级功能" value={advancedTab}
                options={[{ value: 'modules', label: '模块管理' }, { value: 'extensions', label: '扩展管理' }]}
                onChange={value => setAdvancedTab(value === 'extensions' ? 'extensions' : 'modules')} />
              <button className="btn ghost page-back" onClick={back}><Icon name="chevronLeft" size={16} />返回主页</button>
            </div>
          </div>
          <div className="page-body">
          {advancedTab === 'extensions' ? <ThemeLibrary /> : entry ? <ModuleManagerView
          onExtensionPage={openExtensionPage}
          entry={entry}
          linkedLaunches={linkedLaunches}
          initialExpanded={moduleSection}
          onReminderApp={openReminder}
          onReminderHome={id => { setCurrentId(id); setView('home') }}
          reminderRequest={reminderRequest}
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
        onOpenHub={setView}
        onRemove={includePhotos => { if (entry) void handleRemove(entry, includePhotos) }}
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
            completingHost={completingHost}
            onCompleteHost={completeHost}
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

  useWallpaperRotation(current, visible)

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
    const background = document.querySelector('.bg-layer')
    let frame = -1
    const sampleFrame = (): void => {
      if (!(background instanceof HTMLVideoElement)) return
      const next = Math.floor(background.currentTime * 2)
      if (next === frame) return
      frame = next
      run()
    }
    background?.addEventListener('load', run)
    background?.addEventListener('loadeddata', run)
    background?.addEventListener('timeupdate', sampleFrame)
    window.addEventListener('resize', run)
    return () => {
      background?.removeEventListener('load', run)
      background?.removeEventListener('loadeddata', run)
      background?.removeEventListener('timeupdate', sampleFrame)
      window.removeEventListener('resize', run)
    }
  }, [bgDisplay, view, currentId, launcherSettings.sidebarMaterial, current?.backgroundDim])

  // Navigation and app changes share a single transition lifecycle. Only
  // `.stage` (inside this wrapper) animates: a transform on `.app-anim` makes
  // its fixed rail/topbar and every backdrop-filter surface re-composite, which
  // flashed the whole window grey at the start of each switch.
  useLayoutEffect(() => {
    const el = animRef.current
    if (!el) return
    const order: ViewId[] = [
      'home',
      'daily',
      'archive',
      'downloads',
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
    if (!perfEnabled) return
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
        onAnnualReport={() => setReportOpen(true)}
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
              dailyActive={view === 'daily'}
              onDaily={launcherSettings.dailyCenter ? () => setView('daily') : undefined}
              currentId={view === 'daily' || view === 'archive' ? null : currentId}
              onSelect={(id) => {
                perf('app-select', id)
                if (view === 'daily' || view === 'archive' || view === 'downloads') setView('home')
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

      <main className="stage" ref={texturePageRef} data-appearance-target={view === 'extension' ? 'page.'+extensionPage.owner+'.'+extensionPage.id : 'page.'+view}>
          {view === 'daily' || view === 'archive' || view === 'downloads' || view === 'extension' ||
            view === 'modules' || view === 'settings' || view === 'appearance' || view === 'linkedLaunch' ? renderSubView(current) :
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
              dynamic={launcherSettings.dynamicHome}
              daily={launcherSettings.dailyCenter}
              entry={current}
              addon={currentAddon}
              windowVisible={windowIsVisible}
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
      <div key={`curve-${view}-${currentId}`} className="page-curve" aria-hidden="true" />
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

      {reportOpen && <AnnualReportView apps={apps} currentId={currentId} onClose={() => setReportOpen(false)} />}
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
          {gachaNotice.retryAfterSeconds
            ? `请求过快，等待 ${gachaNotice.retryAfterSeconds} 秒后自动重试${gachaNotice.bannerName}第 ${gachaNotice.page} 页…`
            : `正在获取${gachaNotice.name ? `「${gachaNotice.name}」` : ''} ${gachaNotice.bannerName} 第 ${gachaNotice.page} 页…`}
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
              {featureIntro.action === 'annualReport' && (
                <button className="btn" onClick={dismissIntro}>稍后再看</button>
              )}
              <button
                className="btn primary"
                data-dialog-first
                onClick={() => {
                  dismissIntro()
                  if (featureIntro.action === 'annualReport') setReportOpen(true)
                }}
              >
                {featureIntro.buttonLabel || '开始使用'}
              </button>
            </div>
          </div>
        </div>
      )}

      {updateOffer && !featureIntro && !reportOpen && (
        <AppUpdateDialog
          info={updateOffer}
          onStart={handleUpdateStart}
          onDismiss={dismissUpdate}
        />
      )}
      </div>
    </SpecialThemeProvider>
  )
}
