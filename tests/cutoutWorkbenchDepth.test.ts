import { afterEach, expect, it, vi } from 'vitest'
import { DEFAULT_PARALLAX, foregroundPlacement, isParallaxSettings, parallaxBleed, parallaxOffsets, wallpaperParallax } from '../src/shared/parallax'
import { canUseCutoutGpu, cleanMask, completeBackground, cutoutForeground, cutoutWorkingSize, guideSubjectEdges, naturalEdges, paintMask, refineMask, resegmentMarkedSubject } from '../src/renderer/src/cutoutImage'
import { rasterizeMarks } from '../src/renderer/src/cutoutMarks'

afterEach(() => vi.unstubAllGlobals())

it('limits videos to single-plane motion without changing shared image defaults or waking an off wallpaper', () => {
  for (const mode of ['smart','pair','single','off'] as const) {
    const saved = {...DEFAULT_PARALLAX, mode, background:-19, tilt:3}
    for (const extension of ['mp4','WEBM','M4V','mov','mkv','avi']) {
      const effective = wallpaperParallax('旅行.' + extension, saved)
      expect(effective).toEqual({...saved, mode:mode === 'off' ? 'off' : 'single'})
    }
    expect(wallpaperParallax('旅行.webp',saved)).toBe(saved)
    expect(wallpaperParallax(undefined,saved)).toBe(saved)
    expect(saved.mode).toBe(mode)
  }
})

function image(width: number, height: number, pixel: (x: number, y: number) => number[]) {
  class Raster {
    constructor(public data: Uint8ClampedArray, public width: number, public height: number) {}
  }
  vi.stubGlobal('ImageData', Raster)
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(pixel(x,y), (y * width + x) * 4)
  return new Raster(data, width, height) as ImageData
}

it('chooses the GPU runtime only when an adapter exists', async () => {
  expect(await canUseCutoutGpu(undefined)).toBe(false)
  expect(await canUseCutoutGpu({ requestAdapter: async () => null })).toBe(false)
  expect(await canUseCutoutGpu({ requestAdapter: async () => { throw Error('not supported') } })).toBe(false)
  expect(await canUseCutoutGpu({ requestAdapter: async () => ({}) })).toBe(true)
})

it('sizes a 16K work copy for viewport cover, display density and bleed while bounding unusually large displays', () => {
  const viewport = {width: 1024, height: 600, dpr: 2, bleed: 32}
  expect(cutoutWorkingSize(16384, 8192, viewport)).toEqual({ width: 2656, height: 1328 })
  expect(cutoutWorkingSize(320, 200, viewport)).toEqual({ width: 320, height: 200 })
  const large = cutoutWorkingSize(16000, 16000, {...viewport, dpr: 100})
  expect(large.width * large.height).toBeLessThanOrEqual(12 * 1024 * 1024)
})

it.each([[1,1],[1,9],[17,1],[17,13]])('matches a reference edge filter, including image borders (%i by %i)', (w,h) => {
  const seed = Uint8ClampedArray.from({length: w*h}, (_, i) => (i*73+3)%256)
  for (const grow of [-6,-1,1,6]) {
    const result = refineMask(seed,w,h,{...naturalEdges,grow})
    const ref = seed.map((_,i) => {
      let n = grow < 0 ? 255 : 0
      for (let y = Math.max(0,Math.floor(i/w)-Math.abs(grow)); y <= Math.min(h-1, Math.floor(i/w)+Math.abs(grow)); y++) {
        for (let x = Math.max(0,i%w-Math.abs(grow)); x <= Math.min(w-1,i%w+Math.abs(grow)); x++)
          n = grow < 0 ? Math.min(n, seed[y*w+x]) : Math.max(n, seed[y*w+x])
      }
      return n
    })
    expect(result).toEqual(ref)
  }
  const mean = (data: Uint8ClampedArray, axis: number) => data.map((_,i) => {
    let sum = 0
    for (let k=-4; k<=4; k++) {
      const x = Math.max(0,Math.min(w-1,i%w+(axis===0?k:0)))
      const y = Math.max(0,Math.min(h-1,Math.floor(i/w)+(axis===1?k:0)))
      sum += data[y*w+x]
    }
    return sum / 9
  })
  expect(refineMask(seed,w,h,{...naturalEdges,feather:4})).toEqual(mean(mean(seed,0),1))
})

it('fills the subject and its fringe without borrowing subject colours or changing intact donors', () => {
  const w=91,h=57
  const source=image(w,h,(x,y) => x>=22 && x<=55 && y>=10 ? [250,5,60,255] : [37,120,170,255])
  const mask=Uint8ClampedArray.from({length:w*h},(_,i)=>i%w>=23 && i%w<=54 && Math.floor(i/w)>=11?255:0)
  const fixed=completeBackground(source,mask)
  for (let i=0;i<w*h;i++) {
    const delta=Math.abs(fixed.data[i*4]-37)+Math.abs(fixed.data[i*4+1]-120)+Math.abs(fixed.data[i*4+2]-170)
    expect(delta).toBe(0)
    expect(fixed.data[i*4+3]).toBe(255)
  }
})

