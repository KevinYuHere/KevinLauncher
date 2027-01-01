import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { isFileSystemRoot, lstatOrNull } from '../services/directoryPath'
import type { HardLinkService } from '../services/hardLinkService'
import { log } from '../services/logger'
import { allowGameFileWrite } from '../services/writableGameFile'
import { gamePath, requirePlainGamePath } from './hoyoFiles'

export async function removeGameFile(dir: string, path: string, links?: HardLinkService): Promise<void> {
  await requirePlainGamePath(dir, path)
  await allowGameFileWrite(path)
  await fs.rm(path, { force: true })
  links?.deleteFile(path)
}

export async function removeOutdatedFiles(dir: string, names: Iterable<string>, links?: HardLinkService): Promise<void> {
  try {
    for (const name of names) await removeGameFile(dir, gamePath(dir, name), links)
  } catch (error) {
    log('清理过期游戏文件失败', error)
  }
}

/** Run after a successful CHUNK or LDIFF update, before the repair step. */
export async function clearSophonCaches(dir: string, links: Pick<HardLinkService, 'deleteFolder'>): Promise<void> {
  if (isFileSystemRoot(dir)) throw new Error('游戏安装目录不能是磁盘根目录')
  for (const name of ['chunk', 'ldiff']) {
    try {
      const path = gamePath(dir, name)
      const entry = await lstatOrNull(path)
      if (!entry?.isDirectory() || entry.isSymbolicLink()) continue
      await requirePlainGamePath(dir, path)
      await fs.rm(path, { recursive: true })
      links.deleteFolder(path)
    } catch (error) {
      log(`清理游戏缓存目录 ${name} 失败`, error)
    }
  }
  // Older launchers kept a reference list for these two directories.
  try {
    await removeGameFile(dir, gamePath(dir, '.kevin-launcher-update/sophon-cache.json'))
  } catch (error) { log('清理旧预下载缓存索引失败', error) }
}

/** Finish the selected installation only. Never follow a directory junction. */
export async function cleanHoYoTempFiles(dir: string, signal: AbortSignal): Promise<void> {
  if (isFileSystemRoot(dir)) throw new Error('游戏安装目录不能是磁盘根目录')
  const folders = [dir]
  while (folders.length) {
    signal.throwIfAborted()
    const folder = folders.pop()!
    if (folder !== dir) await requirePlainGamePath(dir, folder)
    for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue
      const path = join(folder, entry.name)
      if (entry.isDirectory()) folders.push(path)
      else if (entry.isFile() && /[._]tmp$/i.test(entry.name)) {
        signal.throwIfAborted()
        try { await removeGameFile(dir, path) }
        catch (error) { log('清理游戏临时文件失败', error) }
      }
    }
  }
}
