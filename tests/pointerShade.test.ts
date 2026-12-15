import {afterEach,describe,expect,it,vi} from 'vitest'
import type {ThemeEffect} from '../src/shared/themePack'
import {glyphFeedback} from '../src/renderer/src/theme/glyphFeedback'
import {
  createRainField,
  RAIN_ATLAS_CELL,
  RAIN_FRONT_BOX,
  type RainMote
} from '../src/renderer/src/theme/signalField'

type Stop={offset:number;color:string}
type Draw={source:'atlas'|'halo';x:number;y:number;size:number;alpha:number;op:string}

class ProbeContext {
  font=''
  textBaseline=''
  textAlign=''
  fillStyle=''
  strokeStyle=''
  lineWidth=1
  shadowColor=''
  shadowBlur=0
  globalAlpha=1
  globalCompositeOperation='source-over'
  stops:Stop[]=[]
  draws:Draw[]=[]
  private stack:{alpha:number;op:string}[]=[]
  save(){this.stack.push({alpha:this.globalAlpha,op:this.globalCompositeOperation})}
  restore(){const previous=this.stack.pop();if(previous){this.globalAlpha=previous.alpha;this.globalCompositeOperation=previous.op}}
  beginPath(){} rect(){} clip(){} closePath(){} moveTo(){} lineTo(){} quadraticCurveTo(){} bezierCurveTo(){}
  arc(){} ellipse(){} fill(){} stroke(){} fillRect(){} fillText(){}
  createRadialGradient(){return {addColorStop:(offset:number,color:string)=>this.stops.push({offset,color})}}
  drawImage(image:{kind?:string},...args:number[]){
    this.draws.push({
      source:image.kind==='atlas'?'atlas':'halo',
      x:args.length===8?args[4]:args[0],
      y:args.length===8?args[5]:args[1],
      size:args.length===8?args[6]:args[2],
      alpha:this.globalAlpha,
      op:this.globalCompositeOperation
    })
  }
}

class ProbeCanvas {
  kind:'atlas'|'halo'
  width=0
  height=0
  ctx=new ProbeContext()
  constructor(kind:'atlas'|'halo'){this.kind=kind}
  getContext(){return this.ctx}
}

function installFieldDocument(){
  const canvases:ProbeCanvas[]=[]
  vi.stubGlobal('document',{createElement:()=>{
    // Every rain field creates exactly the glyph atlas first, then its halo.
    const canvas=new ProbeCanvas(canvases.length%2===0?'atlas':'halo')
    canvases.push(canvas)
    return canvas
  }})
  return canvases
}

const rainFx:ThemeEffect={kind:'glyphs',color:'#17468C',count:1,trail:false,glyphPaint:'rain',glyphLayout:'rain',releaseLayout:'rain',glyphStepMs:50}
const ordinaryFx:ThemeEffect={kind:'glyphs',color:'#17468C',count:1,trail:false,glyphStepMs:50}

function field(seed=4){
  const canvases=installFieldDocument()
  const rain=createRainField({color:'#17468C',density:30,direction:'down',layers:'front',seed,columns:1})
  return {rain,canvases}
}

const headDraws=(draws:Draw[])=>draws.filter(draw=>draw.source==='atlas'&&draw.size===RAIN_FRONT_BOX)
const haloDraws=(draws:Draw[])=>draws.filter(draw=>draw.source==='halo')
const signature=(draws:Draw[])=>headDraws(draws).map(draw=>`${draw.x}:${draw.y}:${draw.size}:${draw.alpha.toFixed(6)}`)

