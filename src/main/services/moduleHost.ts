import { watch, type FSWatcher } from 'node:fs'
import { resolveScreenshotDirectory } from './mediaAccess'
import { collectGalleryImages, GALLERY_LIMIT } from './gallery'
import { localWeekStart } from './playTimeStats'
import type { AppEntry, GalleryItem, RunningApp, UpdateStatus } from '@shared/types'
import { MODULE_HOST_FIELDS,type ModuleEvent,type ModuleHostField,type ModuleHostValues } from '@shared/themeModules'

export interface SessionRange {start:number;end:number}
/** Gallery listings are newest first. Count the inclusive range without visiting every image. */
export function galleryRangeCount(items:GalleryItem[],range:SessionRange):number {
  if (!(range.start <= range.end)) return 0
  function boundary(time:number,inclusive:boolean) {
    let lo=0,hi=items.length
    while (lo<hi) {
      const mid=(lo+hi)>>>1
      if (inclusive ? items[mid].mtimeMs>=time : items[mid].mtimeMs>time) lo=mid+1
      else hi=mid
    }
    return lo
  }
  return boundary(range.start,true)-boundary(range.end,false)
}
interface GalleryObservation {
  directory:string
  watcher?:FSWatcher
  timer?:ReturnType<typeof setTimeout>
  listing?: GalleryItem[]
  addedAt?:number
  scanning:boolean
  dirty:boolean
}
interface Sources {
  running():RunningApp[]
  status(appId:string):UpdateStatus
  total(appId:string):number | undefined
  week?(appId:string,start:number,now:number):number | undefined
  event(appId:string,event:ModuleEvent):void
}

/** Only this service sees the directory and listing. Module projections contain scalars. */
export class ModuleHost {
  private selected:string | null = null
  private apps = new Map<string,Pick<AppEntry,'name'|'screenshotDirectory'>>()
  private galleries = new Map<string,GalleryObservation>()
  private last = new Map<string,SessionRange & {duration:number}>()
  private needsGallery = false
  private floating = new Map<string,number>()
  private sources?:Sources

