import {readFileSync} from 'node:fs'
import {afterEach,describe,expect,it,vi} from 'vitest'
import type {ThemeEffect} from '../src/shared/themePack'
import {pointerPressActive} from '../src/renderer/src/theme/ambient'
import {GLYPH_RAIN_LIMITS,glyphFeedback,glyphRainEdgeAlpha} from '../src/renderer/src/theme/glyphFeedback'
import {
  RAIN_ATLAS_CELL,
  RAIN_FRONT_BOX,
  RAIN_GLYPHS,
  RAIN_SPEEDS,
  RAIN_FRONT_LAYER
} from '../src/renderer/src/theme/signalField'

type RainDraw = {atlas:boolean;sx:number;sy:number;x:number;y:number;size:number;alpha:number}
function probe() {
  const words: {text:string;x:number;y:number}[] = []
  const origins: number[][] = []
  const draws: RainDraw[] = []
  let clips = 0
  const noop = () => undefined
  const ctx:Record<string,unknown> = {save:noop,restore:noop,beginPath:noop,stroke:noop,moveTo:noop,lineTo:noop,fillRect:noop,
    rect:noop,clip:()=>{clips++},strokeText:noop,arc:(x:number,y:number)=>origins.push([x,y]),
    drawImage:(image:unknown,...args:number[])=>{
      if(args.length===8) draws.push({atlas:!!image,sx:args[0],sy:args[1],x:args[4],y:args[5],size:args[6],alpha:ctx.globalAlpha as number})
    },
    fillText:(text:string,x:number,y:number)=>words.push({text,x,y})}
  return {words,origins,draws,clips:()=>clips,ctx:ctx as unknown as CanvasRenderingContext2D}
}
function fakeDocument() {
  const canvases:{getContext:()=>Record<string,unknown>}[] = []
  vi.stubGlobal('document',{createElement:()=>{
    const ctx:Record<string,unknown> = {
      font:'',textBaseline:'',textAlign:'',fillStyle:'',globalAlpha:1,
      fillText:vi.fn(),fillRect:vi.fn(),drawImage:vi.fn(),
      createRadialGradient:()=>({addColorStop:vi.fn()})
    }
    const canvas={getContext:()=>ctx}
    canvases.push(canvas)
    return canvas
  }})
  return canvases
}
const fx:ThemeEffect = {kind:'glyphs',color:'#17468C',count:1,trail:false,glyphStepMs:50}
const rainFx:ThemeEffect = {...fx,glyphLayout:'rain',releaseLayout:'rain',glyphPaint:'rain'}
const isHead=(draw:RainDraw)=>draw.sy===RAIN_ATLAS_CELL*2

