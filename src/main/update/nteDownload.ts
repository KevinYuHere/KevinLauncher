import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import type { Stats } from 'node:fs'
import { createReadStream } from 'node:fs'
import { get as httpGet, type IncomingMessage } from 'node:http'
import { get as httpsGet } from 'node:https'
import { dirname } from 'node:path'
import { downloadFile } from '../services/downloader'
import { md5File } from '../services/hash'
import {
  ensureNteDirectory,
  markNteCacheVerified,
  nteCachePath,
  NTE_CACHE_DIR,
  type NteCacheStatus
} from './nteInstall'
import { nteFileUrl, type NteBlock, type NteFileEntry, type NteManifest } from './nteProtocol'

export interface NteDownloadProgress {
  /** Fully verified cache bytes (not network-only; resumed bytes count). */
  completed: number
  total: number
}

export interface RangeOptions {
  signal: AbortSignal
  timeoutMs?: number
  onProgress?: (done: number, total: number) => void
  /**
   * Full size of the remote source file, used as the Content-Range total.
   * Required for a partial range; a whole-source range may omit it.
   */
  archiveSize?: number
}

function fail(reason: string): never {
  throw new Error(reason)
}

function numberHeader(value: string | undefined): number | null {
  if (!value || !/^\d+$/.test(value)) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : null
}

async function lstatOrNull(path: string): Promise<Stats | null> {
  try {
    return await fs.lstat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

async function hashRange(path: string, start: number, end: number, signal: AbortSignal): Promise<string> {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) fail('校验范围无效')
  return new Promise((resolve, reject) => {
    const digest = createHash('md5')
    const stream = createReadStream(path, { start, end: end - 1, signal })
    stream.on('data', (chunk) => digest.update(chunk))
    stream.on('end', () => resolve(digest.digest('hex')))
    stream.on('error', reject)
  })
}

async function responseFor(
  url: URL,
  start: number,
  end: number,
  signal: AbortSignal,
  timeoutMs: number,
  redirects = 0
): Promise<IncomingMessage> {
  signal.throwIfAborted()
  if (!['http:', 'https:'].includes(url.protocol) || redirects > 5) {
    throw new Error('下载地址或重定向无效')
  }
  const get = url.protocol === 'https:' ? httpsGet : httpGet
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const request = get(url, { headers: { Range: `bytes=${start}-${end}` }, signal }, (incoming) => {
      clearTimeout(timer)
      resolve(incoming)
    })
    const timer = setTimeout(() => request.destroy(new Error('等待下载响应超时')), timeoutMs)
    request.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
  })
  const status = response.statusCode ?? 0
  if ([301, 302, 303, 307, 308].includes(status)) {
    response.destroy()
    const location = response.headers.location
    if (!location) throw new Error('下载重定向缺少目标地址')
    return responseFor(new URL(location, url), start, end, signal, timeoutMs, redirects + 1)
  }
  response.setTimeout(timeoutMs, () => response.destroy(new Error('下载响应体停止传输')))
  return response
}

function validateRange(
  response: IncomingMessage,
  requestedStart: number,
  requestedEnd: number,
  archiveSize: number
): void {
  if (requestedStart < 0 || requestedEnd < requestedStart || requestedEnd >= archiveSize) {
    throw new Error('下载响应范围与官方清单不符')
  }
  const status = response.statusCode ?? 0
  if (status === 200 && requestedStart === 0 && requestedEnd === archiveSize - 1) {
    if (numberHeader(response.headers['content-length']) !== archiveSize) {
      throw new Error('下载响应长度与官方清单不符')
    }
    return
  }
  if (status === 416) throw new Error('服务端拒绝下载范围')
  if (status !== 206) throw new Error(`下载失败：HTTP ${status || 'unknown'}`)
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers['content-range'] ?? '')
  const first = numberHeader(match?.[1])
  const last = numberHeader(match?.[2])
  const total = numberHeader(match?.[3])
  if (first !== requestedStart || last !== requestedEnd || total !== archiveSize) {
    throw new Error('下载响应范围与官方清单不符')
  }
  const length = numberHeader(response.headers['content-length'])
  if (length !== requestedEnd - requestedStart + 1) {
    throw new Error('下载响应长度与请求范围不符')
  }
}