it('preserves transparent artwork, applies despill at soft edges and keeps the source intact', () => {
  const source=image(2,1,x=>x ? [125,100,50,128] : [200,0,0,0])
  const back=image(2,1,()=>[50,100,50,255])
  const front=cutoutForeground(source,new Uint8ClampedArray([255,128]),100,back)
  expect([...front.data]).toEqual([200,0,0,0,199,100,50,64])
  expect(source.data[4]).toBe(125)
})

it('guides an enlarged soft matte with the original colour edge and leaves ambiguous hairs alone', () => {
  const mask = new Uint8ClampedArray([0, 0, 75, 180, 255, 255])
  const source = image(6, 1, x => x < 3 ? [12, 32, 55, 255] : [160, 205, 240, 255])
  const refined = guideSubjectEdges(source, mask, 3)
  expect(refined[2]).toBeLessThan(75)
  expect(refined[3]).toBeGreaterThan(180)
  expect(guideSubjectEdges(image(6, 1, () => [20, 20, 20, 255]), mask, 3)).toEqual(mask)
})

it('keeps magnetic point edits on their local colour, then removes tiny disconnected specks', () => {
  const w=40,h=30,source=image(w,h,(x)=>x<20?[255,235,230,255]:[10,20,70,255])
  const mask=new Uint8ClampedArray(w*h)
  paintMask(source,mask,12,12,6,true,0.9,true,true)
  expect(mask[12*w+12]).toBe(255)
  expect(mask[12*w+21]).toBe(0)
  mask[w*h-1]=255
  cleanMask(mask,w,h)
  expect(mask[w*h-1]).toBe(0)
  expect(mask[12*w+12]).toBe(255)
})

it('respects signed motion, pinning, extreme composition and old breathing preferences', () => {
  const settings = {...DEFAULT_PARALLAX, mode:'smart' as const, tilt:6, scale:0.5, anchorX:50, anchorY:-50,
    locks:{top:false,bottom:true,left:true,right:false}}
  const old = {...settings}
  delete old.breatheAmount
  expect(isParallaxSettings(old)).toBe(true)
  expect(isParallaxSettings({...settings,breatheAmount:21})).toBe(false)
  expect(parallaxOffsets(settings,1,1)).toMatchObject({frontY:0,frontX:-24,backX:10,backY:7})
  const opposite = parallaxOffsets(settings,-1,-1)
  expect(opposite.frontX).toBe(0)
  expect(opposite.frontY).toBeCloseTo(16.8)
  const width=1920,height=1080,bleed=parallaxBleed(width,height,settings)
  const layout=foregroundPlacement(settings,width,height,bleed)
  expect(layout.y+(height+bleed*2)*layout.scale/2).toBeGreaterThanOrEqual(height/2)
  expect(layout.x-(width+bleed*2)*layout.scale/2).toBeLessThanOrEqual(-width/2)
})


it('re-segments adjoining colours with coarse keep/remove marks and preserves distant matte details', () => {
  const width=96,height=32,pixels=new Uint8ClampedArray(width*height*4),prior=new Uint8ClampedArray(width*height).fill(100)
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const at=(y*width+x)*4
    pixels.set(x<48?[220,50,45,255]:[30,90,190,255],at)
  }
  const image={width,height,data:pixels} as ImageData
  const marks=[{x:41,y:16,radius:2,keep:true},{x:55,y:16,radius:2,keep:false}]
  const matte=resegmentMarkedSubject(image,prior,marks),at=(x:number)=>matte[16*width+x]
  expect(at(41)).toBe(255);expect(at(55)).toBe(0)
  expect(at(45)).toBeGreaterThan(225);expect(at(49)).toBeLessThan(20)
  expect(matte[0]).toBe(100);expect(matte[95]).toBe(100)
  expect(prior[16*width+41]).toBe(100)
  expect(()=>resegmentMarkedSubject(image,prior,[])).toThrow('标记')
})

it('honours the last scribble at overlaps and transparent source pixels at downsampled resolutions', () => {
  const width=1200,height=22,pixels=new Uint8ClampedArray(width*height*4).fill(255)
  const prior=new Uint8ClampedArray(width*height).fill(160)
  pixels[(width*10+600)*4+3]=0
  const image={width,height,data:pixels} as ImageData
  const marks=[{x:600,y:10,radius:9,keep:false},{x:600,y:10,radius:3,keep:true}]
  const output=resegmentMarkedSubject(image,prior,marks)
  expect(output[width*10+600]).toBe(0)
  expect(output[width*10+601]).toBe(255)
  expect(output[width*10+607]).toBe(0)
  expect(output[0]).toBe(160)
})

it('fills a concave lasso at source resolution and honours a later overlapping removal', () => {
  const polygon=[{x:1,y:1},{x:9,y:1},{x:9,y:4},{x:4,y:4},{x:4,y:9},{x:1,y:9}]
  const mark={x:1,y:1,radius:0,keep:true,polygon}
  const labels=rasterizeMarks(12,12,[mark,{x:2,y:6,radius:1,keep:false}])
  expect(labels[2*12+7]).toBe(1)
  expect(labels[6*12+2]).toBe(-1)
  expect(labels[7*12+7]).toBe(0)
  expect(labels[9*12+3]).toBe(0)
})
