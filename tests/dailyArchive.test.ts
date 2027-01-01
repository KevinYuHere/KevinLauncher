import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AppEntry } from '../src/shared/types'
import { dailyRows, dailyRoute, newCard, validDailyCard } from '../src/shared/dailyBoard'
import { accountKey } from '../src/shared/drawAccounts'
import { DEFAULT_REMINDER } from '../src/shared/dailyReminders'
import { AppStore } from '../src/main/services/appStore'
import { albumItems, archiveApp, mergeAlbum, unshelve } from '../src/main/services/gameArchive'
import { stageSettingsBackup, restoreSettingsBackup } from '../src/main/services/settingsBackup'
import { editCard } from '../src/main/services/dailyBoard'
import { localTime, parseLocalTime } from '../src/renderer/src/format'

let root: string
vi.mock('electron', () => ({app: {getPath: () => root, getVersion: () => '3.1.7-beta.8'}}))
const now = new Date(2027, 0, 1, 3, 15).getTime()
const app = {id:'g', name:'Game', addonId:'genshin', dailyReminder:{...DEFAULT_REMINDER,reset:240,since:0}} as AppEntry
const uid = accountKey('genshin','1')
const fact = {id:app.id,lastPlay: now-120000,accounts: [{key:uid, label:'1'},{key:accountKey('genshin','2'),label:'2'}]}

describe('daily goals', () => {
  it('separates game runs from per-UID completion across local year and reset boundaries', () => {
    const game = {...app, dailyCards:[{...newCard(uid),doneAt:new Date(2026,11,31,20).getTime()}]}
    const rows = dailyRows([game],[fact],[],now)
    expect(rows.map(r=>[r.card.key,r.played,r.done])).toEqual([[fact.accounts[1].key,true,false],[uid,true,true]])
    const midnight = new Date(2027,0,1,4).getTime()
    expect(dailyRows([game],[fact],[],midnight).every(r=>!r.played && !r.done)).toBe(true)
    expect(dailyRows([game],[fact],['g'],midnight).every(r=>r.played && !r.done)).toBe(true)
  })
  it('uses one local card only as the fallback, and hides non-game apps by default', () => {
    expect(dailyRows([app],[],[],now)).toHaveLength(1)
    const custom = {...app, dailyCards:[newCard('manual-only')]}
    expect(dailyRows([custom],[],[],now).map(r=>r.card.key)).toEqual(['manual-only'])
    expect(dailyRows([{...app, addonId:null}],[],[],now)[0].visible).toBe(false)
    expect(dailyRows([{...custom, addonId:null}],[],[],now)[0].visible).toBe(true)
  })
  it('sorts by actual deadline and fits visible, unfinished tasks to a time budget', () => {
    const cards = [
      {...newCard('one'), minutes:8, energy:{value:90, capacity:100, minutes:1, at:now-125000}},
      {...newCard('large'), minutes:24, deadline:now+5000},
      {...newCard('two'), minutes:12},
      {...newCard('hidden'),hidden:true, deadline:now-60000},
      {...newCard('done'),doneAt:now,deadline:now-60000}
    ]
    const rows = dailyRows([{...app,dailyCards:cards}],[],[],now)
    expect(rows[0].card.key).toBe('hidden')
    expect(rows.find(r=>r.card.key==='one')).toMatchObject({value:92,fullAt:now+475000})
    expect(dailyRoute(rows,20).map(r=>r.card.key)).toEqual(['one','two'])
    expect(dailyRows([{...app,dailyCards:[cards[0]]}],[],[],now+600000)[0].value).toBe(100)
  })
  it('checks time input without silently rolling an invalid date into next month', () => {
    expect(parseLocalTime(localTime(now))).toBe(now)
    expect(parseLocalTime('2027-02-29 12:00')).toBeNaN()
    expect(parseLocalTime('2027-01-01 25:12')).toBeNaN()
    for (const bad of [{minutes:0},{goal:''},{doneAt:-1},{energy:{at:now,minutes:3,capacity:90,value:91}}]) {
      expect(validDailyCard({...newCard(),...bad})).toBe(false)
    }
  })
})