async function preparePart(
  part: string,
  identity: string,
  expectedSize: number,
  expectedIdentity: string
): Promise<void> {
  const existing = await lstatOrNull(part)
  if (existing) {
    if (existing.isSymbolicLink() || !existing.isFile()) fail('更新缓存分片不是普通文件')
    if (existing.size > expectedSize) {
      await fs.rm(part, { force: true })
      await fs.rm(identity, { force: true })
      return
    }
  }
  const marker = await lstatOrNull(identity)
  if (marker) {
    if (marker.isSymbolicLink() || !marker.isFile()) fail('更新缓存标记不是普通文件')
    const value = await fs.readFile(identity, 'utf8').catch(() => '')
    if (value !== expectedIdentity) {
      await fs.rm(part, { force: true })
      await fs.rm(identity, { force: true })
    }
  } else if (existing) {
    await fs.rm(part, { force: true })
  }
  await fs.writeFile(identity, expectedIdentity)
}

/**
 * Download a byte range into `dest`. `options.archiveSize` is the full size of
 * the remote source file (e.g. the whole Pak), not `offset + size`; the official
 * server reports it as the total in Content-Range, so partial ranges without it
 * are rejected instead of trusting a guessed total. The `.part` prefix survives
 * cancellation, and every finished file is checked against the official MD5
 * before rename.
 */
export async function downloadNteRange(
  url: string,
  dest: string,
  offset: number,
  size: number,
  expectedMd5: string,
  options: RangeOptions
): Promise<void> {
  const { signal } = options
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(size) || size < 0) {
    fail('下载范围无效')
  }
  if (offset > 0 && options.archiveSize === undefined) fail('下载范围缺少归档总大小')
  const archiveSize = options.archiveSize ?? size
  if (!Number.isSafeInteger(archiveSize) || archiveSize <= 0 ||
      size > archiveSize || offset > archiveSize - size) {
    fail('下载范围无效')
  }
  if (!/^[a-f0-9]{32}$/i.test(expectedMd5)) fail('下载文件 MD5 无效')
  await fs.mkdir(dirname(dest), { recursive: true })
  const part = dest + '.part'
  const identityPath = part + '.identity'
  const identity = `${url}#${offset}:${size}:${archiveSize}:${expectedMd5.toLowerCase()}`
  await preparePart(part, identityPath, size, identity)
  let existing = (await lstatOrNull(part))?.size ?? 0
  if (existing > size) {
    await fs.rm(part, { force: true })
    existing = 0
  }
  if (existing === size) {
    if ((await md5File(part, signal)).toLowerCase() === expectedMd5.toLowerCase()) {
      signal.throwIfAborted()
      const destination = await lstatOrNull(dest)
      if (destination?.isSymbolicLink() || (destination && !destination.isFile())) {
        fail('更新缓存被链接或不是普通文件')
      }
      await fs.rename(part, dest)
      await fs.rm(identityPath, { force: true })
      options.onProgress?.(size, size)
      return
    }
    await fs.rm(part, { force: true })
    existing = 0
  }
  options.onProgress?.(existing, size)
  if (size === 0) {
    await fs.writeFile(part, '')
    existing = 0
  }
  while (existing < size) {
    signal.throwIfAborted()
    const requestStart = offset + existing
    const requestEnd = offset + size - 1
    const response = await responseFor(
      new URL(url),
      requestStart,
      requestEnd,
      signal,
      options.timeoutMs ?? 30_000
    )
    try {
      validateRange(response, requestStart, requestEnd, archiveSize)
      const handle = await fs.open(part, 'a')
      try {
        for await (const chunk of response) {
          signal.throwIfAborted()
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
          if (existing + buffer.length > size) throw new Error('下载数据超过官方清单范围')
          await handle.write(buffer)
          existing += buffer.length
          options.onProgress?.(existing, size)
        }
      } finally {
        await handle.close()
      }
    } catch (error) {
      response.destroy()
      throw error
    }
    if (existing < size) throw new Error('下载提前结束，已保留续传数据')
  }
  if ((await md5File(part, signal)).toLowerCase() !== expectedMd5.toLowerCase()) {
    await fs.rm(part, { force: true })
    await fs.rm(identityPath, { force: true })
    fail('文件校验失败（MD5 不匹配）')
  }
  signal.throwIfAborted()
  await fs.rename(part, dest)
  await fs.rm(identityPath, { force: true })
  options.onProgress?.(size, size)
}

