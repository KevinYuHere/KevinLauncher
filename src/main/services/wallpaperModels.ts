import { app } from 'electron'
import { promises as fs, type Stats } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import type { WallpaperModelTask } from '@shared/types'
import { wallpaperModelFiles } from '@shared/wallpaper'
import manifest from '@shared/wallpaperModelAssets.json'
import { sha256File } from './hash'
import { openMediaDirectory } from './mediaFiles'

const assets = new Map(Object.entries(manifest))
const verified = new Map<string, { stamp: string; done: Promise<void> }>()
const stamp = (info: Stats) => [info.dev, info.ino, info.size, info.ctimeMs, info.mtimeMs].join('/')
const resourceMessage = '壁纸处理组件缺失或损坏。请运行当前版本的完整安装包修复。'

function resourceRoot(): string {
  return app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources')
}

function required(task: WallpaperModelTask, gpu: boolean): string[] {
  if ((task !== 'subject' && task !== 'fill') || typeof gpu !== 'boolean') throw new Error('未知的壁纸处理方式')
  const stem = 'ort-wasm-simd-threaded' + (gpu ? '.asyncify' : '')
  return [wallpaperModelFiles[task],
    gpu ? 'ort.webgpu.min.mjs' : 'ort.wasm.min.mjs', stem + '.mjs', stem + '.wasm']
}

async function checkFile(folder: string, name: string): Promise<string> {
  const spec = assets.get(name)!
  const path = join(folder, name)
  const info = await fs.lstat(path)
  if (!info.isFile() || info.size !== spec.size) throw new Error(resourceMessage)
  const signature = stamp(info)
  const ongoing = verified.get(path)
  if (ongoing?.stamp === signature) {
    await ongoing.done
    return signature
  }
  const done = sha256File(path).then(async digest => {
    if (digest !== spec.sha256 || stamp(await fs.lstat(path)) !== signature) throw new Error(resourceMessage)
  })
  verified.set(path, {stamp:signature,done})
  try { await done }
  catch (error) {
    if (verified.get(path)?.done === done) verified.delete(path)
    throw error
  }
  return signature
}

async function checkSet(resourcesPath: string, names: Iterable<string>): Promise<void> {
  const folder = join(resourcesPath, 'wallpaper-models')
  try {
    await openMediaDirectory(folder)
    await Promise.all(Array.from(names, name => checkFile(folder, name)))
  } catch (cause) { throw new Error(resourceMessage, {cause}) }
}

export function validateWallpaperHost(resourcesPath: string): Promise<void> {
  return checkSet(resourcesPath, assets.keys())
}

export function prepareWallpaperModel(task: WallpaperModelTask, gpu: boolean): Promise<void> {
  return checkSet(resourceRoot(), required(task, gpu))
}

export async function serveWallpaperModel(name: string): Promise<Response> {
  const spec = assets.get(name)
  if (!spec) return new Response(null, {status:404})
  try {
    const folder = join(resourceRoot(), 'wallpaper-models')
    await openMediaDirectory(folder)
    const signature = await checkFile(folder, name)
    const handle = await fs.open(join(folder, name), 'r')
    try {
      if (stamp(await handle.stat()) !== signature) throw new Error(resourceMessage)
      const mime = name.endsWith('.mjs') ? 'text/javascript' : name.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream'
      return new Response(Readable.toWeb(handle.createReadStream()) as ReadableStream<Uint8Array<ArrayBuffer>>, {headers:{
        'Content-Type': mime, 'Content-Length': String(spec.size), 'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'
      }})
    } catch (error) { await handle.close(); throw error }
  } catch { return new Response(resourceMessage, {status:409}) }
}
