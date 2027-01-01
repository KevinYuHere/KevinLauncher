import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { UpdateBooking, UpdateInfo, UpdateReservation, UpdateStatus } from '../src/shared/types'
import { nextBooking, queueStartTimes, transferPreview, validReservation } from '../src/shared/updateAgenda'
import { AppStore } from '../src/main/services/appStore'
import { UpdateQueue } from '../src/main/services/updateQueue'
import { shelve } from '../src/main/services/gameArchive'
import { afterGameTask, mergeBackgroundInfo } from '../src/renderer/src/gameUpdateChecks'

let root: string
vi.mock('electron', () => ({
  app: { getPath: () => root, getVersion: () => '3.1.7-beta.8' }
}))

const unit = 1024 ** 2
const now = new Date(2027, 0, 3, 18).getTime()
const book = (appId: string, patch: Partial<UpdateReservation> = {}): UpdateReservation => ({
  appId, mode:'update', when:'queue', time:0, speed:10, bytes:unit * 600, buffer:4, playing:'wait', limit:2, ...patch
})
const plan = (id:string, patch:Partial<UpdateBooking> = {}): UpdateBooking => ({
  ...book(id), token:id, directory:'example', game:'genshin', ...patch
})
const finished = (appId:string, phase:UpdateStatus['phase'] = 'done'): UpdateStatus => ({
  appId, phase, downloadedBytes:0, totalBytes:0, progress:0, mode:'update'
})

describe('local schedule policy', () => {
  it('back-plans consecutive deadlines without moving an explicit start', () => {
    const items = [plan('a', {when:'at', time:now+90000}), plan('b', {when:'ready', time:now + 840000}),
      plan('c', {when:'ready', time:now + 600000})]
    expect(queueStartTimes(items)).toEqual([now+90000, now, now+300000])
    expect(nextBooking(items, now, new Set(), false).item?.appId).toBe('b')
    items[1].hold = '停'
    expect(nextBooking(items, now, new Set(), false)).toEqual({item:undefined, next:now+90000})
  })
  it('skips blocked apps but never admits a second job or updates a running game', () => {
    const jobs = [plan('one'), plan('two',{playing:'normal'}), plan('three',{playing:'limit'})]
    expect(nextBooking(jobs, now, new Set(['two']), false).item?.appId).toBe('three')
    expect(nextBooking(jobs, now, new Set(), true).item).toBeUndefined()
    expect(nextBooking([plan('a', {hold:'暂停'})], now, new Set(), false).next).toBe(0)
    expect(nextBooking([plan('a',{when:'at',time:now+1e11})],now,new Set(),false).next).toBe(now+3600000)
  })
  it('rejects malformed plans and distinguishes an unknown estimate from zero', () => {
    for (const v of [null, {}, book('x',{speed:NaN}), book('x',{bytes:-1}), book('x',{buffer:1.2}),
      book('x',{when:'ready',bytes:undefined}), book('x',{limit:0})]) expect(validReservation(v)).toBe(false)
    expect(validReservation(book('x',{when:'ready',bytes:0}))).toBe(true)
    const info = {game:'genshin', mainSizeBytes:500, preDownloadSizeBytes:17, supported:true,
      hasUpdate:true, mainFootprint:{format:'LDIFF', transfer:0, outputs:600}, mainRemainingBytes:0,
      preDownloadFootprint:{format:'CHUNK',transfer:10,outputs:0}, preDownloadRemainingBytes:10,
      localReuseChecked:true} as UpdateInfo
    expect(transferPreview(info,'update')).toMatchObject({reused:500,bytes:0,reserve:600})
    expect(transferPreview(info,'preDownload')).toMatchObject({reused:7,bytes:10,reserve:10})
    const cheap = {...info,mainFootprint:undefined,preDownloadFootprint:undefined,localReuseChecked:false}
    expect(mergeBackgroundInfo(info,cheap).mainFootprint).toEqual(info.mainFootprint)
    const after = afterGameTask(info,finished('x','paused'))
    expect(transferPreview(after,'update')).toMatchObject({bytes:500,reserve:undefined,reused:undefined})
    expect(transferPreview(after,'preDownload').reserve).toBeUndefined()
  })
})

