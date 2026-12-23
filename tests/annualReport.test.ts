import { describe, expect, it } from 'vitest'
import { annualGallery } from '../src/renderer/src/annualSnapshot'
import { annualStats } from '../src/main/services/annualStats'
import { annualDraws, collectAnnualReport, validateReportPng } from '../src/main/services/annualReport'
import type { AppEntry, GachaRecord } from '../src/shared/types'
import { readFileSync } from 'node:fs'
import { Script } from 'node:vm'

const app = (id: string, createdAt='2026-01-03T00:00:00') => ({
  id,name:id,createdAt,addonId:'zzz',wallpapers:[],wallpaperIndex:0,glass:{material:'mica'},launchMethods:[{}]
}) as unknown as AppEntry
const span = (appId:string,startUtc:string,endUtc:string) =>
  ({appId,startUtc,endUtc,durationSec:(Date.parse(endUtc)-Date.parse(startUtc))/1000})
const draw = (time:string,itemName:string,rankType=4) =>
  ({game:'zzz',time,rankType,itemName,uid:'private-id',id:'private-record'}) as GachaRecord
const now = new Date(2027,1,12)

describe('annual game report',()=>{
  it('opens on the local current year and clips both sides of the selected year',()=>{
    const apps = [app('one','2025-01-01T01:00:00'),app('two'),app('three','2027-02-01T00:00:00')]
    const sessions = [
      span('one','2025-12-31T23:58:00','2026-01-01T00:02:00'),
      span('one','2026-12-31T23:59:00','2027-01-01T00:01:00'),
      span('one','2025-12-31T20:00:00','2026-01-01T00:00:00'),
      span('one','2027-01-01T00:00:00','2027-01-01T00:01:00')
    ]
    expect(annualStats(apps,sessions,now)).toMatchObject({year:2027,cutoff:'2027-02-12',days:1,sec:120,union:60})
    const result = annualStats(apps,sessions,now,2026)
    expect(result).toMatchObject({year:2026,cutoff:'2026-12-31',days:2,sec:180,union:180,peak:'2026-01-01'})
    expect(result.games.map(g=>g.joined)).toEqual([undefined,'2026-01-03',undefined])
    expect(result.daily).toEqual({'2026-01-01':120,'2026-12-31':60})
    for(const year of [2028,2026.5,NaN])expect(()=>annualStats([],[],now,year)).toThrow()
  })
  it('finds the first selectable year independently of the active year and app list', async()=>{
    expect(annualStats([],[],now).firstYear).toBe(2027)
    expect(annualStats([app('old','2021-12-31T23:59:00')],[],now).firstYear).toBe(2021)
    const sessions = [span('deleted','2020-12-31T23:59:59','2021-01-01T00:00:10')]
    expect(annualStats([app('recent')],sessions,now)).toMatchObject({firstYear:2020, year:2027, days:0})
    const read = async()=>[draw('2017-02-29 12:00:00','无效日期'), draw('2019-12-31 23:59:59','早'),
      draw('2027-01-01 12:05:00','当年'), draw('2027-03-01 12:05:00','未来')]
    const report=await collectAnnualReport([app('recent')],async()=>sessions,read,now)
    expect(report).toMatchObject({firstYear:2019, year:2027, more:{drawDays:1}, games:[{draws:{total:1}}]})
    const gap=await collectAnnualReport([app('recent')],async()=>sessions,read,now,2023)
    expect(gap).toMatchObject({firstYear:2019, year:2023, days:0, more:{drawDays:0}})
  })
  it('uses valid gallery dates for the range without adding other years to the album',()=>{
    const files=[0,NaN,+new Date(2018,11,31,23,59),+new Date(2026,0,1),+new Date(2027,0,1)].map((mtimeMs,i)=>
      ({path:'photo'+i,name:'photo'+i,mtimeMs,ctimeMs:0,size:10}))
    expect(annualGallery(files,2026,'2026-12-31',2024)).toMatchObject({firstYear:2018,total:1,bytes:10,peak:'2026-01-01'})
    expect(annualGallery([],2026,'2026-12-31',2024).firstYear).toBe(2024)
  })
  it('keeps independent totals, union, joins, overlaps, handoffs and gaps distinct',()=>{
    const sessions = [
      span('a','2026-01-01T23:00:00','2026-01-02T00:30:00'),
      span('b','2026-01-02T00:00:00','2026-01-02T01:30:00'),
      span('a','2026-01-02T01:45:00','2026-01-02T01:46:00'),
      span('c','2026-01-02T01:46:00','2026-01-02T01:51:00'),
      span('a','2026-01-05T01:00:00','2026-01-05T01:15:00'),
      span('deleted','2026-01-01T00:00:00','2026-01-01T00:01:00')
    ]
    const r=annualStats([app('a'),app('b'),app('c')],sessions,now,2026)
    expect(r).toMatchObject({sec:12060,union:10260,orphan:60,days:3,streak:2,duo:{sec:1800,days:1}})
    expect(r.stories.combo?.ids).toEqual(['a','b','c'])
    expect(r.stories.relay?.ids).toEqual(['b','a'])
    expect(r.stories.reunions[0]).toMatchObject({gap:2,id:'a'})
    expect(r.strips['2026-01-01'].a).toEqual([[1380,1440]])
  })
  it('keeps an empty year valid, including independent store failures',async()=>{
    const fail = async () => { throw new Error('unavailable') }
    const empty = annualStats([],[],now)
    expect(empty).toMatchObject({days:0,union:0,games:[],peakPieces:[],more:{avg:0,range:0}})
    expect((await collectAnnualReport([app('a')],fail,fail,now)).issues).toHaveLength(2)
  })
  it('groups tied first and last S ranks without including account identifiers',()=>{
    const rows=[draw('2026-12-03 18:09:05','晚'),draw('2026-01-02 13:00:01','早'),
      draw('2026-01-02 13:00:01','同刻'),draw('2026-01-02 15:01:00','普通',2),
      draw('2025-12-31 21:11:00','去年'),draw('2027-01-01 00:00:00','明年')]
    const r=annualDraws('zzz',rows,'2026-12-31','2026-01-02',new Set())
    expect(r).toMatchObject({label:'S 级',highest:3,total:4,firstHigh:{name:'早、同刻'},lastHigh:{name:'晚'},
      singleHighMoment:false,onLongest:3,onLongestTop:2,peakDraws:3,topDays:2})
    expect(JSON.stringify(r)).not.toContain('private')
    expect(annualDraws('zzz',rows,'2026-01-02',undefined,new Set())?.singleHighMoment).toBe(true)
  })
  it('rejects arbitrary file contents at the PNG export boundary',()=>{
    expect(()=>validateReportPng(2026,Buffer.from('not an image'))).toThrow()
    expect(()=>validateReportPng(NaN,new Uint8Array(45))).toThrow()
  })
  it('ships the complete local chapter script with no sample report or localhost server',()=>{
    const dir='src/renderer/src/annual/'
    const files=Array.from(readFileSync(dir+'document.ts','utf8').matchAll(/from '\.\/(\w+\.js)\?raw'/g),m=>m[1])
    const source=files.map(name=>readFileSync(dir+name,'utf8')).join('\n;\n')
    expect(()=>new Script(source)).not.toThrow()
    expect(source).not.toMatch(/localhost|report\.json|明年，继续热爱/)
    expect(source).not.toMatch(/AudioContext|createOscillator/)
    expect(readFileSync(dir+'index.html','utf8')).not.toContain('data-action="music"')
    expect(source).toContain('每一程，我们都在')
  })
})