/** Download a complete resource with the shared resume/verify downloader. */
export async function downloadNteWhole(
  url: string,
  dest: string,
  size: number,
  expectedMd5: string,
  options: RangeOptions
): Promise<void> {
  const { signal } = options
  await fs.mkdir(dirname(dest), { recursive: true })
  const existing = await lstatOrNull(dest)
  if (existing?.isSymbolicLink()) fail('更新缓存被链接或不是普通文件')
  if (existing && !existing.isFile()) fail('更新缓存不是普通文件')
  if (existing && existing.size === size) {
    if ((await md5File(dest, signal)).toLowerCase() === expectedMd5.toLowerCase()) {
      options.onProgress?.(size, size)
      return
    }
  }
  if (existing) await fs.rm(dest, { force: true })
  if (size === 0) {
    await fs.writeFile(dest, '')
    if ((await md5File(dest, signal)).toLowerCase() !== expectedMd5.toLowerCase()) {
      await fs.rm(dest, { force: true })
      fail('文件校验失败（MD5 不匹配）')
    }
    options.onProgress?.(0, 0)
    return
  }
  await downloadFile({
    url,
    dest,
    expectedSize: size,
    expectedMd5,
    signal,
    onProgress: (downloaded, total) => options.onProgress?.(downloaded, total || size)
  })
}

export async function downloadNteBlocks(
  url: string,
  dest: string,
  entry: NteFileEntry,
  blocks: NteBlock[],
  options: RangeOptions
): Promise<void> {
  const { signal } = options
  if (blocks.length === 0 || entry.size === 0) {
    await downloadNteWhole(url, dest, entry.size, entry.md5, options)
    return
  }
  await fs.mkdir(dirname(dest), { recursive: true })
  const part = dest + '.part'
  const identityPath = part + '.identity'
  const identity = `blocks:${url}#${entry.md5}:${entry.size}`
  const existingMarker = (await lstatOrNull(identityPath))?.isFile()
    ? await fs.readFile(identityPath, 'utf8').catch(() => '')
    : null
  if (existingMarker !== identity) {
    await fs.rm(part, { force: true })
    await fs.rm(identityPath, { force: true })
  }
  await fs.writeFile(identityPath, identity)
  await fs.writeFile(part, '', { flag: 'a' })
  let partSize = (await lstatOrNull(part))?.size ?? 0
  if (partSize > entry.size) {
    await fs.rm(part, { force: true })
    await fs.writeFile(part, '')
    partSize = 0
  }
  for (const block of blocks) {
    signal.throwIfAborted()
    const blockEnd = block.start + block.size
    if (partSize > block.start) {
      if (partSize > blockEnd) {
        await fs.truncate(part, block.start)
        partSize = block.start
      } else if (partSize === blockEnd) {
        if ((await hashRange(part, block.start, blockEnd, signal)).toLowerCase() === block.md5.toLowerCase()) {
          options.onProgress?.(partSize, entry.size)
          continue
        }
        await fs.truncate(part, block.start)
        partSize = block.start
      } else {
        // A partial block can be resumed; the completed block is verified below.
        options.onProgress?.(partSize, entry.size)
      }
    } else if (partSize < block.start) {
      await fs.rm(part, { force: true })
      await fs.rm(identityPath, { force: true })
      fail('分块续传文件不连续')
    }
    let attempts = 0
    for (;;) {
      signal.throwIfAborted()
      const resume = partSize - block.start
      if (resume >= block.size) {
        if ((await hashRange(part, block.start, blockEnd, signal)).toLowerCase() === block.md5.toLowerCase()) break
        await fs.truncate(part, block.start)
        partSize = block.start
      }
      if ((partSize - block.start) < 0) throw new Error('分块续传偏移无效')
      const requestStart = block.start + (partSize - block.start)
      const response = await responseFor(new URL(url), requestStart, blockEnd - 1, signal, options.timeoutMs ?? 30_000)
      try {
        validateRange(response, requestStart, blockEnd - 1, entry.size)
        const handle = await fs.open(part, 'a')
        try {
          for await (const chunk of response) {
            signal.throwIfAborted()
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
            if (partSize + buffer.length > blockEnd) throw new Error('分块数据超过官方清单范围')
            await handle.write(buffer)
            partSize += buffer.length
            options.onProgress?.(partSize, entry.size)
          }
        } finally {
          await handle.close()
        }
      } catch (error) {
        response.destroy()
        throw error
      }
      if (partSize < blockEnd) throw new Error('分块下载提前结束，已保留续传数据')
      if ((await hashRange(part, block.start, blockEnd, signal)).toLowerCase() === block.md5.toLowerCase()) break
      attempts++
      await fs.truncate(part, block.start)
      partSize = block.start
      if (attempts >= 2) {
        await fs.rm(part, { force: true })
        await fs.rm(identityPath, { force: true })
        fail('分块校验失败')
      }
    }
  }
  if (partSize !== entry.size) {
    await fs.truncate(part, entry.size).catch(() => undefined)
  }
  if ((await md5File(part, signal)).toLowerCase() !== entry.md5.toLowerCase()) {
    await fs.rm(part, { force: true })
    await fs.rm(identityPath, { force: true })
    fail('文件校验失败（MD5 不匹配）')
  }
  await fs.rename(part, dest)
  await fs.rm(identityPath, { force: true })
}

