import { constants, promises as fs } from 'node:fs'
import { extname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { AppEntry, GalleryItem } from '@shared/types'
import { AppStore, requireApp, type LauncherConfig } from './appStore'
import { collectGalleryImages, GALLERY_LIMIT } from './gallery'
import { requireDiskSpace } from './diskSpace'
import { openMediaDirectory } from './mediaFiles'
import { resolveScreenshotDirectory } from './mediaAccess'

/** App snapshots keep the same identity as their existing play and draw files. */
export function shelve(config: LauncherConfig, id: string, photos?: AppEntry['savedPhotos']) {
  const entry = requireApp(config, id)
  if (photos?.length) entry.savedPhotos = photos
  entry.archivedAt = new Date().toISOString()
  entry.linkedLaunchIds = []
  entry.defaultLinkedLaunchId = null
  config.apps = config.apps.filter(a => a.id !== id)
  if (config.updateQueue) config.updateQueue = config.updateQueue.filter(item => item.appId !== id)
  ;(config.archivedApps ??= []).unshift(entry)
}

export function unshelve(config: LauncherConfig, id: string) {
  const entry = config.archivedApps?.find(a => a.id === id)
  if (!entry) throw new Error('未找到这份游戏档案')
  delete entry.archivedAt
  if (entry.dailyReminder) entry.dailyReminder.since = Date.now()
  config.archivedApps = config.archivedApps!.filter(a => a.id !== id)
  config.apps.push(entry)
}

export function albumItems(root: string, entry: AppEntry): GalleryItem[] {
  return (entry.savedPhotos ?? []).map(({file, name, mtimeMs, size}) =>
    ({ path: join(root, 'bg', file), name, mtimeMs, ctimeMs: mtimeMs, size }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
}

const photoKey = (image: Pick<GalleryItem, 'name' | 'mtimeMs' | 'size'>) =>
  JSON.stringify([image.name, image.mtimeMs, image.size])

/** Keep live paths for duplicate photos so a restored gallery still opens the original. */
export function mergeAlbum(live: GalleryItem[], saved: GalleryItem[]) {
  if (!saved.length) return live
  const current = new Set(live.map(photoKey))
  return [...live, ...saved.filter(photo => !current.has(photoKey(photo)))]
    .sort((a,b) => b.mtimeMs - a.mtimeMs).slice(0, GALLERY_LIMIT)
}

/** Optional copying runs outside the config queue. Originals are never modified. */
export async function archiveApp(root: string, id: string, includePhotos: boolean, ensureIdle?: (id: string) => void) {
  if (!includePhotos) return AppStore.mutate(config => {
    ensureIdle?.(id)
    shelve(config, id)
  })
  ensureIdle?.(id)
  const original = await AppStore.findApp(id)
  if (!original?.screenshotDirectory) throw new Error('截图目录未设置')
  const dir = await resolveScreenshotDirectory(original.screenshotDirectory)
  const images = await collectGalleryImages(dir)
  const target = join(root, 'bg')
  const saved = original.savedPhotos?.slice() ?? []
  const existing = new Set(saved.map(photoKey))
  const selected = images.filter(item => !existing.has(photoKey(item)))
  await requireDiskSpace([{path: target, bytes: selected.reduce((n, image) => n + image.size, 0)}])
  const created: string[] = []
  try {
    await openMediaDirectory(target, true)
    for (const item of selected) {
      const { path, name, size, mtimeMs } = item
      if ((await fs.realpath(path)).toLowerCase() !== path.toLowerCase() || !(await fs.lstat(path)).isFile()) {
        throw new Error('截图位置发生变化，已停止存档')
      }
      const file = randomUUID() + extname(name)
      const dest = join(target, file)
      await fs.copyFile(path, dest, constants.COPYFILE_EXCL)
      created.push(dest)
      if ((await fs.stat(dest)).size !== size) throw new Error('截图未完整复制，已停止存档')
      saved.push({ file, name, mtimeMs, size })
    }
    await AppStore.mutate(config => {
      ensureIdle?.(id)
      if (requireApp(config, id).screenshotDirectory !== original.screenshotDirectory) {
        throw new Error('图库目录已更改，请重新存档')
      }
      shelve(config, id, saved)
    })
  } catch (error) {
    for (const file of created) await fs.unlink(file).catch(() => {})
    throw error
  }
}
