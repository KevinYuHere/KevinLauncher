import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { isVideoFile } from '@shared/appEntry'
import { DEFAULT_PARALLAX, type ParallaxLayers, type ParallaxSettings } from '@shared/parallax'
import { UPGRADE_MIGRATION_MAX_ATTEMPTS, type UpgradeMigrationTask } from '@shared/upgradeMigration'
import { AppStore, type LauncherConfig } from './appStore'
import { BgStore } from './background'
import { saveMedia } from './mediaFiles'

async function isRegularFile(path: string): Promise<boolean> {
  try {
    return (await fs.lstat(path)).isFile()
  } catch {
    return false
  }
}

function videoSettings(entry: LauncherConfig['apps'][number], item: { depth?: { settings?: ParallaxSettings } }): ParallaxSettings {
  const base = item.depth?.settings ?? entry.wallpaperSettings?.parallax ?? DEFAULT_PARALLAX
  return { ...base, mode: 'single' }
}

function smartSettings(entry: LauncherConfig['apps'][number], item: { depth?: { settings?: ParallaxSettings } }): ParallaxSettings {
  const base = item.depth?.settings ?? entry.wallpaperSettings?.parallax ?? DEFAULT_PARALLAX
  return { ...base, mode: 'smart' }
}

type WallpaperConfig = LauncherConfig['apps'][number]['wallpapers'][number]

function singleSettings(entry: LauncherConfig['apps'][number], item: { depth?: { settings?: ParallaxSettings } }): ParallaxSettings {
  const base = item.depth?.settings ?? entry.wallpaperSettings?.parallax ?? DEFAULT_PARALLAX
  return { ...base, mode: 'single' }
}

/** One-layer depth means the source image alone; stale/incomplete layers must not survive. */
export function applySingleDepth(entry: LauncherConfig['apps'][number], item: WallpaperConfig): void {
  const depth = { ...item.depth, settings: singleSettings(entry, item) }
  delete depth.layers
  item.depth = depth
}

async function canReuseLayers(item: { depth?: { layers?: ParallaxLayers } }): Promise<boolean> {
  const layers = item.depth?.layers
  if (!layers?.front || !layers.back || !layers.mask) return false
  const names = [layers.front, layers.back, layers.mask]
  if (new Set(names).size !== 3) return false
  // The cutout workbench writes three PNGs of one size. An imported foreground
  // and background alone do not prove a completed segmentation/inpaint pass.
  let dimensions: string | undefined
  for (const name of names) {
    const path = join(BgStore.bgDir(), name)
    if (!await isRegularFile(path)) return false
    const handle = await fs.open(path, 'r')
    try {
      const size = (await handle.stat()).size
      if (size < 45 || size > 64 * 1024 * 1024) return false
      const header = Buffer.alloc(24), end = Buffer.alloc(12)
      await handle.read(header, 0, header.length, 0)
      await handle.read(end, 0, end.length, size - end.length)
      const width = header.readUInt32BE(16), height = header.readUInt32BE(20)
      if (header.subarray(0, 16).toString('hex') !== '89504e470d0a1a0a0000000d49484452' ||
          end.toString('hex') !== '0000000049454e44ae426082' || !width || !height ||
          width > 8192 || height > 8192 || width * height > 16 * 1024 * 1024 ||
          dimensions && dimensions !== width + 'x' + height) return false
      dimensions = width + 'x' + height
    } finally {
      await handle.close()
    }
  }
  return true
}

export async function buildWallpaperTasks(config: LauncherConfig): Promise<UpgradeMigrationTask[]> {
  const tasks: UpgradeMigrationTask[] = []
  for (const entry of config.apps) {
    for (const item of entry.wallpapers) {
      const kind = isVideoFile(item.file) ? 'video' : 'image'
      const task: UpgradeMigrationTask = {
        id: randomUUID(),
        appId: entry.id,
        appName: entry.name,
        wallpaperId: item.id,
        wallpaperName: item.name || item.file,
        file: item.file,
        kind,
        local: kind === 'video',
        outcome: 'pending',
        attempts: 0,
        error: null,
        completedAt: null
      }
      if (!(await isRegularFile(join(BgStore.bgDir(), item.file)))) {
        task.outcome = 'failed'
        task.attempts = UPGRADE_MIGRATION_MAX_ATTEMPTS
        task.error = '壁纸文件不存在，已跳过'
      } else if (kind === 'image') {
        task.local = await canReuseLayers(item)
      }
      tasks.push(task)
    }
  }
  return tasks
}

/**
 * Mark items done when a crash happened after their config write but before
 * the journal write. This makes replay idempotent without reprocessing images.
 */
export async function reconcileWallpapers(
  tasks: UpgradeMigrationTask[],
  config: LauncherConfig
): Promise<boolean> {
  let changed = false
  const at = new Date().toISOString()
  for (const task of tasks) {
    if (task.outcome === 'done' || task.outcome === 'skipped') continue
    const entry = config.apps.find((item) => item.id === task.appId)
    const item = entry?.wallpapers.find((wallpaper) => wallpaper.id === task.wallpaperId)
    if (!entry || !item || item.file !== task.file) {
      if (task.outcome !== 'failed') {
        task.outcome = 'failed'
        task.attempts = UPGRADE_MIGRATION_MAX_ATTEMPTS
        task.error = '壁纸已移除，已跳过'
        changed = true
      }
      continue
    }
    if (task.local) continue
    if (task.kind === 'video') {
      if (item.depth?.settings?.mode === 'single') {
        task.outcome = 'done'
        task.error = null
        task.completedAt = at
        changed = true
      }
      continue
    }
    if (item.depth?.settings?.mode === 'smart' && await canReuseLayers(item)) {
      task.outcome = 'done'
      task.error = null
      task.completedAt = at
      changed = true
    }
  }
  return changed
}