describe('authored glyph pointer feedback',()=>{
  afterEach(()=>vi.unstubAllGlobals())

  it('rewrites a binary row through the lifetime of a stationary tap and clips text inside the viewport',()=>{
    const g=glyphFeedback(), firstWords=new Set<string>()
    g.start('tap',fx,637,2,100)
    for (const now of [120,180,231,282,389]) {
      const p=probe()
      expect(g.paint(p.ctx,now,640,480,91,91)).toBe(true)
      expect(p.origins).toEqual([[637,2]])
      expect(p.words).toHaveLength(3)
      for (const w of p.words) {
        expect(w.text).toMatch(/^[01]{6}$/)
        expect(w.x).toBeGreaterThanOrEqual(0)
        expect(w.x+w.text.length*7.3).toBeLessThanOrEqual(640)
        expect(w.y).toBeGreaterThanOrEqual(8)
      }
      firstWords.add(p.words[0].text)
    }
    expect(firstWords.size).toBeGreaterThan(3)
    expect(g.paint(probe().ctx,2000,640,480,91,91)).toBe(false)
  })
  it('keeps independent taps at their source, tracks a held pointer and starts the release at pointerup',()=>{
    const g=glyphFeedback()
    g.start('tap',fx,25,53,0)
    g.start('tap',fx,94,73,100)
    g.start('hold',{...fx,glyphLayout:'stack'},50,80,350)
    const holding=probe()
    g.paint(holding.ctx,400,650,450,260,210)
    expect(holding.origins).toEqual([[260,210],[94,73],[25,53]])
    g.start('release',{...fx,releaseLayout:'scatter'},271,216,480)
    const released=probe()
    g.paint(released.ctx,835,650,450,400,312)
    expect(released.origins).toEqual([[271,216]])
    expect(released.words).toHaveLength(5)
    for(let n=0;n<40;n++) g.start('tap',fx,60+n,125,1000)
    const storm=probe()
    g.paint(storm.ctx,1040,650,450,0,0)
    expect(storm.origins).toHaveLength(6)
    g.clear()
    expect(g.active).toBe(false)
  })
  it('keeps parallel text rows legible during the duplex tap and the returning echo',()=>{
    for (const phase of ['tap','release'] as const) {
      const g=glyphFeedback()
      g.start(phase,{...fx,glyphLayout:'duplex',releaseLayout:'echo'},300,200,0)
      for (const now of [45,180,390,550]) {
        const p=probe()
        g.paint(p.ctx,now,640,480,0,0)
        for (const side of [-1,1]) {
          const rows=p.words.filter(w=>Math.sign(w.x-300)===side)
          expect(rows).toHaveLength(2)
          expect(Math.abs(rows[0].y-rows[1].y)).toBeGreaterThanOrEqual(16)
        }
      }
    }
  })
  it('starts a dense, fast hack-rain burst at the real press point with a natural entry',()=>{
    fakeDocument()
    const g=glyphFeedback()
    g.start('tap',rainFx,320,140,1000)
    // Frame 0 must not be a fully lit block; the fixed first batch is queued
    // and grows in over the configured stagger/ramp.
    const zero=probe()
    expect(g.paint(zero.ctx,1000,640,480,0,0)).toBe(true)
    expect(zero.draws).toHaveLength(0)
    expect(g.active).toBe(true)
    const early=probe()
    expect(g.paint(early.ctx,1040,640,480,0,0)).toBe(true)
    const earlyHeads=early.draws.filter(isHead)
    expect(earlyHeads.length).toBeGreaterThan(0)
    expect(earlyHeads.length).toBeLessThan(GLYPH_RAIN_LIMITS.clickColumns*GLYPH_RAIN_LIMITS.clickRows)
    const fullAt=1000+GLYPH_RAIN_LIMITS.clickStaggerMs+GLYPH_RAIN_LIMITS.appearMs
    const first=probe()
    expect(g.paint(first.ctx,fullAt,640,480,0,0)).toBe(true)
    expect(first.origins).toEqual([])
    const heads=first.draws.filter(isHead)
    expect(heads.length).toBeGreaterThanOrEqual(20)
    expect(new Set(heads.map(draw=>draw.x)).size).toBeGreaterThanOrEqual(12)
    // By the end of the ramp every head is visible and no tail may pre-exist
    // above its own source top.
    const glyphs=first.draws.map(draw=>RAIN_GLYPHS[Math.floor(draw.sx/RAIN_ATLAS_CELL)])
    expect(new Set(glyphs).size).toBeGreaterThan(2)
    expect(glyphs.some(glyph=>glyph!=='0'&&glyph!=='1')).toBe(true)
    for (const draw of first.draws) {
      expect(draw.size).toBe(RAIN_FRONT_BOX)
      expect(draw.x).toBeGreaterThanOrEqual(250)
      expect(draw.x+draw.size).toBeLessThanOrEqual(400)
      // The click is mid-screen: no tail may reach the window top. The lowest
      // local source row is about y=106 for this click, never y=0.
      expect(draw.y).toBeGreaterThanOrEqual(100)
      expect(draw.y+draw.size).toBeLessThanOrEqual(380)
    }
    // The burst is measurably faster than the authored scene speed family.
    const earlyByX=new Map(heads.map(draw=>[Math.round(draw.x),draw.y]))
    const later=probe()
    g.paint(later.ctx,fullAt+120,640,480,0,0)
    let fell=0
    for (const draw of later.draws.filter(isHead)) {
      const before=earlyByX.get(Math.round(draw.x))
      if (before!==undefined && draw.y>before+15) fell++
    }
    expect(fell).toBeGreaterThan(10)
    // Once the heads have fallen, the tails have emerged below the local top
    // and the complete patch is dense.
    const grown=probe()
    g.paint(grown.ctx,fullAt+280,640,480,0,0)
    expect(grown.draws.length).toBeGreaterThan(110)
    expect(grown.draws.every(draw=>draw.y>=100)).toBe(true)
    expect(RAIN_SPEEDS[RAIN_FRONT_LAYER]*GLYPH_RAIN_LIMITS.speedMultiplier).toBeGreaterThan(RAIN_SPEEDS[RAIN_FRONT_LAYER])
  })

  it('uses one time beat for still, slow, many fast pointermoves and a single jump',()=>{
    fakeDocument()
    // Same press and the same paint timestamps; only the pointer events differ.
    const scenarios = ['still','slow','fast','jump'] as const
    const gestures = new Map(scenarios.map(name=>[name,glyphFeedback()]))
    for (const name of scenarios) gestures.get(name)!.start('tap',rainFx,300,220,0)
    for (let t=0;t<=1600;t+=16) {
      for (const name of scenarios) {
        const g=gestures.get(name)!
        if (t>0) {
          if (name==='slow') g.drag(300+(t/1600)*120,220,t)
          else if (name==='fast') {
            // Dozens of tiny sub-pixel events per frame: none may emit.
            for (let k=0;k<40;k++) g.drag(300+(t/1600)*600+k*0.25,220,t)
          } else if (name==='jump' && t===800) g.drag(900,220,t)
        }
        const p=probe()
        expect(g.paint(p.ctx,t,1200,700,300,220)).toBe(true)
      }
    }
    const counts=scenarios.map(name=>gestures.get(name)!.emitted)
    const beats=Math.floor(1600/GLYPH_RAIN_LIMITS.beatMs)
    expect(counts[0]).toBe(GLYPH_RAIN_LIMITS.clickColumns*GLYPH_RAIN_LIMITS.clickRows+
      beats*GLYPH_RAIN_LIMITS.motesPerBeat)
    for (const count of counts) expect(count).toBe(counts[0])
    // The rate is stable and bounded, not a single runaway burst.
    expect(counts[0]).toBeLessThan(GLYPH_RAIN_LIMITS.maxMotes)
  })

  it('does not emit, reset the beat or add a movement-start batch on pointermove',()=>{
    fakeDocument()
    const g=glyphFeedback()
    g.start('tap',rainFx,200,200,0)
    const initial=g.emitted
    expect(initial).toBe(GLYPH_RAIN_LIMITS.clickColumns*GLYPH_RAIN_LIMITS.clickRows)
    expect(g.paint(probe().ctx,32,800,600,200,200)).toBe(true)
    expect(g.emitted).toBe(initial)
    // A large jump arrives while the first interval is still unchanged.
    expect(g.drag(700,200,40)).toBe(true)
    expect(g.emitted).toBe(initial)
    expect(g.paint(probe().ctx,63,800,600,700,200)).toBe(true)
    expect(g.emitted).toBe(initial)
    // Exactly the scheduled beat pays once, regardless of the jump.
    expect(g.paint(probe().ctx,64,800,600,700,200)).toBe(true)
    expect(g.emitted).toBe(initial+GLYPH_RAIN_LIMITS.motesPerBeat)
    // Repeated pointermove events after the beat add nothing either.
    for (let k=0;k<50;k++) g.drag(700+k,200,64)
    expect(g.emitted).toBe(initial+GLYPH_RAIN_LIMITS.motesPerBeat)
    expect(g.paint(probe().ctx,100,800,600,700,200)).toBe(true)
    expect(g.emitted).toBe(initial+GLYPH_RAIN_LIMITS.motesPerBeat)
    expect(g.paint(probe().ctx,128,800,600,700,200)).toBe(true)
    expect(g.emitted).toBe(initial+GLYPH_RAIN_LIMITS.motesPerBeat*2)
  })

  it('gives a short click one fixed local burst with a natural entry even after release',()=>{
    fakeDocument()
    const g=glyphFeedback()
    g.start('tap',rainFx,300,220,0)
    // Release before the first render: the queued first batch must still
    // perform naturally instead of being swallowed by the release.
    g.endPointer(0)
    const zero=probe()
    expect(g.paint(zero.ctx,0,800,600,300,220)).toBe(true)
    expect(zero.draws).toHaveLength(0)
    expect(g.emitted).toBe(GLYPH_RAIN_LIMITS.clickColumns*GLYPH_RAIN_LIMITS.clickRows)
    const early=probe()
    expect(g.paint(early.ctx,32,800,600,300,220)).toBe(true)
    const earlyHeads=early.draws.filter(isHead)
    expect(earlyHeads.length).toBeGreaterThan(0)
    expect(earlyHeads.length).toBeLessThan(GLYPH_RAIN_LIMITS.clickColumns*GLYPH_RAIN_LIMITS.clickRows)
    expect(g.emitted).toBe(GLYPH_RAIN_LIMITS.clickColumns*GLYPH_RAIN_LIMITS.clickRows)
    const fullAt=GLYPH_RAIN_LIMITS.clickStaggerMs+GLYPH_RAIN_LIMITS.appearMs
    const full=probe()
    expect(g.paint(full.ctx,fullAt,800,600,300,220)).toBe(true)
    const burst=full.draws.filter(isHead)
    expect(burst).toHaveLength(GLYPH_RAIN_LIMITS.clickColumns*GLYPH_RAIN_LIMITS.clickRows)
    expect(Math.min(...burst.map(draw=>draw.x))).toBeGreaterThan(240)
    expect(Math.max(...burst.map(draw=>draw.x))).toBeLessThan(360)
    expect(Math.min(...burst.map(draw=>draw.y))).toBeGreaterThan(150)
    expect(full.clips()).toBe(0)
    // Release never pays another burst; the same first batch fades out
    // naturally and eventually stops painting.
    for (const t of [fullAt+240,600,900]) {
      const p=probe()
      expect(g.paint(p.ctx,t,800,600,300,220)).toBe(true)
      expect(g.emitted).toBe(GLYPH_RAIN_LIMITS.clickColumns*GLYPH_RAIN_LIMITS.clickRows)
      expect(p.draws.length).toBeGreaterThan(0)
    }
    expect(g.paint(probe().ctx,3000,800,600,300,220)).toBe(false)
    expect(g.active).toBe(false)
  })

  it('leaves an early-drag trail through beat interpolation while old columns stay in world space',()=>{
    fakeDocument()
    const g=glyphFeedback()
    g.start('tap',rainFx,120,240,0)
    const zero=probe()
    expect(g.paint(zero.ctx,0,1400,700,120,240)).toBe(true)
    expect(zero.draws).toHaveLength(0)
    g.drag(520,240,30)
    expect(g.paint(probe().ctx,64,1400,700,520,240)).toBe(true)
    const beat=probe()
    expect(g.paint(beat.ctx,96,1400,700,520,240)).toBe(true)
    const beatHeads=beat.draws.filter(isHead)
    const xs=beatHeads.map(draw=>draw.x)
    const sourceX=Math.min(...xs)
    // New columns are interpolated along the traveled path, not stacked on the
    // old burst and not duplicated by the movement event itself.
    expect(xs.some(x=>x>200&&x<500)).toBe(true)
    expect(xs.some(x=>x>450)).toBe(true)
    // The original world-space column is still falling at its fixed x.
    expect(sourceX).toBeLessThan(160)
    expect(g.emitted).toBe(GLYPH_RAIN_LIMITS.clickColumns*GLYPH_RAIN_LIMITS.clickRows+
      GLYPH_RAIN_LIMITS.motesPerBeat)
    g.drag(900,240,100)
    // Let the next beat be born, then render a few frames later so its
    // staggered entry is actually visible at the new path end.
    expect(g.paint(probe().ctx,128,1400,700,900,240)).toBe(true)
    const later=probe()
    expect(g.paint(later.ctx,160,1400,700,900,240)).toBe(true)
    const laterXs=later.draws.filter(isHead).map(draw=>draw.x)
    expect(laterXs.some(x=>x>850)).toBe(true)
    expect(new Set(laterXs).has(sourceX)).toBe(true)
    expect(g.emitted).toBe(GLYPH_RAIN_LIMITS.clickColumns*GLYPH_RAIN_LIMITS.clickRows+
      GLYPH_RAIN_LIMITS.motesPerBeat*2)
    g.endPointer(170)
    const frozen=g.emitted
    for (const t of [192,224,288,544]) g.paint(probe().ctx,t,1400,700,900,240)
    expect(g.emitted).toBe(frozen)
  })

  it('pays at most one beat after a stalled frame instead of catching up a burst',()=>{
    fakeDocument()
    const g=glyphFeedback()
    g.start('tap',rainFx,300,220,0)
    const initial=g.emitted
    expect(g.paint(probe().ctx,0,800,600,300,220)).toBe(true)
    expect(g.paint(probe().ctx,2000,800,600,300,220)).toBe(true)
    expect(g.emitted).toBe(initial+GLYPH_RAIN_LIMITS.motesPerBeat)
    expect(g.paint(probe().ctx,2016,800,600,300,220)).toBe(true)
    expect(g.emitted).toBe(initial+GLYPH_RAIN_LIMITS.motesPerBeat)
    // The skipped intervals were dropped, not queued; the next beat is in the
    // future instead of immediately vomiting the missing columns.
    expect(g.paint(probe().ctx,2064,800,600,300,220)).toBe(true)
    expect(g.emitted).toBe(initial+GLYPH_RAIN_LIMITS.motesPerBeat*2)
  })

  it('softens the local left/right edge without a rectangular clip and keeps the same glyph cell',()=>{
    fakeDocument()
    const g=glyphFeedback()
    g.start('tap',rainFx,100,260,0)
    g.drag(900,260,10)
    // Beat born at 64, rendered at 120 while its entry ramp is visibly under
    // way; the old hard clip would already cut both ends at this boundary.
    expect(g.paint(probe().ctx,64,1400,700,900,260)).toBe(true)
    const p=probe()
    expect(g.paint(p.ctx,120,1400,700,900,260)).toBe(true)
    // No ctx.clip() at all: the old union rectangle was what sliced halos into
    // a straight left/right line.
    expect(p.clips()).toBe(0)
    const heads=p.draws.filter(isHead)
    expect(heads.length).toBeGreaterThanOrEqual(24)
    expect(heads.some(draw=>draw.x>850)).toBe(true)
    expect(heads.some(draw=>draw.x<160)).toBe(true)
    for (const draw of p.draws) {
      expect(draw.size).toBe(RAIN_FRONT_BOX)
      // Every glyph stays at or below its own local source top; the removed
      // rectangle was never what prevented rain from the window top.
      expect(draw.y).toBeGreaterThanOrEqual(220)
    }
    // The alpha envelope is continuous and monotonic from each outer edge to
    // the middle: no hard step where the old rectangle used to cut.
    const left=glyphRainEdgeAlpha(100,100,916)
    const nearLeft=glyphRainEdgeAlpha(114,100,916)
    const middle=glyphRainEdgeAlpha(508,100,916)
    const nearRight=glyphRainEdgeAlpha(902,100,916)
    const right=glyphRainEdgeAlpha(916,100,916)
    expect(left).toBe(GLYPH_RAIN_LIMITS.edgeFeatherFloor)
    expect(right).toBe(GLYPH_RAIN_LIMITS.edgeFeatherFloor)
    expect(middle).toBe(1)
    expect(nearLeft).toBeGreaterThan(left)
    expect(nearRight).toBeGreaterThan(right)
    expect(nearLeft).toBeLessThan(middle)
    expect(nearRight).toBeLessThan(middle)
    let previous=left
    for (let x=100;x<=508;x+=4) {
      const value=glyphRainEdgeAlpha(x,100,916)
      expect(value).toBeGreaterThanOrEqual(previous-1e-9)
      expect(value-previous).toBeLessThan(0.13)
      previous=value
    }
  })

  it('keeps one fixed click column in world space across a drag and release, then lets it disappear',()=>{
    fakeDocument()
    const g=glyphFeedback()
    g.start('tap',rainFx,140,220,0)
    const first=probe()
    expect(g.paint(first.ctx,140,800,600,140,220)).toBe(true)
    const firstHeads=first.draws.filter(isHead)
    // A compact local downpour, not a wide horizontal burst.
    const firstXs=firstHeads.map(draw=>draw.x)
    expect(Math.max(...firstXs)-Math.min(...firstXs)).toBeLessThanOrEqual(70)
    expect(firstHeads.length).toBeGreaterThanOrEqual(20)
    const x0=Math.min(...firstXs)
    const y0=Math.max(...firstHeads.filter(draw=>draw.x===x0).map(draw=>draw.y))

    g.drag(340,220,200)
    const moved=probe()
    expect(g.paint(moved.ctx,330,800,600,340,220)).toBe(true)
    const fixedMoved=moved.draws.filter(draw=>isHead(draw)&&draw.x===x0)
    expect(fixedMoved.length).toBeGreaterThan(0)
    // Same world x, strictly lower head: the drag did not translate the rain.
    expect(Math.max(...fixedMoved.map(draw=>draw.y))).toBeGreaterThan(y0+15)
    // Let the beat born at 330 finish its entry before release, so the
    // released comparison measures only columns that already existed.
    const visible=probe()
    expect(g.paint(visible.ctx,372,800,600,340,220)).toBe(true)
    const beforeRelease=new Set(visible.draws.map(draw=>draw.x))

    g.endPointer(450)
    const released=probe()
    expect(g.paint(released.ctx,600,800,600,340,220)).toBe(true)
    const fixedReleased=released.draws.filter(draw=>isHead(draw)&&draw.x===x0)
    expect(fixedReleased.length).toBeGreaterThan(0)
    expect(Math.max(...fixedReleased.map(draw=>draw.y))).toBeGreaterThan(y0+35)
    // Release adds no new columns anywhere; the old region is still visible.
    for (const x of released.draws.map(draw=>draw.x)) expect(beforeRelease.has(x)).toBe(true)

    expect(g.paint(probe().ctx,3000,800,600,340,220)).toBe(false)
    expect(g.active).toBe(false)
  })

  it('starts mid-screen and low-screen clicks/drags at their own local top, never at the window top',()=>{
    fakeDocument()
    const g=glyphFeedback()
    g.start('tap',rainFx,300,300,0)
    g.drag(540,520,80)
    const first=probe()
    expect(g.paint(first.ctx,140,800,600,540,520)).toBe(true)
    // The click's lowest generated row is near y=267; a bottom drag is near
    // y=490. No column may expose its theoretical 8-row tail at y=0.
    expect(Math.min(...first.draws.map(draw=>draw.y))).toBeGreaterThanOrEqual(250)
    expect(first.draws.every(draw=>draw.y>0)).toBe(true)
    const clickHeads=first.draws.filter(draw=>isHead(draw)&&draw.y<340&&draw.x<330)
    const x0=Math.min(...clickHeads.map(draw=>draw.x))
    const y0=Math.max(...clickHeads.filter(draw=>draw.x===x0).map(draw=>draw.y))
    const later=probe()
    expect(g.paint(later.ctx,500,800,600,540,520)).toBe(true)
    const fixed=later.draws.filter(draw=>isHead(draw)&&draw.x===x0)
    expect(fixed.length).toBeGreaterThan(0)
    expect(Math.max(...fixed.map(draw=>draw.y))).toBeGreaterThan(y0+30)
    g.endPointer(550)
    const released=probe()
    expect(g.paint(released.ctx,700,800,600,540,520)).toBe(true)
    expect(released.draws.filter(draw=>isHead(draw)&&draw.x===x0).length).toBeGreaterThan(0)
    expect(g.paint(probe().ctx,3000,800,600,0,0)).toBe(false)

    const low=glyphFeedback()
    low.start('tap',rainFx,200,520,0)
    const lowPaint=probe()
    expect(low.paint(lowPaint.ctx,40,800,600,200,520)).toBe(true)
    expect(Math.min(...lowPaint.draws.map(draw=>draw.y))).toBeGreaterThanOrEqual(480)
    expect(lowPaint.draws.every(draw=>draw.y>0)).toBe(true)
  })

  it('does not double-emit or restart the beat when the hold threshold is crossed',()=>{
    fakeDocument()
    const g=glyphFeedback()
    g.start('tap',rainFx,200,200,0)
    expect(g.paint(probe().ctx,0,900,700,200,200)).toBe(true)
    for (let t=16;t<300;t+=16) g.paint(probe().ctx,t,900,700,200,200)
    const before=g.emitted
    // The ambient path reports the same live centre at the 300 ms hold onset.
    expect(g.drag(520,320,299)).toBe(true)
    const atHold=g.emitted
    g.start('hold',rainFx,520,320,300)
    expect(g.emitted).toBe(atHold)
    expect(g.paint(probe().ctx,300,900,700,520,320)).toBe(true)
    expect(g.emitted).toBe(before)
    // The already-running beat then emits at its own due time, near the live
    // centre, not as a second bright block at the threshold.
    const due=g.paint(probe().ctx,320,900,700,520,320)
    expect(due).toBe(true)
    expect(g.emitted).toBe(before+GLYPH_RAIN_LIMITS.motesPerBeat)
  })

  it('keeps the live budget bounded and never evicts old world columns',()=>{
    fakeDocument()
    const g=glyphFeedback()
    g.start('tap',rainFx,80,220,0)
    let x0: number|undefined
    let maxHeads=0
    let keptOld=false
    for (let t=16;t<=6000;t+=16) {
      // A long press and a lot of movement: still the same beat and the same
      // cap path, but the first world column must not be evicted while alive.
      if (t<1500) g.drag(80+t/4,220,t)
      const p=probe()
      expect(g.paint(p.ctx,t,1600,700,80+t/4,220)).toBe(true)
      maxHeads=Math.max(maxHeads,p.draws.filter(isHead).length)
      if (t===96) x0=Math.min(...p.draws.filter(isHead).map(draw=>draw.x))
      if (t===496&&x0!==undefined) keptOld=p.draws.some(draw=>draw.x===x0)
    }
    expect(x0).toBeDefined()
    expect(keptOld).toBe(true)
    expect(maxHeads).toBeLessThanOrEqual(GLYPH_RAIN_LIMITS.maxMotes)
    expect(g.active).toBe(true)
    expect(g.emitted).toBeGreaterThan(GLYPH_RAIN_LIMITS.clickColumns*GLYPH_RAIN_LIMITS.clickRows)
    // Release freezes the emitter but the last live trail still paints.
    g.endPointer(6000)
    const frozen=g.emitted
    const trail=probe()
    expect(g.paint(trail.ctx,6010,1600,700,0,0)).toBe(true)
    expect(trail.draws.length).toBeGreaterThan(0)
    expect(g.emitted).toBe(frozen)
  })

  it('keeps a selected hold refilling near the live pointer for seconds, then stops on release',()=>{
    fakeDocument()
    const g=glyphFeedback()
    g.start('tap',rainFx,200,200,0)
    g.start('hold',rainFx,200,200,300)
    let beforeXs=new Set<number>()
    let laterHeads:RainDraw[]=[]
    for (let t=16;t<=2600;t+=16) {
      if (t===400) g.drag(300,220,t)
      const p=probe()
      expect(g.paint(p.ctx,t,800,600,300,220)).toBe(true)
      if (t===2000) beforeXs=new Set(p.draws.filter(isHead).map(draw=>draw.x))
      if (t===2592) laterHeads=p.draws.filter(isHead)
    }
    expect(laterHeads.length).toBeGreaterThan(0)
    expect(laterHeads.some(draw=>draw.y<280)).toBe(true)
    expect(laterHeads.some(draw=>!beforeXs.has(draw.x))).toBe(true)
    expect(g.active).toBe(true)
    g.endPointer(2600)
    expect(g.paint(probe().ctx,2700,800,600,300,220)).toBe(true)
    expect(g.active).toBe(true)
    expect(g.paint(probe().ctx,4000,800,600,300,220)).toBe(false)
    expect(g.active).toBe(false)
  })

  it('treats click-only hack rain as a press and preserves ordinary click rules',()=>{
    expect(pointerPressActive(rainFx,undefined)).toBe(true)
    expect(pointerPressActive({...fx,trail:false},undefined)).toBe(false)
    expect(pointerPressActive(undefined,rainFx)).toBe(true)
    expect(pointerPressActive({...fx,trail:true},undefined)).toBe(true)
    const ambient=readFileSync('src/renderer/src/theme/ambient.ts','utf8')
    // A new emit must restart the idle rAF, and teardown/blur must clear state.
    expect(ambient).toMatch(/glyphs\.drag\(mx, my, now\)\) wake\(\)/)
    expect(ambient).toContain('glyphs.clear()')
    expect(ambient).toContain('data-visual-paused')
    expect(ambient).toContain("matchMedia('(prefers-reduced-motion: reduce)')")
  })

  it('clears the whole trail immediately on cancel and keeps ordinary glyphs separate',()=>{
    fakeDocument()
    const g=glyphFeedback()
    g.start('tap',rainFx,200,200,0)
    g.drag(300,200,20)
    expect(g.active).toBe(true)
    g.cancel()
    expect(g.active).toBe(false)
    expect(g.paint(probe().ctx,40,800,600,0,0)).toBe(false)

    const ordinary=glyphFeedback()
    ordinary.start('tap',fx,100,100,0)
    ordinary.drag(300,300,20)
    const paint=probe()
    expect(ordinary.paint(paint.ctx,20,640,480,300,300)).toBe(true)
    expect(paint.origins).toEqual([[100,100]])
    expect(paint.draws).toEqual([])
  })
})
