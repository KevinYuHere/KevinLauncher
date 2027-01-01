import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  KevinApi,
  NewAppEntry,
  AppSettingsPatch,
  GlassPatch,
  HomeModuleId,
  HomeModuleState,
  IdentityVInstallerRef,
  LaunchEffect,
  LaunchMethod,
  LinkedLaunch,
  WallpaperSettings,
  LauncherBehaviorPatch,
  LauncherFontPatch
} from '@shared/types'
import type {
  EndfieldHistoryRequest,
  EndfieldHistorySyncResult,
  GameHistoryProgress,
  GameHistoryScreenshotAnalysis,
  GameHistoryScreenshotConfirmation,
  GameHistoryScreenshotCommitResult,
  PetitHistoryOcrResult
} from '@shared/gameHistoryImport'
import type { PetitManualSubmission } from '@shared/petitManual'

let parallaxSubscribers = 0
const api: KevinApi = {
  listAddons: () => ipcRenderer.invoke('addons:list'),

  listApps: () => ipcRenderer.invoke('apps:list'),
  moduleData: () => ipcRenderer.invoke('modules:data'),
  moduleContext: appId => ipcRenderer.invoke('modules:context',appId),
  moduleHost: (owner,id,appId) => ipcRenderer.invoke('modules:host',owner,id,appId),
  onModuleGallery: callback => {
    const listener = (_:unknown,item:{appId:string;range?:{start:number;end:number}})=>callback(item.appId,item.range)
    ipcRenderer.on('modules:gallery',listener)
    return ()=>{ipcRenderer.removeListener('modules:gallery',listener)}
  },
  moduleEdit: edit => ipcRenderer.invoke('modules:edit', edit),
  moduleFloat: (owner,id) => ipcRenderer.invoke('modules:float',owner,id),
  onModuleData: callback => {
    const listener = (): void => callback()
    ipcRenderer.on('modules:changed',listener)
    return () => { ipcRenderer.removeListener('modules:changed',listener) }
  },
  themeRegistry: () => ipcRenderer.invoke('themes:list'),
  themeChoose: choice => ipcRenderer.invoke('themes:choose',choice),
  themeInstall: file => ipcRenderer.invoke('themes:install',file ? webUtils.getPathForFile(file) : undefined),
  themeDevelop: () => ipcRenderer.invoke('themes:develop'),
  themeUninstall: id => ipcRenderer.invoke('themes:remove',id),
  themeSdk:()=>ipcRenderer.invoke('themes:sdk'),
  themeExport: id => ipcRenderer.invoke('themes:export',id),
  onThemesChanged: callback => {
    const listener = (): void => callback()
    ipcRenderer.on('themes:changed',listener)
    return () => {ipcRenderer.removeListener('themes:changed',listener)}
  },
  prepareWallpaperModel: (task, gpu) => ipcRenderer.invoke('wallpaper:model', task, gpu),
  saveWallpaperCutout: (appId,id,layers,bottom,settings) => ipcRenderer.invoke('wallpaper:cutout',appId,id,layers,bottom,settings),
  setWallpaperDepth: (appId, id, settings) => ipcRenderer.invoke('wallpaper:depth', appId, id, settings),
  pickWallpaperLayer: (appId, id, layer) => ipcRenderer.invoke('wallpaper:layer', appId, id, layer),
  copyAppAppearance: (target, source, group) => ipcRenderer.invoke('apps:copyAppearance', target, source, group),
  addApp: (input: NewAppEntry) => ipcRenderer.invoke('apps:add', input),
  updateApp: (appId: string, patch: AppSettingsPatch) => ipcRenderer.invoke('apps:update', appId, patch),
  removeApp: (id, includePhotos) => ipcRenderer.invoke('apps:remove', id, includePhotos),
  archivedApps: () => ipcRenderer.invoke('archive:list'),
  dailyFacts: () => ipcRenderer.invoke('daily:read'),
  editDailyCard: (id, card) => ipcRenderer.invoke('daily:edit', id, card),
  restoreArchivedApp: id => ipcRenderer.invoke('archive:restore', id),
  reorderApps: (ids: string[]) => ipcRenderer.invoke('apps:reorder', ids),
  getUiPrefs: () => ipcRenderer.invoke('ui:getPrefs'),
  setGamesRowHidden: (hidden: boolean) => ipcRenderer.invoke('ui:setGamesRowHidden', hidden),
  setIcon: (appId: string, sourcePath: string | null) =>
    ipcRenderer.invoke('apps:setIcon', appId, sourcePath),
  setIconData: (appId: string, dataUrl: string | null) =>
    ipcRenderer.invoke('apps:setIconData', appId, dataUrl),
  resetIcon: (appId: string) => ipcRenderer.invoke('apps:resetIcon', appId),
  setAutoTheme: (appId: string, on: boolean) => ipcRenderer.invoke('apps:setAutoTheme', appId, on),
  pickIconSource: () => ipcRenderer.invoke('dialog:pickIconSource'),
  iconFromPath: (path: string) => ipcRenderer.invoke('image:iconFromPath', path),
  readImage: (path: string) => ipcRenderer.invoke('image:read', path),
  listFonts: () => ipcRenderer.invoke('fonts:list'),
  appVersion: () => ipcRenderer.invoke('app:version'),
  confirmAppReady: () => ipcRenderer.invoke('app:ready'),
  consumeUpgradeFeatures: () => ipcRenderer.invoke('app:upgradeFeatures'),
  completeUpgradeIntro: () => ipcRenderer.invoke('app:completeUpgradeIntro'),
  upgradeMigrationStatus: () => ipcRenderer.invoke('upgrade:migrationStatus'),
  upgradeMigrationAdvance: () => ipcRenderer.invoke('upgrade:migrationAdvance'),
  upgradeMigrationAction: (id, command) => ipcRenderer.invoke('upgrade:migrationAction', id, command),
  onUpgradeMigrationChanged: callback => {
    const listener = (_event: Electron.IpcRendererEvent, state: import('@shared/upgradeMigration').UpgradeMigrationState) => callback(state)
    ipcRenderer.on('upgrade:migrationChanged',listener)
    return () => { ipcRenderer.removeListener('upgrade:migrationChanged',listener) }
  },
  upgradeMigrationNext: () => ipcRenderer.invoke('upgrade:migrationNext'),
  upgradeMigrationRelease: () => ipcRenderer.invoke('upgrade:migrationRelease'),
  upgradeMigrationComplete: (taskId, layers, bottom) =>
    ipcRenderer.invoke('upgrade:migrationComplete', taskId, layers, bottom),
  upgradeMigrationFailed: (taskId, error) =>
    ipcRenderer.invoke('upgrade:migrationFailed', taskId, error),
  upgradeMigrationSingle: (taskId, reason) =>
    ipcRenderer.invoke('upgrade:migrationSingle', taskId, reason),
  upgradeMigrationRetry: () => ipcRenderer.invoke('upgrade:migrationRetry'),
  upgradeMigrationFinish: () => ipcRenderer.invoke('upgrade:migrationFinish'),
  bootDiscoveryStatus: () => ipcRenderer.invoke('boot:discoveryStatus'),
  bootDiscoveryRetry: () => ipcRenderer.invoke('boot:discoveryRetry'),
  bootDiscoveryReview: () => ipcRenderer.invoke('boot:discoveryReview'),
  bootDiscoverySkip: () => ipcRenderer.invoke('boot:discoverySkip'),
  onBootDiscoveryChanged: callback => {
    const listener = (_event: Electron.IpcRendererEvent, state: import('@shared/bootDiscovery').BootDiscoveryState) => callback(state)
    ipcRenderer.on('boot:discoveryChanged', listener)
    return () => { ipcRenderer.removeListener('boot:discoveryChanged', listener) }
  },
  desktopWallpaper: () => ipcRenderer.invoke('wallpaper:desktop'),
  getLauncherSettings: () => ipcRenderer.invoke('launcher:getSettings'),
  setLauncherIcon: (dataUrl: string | null) => ipcRenderer.invoke('launcher:setIcon', dataUrl),
  setLauncherFonts: (patch: LauncherFontPatch) => ipcRenderer.invoke('launcher:setFonts', patch),
  setLauncherFont: (family: string | null) => ipcRenderer.invoke('launcher:setFont', family),
  setLauncherBehavior: (patch: LauncherBehaviorPatch) => ipcRenderer.invoke('launcher:setBehavior', patch),
  gameDiscoveryScan: (...args) => ipcRenderer.invoke('gameDiscovery:scan', ...args),
  chooseExtensionGameRoot: () => ipcRenderer.invoke('gameDiscovery:chooseProfileRoot'),
  importExtensionGame: (ticket, useScreenshot) => ipcRenderer.invoke('gameDiscovery:importProfile', ticket, useScreenshot),
  gameDiscoveryCancel: id => ipcRenderer.invoke('gameDiscovery:cancel', id),
  onGameDiscoveryProgress: callback => {
    const listener = (_event: Electron.IpcRendererEvent, ...args: Parameters<typeof callback>): void => callback(...args)
    ipcRenderer.on('gameDiscovery:progress', listener)
    return () => { ipcRenderer.removeListener('gameDiscovery:progress', listener) }
  },
  hideToTray: () => ipcRenderer.invoke('window:hideToTray'),
  exportData: include => ipcRenderer.invoke('data:export',include),
  importData: () => ipcRenderer.invoke('data:import'),
  setThemeColor: (appId: string, color: string | null) =>
    ipcRenderer.invoke('apps:setThemeColor', appId, color),
  setGlass: (appId: string, patch: GlassPatch) => ipcRenderer.invoke('apps:setGlass', appId, patch),
  setGachaShowSecond: (appId: string, value: boolean) =>
    ipcRenderer.invoke('apps:setGachaShowSecond', appId, value),
  setBgTuning: (appId: string, tuning: { blur: number; dim: number }) =>
    ipcRenderer.invoke('apps:setBgTuning', appId, tuning),
  setHomeModule: (appId: string, moduleId: HomeModuleId, patch: Partial<HomeModuleState>) =>
    ipcRenderer.invoke('apps:setHomeModule', appId, moduleId, patch),
  setLaunchEffect: (appId: string, effect: LaunchEffect) =>
    ipcRenderer.invoke('apps:setLaunchEffect', appId, effect),
  captureLaunchFrame: () => ipcRenderer.invoke('window:captureLaunchFrame'),
  kevinHudPreview: (appId: string, config: import('@shared/kevinHud').KevinHudConfig) =>
    ipcRenderer.invoke('kevinHud:preview', appId, config),
  kevinHudUpdateLive: (appId: string, config: import('@shared/kevinHud').KevinHudConfig) =>
    ipcRenderer.invoke('kevinHud:updateLive', appId, config),
  kevinHudDismissPreview: () => ipcRenderer.invoke('kevinHud:dismissPreview'),
  kevinHudCommitLaunch: (runtimeKey: string, reducedMotion: boolean) =>
    ipcRenderer.invoke('kevinHud:commitLaunch', runtimeKey, reducedMotion),
  setModuleLabel: (appId: string, label: string | null) =>
    ipcRenderer.invoke('apps:setModuleLabel', appId, label),
  exportLogs: () => ipcRenderer.invoke('logs:export'),
  extractThemeColor: (appId: string) => ipcRenderer.invoke('apps:extractThemeColor', appId),

  setLaunchMethods: (appId: string, methods: LaunchMethod[], defaultId: string) =>
    ipcRenderer.invoke('apps:setLaunchMethods', appId, methods, defaultId),

  pickWallpapers: () => ipcRenderer.invoke('wallpaper:pick'),
  wallpaperAdd: (appId: string, sourcePath: string) =>
    ipcRenderer.invoke('wallpaper:add', appId, sourcePath),
  wallpaperRemove: (appId: string, wallpaperId: string) =>
    ipcRenderer.invoke('wallpaper:remove', appId, wallpaperId),
  wallpaperReorder: (appId: string, ids: string[]) =>
    ipcRenderer.invoke('wallpaper:reorder', appId, ids),
  wallpaperSettings: (appId: string, patch: Partial<WallpaperSettings>) =>
    ipcRenderer.invoke('wallpaper:settings', appId, patch),
  wallpaperStep: (appId: string, delta: number) =>
    ipcRenderer.invoke('wallpaper:step', appId, delta),
  wallpaperAdvance: (appId: string) => ipcRenderer.invoke('wallpaper:advance', appId),
  wallpaperReset: (appId: string) => ipcRenderer.invoke('wallpaper:reset', appId),
  wallpaperSelect: (appId: string, index: number) =>
    ipcRenderer.invoke('wallpaper:select', appId, index),
  wallpaperOpenViewer: (appId: string, index: number) =>
    ipcRenderer.invoke('wallpaper:viewer', appId, index),

  listLinkedLaunches: () => ipcRenderer.invoke('linked:list'),
  addLinkedLaunch: (input: Omit<LinkedLaunch, 'id' | 'showInGamesRow'> & { showInGamesRow?: boolean }) =>
    ipcRenderer.invoke('linked:add', input),
  updateLinkedLaunch: (entry: LinkedLaunch) => ipcRenderer.invoke('linked:update', entry),
  removeLinkedLaunch: (id: string) => ipcRenderer.invoke('linked:remove', id),
  reorderLinkedLaunches: (ids: string[]) => ipcRenderer.invoke('linked:reorder', ids),
  setAppLinkedLaunches: (appId: string, ids: string[], defaultId: string | null) =>
    ipcRenderer.invoke('linked:setApp', appId, ids, defaultId),
  launchLinkedLaunch: (id: string, ownerAppId?: string) =>
    ipcRenderer.invoke('linked:launch', id, ownerAppId),

  launchApp: (id: string, methodId?: string) => ipcRenderer.invoke('apps:launch', id, methodId),
  listRunning: () => ipcRenderer.invoke('runtime:list'),
  stopApp: (appId: string) => ipcRenderer.invoke('runtime:stop', appId),

  annualReport: year => ipcRenderer.invoke('annual:read', year),
  saveAnnualReport: (year, png) => ipcRenderer.invoke('annual:save', year, png),
  playTimeTotals: () => ipcRenderer.invoke('playtime:totals'),
  playTimeSummary: (appId: string, days?: number) => ipcRenderer.invoke('playtime:summary', appId, days),

  gachaStats: (appId: string) => ipcRenderer.invoke('gacha:stats', appId),
  gachaPage: (appId: string, group: string, showSecond: boolean, offset: number, rank?: number) =>
    ipcRenderer.invoke('gacha:page', appId, group, showSecond, offset, rank),
  gachaClear: (appId, account) => ipcRenderer.invoke('gacha:clear', appId, account),
  saveDrawPlan: (appId, account, rule, plan) => ipcRenderer.invoke('gacha:plan', appId, account, rule, plan),
  saveDrawTicket: (png) => ipcRenderer.invoke('gacha:ticket', png),
  gachaUpdateMiHoYo: (appId: string, url: string, mode?: 'incremental' | 'full') =>
    ipcRenderer.invoke('gacha:updateMiHoYo', appId, url, mode),
  gachaLoginArknights: (appId: string) => ipcRenderer.invoke('gacha:loginArknights', appId),
  gachaScanUrl: (appId: string) => ipcRenderer.invoke('gacha:scanUrl', appId),
  gachaExport: (appId, account) => ipcRenderer.invoke('gacha:export', appId, account),
  gachaImport: (appId: string) => ipcRenderer.invoke('gacha:import', appId),
  gachaSavePetitManual: (appId: string, submission: PetitManualSubmission) =>
    ipcRenderer.invoke('gacha:savePetitManual', appId, submission),
  gameHistoryEndfieldSync: (appId: string, request: EndfieldHistoryRequest): Promise<EndfieldHistorySyncResult> =>
    ipcRenderer.invoke('gameHistory:endfield:sync', appId, request),
  gameHistoryEndfieldCancel: (appId: string): Promise<boolean> =>
    ipcRenderer.invoke('gameHistory:endfield:cancel', appId),
  gameHistoryScreenshotAnalyze: (appId: string): Promise<GameHistoryScreenshotAnalysis | null> =>
    ipcRenderer.invoke('gameHistory:screenshot:analyze', appId),
  gameHistoryScreenshotCancel: (appId: string): Promise<boolean> =>
    ipcRenderer.invoke('gameHistory:screenshot:cancel', appId),
  gameHistoryScreenshotCommit: (
    appId: string,
    batchId: string,
    confirmation: GameHistoryScreenshotConfirmation
  ): Promise<GameHistoryScreenshotCommitResult> =>
    ipcRenderer.invoke('gameHistory:screenshot:commit', appId, batchId, confirmation),
  gameHistoryPetitOcr: (appId: string): Promise<PetitHistoryOcrResult | null> =>
    ipcRenderer.invoke('gameHistory:petit:ocr', appId),
  updateQueue: change => ipcRenderer.invoke('queue:edit', change),
  updateCapacity: appId => ipcRenderer.invoke('queue:capacity', appId),
  onQueueChanged: callback => {
    const listener = () => callback()
    ipcRenderer.on('queue:changed', listener)
    return () => { ipcRenderer.removeListener('queue:changed', listener) }
  },
  updateInfo: (appId: string, detail?: boolean, fresh?: boolean) =>
    ipcRenderer.invoke('update:info', appId, detail, fresh),
  updateStart: (appId: string, mode: 'update' | 'preDownload', installerRef?: IdentityVInstallerRef) =>
    ipcRenderer.invoke('update:start', appId, mode, installerRef),
  updateCancel: (appId: string) => ipcRenderer.invoke('update:cancel', appId),
  updateStatus: (appId: string) => ipcRenderer.invoke('update:status', appId),

  galleryList: (appId: string) => ipcRenderer.invoke('gallery:list', appId),
  galleryScreenshotSuggestion: (appId: string) =>
    ipcRenderer.invoke('gallery:screenshotSuggestion', appId),
  galleryUseScreenshotSuggestion: (appId: string) =>
    ipcRenderer.invoke('gallery:useScreenshotSuggestion', appId),
  galleryOpenViewer: (paths: string[], index: number) =>
    ipcRenderer.invoke('gallery:openViewer', paths, index),
  galleryViewerNav: (delta: number) => ipcRenderer.invoke('gallery:viewerNav', delta),
  galleryContextMenu: (path: string) => ipcRenderer.invoke('gallery:contextMenu', path),

  pickExecutable: () => ipcRenderer.invoke('dialog:pickExecutable'),
  pickBackground: () => ipcRenderer.invoke('dialog:pickBackground'),
  pickImage: () => ipcRenderer.invoke('dialog:pickImage'),
  pickDirectory: () => ipcRenderer.invoke('dialog:pickDirectory'),
  openPath: (path: string) => ipcRenderer.invoke('shell:openPath', path),
  openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url),

  appUpdateStatus: () => ipcRenderer.invoke('appUpdate:status'),
  appUpdateCheck: () => ipcRenderer.invoke('appUpdate:check'),
  appUpdateState: () => ipcRenderer.invoke('appUpdate:state'),
  appUpdateStart: () => ipcRenderer.invoke('appUpdate:start'),
  appUpdateHostNeeded: () => ipcRenderer.invoke('appUpdate:hostNeeded'),
  appUpdateCompleteHost: () => ipcRenderer.invoke('appUpdate:completeHost'),
  appUpdateToggle: () => ipcRenderer.invoke('appUpdate:toggle'),

  installerInfo: () => ipcRenderer.invoke('installer:info'),
  installerNormalize: (dir: string) => ipcRenderer.invoke('installer:normalize', dir),
  installerRunning: () => ipcRenderer.invoke('installer:running'),
  installerInspect: (dir: string) => ipcRenderer.invoke('installer:inspect', dir),
  installerFreeSpace: (dir: string) => ipcRenderer.invoke('installer:freeSpace', dir),
  installerPickDirectory: (current: string) => ipcRenderer.invoke('installer:pickDirectory', current),
  installerRun: (dir: string, dataDir?: string) =>
    ipcRenderer.invoke('installer:run', dir, dataDir),
  installerLaunch: (dir: string) => ipcRenderer.invoke('installer:launch', dir),

  uninstallerInfo: () => ipcRenderer.invoke('uninstaller:info'),
  uninstallerRun: (keepUserData: boolean) => ipcRenderer.invoke('uninstaller:run', keepUserData),

  dataDirGet: () => ipcRenderer.invoke('dataDir:get'),
  dataDirPick: (current: string) => ipcRenderer.invoke('dataDir:pick', current),
  dataDirSet: (dir: string) => ipcRenderer.invoke('dataDir:set', dir),

  housekeepingUsage: () => ipcRenderer.invoke('housekeeping:usage'),
  housekeepingClean: (kinds) =>
    ipcRenderer.invoke('housekeeping:clean', kinds),

  windowMinimize: () => ipcRenderer.invoke('window:minimize'),
  windowToggleMaximize: () => ipcRenderer.invoke('window:toggleMaximize'),
  windowClose: () => ipcRenderer.invoke('window:close'),
  windowIsMaximized: () => ipcRenderer.invoke('window:isMaximized'),
  windowActivity: () => ipcRenderer.invoke('window:activity'),
  reminderStatus: () => ipcRenderer.invoke('reminders:status'),
  editReminder: command => ipcRenderer.invoke('reminders:edit', command),
  onReminder: callback => {
    const listener = (_event: unknown, value: import('@shared/dailyReminders').ReminderEvent): void => callback(value)
    ipcRenderer.on('reminders:event', listener)
    return () => ipcRenderer.removeListener('reminders:event', listener)
  },
  onParallaxPointer: (callback) => {
    let subscribed = true
    const listener = (_event: unknown, point: { x: number; y: number } | null): void => callback(point)
    ipcRenderer.on('window:parallaxPointer', listener)
    if (++parallaxSubscribers === 1) void ipcRenderer.invoke('window:trackParallax', true).catch(console.error)
    return () => {
      if (!subscribed) return
      subscribed = false
      ipcRenderer.removeListener('window:parallaxPointer', listener)
      if (--parallaxSubscribers === 0) void ipcRenderer.invoke('window:trackParallax', false).catch(console.error)
    }
  },
  onWindowActivity: (callback: (foreground: boolean) => void) => {
    const listener = (_e: unknown, foreground: boolean): void => callback(foreground)
    ipcRenderer.on('window:activity', listener)
    return () => ipcRenderer.removeListener('window:activity', listener)
  },

  onAppsChanged: (callback: () => void) => {
    const listener = (): void => callback()
    ipcRenderer.on('apps:changed', listener)
    return () => ipcRenderer.removeListener('apps:changed', listener)
  },
  onRunningChanged: (callback: () => void) => {
    const listener = (): void => callback()
    ipcRenderer.on('runtime:changed', listener)
    return () => ipcRenderer.removeListener('runtime:changed', listener)
  },
  onPlayTimeChanged: (callback: () => void) => {
    const listener = (): void => callback()
    ipcRenderer.on('playtime:changed', listener)
    return () => ipcRenderer.removeListener('playtime:changed', listener)
  },
  onGachaProgress: (callback: (progress: import('@shared/types').GachaProgress) => void) => {
    const listener = (_e: unknown, progress: import('@shared/types').GachaProgress): void =>
      callback(progress)
    ipcRenderer.on('gacha:progress', listener)
    return () => ipcRenderer.removeListener('gacha:progress', listener)
  },
  onGachaChanged: (callback: (appId: string | null) => void) => {
    const listener = (_e: unknown, appId: string | null): void => callback(appId)
    ipcRenderer.on('gacha:changed', listener)
    return () => ipcRenderer.removeListener('gacha:changed', listener)
  },
  onGameHistoryProgress: (callback: (progress: GameHistoryProgress) => void) => {
    const listener = (_e: unknown, progress: GameHistoryProgress): void => callback(progress)
    ipcRenderer.on('gameHistory:progress', listener)
    return () => ipcRenderer.removeListener('gameHistory:progress', listener)
  },
  onWindowMaximized: (callback: (maximized: boolean) => void) => {
    const listener = (_e: unknown, maximized: boolean): void => callback(maximized)
    ipcRenderer.on('window:maximized', listener)
    return () => ipcRenderer.removeListener('window:maximized', listener)
  },
  onWindowShown: (callback: () => void) => {
    const listener = (): void => callback()
    ipcRenderer.on('window:shown', listener)
    return () => ipcRenderer.removeListener('window:shown', listener)
  },
  onShutdownFailed: (callback: (message: string) => void) => {
    const listener = (_e: unknown, message: string): void => callback(message)
    ipcRenderer.on('app:shutdownFailed', listener)
    return () => ipcRenderer.removeListener('app:shutdownFailed', listener)
  },
  onLauncherChanged: (callback: () => void) => {
    const listener = (): void => callback()
    ipcRenderer.on('launcher:changed', listener)
    return () => ipcRenderer.removeListener('launcher:changed', listener)
  },
  onUpdateProgress: (callback: (status: import('@shared/types').UpdateStatus) => void) => {
    const listener = (_e: unknown, status: import('@shared/types').UpdateStatus): void =>
      callback(status)
    ipcRenderer.on('update:progress', listener)
    return () => ipcRenderer.removeListener('update:progress', listener)
  },
  onAppUpdateAvailable: (callback: (info: import('@shared/types').AppUpdateInfo) => void) => {
    const listener = (_e: unknown, info: import('@shared/types').AppUpdateInfo): void =>
      callback(info)
    ipcRenderer.on('app-update:available', listener)
    return () => ipcRenderer.removeListener('app-update:available', listener)
  },
  onAppUpdateState: (callback: (state: import('@shared/types').AppUpdateState) => void) => {
    const listener = (_e: unknown, state: import('@shared/types').AppUpdateState): void =>
      callback(state)
    ipcRenderer.on('app-update:state', listener)
    return () => ipcRenderer.removeListener('app-update:state', listener)
  },
  onInstallerProgress: (
    callback: (progress: import('@shared/types').InstallerProgress) => void
  ) => {
    const listener = (
      _e: unknown,
      progress: import('@shared/types').InstallerProgress
    ): void => callback(progress)
    ipcRenderer.on('installer:progress', listener)
    return () => ipcRenderer.removeListener('installer:progress', listener)
  },
  onUninstallerProgress: (callback: (progress: { step: string }) => void) => {
    const listener = (_e: unknown, progress: { step: string }): void => callback(progress)
    ipcRenderer.on('uninstaller:progress', listener)
    return () => ipcRenderer.removeListener('uninstaller:progress', listener)
  },
  onDataDirProgress: (callback: (progress: { step: string }) => void) => {
    const listener = (_e: unknown, progress: { step: string }): void => callback(progress)
    ipcRenderer.on('dataDir:progress', listener)
    return () => ipcRenderer.removeListener('dataDir:progress', listener)
  }
}

contextBridge.exposeInMainWorld('api', api)
