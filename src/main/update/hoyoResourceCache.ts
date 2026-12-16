import { promises as fs } from 'fs'
import { dirname } from 'node:path'
import { md5File } from '../services/hash'
import { stagedWrites } from '../services/diskSpace'
import type { HardLinkService } from '../services/hardLinkService'
import { downloadGameFile } from './hoyoNetwork'
import { requirePlainGamePath } from './hoyoFiles'
import { temporaryGameFile } from './hoyoTemp'

export type CacheFileVerifier = (file: string, signal: AbortSignal) => Promise<boolean>

export async function cacheHoYoResource(root: string, path: string, url: string, size: number, md5: string, links: HardLinkService | undefined, signal: AbortSignal,
  report?: (bytes: number) => void, work?: string, verify?: CacheFileVerifier,
  withSpace = stagedWrites(root, !!work)): Promise<boolean> {
  await requirePlainGamePath(root, path)
  const matches = async (file: string, existing: boolean): Promise<boolean> => {
    try {
      const stat = await fs.stat(file)
      if (!stat.isFile() || stat.size !== size) return false
      if (md5) return await md5File(file, signal, size) === md5.toLowerCase()
      if (verify) return await verify(file, signal)
      // Without a digest an existing file is not evidence of reuse. A freshly
      // downloaded file can at least be required to have the advertised size.
      return !existing
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    }
  }
  if (links && md5 && await links.tryLink(path, size, md5, signal)) return true
  const published = !await matches(path, true)
  if (published) {
    const tmp = work ? temporaryGameFile(root, work, 'cache-downloads', path) : path + '.tmp'
    await requirePlainGamePath(root, tmp)
    // With neither a digest nor a verifier, a stale temporary file of the right
    // size would pass as this download. Discard only this task's temp file; the
    // published target stays untouched until the new file is ready.
    if (!md5 && !verify) await fs.rm(tmp, { force: true })
    const have = work ? (await fs.stat(tmp).catch(() => undefined))?.size ?? 0 : 0
    await withSpace(have > size ? size : size - have, () =>
      downloadGameFile({ path: tmp, url, size, signal, onProgress: report }))
    if (!await matches(tmp, false)) {
      await fs.rm(tmp, { force: true })
      throw new Error('资源校验失败：' + path)
    }
    await fs.mkdir(dirname(path), { recursive: true })
    await fs.rename(tmp, path)
  }
  if (md5) void links?.insert(path, size, md5)
  return published
}