/** Parse the two hsla stops the signal field writes for the head bloom. */
function parseStop(color:string){
  const match=/^hsla\((\d+),\s*(\d+)%,\s*(\d+)%,\s*([\d.]+)\)$/.exec(color)
  if(!match) throw new Error('unexpected halo stop '+color)
  const hue=Number(match[1])/360,sat=Number(match[2])/100,light=Number(match[3])/100
  const q=light<0.5?light*(1+sat):light+sat-light*sat
  const p=2*light-q
  const channel=(t:number)=>{
    t=((t%1)+1)%1
    return t<1/6?p+(q-p)*6*t:t<1/2?q:t<2/3?p+(q-p)*(2/3-t)*6:p
  }
  return {r:channel(hue+1/3)*255,g:channel(hue)*255,b:channel(hue-1/3)*255,a:Number(match[4])}
}
function alphaAt(stops:Stop[],t:number){
  const first=parseStop(stops[0].color),middle=parseStop(stops[1].color)
  if(t<=stops[0].offset) return first.a
  if(t<=stops[1].offset) return first.a+(middle.a-first.a)*((t-stops[0].offset)/(stops[1].offset-stops[0].offset))
  return middle.a*(1-(t-stops[1].offset)/(stops[2].offset-stops[1].offset))
}
const sourceOver=(bg:number[],rgb:number[],alpha:number)=>bg.map((value,index)=>rgb[index]*alpha+value*(1-alpha))
const screenLayer=(bg:number[],rgb:number[],alpha:number)=>bg.map((value,index)=>alpha*(255-((255-value)*(255-rgb[index]))/255)+(1-alpha)*value)
const luminance=(rgb:number[])=>0.2126*rgb[0]+0.7152*rgb[1]+0.0722*rgb[2]

