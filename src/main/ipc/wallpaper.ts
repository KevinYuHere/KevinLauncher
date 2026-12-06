import { dialog } from 'electron'
import { handleIpc } from './access'
import { randomUUID } from 'crypto'
import { basename, join } from 'path'
import type { AppEntry, WallpaperModelTask, WallpaperSettings } from '@shared/types'
import { DEFAULT_WALLPAPER_SETTINGS } from '@shared/types'
import { advanceIndex, stepIndex } from '@shared/wallpaper'
import { currentWallpaper, isVideoFile } from '@shared/appEntry'
import { AppStore } from '../services/appStore'
import { applyAutoTheme } from '../services/accent'
import { BgStore } from '../services/background'
import { openViewer } from '../services/viewer'
import { rememberSelectedFiles } from '../services/mediaAccess'
import { notifyAppsChanged } from './context'
import { DEFAULT_PARALLAX, isParallaxSettings, wallpaperParallax, type ParallaxSettings } from '@shared/parallax'
import { getDesktopWallpaper } from './util'
import { prepareWallpaperModel } from '../services/wallpaperModels'
import { saveMedia } from '../services/mediaFiles'
import { validateWallpaperPngLayers } from '../services/wallpaperLayers'

async function changeWallpaper(appId: string, change: (entry: AppEntry) => void | Promise<void>): Promise<AppEntry> {
  const entry = await AppStore.mutateApp(appId, change)
  notifyAppsChanged()
  return entry
}

async function addDesktopWallpaper(entry: AppEntry): Promise<void> {
  const source = await getDesktopWallpaper()
  if (source) {
    entry.wallpapers.push({ id: randomUUID(), file: await BgStore.import(source), name: basename(source) })
  }
}

function selectWallpaper(entry: AppEntry, id: string | undefined, fallback = 0): void {
  const index = entry.wallpapers.findIndex((wallpaper) => wallpaper.id === id)
  entry.wallpaperIndex = index >= 0 ? index : Math.max(0, Math.min(entry.wallpapers.length - 1, fallback))
}