describe('archive snapshots', () => {
  let photos: string
  beforeEach(async () => {
    root = await fs.mkdtemp(join(tmpdir(),'kl-library-'))
    photos = join(root,'游戏 图库')
    await fs.mkdir(photos)
    await fs.writeFile(join(photos,'朋友.png'),'photo')
    await fs.mkdir(join(root,'icons'))
    await fs.writeFile(join(root,'icons','game.ico'),'icon')
    await fs.writeFile(AppStore.file(), JSON.stringify({version:14,apps:[{...app, screenshotDirectory:photos,iconFile:'game.ico'}]}))
  })
  afterEach(async () => { await fs.rm(root,{recursive:true,force:true}) })

  it('removes only an independent daily goal and keeps the original game accounts after rebinding', async () => {
    await editCard(app.id,newCard(uid))
    await editCard(app.id,newCard('manual-custom'))
    await expect(editCard(app.id,{remove:uid})).rejects.toThrow()
    await editCard(app.id,{remove:'manual-custom'})
    const actual = await AppStore.getApp(app.id)
    expect(actual.dailyCards).toEqual([newCard(uid)])
    expect(dailyRows([{...actual,addonId:'zzz'}],[],[],now).map(x=>x.card.key)).toEqual(['local'])
    expect(dailyRows([actual],[],[],now).map(x=>x.card.key)).toEqual([uid])
    expect(await AppStore.dailyApps()).toEqual([])
    await AppStore.mutate(config=>{config.launcher={...config.launcher,dailyCenter:true}})
    expect(await AppStore.dailyApps()).toEqual([{id:app.id,addonId:app.addonId}])
    await archiveApp(root,app.id,false)
    await expect(AppStore.gameBinding(app.id)).rejects.toThrow('应用不存在')
    expect(await AppStore.gameBinding(app.id,true)).toEqual({name:app.name,addonId:app.addonId})
  })
  it('retains media through cleanup, full backup and restore without duplicating live photos', async () => {
    await editCard(app.id,newCard(uid))
    await archiveApp(root,app.id,true)
    expect(await AppStore.findApp(app.id)).toBeUndefined()
    const [entry] = await AppStore.archivedApps()
    const [saved] = albumItems(root,entry)
    expect(saved.name).toBe('朋友.png')
    expect(await fs.readFile(saved.path,'utf8')).toBe('photo')
    const live = {...saved,path:join(photos,saved.name)}
    expect(mergeAlbum([live],[saved])).toEqual([live])
    expect(await fs.readFile(live.path,'utf8')).toBe('photo')
    const stage = join(root,'临时备份')
    const copy = join(root,'还原')
    await fs.mkdir(copy)
    await stageSettingsBackup(root,stage)
    await restoreSettingsBackup(stage,copy,async()=>{})
    expect(await fs.readFile(join(copy,'icons','game.ico'),'utf8')).toBe('icon')
    expect(await fs.readFile(albumItems(copy,entry)[0].path,'utf8')).toBe('photo')
    await AppStore.mutate(config=>unshelve(config,app.id))
    await AppStore.reload()
    expect(await AppStore.getApp(app.id)).toMatchObject({id:app.id, iconFile:entry.iconFile, dailyCards:entry.dailyCards})
    expect(await AppStore.archivedApps()).toEqual([])
    await archiveApp(root,app.id,true)
    expect((await AppStore.archivedApps())[0].savedPhotos).toHaveLength(1)
  })
  it('does not copy without consent and leaves source data intact on interruption', async () => {
    let calls = 0
    await expect(archiveApp(root,app.id,true,()=>{ if (++calls===2) throw new Error('busy') })).rejects.toThrow('busy')
    expect(await AppStore.getApp(app.id)).toBeDefined()
    expect(await fs.readdir(join(root,'bg'))).toEqual([])
    expect(await fs.readFile(join(photos,'朋友.png'),'utf8')).toBe('photo')
    await archiveApp(root,app.id,false)
    const [entry] = await AppStore.archivedApps()
    expect(entry.savedPhotos).toBeUndefined()
    expect(entry.screenshotDirectory).toBe(photos)
    expect(await fs.readdir(join(root,'bg'))).toEqual([])
  })
})