describe('scheduled admission and persistent state', () => {
  const running = new Set<string>()
  const cap = vi.fn()
  const start = vi.fn<(app:{id:string},mode:string)=>Promise<UpdateStatus>>()
  const make = () => new UpdateQueue({cap,start,running:()=>running,busy:()=>false,changed:vi.fn()})
  let queue: UpdateQueue
  const add = (appId:string, changes?:Partial<UpdateReservation>) => queue.edit({kind:'book', input:book(appId, changes)})
  beforeEach(async () => {
    root = await fs.mkdtemp(join(tmpdir(),'kl-queue-'))
    await fs.writeFile(AppStore.file(), JSON.stringify({version:14,apps:['a','b','c'].map((id,i)=>({
      id,name:id,addonId:['genshin','zzz','identityv'][i],gameDirectory:join(root,id)
    }))}))
    running.clear()
    cap.mockReset()
    start.mockReset().mockImplementation(async app => finished(app.id))
    queue = make()
  })
  afterEach(async () => { await fs.rm(root, {recursive:true,force:true}) })

  it('runs one at a time, persists the claim before execution and holds on interruption', async () => {
    await add('a')
    await add('b')
    let resolve!: (result:UpdateStatus)=>void
    const gate = new Promise<UpdateStatus>(r => { resolve=r })
    let started!:()=>void
    const arrived = new Promise<void>(r=>{started=r})
    start.mockImplementationOnce(async () => { started(); return gate })
    const first = queue.tick()
    await arrived
    const snapshot = await queue.snapshot()
    expect(snapshot.active).toBe(snapshot.items[0].token)
    expect(JSON.parse(await fs.readFile(AppStore.file(),'utf8')).updateQueue[0].hold).toContain('中断')
    await expect(queue.edit({kind:'remove',token:snapshot.active!})).rejects.toThrow('暂停')
    await queue.tick()
    expect(start).toHaveBeenCalledTimes(1)
    resolve(finished('a','paused'))
    await first
    await AppStore.reload()
    queue = make()
    await queue.tick()
    expect(start.mock.calls.map(([app])=>app.id)).toEqual(['a','b'])
    const [paused] = await AppStore.updateQueue()
    expect(paused.hold).toContain('暂停')
    await queue.edit({kind:'resume',token:paused.token})
    await queue.tick()
    expect(await AppStore.updateQueue()).toEqual([])
  })
  it('postpones a job if a launch arrives between saving the claim and acquiring the install directory', async () => {
    const game = vi.fn()
    const racing = new UpdateQueue({cap,running:()=>running,busy:()=>false,changed:vi.fn(),
      start:async(entry,_mode,claim)=>{
        expect(racing.reserved(entry.id,true)).toBe(true)
        running.add(entry.id)
        claim()
        game()
        return finished(entry.id)
      }})
    await add('a')
    expect(await racing.tick()).toBeGreaterThan(0)
    expect(game).not.toHaveBeenCalled()
    expect(racing.reserved('a')).toBe(false)
    expect((await AppStore.updateQueue())[0].hold).toBeUndefined()
    running.clear()
    await queue.tick()
    expect(start).toHaveBeenCalledOnce()
    expect(await AppStore.updateQueue()).toEqual([])
  })
  it('rejects path changes, unsupported launchers and stale edits', async () => {
    await expect(add('c')).rejects.toThrow('手动')
    await expect(add('a',{when:'at', time:1})).rejects.toThrow('预约')
    await add('a')
    const [task] = await AppStore.updateQueue()
    await add('a',{mode:'preDownload'})
    await expect(queue.edit({kind:'remove',token:task.token})).rejects.toThrow('已变更')
    await AppStore.patchApp('a',{gameDirectory:join(root,'other')})
    await queue.tick()
    expect(start).not.toHaveBeenCalled()
    const [blocked] = await AppStore.updateQueue()
    expect(blocked.hold).toMatch(/安装目录/)
    await expect(queue.edit({kind:'resume',token:blocked.token})).rejects.toThrow('重新预约')
    await add('a')
    await AppStore.mutate(config=>shelve(config,'a'))
    expect(await AppStore.updateQueue()).toEqual([])
  })
  it('restores the shared cap after failure and does not loop on a bad installation', async () => {
    running.add('other')
    await add('b',{playing:'limit',limit:3})
    start.mockRejectedValueOnce(new Error('本地路径错误'))
    await queue.tick()
    expect(cap.mock.calls.flat()).toEqual([3,0])
    expect((await AppStore.updateQueue())[0].hold).toBe('本地路径错误')
    expect(await queue.tick()).toBe(0)
    expect(start).toHaveBeenCalledTimes(1)
  })
  it('preserves other jobs on a manual start and honors explicit ordering',async()=>{
    await add('a')
    await add('b',{mode:'preDownload'})
    const [a,b] = await AppStore.updateQueue()
    await queue.edit({kind:'earlier',token:b.token})
    expect((await AppStore.updateQueue()).map(item=>item.appId)).toEqual(['b','a'])
    await queue.takeManual('b','update')
    expect(await AppStore.updateQueue()).toHaveLength(2)
    await queue.takeManual('b','preDownload')
    expect(await AppStore.updateQueue()).toEqual([a])
  })
})