/** Wallpaper lists (add / remove / reorder / rotate) for the picked app. */
export function registerWallpaperIpc(): void {
  handleIpc('wallpaper:model', (_event, task: WallpaperModelTask, gpu: boolean) => prepareWallpaperModel(task, gpu))
  handleIpc('wallpaper:cutout', (_event, appId: string, id: string, layers: Uint8Array[], bottom: boolean, settings?: ParallaxSettings) =>
    changeWallpaper(appId, async entry => {
      const item=entry.wallpapers.find(w=>w.id===id)
      if (!item || isVideoFile(item.file) ||
        typeof bottom !== 'boolean' || (settings !== undefined && !isParallaxSettings(settings))) throw new Error('无法保存壁纸图层')
      const images = validateWallpaperPngLayers(layers)
      const layersOut = item.depth = { ...item.depth, layers:{ ...item.depth?.layers } }
      for (const [i,key] of (['front','back','mask'] as const).entries()) {
        layersOut.layers[key]=await saveMedia(BgStore.bgDir(),randomUUID()+'.png',images[i])
      }
      const base=settings ?? item.depth.settings ?? entry.wallpaperSettings?.parallax ?? DEFAULT_PARALLAX
      item.depth.settings={ ...base,mode:'smart',locks:{...base.locks,bottom:!!bottom} }
      await applyAutoTheme(entry)
    }))
  handleIpc('wallpaper:depth', (_event, appId: string, id: string | null, settings: ParallaxSettings | null) =>
    changeWallpaper(appId, async entry => {
      if (settings !== null && !isParallaxSettings(settings)) throw new Error('视差设置超出可用范围')
      if (id === null) {
        if (settings) entry.wallpaperSettings.parallax = settings
        else delete entry.wallpaperSettings.parallax
      }
      else {
        const item = entry.wallpapers.find(w => w.id === id)
        if (!item) throw new Error('这张壁纸已移除')
        item.depth = { ...item.depth, settings: settings ? wallpaperParallax(item.file, settings) : undefined }
      }
      await applyAutoTheme(entry)
    }))
  handleIpc('wallpaper:layer', async (_event, appId: string, id: string, layer: 'front' | 'back') => {
    if (layer !== 'front' && layer !== 'back') throw new Error('请选择前景或背景')
    const current = (await AppStore.load()).apps.find(app => app.id === appId)?.wallpapers.find(w => w.id === id)
    if (!current || isVideoFile(current.file)) throw new Error('只有静态壁纸可以搭配前景图和背景图')
    const result = await dialog.showOpenDialog({ title: layer === 'front' ? '选择透明前景图' : '选择背景图',
      properties: ['openFile'], filters: [{name:'图片', extensions:['png','jpg','jpeg','webp','avif']}] })
    if (result.canceled || !result.filePaths[0]) return null
    rememberSelectedFiles(result.filePaths)
    return changeWallpaper(appId, async entry => {
      const item = entry.wallpapers.find(w => w.id === id)
      if (!item || isVideoFile(item.file)) throw new Error('请选择静态壁纸')
      item.depth = { ...item.depth, layers: { ...item.depth?.layers, [layer]: await BgStore.import(result.filePaths[0]) } }
      await applyAutoTheme(entry)
    })
  })
  handleIpc('wallpaper:desktop', () => getDesktopWallpaper())

  handleIpc('wallpaper:pick', async () => {
    const result = await dialog.showOpenDialog({
      title: '选择壁纸',
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: '图片或视频',
          extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'mp4', 'webm', 'm4v', 'mov']
        }
      ]
    })
    const paths = result.canceled ? [] : result.filePaths
    rememberSelectedFiles(paths)
    return paths
  })

  handleIpc('wallpaper:add', (_e, appId: string, sourcePath: string) =>
    changeWallpaper(appId, async (entry) => {
      entry.wallpapers.push({ id: randomUUID(), file: await BgStore.import(sourcePath), name: basename(sourcePath) })
      entry.wallpaperIndex = entry.wallpapers.length - 1
      await applyAutoTheme(entry)
    })
  )

  handleIpc('wallpaper:remove', (_e, appId: string, wallpaperId: string) =>
    changeWallpaper(appId, async (entry) => {
      const index = entry.wallpapers.findIndex((wallpaper) => wallpaper.id === wallpaperId)
      if (index < 0) return
      const currentId = currentWallpaper(entry)?.id
      entry.wallpapers.splice(index, 1)
      if (entry.wallpapers.length === 0) await addDesktopWallpaper(entry)
      selectWallpaper(entry, currentId, index - 1)
      await applyAutoTheme(entry)
    })
  )

  handleIpc('wallpaper:select', (_e, appId: string, index: number) =>
    changeWallpaper(appId, async (entry) => {
      selectWallpaper(entry, undefined, index)
      await applyAutoTheme(entry)
    })
  )

  handleIpc('wallpaper:viewer', async (_e, appId: string, index: number) => {
    const store = await AppStore.load()
    const entry = store.apps.find((item) => item.id === appId)
    if (!entry || entry.wallpapers.length === 0) return
    openViewer(entry.wallpapers.map((wallpaper) => join(BgStore.bgDir(), wallpaper.file)), index)
  })

  handleIpc('wallpaper:reorder', async (_e, appId: string, ids: string[]) => {
    const entry = await AppStore.reorderWallpapers(appId, ids)
    notifyAppsChanged()
    return entry
  })

  handleIpc('wallpaper:settings', (_e, appId: string, patch: Partial<WallpaperSettings>) =>
    changeWallpaper(appId, (entry) => {
      const settings = { ...DEFAULT_WALLPAPER_SETTINGS, ...entry.wallpaperSettings, ...patch }
      settings.intervalMinutes = Math.max(1, Math.min(1440, Math.round(settings.intervalMinutes)))
      entry.wallpaperSettings = settings
    })
  )

  handleIpc('wallpaper:step', (_e, appId: string, delta: number) =>
    changeWallpaper(appId, async (entry) => {
      entry.wallpaperIndex = stepIndex(entry.wallpapers.length, entry.wallpaperIndex, delta || 1)
      await applyAutoTheme(entry)
    })
  )

  handleIpc('wallpaper:advance', (_e, appId: string) =>
    changeWallpaper(appId, async (entry) => {
      if (entry.wallpapers.length < 2) return
      entry.wallpaperIndex = advanceIndex(entry.wallpapers.length, entry.wallpaperIndex, entry.wallpaperSettings.strategy)
      await applyAutoTheme(entry)
    })
  )

  handleIpc('wallpaper:reset', (_e, appId: string) =>
    changeWallpaper(appId, async (entry) => {
      entry.wallpapers = []
      await addDesktopWallpaper(entry)
      entry.wallpaperIndex = 0
      await applyAutoTheme(entry)
    })
  )
}