/** Ensure one cache entry is present and hash-verified, downloading if needed. */
export async function downloadNteEntry(
  root: string,
  entry: NteFileEntry,
  resourceRoots: readonly string[],
  branch: string,
  signal: AbortSignal,
  onProgress?: (done: number, total: number) => void
): Promise<void> {
  const cache = nteCachePath(root, entry.md5, entry.size)
  await fs.mkdir(dirname(cache), { recursive: true })
  const status: NteCacheStatus = await (async () => {
    const stat = await lstatOrNull(cache)
    if (stat && (stat.isSymbolicLink() || !stat.isFile())) fail('更新缓存被链接或不是普通文件')
    if (stat && stat.size === entry.size) {
      if ((await md5File(cache, signal)).toLowerCase() === entry.md5.toLowerCase()) {
        return { complete: true, partialBytes: entry.size }
      }
      await fs.rm(cache, { force: true })
    } else if (stat) {
      await fs.rm(cache, { force: true })
    }
    const part = await lstatOrNull(cache + '.part')
    if (part && (part.isSymbolicLink() || !part.isFile())) fail('更新缓存分片被链接或不是普通文件')
    return {
      complete: false,
      partialBytes: part && part.size <= entry.size ? part.size : 0
    }
  })()
  if (status.complete) {
    // This path has just hashed the exact-size cache; record that measured pass
    // so the formal commit can consume it without a second full read.
    await markNteCacheVerified(root, entry, signal)
    onProgress?.(entry.size, entry.size)
    return
  }
  onProgress?.(status.partialBytes, entry.size)
  let lastError: unknown = null
  for (const resourceRoot of resourceRoots) {
    signal.throwIfAborted()
    const url = nteFileUrl(resourceRoot, branch, entry)
    try {
      if (entry.source.kind === 'pak') {
        await downloadNteRange(url, cache, entry.source.offset, entry.size, entry.md5, {
          signal,
          onProgress,
          archiveSize: entry.source.pakSize
        })
      } else if (entry.source.blocks.length > 0) {
        await downloadNteBlocks(url, cache, entry, entry.source.blocks, { signal, onProgress })
      } else {
        await downloadNteWhole(url, cache, entry.size, entry.md5, { signal, onProgress })
      }
      await markNteCacheVerified(root, entry, signal)
      onProgress?.(entry.size, entry.size)
      return
    } catch (error) {
      if (signal.aborted) throw signal.reason ?? error
      lastError = error
    }
  }
  throw new Error('无法下载官方资源：' + String((lastError as Error)?.message ?? lastError))
}

/**
 * Download/verify every changed target file into the content cache. Progress is
 * reported as verified cache bytes over the sum of changed file sizes.
 */
export async function downloadNteManifestFiles(
  root: string,
  manifest: NteManifest,
  entries: readonly NteFileEntry[],
  resourceRoots: readonly string[],
  branch: string,
  signal: AbortSignal,
  onProgress?: (progress: NteDownloadProgress) => void
): Promise<void> {
  await ensureNteDirectory(root, NTE_CACHE_DIR)
  // Manifests can point several paths at the same content. The cache and the
  // network transfer are per (MD5,size), so count and verify it once.
  const unique: NteFileEntry[] = []
  const seen = new Set<string>()
  for (const entry of entries) {
    const identity = `${entry.md5.toLowerCase()}.${entry.size}`
    if (seen.has(identity)) continue
    seen.add(identity)
    unique.push(entry)
  }
  const total = unique.reduce((sum, entry) => sum + entry.size, 0)
  let completed = 0
  onProgress?.({ completed, total })
  for (const entry of unique) {
    signal.throwIfAborted()
    const base = completed
    await downloadNteEntry(root, entry, resourceRoots, branch, signal, (done) => {
      onProgress?.({ completed: base + Math.min(done, entry.size), total })
    })
    completed += entry.size
    onProgress?.({ completed, total })
  }
  // The manifest argument keeps this API tied to the authenticated target and
  // makes accidental use of a stale file list a type error at the call site.
  void manifest
}