/**
 * Apply videos ('single') and already usable layer pairs ('smart') without
 * touching the original images, the list order, HUD metrics or unrelated
 * preferences.
 */
export async function applyLocalWallpapers(tasks: UpgradeMigrationTask[]): Promise<void> {
  const pending = tasks.filter((task) => task.outcome === 'pending' && task.local)
  if (!pending.length) return
  const applied: UpgradeMigrationTask[] = []
  const unusable: UpgradeMigrationTask[] = []
  const missing: UpgradeMigrationTask[] = []
  await AppStore.mutate(async (draft) => {
    for (const task of pending) {
      const entry = draft.apps.find((item) => item.id === task.appId)
      const item = entry?.wallpapers.find((wallpaper) => wallpaper.id === task.wallpaperId)
      if (!entry || !item || item.file !== task.file) {
        missing.push(task)
        continue
      }
      if (task.kind === 'video') {
        item.depth = { ...item.depth, settings: videoSettings(entry, item) }
        applied.push(task)
        continue
      }
      if (await canReuseLayers(item)) {
        item.depth = { ...item.depth, settings: smartSettings(entry, item) }
        applied.push(task)
      } else {
        unusable.push(task)
      }
    }
  })
  const at = new Date().toISOString()
  for (const task of applied) {
    task.outcome = 'done'
    task.error = null
    task.completedAt = at
  }
  for (const task of unusable) task.local = false
  for (const task of missing) {
    task.outcome = 'failed'
    task.attempts = UPGRADE_MIGRATION_MAX_ATTEMPTS
    task.error = '壁纸已移除，已跳过'
  }
}

/**
 * Settle a durable no-cutout decision. The journal records the reason before
 * the config write, so this recovers a crash between those two commits without
 * decoding the image or running the model again.
 */
export async function applySingleDecisions(tasks: UpgradeMigrationTask[]): Promise<boolean> {
  const pending = tasks.filter(
    (task) => task.singleReason && task.outcome !== 'done' && task.outcome !== 'skipped'
  )
  if (!pending.length) return false
  const applied: UpgradeMigrationTask[] = []
  const missing: UpgradeMigrationTask[] = []
  await AppStore.mutate(async (draft) => {
    for (const task of pending) {
      const entry = draft.apps.find((item) => item.id === task.appId)
      const item = entry?.wallpapers.find((wallpaper) => wallpaper.id === task.wallpaperId)
      if (!entry || !item || item.file !== task.file || isVideoFile(item.file)) {
        missing.push(task)
        continue
      }
      applySingleDepth(entry, item)
      applied.push(task)
    }
  })
  const at = new Date().toISOString()
  for (const task of applied) {
    task.outcome = 'done'
    task.error = null
    task.completedAt = at
  }
  for (const task of missing) {
    task.outcome = 'failed'
    task.attempts = UPGRADE_MIGRATION_MAX_ATTEMPTS
    task.error = '壁纸已移除，已跳过'
  }
  return applied.length > 0 || missing.length > 0
}

export async function persistWallpaperSingle(task: UpgradeMigrationTask): Promise<void> {
  await AppStore.mutate(async (draft) => {
    const entry = draft.apps.find((item) => item.id === task.appId)
    const item = entry?.wallpapers.find((wallpaper) => wallpaper.id === task.wallpaperId)
    if (!entry || !item || item.file !== task.file) throw new Error('壁纸已移除或替换')
    if (isVideoFile(item.file)) throw new Error('视频壁纸不能使用单层主体结果')
    applySingleDepth(entry, item)
  })
}

export async function persistWallpaperLayers(task: UpgradeMigrationTask, buffers: Buffer[], bottom: boolean): Promise<void> {
  const names = buffers.map(() => randomUUID() + '.png')
  await AppStore.mutate(async (draft) => {
    const entry = draft.apps.find((item) => item.id === task.appId)
    const item = entry?.wallpapers.find((wallpaper) => wallpaper.id === task.wallpaperId)
    if (!entry || !item || item.file !== task.file) throw new Error('壁纸已移除或替换')
    if (isVideoFile(item.file)) throw new Error('视频壁纸不能生成双层图层')
    const base = item.depth?.settings ?? entry.wallpaperSettings?.parallax ?? DEFAULT_PARALLAX
    item.depth = {
      ...item.depth,
      layers: { front: names[0], back: names[1], mask: names[2] },
      settings: { ...base, mode: 'smart', locks: { ...base.locks, bottom } }
    }
    // AppStore can now collect every new file on a partial write failure.
    for (let index = 0; index < buffers.length; index++)
      await saveMedia(BgStore.bgDir(), names[index], buffers[index])
  })
}
