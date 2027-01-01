import type { AnnualReport, AppEntry, GalleryItem } from '@shared/types'
import { defaultIconUrl, iconUrl, backgroundUrl, fileUrl, VIDEO_RE } from './media'
import { prepareWallpaperForDisplay } from './wallpaperPrepared'

function localDay(ms: number) {
  const d = new Date(ms)
  return new Date(ms - d.getTimezoneOffset()*60000).toISOString().slice(0,10)
}

export function annualGallery(items: GalleryItem[], year: number, cutoff: string, firstYear = year) {
  const files = [...new Map(items.map(item => [item.path.toLowerCase(),item])).values()]
    .filter(({ mtimeMs }) => {
      if (!(mtimeMs > 0)) return false
      const fileYear = new Date(mtimeMs).getFullYear()
      if (fileYear < firstYear) firstYear = fileYear
      return fileYear === year && localDay(mtimeMs) <= cutoff
    })
    .sort((a,b) => a.mtimeMs-b.mtimeMs)
  const counts = new Map<string,number>()
  for (const file of files) {
    const date = localDay(file.mtimeMs)
    counts.set(date, (counts.get(date) ?? 0)+1)
  }
  const [peak,peakCount] = [...counts].sort((a,b) => b[1]-a[1])[0] ?? []
  const count = Math.min(files.length,6)
  return {
    firstYear, total:files.length, peak, peakCount, bytes:files.reduce((v,f) => v+f.size,0),
    picks:Array.from({length:count},(_,i) => files[Math.floor((i+.5)*files.length/count)])
  }
}

async function videoStill(url: string, signal: AbortSignal) {
  const video = document.createElement('video')
  video.crossOrigin = 'anonymous'
  video.muted = true
  video.preload = 'auto'
  const load = AbortSignal.any([signal,AbortSignal.timeout(8000)])
  try {
    await new Promise<void>((resolve,reject) => {
      video.onloadeddata = () => resolve()
      video.onerror = reject
      load.addEventListener('abort', () => reject(load.reason), {once:true})
      video.src = url
    })
    return await createImageBitmap(video)
  } finally {
    video.removeAttribute('src')
    video.load()
  }
}

export async function bitmap(url: string, wall: boolean, signal: AbortSignal) {
  signal.throwIfAborted()
  if (wall && VIDEO_RE.test(url)) return videoStill(url,signal)
  const prepared = wall ? await prepareWallpaperForDisplay(url,1920,1080,1,signal).catch(() => null) : null
  prepared?.retain()
  try {
    const response = await fetch(prepared?.url ?? url, {signal})
    if (!response.ok) throw new Error('无法读取图片')
    return await createImageBitmap(await response.blob())
  } finally {
    prepared?.release()
  }
}

// Keep the iframe entirely local. Only resized, metadata-free pixels cross its boundary.
async function picture(url: string, kind: 'icon' | 'photo' | 'wall', signal: AbortSignal) {
  const image = await bitmap(url,kind === 'wall',signal)
  try {
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')!
    const {width:w, height:h} = image
    const sw = kind === 'photo' ? Math.min(w*.80,h*.74*16/9) : w
    const sh = kind === 'photo' ? sw*9/16 : h
    const target = kind === 'photo' ? 1160 : kind === 'icon' ? 192 : 1920
    const scale = Math.min(1,target/Math.max(sw,sh))
    canvas.width = Math.max(1,Math.round(sw*scale))
    canvas.height = Math.max(1,Math.round(sh*scale))
    ctx.drawImage(image,(w-sw)/2,(h-sh)/2,sw,sh,0,0,canvas.width,canvas.height)
    const blob = await new Promise<Blob>((resolve,reject) => canvas.toBlob(
      result => result ? resolve(result) : reject(new Error('图片转换失败')), kind === 'icon' ? 'image/png' : 'image/jpeg',.9))
    if (kind !== 'wall') return { blob, sample:'' }
    canvas.width = 64
    canvas.height = 36
    ctx.drawImage(image,0,0,64,36)
    return {blob,sample:canvas.toDataURL()}
  } finally {
    image.close()
  }
}

export async function annualSnapshot(
  apps: AppEntry[], current: string | null, year: number, signal: AbortSignal, progress: (message: string) => void
) {
  const report: AnnualReport = await window.api.annualReport(year)
  signal.throwIfAborted()
  progress('正在整理游戏图标与壁纸')
  const archive = await window.api.archivedApps().catch(() => [])
  const library = new Map([...archive, ...apps].map(app => [app.id,app]))
  const media = new Map<string,Blob>()
  const artByContent = new Map<string,string>()
  const artByFile = new Map<string,string>()
  const seen = new Set<string>()
  const photos: GalleryItem[] = []
  const issues = report.issues
  const logo = await picture(defaultIconUrl(),'icon',signal).catch(() => null)
  if (logo) media.set('launcher.png',logo.blob)
  const games: (AnnualReport['games'][number] & {art?:string})[] = []
  for (const game of report.games) {
    signal.throwIfAborted()
    const app = library.get(game.id)
    if (!app || !/^[a-zA-Z0-9_-]+$/.test(game.id)) continue
    const directory = app.savedPhotos?.length ? 'archive/' + app.id : app.screenshotDirectory?.toLowerCase()
    if (directory && !seen.has(directory)) {
      seen.add(directory)
      try {
        for (const file of await window.api.galleryList(app.id)) photos.push(file)
      } catch {
        issues.push('《'+game.name+'》的图库暂时无法读取。')
      }
    }
    if (Date.parse(app.createdAt) >= +new Date(year+1,0,1) && !game.sec && !game.draws) continue
    const icon = iconUrl(app.iconFile)
    const file = app.wallpapers[app.wallpaperIndex]?.file
    const url = backgroundUrl(file)
    const iconImage = icon && await picture(icon,'icon',signal).catch(() => null)
    if (iconImage) media.set(game.id+'.png',iconImage.blob)
    let art = artByFile.get(file)
    if (url && !art) {
      const result = await picture(url,'wall',signal).catch(() => null)
      if (result) {
        art = artByContent.get(result.sample)
        if (!art) {
          art = 'wall'+artByContent.size
          artByContent.set(result.sample,art)
          media.set(art+'.jpg',result.blob)
        }
        artByFile.set(file,art)
      } else issues.push('《'+game.name+'》的壁纸暂时无法读取。')
    }
    games.push({...game, art})
  }
  if (photos.length) progress('正在挑选图库中的瞬间')
  const {firstYear,picks,...gallery} = annualGallery(photos,report.year,report.cutoff,report.firstYear)
  const selected: {name:string; date:string}[] = []
  for (const [i,file] of picks.entries()) {
    signal.throwIfAborted()
    const result = await picture(fileUrl(file.path),'photo',signal).catch(() => null)
    if (!result) continue
    const name = 'moment'+i
    media.set(name+'.jpg',result.blob)
    selected.push({name,date:localDay(file.mtimeMs)})
  }
  if (selected.length !== picks.length) issues.push('部分图库图片无法解码，已跳过。')
  return {media, report:{...report,firstYear,games,current,more:{...report.more,gallery:{...gallery,selected}}}}
}
