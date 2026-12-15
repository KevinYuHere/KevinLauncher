import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { lstat, mkdir, readFile, rename, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { sha256File } from '../src/main/services/hash.ts'

async function valid(path, asset) {
  const info = await lstat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  return !!info?.isFile() && info.size === asset.size && await sha256File(path) === asset.sha256
}

async function fetchAsset(asset, path) {
  const temporary = path + '.' + randomUUID() + '.part'
  const chunkSize = 8 * 1024 * 1024
  let offset = 0
  try {
    while (offset < asset.size) {
      const end = Math.min(offset + chunkSize, asset.size) - 1
      const url = new URL(asset.url)
      url.searchParams.set('part', String(offset))
      const response = await fetch(url, {headers:{Range:'bytes='+offset+'-'+end, 'Accept-Encoding':'identity'},
        signal:AbortSignal.timeout(180_000)})
      const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') ?? '')
      const partial = response.status === 206 && match && Number(match[1]) === offset &&
        Number(match[3]) === asset.size && Number(match[2]) >= offset && Number(match[2]) < asset.size
      if (!partial && !(offset === 0 && response.status === 200)) {
        await response.body?.cancel()
        throw Error('下载返回无效的范围或状态 '+response.status)
      }
      const expected = partial ? Number(match[2])+1 : asset.size
      await pipeline(Readable.fromWeb(response.body), createWriteStream(temporary,{flags:offset ? 'a' : 'wx'}))
      offset = (await lstat(temporary)).size
      if (offset !== expected) throw Error('模型下载大小与清单不符')
    }
    if (!await valid(temporary, asset)) throw Error('模型文件校验不符')
    await rename(temporary, path)
  } finally { await rm(temporary, {force:true}) }
}

// Called by the packager. The installed application only reads and verifies these files.
export async function ensureWallpaperModelAssets(root, {download = false} = {}) {
  const folder = join(root,'resources','wallpaper-models')
  const assets = JSON.parse(await readFile(join(root,'src','shared','wallpaperModelAssets.json'),'utf8'))
  if (download) await mkdir(folder, {recursive:true})
  for (const [name, asset] of Object.entries(assets)) {
    const path = join(folder,name)
    if (await valid(path, asset)) continue
    if (asset.source === 'repository') {
      throw Error('仓库内置模型缺失或校验失败，请从同一版本源码恢复 resources/wallpaper-models/'+name)
    }
    if (!download) throw Error('缺少或损坏的安装资源：'+name)
    for (let attempt=0; ; attempt++) {
      try { await fetchAsset(asset,path); break }
      catch (error) {
        if (attempt >= 2) throw Error('未能准备 '+name,{cause:error})
        await delay(500*(attempt+1))
      }
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root=join(dirname(fileURLToPath(import.meta.url)),'..')
  await ensureWallpaperModelAssets(root,{download:!process.argv.includes('--verify')})
}