  connect(sources:Sources) { this.sources = sources }
  get selectedApp() { return this.selected }
  retain(appId:string) {
    this.floating.set(appId,(this.floating.get(appId) ?? 0)+1)
    this.observe()
    return ()=>{
      const count = (this.floating.get(appId) ?? 0)-1
      if (count > 0) this.floating.set(appId,count)
      else this.floating.delete(appId)
      this.observe()
    }
  }
  context(appId:string | null, entries:readonly Pick<AppEntry, 'id' | 'name' | 'screenshotDirectory'>[]) {
    this.apps = new Map(entries.map(entry=>[entry.id,{name:entry.name,screenshotDirectory:entry.screenshotDirectory}]))
    this.selected = appId && this.apps.has(appId) ? appId : null
    for (const key of this.last.keys()) if (!this.apps.has(key)) this.last.delete(key)
    this.observe()
  }
  galleryEnabled(enabled:boolean) {
    this.needsGallery = enabled
    this.observe()
  }
  observe() {
    const wanted = new Set(this.needsGallery ? [this.selected,...this.floating.keys(),...(this.sources?.running() ?? []).map(app=>app.appId)] : [])
    for (const [id,observation] of this.galleries) {
      if (wanted.has(id) && observation.directory === this.apps.get(id)?.screenshotDirectory) continue
      this.galleries.delete(id)
      observation.watcher?.close()
      clearTimeout(observation.timer)
    }
    for (const id of wanted) {
      const directory = id && this.apps.get(id)?.screenshotDirectory
      if (!id || !directory || this.galleries.has(id)) continue
      const observation:GalleryObservation = {directory,scanning:false,dirty:false}
      this.galleries.set(id,observation)
      void this.startGallery(id,observation)
    }
  }
  private async startGallery(id:string, observation:GalleryObservation) {
    try {
      const root = await resolveScreenshotDirectory(observation.directory)
      if (this.galleries.get(id) !== observation) return
      observation.watcher = watch(root,{recursive:true,persistent:false},()=>this.scheduleScan(id,observation))
      observation.watcher.on('error',()=>this.loseGallery(id,observation))
      await this.scan(id,observation,root)
    } catch { this.loseGallery(id,observation) }
  }
  private loseGallery(id:string, observation:GalleryObservation) {
    if (this.galleries.get(id) !== observation) return
    this.galleries.delete(id)
    observation.watcher?.close()
    clearTimeout(observation.timer)
  }
  private scheduleScan(id:string,observation:GalleryObservation) {
    if (this.galleries.get(id) !== observation) return
    if (observation.scanning) { observation.dirty = true; return }
    if (observation.timer) return
    observation.timer = setTimeout(()=>{ observation.timer=undefined; void this.scan(id,observation) },350)
  }
  private async scan(id:string,observation:GalleryObservation,initialRoot?:string) {
    observation.scanning = true
    try {
      const root = initialRoot ?? await resolveScreenshotDirectory(observation.directory)
      const next = await collectGalleryImages(root)
      if (this.galleries.get(id) !== observation) return
      const prior = observation.listing
      observation.listing = next
      if (prior) {
        const known = new Set(prior.map(item=>item.path))
        const floor = prior.length === GALLERY_LIMIT ? prior[prior.length-1].mtimeMs : -Infinity
        if (next.some(item=>item.mtimeMs > floor && !known.has(item.path))) {
          observation.addedAt = Date.now()
          this.sources?.event(id,'gallery.added')
        }
      }
    } catch { this.loseGallery(id,observation) }
    finally {
      observation.scanning = false
      if (observation.dirty) { observation.dirty = false; this.scheduleScan(id,observation) }
    }
  }
  ended(id:string,start:number,end:number,duration:number) {
    if (!this.apps.has(id)) return
    this.last.set(id,{start,end,duration})
    this.sources?.event(id,'game.ended')
    const gallery = this.galleries.get(id)
    if (gallery) this.scheduleScan(id,gallery)
  }
  range(id:string, now=Date.now()):SessionRange | undefined {
    const current = this.sources?.running().find(app=>app.appId===id && (app.confirmed || app.activeSince))
    const start = current && Date.parse(current.startedAt)
    if (typeof start === 'number' && Number.isFinite(start)) return {start,end:now}
    const last = this.last.get(id)
    return last && {start:last.start,end:last.end}
  }
  values(id:string,fields:readonly ModuleHostField[]=MODULE_HOST_FIELDS,now=Date.now()):ModuleHostValues {
    const app = this.apps.get(id)
    if (!app || !this.sources) return {}
    const wanted=new Set(fields)
    const needsRuntime = wanted.has('playtime.sessionMs') || wanted.has('playtime.totalMs') || wanted.has('playtime.weekMs') || wanted.has('gallery.sessionCount')
    const entry = needsRuntime ? this.sources.running().find(item=>item.appId===id) : undefined
    const active = entry?.activeSince ? Math.max(0,now-Date.parse(entry.activeSince)) : 0
    const total = wanted.has('playtime.totalMs') ? this.sources.total(id) : undefined
    const values:ModuleHostValues = wanted.has('app.name') ? {'app.name':app.name} : {}
    if (total !== undefined) values['playtime.totalMs'] = total*1000 + active
    if (wanted.has('playtime.weekMs')) {
      const start=localWeekStart(now),week=this.sources.week?.(id,start,now)
      if (week !== undefined) values['playtime.weekMs'] = week*1000 + Math.min(active,now-start)
    }
    if (wanted.has('playtime.sessionMs') && entry && (entry.confirmed || entry.activeSince)) values['playtime.sessionMs'] = (entry.elapsedSec ?? 0)*1000 + active
    const status = wanted.has('update.percent') || wanted.has('preDownload.percent') ? this.sources.status(id) : undefined
    if (status?.mode && wanted.has(status.mode==='update'?'update.percent':'preDownload.percent') && status.phase !== 'idle' && status.phase !== 'checking' && status.phase !== 'error' &&
      Number.isFinite(status.progress) && (status.totalBytes > 0 || status.phase === 'done'))
      values[status.mode === 'update' ? 'update.percent' : 'preDownload.percent'] = Math.round(Math.max(0,Math.min(1,status.progress))*100)
    const last = this.last.get(id)
    if (last && wanted.has('game.endedAt')) values['game.endedAt'] = last.end
    if (last && wanted.has('game.lastSessionMs')) values['game.lastSessionMs'] = last.duration
    const gallery = this.galleries.get(id)
    if (gallery?.listing) {
      if (wanted.has('gallery.count')) values['gallery.count'] = gallery.listing.length
      if (wanted.has('gallery.addedAt') && gallery.addedAt !== undefined) values['gallery.addedAt'] = gallery.addedAt
      if (wanted.has('gallery.lastSessionCount') && last) values['gallery.lastSessionCount'] = galleryRangeCount(gallery.listing,last)
      if (wanted.has('gallery.sessionCount') && entry && (entry.confirmed || entry.activeSince))
        values['gallery.sessionCount'] = galleryRangeCount(gallery.listing,{start:Date.parse(entry.startedAt),end:now})
    }
    return values
  }
}
export const moduleHost = new ModuleHost()