describe('pointer rain head bloom shade',()=>{
  afterEach(()=>vi.unstubAllGlobals())

  it('keeps the glyph canvas source-over and sends the bloom to an additive layer only',()=>{
    const {rain,canvases}=field()
    const main=new ProbeContext()
    const mote:RainMote={x:100,y:80,age:0,seed:31,rows:3,speed:1,life:1}
    rain.paintMotes(main as unknown as CanvasRenderingContext2D,[mote])
    // A caller with no additive layer gets glyphs only; the old source-over
    // halo must never be painted on the normal canvas.
    expect(haloDraws(main.draws)).toHaveLength(0)
    expect(main.draws.length).toBeGreaterThan(0)
    expect(main.globalCompositeOperation).toBe('source-over')

    const withoutGlow=signature(main.draws)
    main.draws=[]
    const glow=new ProbeContext()
    rain.paintMotes(main as unknown as CanvasRenderingContext2D,[mote],{glow:glow as unknown as CanvasRenderingContext2D})
    const bloom=haloDraws(glow.draws)
    expect(bloom).toHaveLength(1)
    // Source-over is only the mask inside the additive layer; the host sets
    // `mix-blend-mode: screen` on that layer (asserted in the lifecycle test),
    // so the page never receives this tint through source-over.
    expect(bloom[0].op).toBe('source-over')
    expect(bloom[0].alpha).toBeGreaterThan(0)
    expect(bloom[0].alpha).toBeLessThanOrEqual(0.26)
    // The shared painter's glyph stream is byte-for-byte the same whether or
    // not a glow target is supplied.
    expect(signature(main.draws)).toEqual(withoutGlow)
    expect(haloDraws(main.draws)).toHaveLength(0)
    expect(canvases[1].ctx.stops).toHaveLength(3)
  })

  it('reproduces the old source-over gray ring and proves screen only adds light',()=>{
    const {rain,canvases}=field()
    const main=new ProbeContext(),glow=new ProbeContext()
    rain.paintMotes(main as unknown as CanvasRenderingContext2D,[{x:100,y:80,age:0,seed:31,rows:3,speed:1,life:1}],{glow:glow as unknown as CanvasRenderingContext2D})
    const bloom=haloDraws(glow.draws)[0]
    const stops=canvases[1].ctx.stops
    const rgb=[parseStop(stops[0].color).r,parseStop(stops[0].color).g,parseStop(stops[0].color).b]
    const alpha=alphaAt(stops,0)*bloom.alpha
    // The old path composited this theme-tinted alpha source-over on the page.
    // One head already drops white luminance; several heads made the band.
    const one=sourceOver([255,255,255],rgb,alpha)
    const crowded=Array.from({length:4}).reduce<number[]>(previous=>sourceOver(previous,rgb,alpha),[255,255,255])
    expect(luminance(one)).toBeLessThan(255)
    expect(luminance(crowded)).toBeLessThan(luminance(one)-10)
    // The new additive layer is composited with CSS screen. Over the same
    // white, light gray and dark backdrops every channel and luminance can only
    // stay level or rise; no gray contour can be introduced.
    for(const background of [[255,255,255],[235,235,235],[18,20,28]]){
      const out=screenLayer(background,rgb,alpha)
      for(let channel=0;channel<3;channel++) expect(out[channel]).toBeGreaterThanOrEqual(background[channel]-1e-9)
      expect(luminance(out)).toBeGreaterThanOrEqual(luminance(background)-1e-9)
    }
  })

  it('keeps tap, hold and drag glyphs/timing identical while only the bloom moves layers',()=>{
    installFieldDocument()
    const scenarios:[string,(g:ReturnType<typeof glyphFeedback>)=>void,number[]][]=[
      ['tap',g=>{g.start('tap',rainFx,300,220,0);g.endPointer(800)},[0,40,64,120,240,520,900,1600,2400]],
      ['hold',g=>{g.start('tap',rainFx,300,220,0);g.start('hold',rainFx,300,220,300);g.drag(420,260,480);g.endPointer(1600)},[0,64,160,320,640,1000,1500,2000,3000]],
      ['drag',g=>{g.start('tap',rainFx,300,220,0);g.drag(700,300,200);g.drag(1000,360,700);g.endPointer(1200)},[0,64,200,400,800,1300,2200,3200]]
    ]
    for(const [name,run,times] of scenarios){
      const plain=glyphFeedback({density:30})
      const withGlow=glyphFeedback({density:30})
      run(plain);run(withGlow)
      const glow=new ProbeContext()
      let sawBloom=false
      for(const time of times){
        const plainCtx=new ProbeContext(),glowCtx=new ProbeContext()
        glow.draws=[]
        const plainActive=plain.paint(plainCtx as unknown as CanvasRenderingContext2D,time,1280,720,1000,360)
        const glowActive=withGlow.paint(glowCtx as unknown as CanvasRenderingContext2D,time,1280,720,1000,360,glow as unknown as CanvasRenderingContext2D)
        expect(glowActive,name).toBe(plainActive)
        expect(signature(glowCtx.draws),`${name}@${time}`).toEqual(signature(plainCtx.draws))
        expect(glowCtx.globalCompositeOperation).toBe('source-over')
        for(const draw of glowCtx.draws) expect(draw.source).toBe('atlas')
        // Every bloom stays on the layer the host screen-composites; no glyph
        // is ever sent there and the per-head alpha stays bounded.
        for(const draw of haloDraws(glow.draws)) expect(draw.op).toBe('source-over')
        if(haloDraws(glow.draws).length) sawBloom=true
        expect(haloDraws(glow.draws).every(draw=>draw.alpha<=0.26)).toBe(true)
      }
      expect(sawBloom,name).toBe(true)
      expect(withGlow.active,name).toBe(false)
    }
  })

  it('leaves ordinary glyph feedback and the old scene/bar/HUD rain painter untouched',()=>{
    installFieldDocument()
    const ordinary=glyphFeedback()
    ordinary.start('tap',ordinaryFx,100,100,0)
    const glow=new ProbeContext(),main=new ProbeContext()
    ordinary.paint(main as unknown as CanvasRenderingContext2D,20,640,480,100,100,glow as unknown as CanvasRenderingContext2D)
    expect(glow.draws).toHaveLength(0)
    expect(main.draws).toHaveLength(0)

    // `paint()` is the shared old rain (scene, game bar, HUD). It keeps painting
    // its head halo in source-over on its own host canvas and is not routed
    // through the pointer-only glow layer.
    const {rain,canvases}=field(7)
    const oldRain=new ProbeContext()
    rain.paint(oldRain as unknown as CanvasRenderingContext2D,1.2,800,600)
    expect(haloDraws(oldRain.draws).length).toBeGreaterThan(0)
    expect(haloDraws(oldRain.draws)[0].op).toBe('source-over')
    expect(canvases[1].ctx.stops).toHaveLength(3)
    expect(RAIN_ATLAS_CELL).toBe(32)
  })
})
