import { app, BrowserWindow, ClipboardItem, clipboard, Menu, nativeImage, shell } from 'electron'
import { albumItems, mergeAlbum } from '../services/gameArchive'
import { handleIpc } from './access'
import { extname, isAbsolute } from 'path'
import { AppStore, requireApp } from '../services/appStore'
import { collectGalleryImages, IMAGE_EXT } from '../services/gallery'
import {
  applySuggestedScreenshotDirectory,
  suggestScreenshotDirectoryForApp
} from '../services/gameScreenshots'
import { log } from '../services/logger'
import { openViewer, permitsViewerFile, viewerNav } from '../services/viewer'
import {
  isAllowedMediaRead,
  isGalleryMediaFile,
  rememberGalleryDirectory,
  rememberGalleryListing,
  rememberSelectedFiles,
  resolveScreenshotDirectory
} from '../services/mediaAccess'
import { managedMediaRoots } from '../services/mediaRoots'
import { notifyAppsChanged } from './context'

const MAX_VIEWER_PATHS = 5000

type NativeImageType = ReturnType<typeof nativeImage.createFromPath>

/**
 * Copy an image to the system clipboard. Electron 44's clipboard only exposes the
 * W3C-style `write(ClipboardItem[])` (the old `clipboard.writeImage` was removed,
 * and `ClipboardItem` is not a global in the main process), so build a PNG entry
 * from the native image.
 */
async function copyImage(image: NativeImageType): Promise<void> {
  try {
    const blob = new Blob([new Uint8Array(image.toPNG())], { type: 'image/png' })
    await clipboard.write([new ClipboardItem({ 'image/png': blob })])
  } catch (error) {
    log(`gallery: copy image failed (${(error as Error).message})`)
  }
}

export function registerGalleryIpc(): void {
  handleIpc('gallery:list', async (_e, appId: string) => {
    if (typeof appId !== 'string') return []
    const entry = await AppStore.findApp(appId) ?? (await AppStore.archivedApps()).find(a => a.id === appId)
    const saved = entry?.savedPhotos?.length ? albumItems(app.getPath('userData'), entry) : []
    const fallback = (error?: unknown) => {
      rememberGalleryDirectory(appId, null)
      rememberGalleryListing(appId, saved.map(photo => photo.path))
      if (error && !saved.length) throw error
      return saved
    }
    const dir = entry?.screenshotDirectory
    if ((entry?.archivedAt && saved.length) || !dir || typeof dir !== 'string' || !isAbsolute(dir)) return fallback()
    try {
      const directory = await resolveScreenshotDirectory(dir)
      const items = mergeAlbum(await collectGalleryImages(directory), saved)
      rememberGalleryDirectory(appId, directory)
      rememberGalleryListing(appId, items.map(item => item.path))
      return items
    } catch (error) {
      // A failed refresh must revoke access to the old directory and its contents.
      return fallback(error)
    }
  })

  // A manual binding or an older entry can still have no gallery directory.
  // Only the three new games have a known folder, and this query never writes
  // config or reads images. The apply command below re-checks it again.
  handleIpc('gallery:screenshotSuggestion', async (_e, appId: string) => {
    if (typeof appId !== 'string' || appId.length === 0) return null
    const entry = await AppStore.findApp(appId)
    return entry ? suggestScreenshotDirectoryForApp(entry) : null
  })

  handleIpc('gallery:useScreenshotSuggestion', async (_e, appId: string) => {
    if (typeof appId !== 'string' || appId.length === 0) throw new Error('应用无效')
    const result = await AppStore.mutate(async (store) => {
      const entry = requireApp(store, appId)
      const directory = await applySuggestedScreenshotDirectory(entry)
      entry.updatedAt = new Date().toISOString()
      return { entry, directory }
    })
    rememberGalleryDirectory(appId, result.directory)
    notifyAppsChanged()
    log(`gallery: using verified screenshot directory for "${result.entry.name}"`)
    return result.entry
  })

  handleIpc('gallery:openViewer', (_e, paths: string[] | string, index: number) => {
    const list = Array.isArray(paths) ? paths : [String(paths)]
    if (list.length === 0 || list.length > MAX_VIEWER_PATHS ||
        list.some((path) => typeof path !== 'string' || !isGalleryMediaFile(path))) {
      throw new Error('这个文件不在当前图库中，无法打开')
    }
    // Keep the opened collection readable for viewer navigation and its menu
    // even if another gallery listing replaces the registry meanwhile.
    rememberSelectedFiles(list)
    openViewer(list, index)
  })

  // Previous/next image (wraps). Returns the new path; the viewer window updates
  // in place (no reload).
  handleIpc('gallery:viewerNav', (_e, delta: number) => viewerNav(delta))

  handleIpc('gallery:contextMenu', (e, path: string) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win || typeof path !== 'string' || !permitsViewerFile(win, path)) return
    if (!isAllowedMediaRead(path, managedMediaRoots())) return
    const isImage = IMAGE_EXT.has(extname(path).toLowerCase())
    const template = [
      { label: '在文件夹中显示', click: () => shell.showItemInFolder(path) }
    ] as Electron.MenuItemConstructorOptions[]
    // "复制图片" only makes sense for a still image — the wallpaper viewer reuses
    // this menu and a wallpaper may be a video (nativeImage would be empty).
    if (isImage) {
      template.push({
        label: '复制图片',
        click: () => {
          const image = nativeImage.createFromPath(path)
          if (!image.isEmpty()) void copyImage(image)
        }
      })
    }
    Menu.buildFromTemplate(template).popup({ window: win })
  })
}
