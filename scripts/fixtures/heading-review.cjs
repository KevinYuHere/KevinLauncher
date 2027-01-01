'use strict'

const assert = require('node:assert/strict')

// The gold axis belongs to the header and the curve is outside the clipping
// stage. Compare painted coordinates after reflow, scrolling and navigation.
module.exports = async function headingReview({run,until,click,button,nav,save,delay,win,baseline,width,height}) {
  await nav('设置')
  await until('document.querySelector(".page-header .page-subtitle")?.innerText.startsWith("应用")')
  const issues=[]
  const measure=async (name,capture=true)=>{
    if(capture) await save(name,470)
    else await delay(210)
    const state=await run(`(()=>{
      const el=document.querySelector('.page-header')
      const header=el.getBoundingClientRect()
      const tick=getComputedStyle(el,'::after')
      const curve=document.querySelector('.page-curve')
      const y=header.bottom-parseFloat(getComputedStyle(el).borderBottomWidth)-parseFloat(tick.bottom)-parseFloat(tick.height)/2
      const point=curve?.getBoundingClientRect().top+130
      return {name:${JSON.stringify(name)},window:innerWidth,scroll:el.closest('.page').scrollTop,
        axis:y,point,delta:point-y,active:!!curve?.offsetHeight}
    })()`)
    console.log('axis',JSON.stringify(state))
    if(!state.active || !(Math.abs(state.delta)<=1)) issues.push(state)
  }
  await measure('heading-app')
  await button('启动器设置')
  await until("document.querySelector('.page-subtitle').innerText==='启动器本体'")
  await measure('heading-launcher')
  await button('应用设置')
  await until("document.querySelector('.page-subtitle').innerText.startsWith('应用')")
  await measure('heading-back',false)
  const page="document.querySelector('.page')"
  const scrollable=await run(page+'.scrollHeight>'+page+'.clientHeight+10')
  if(scrollable) {
    await run(page+".scrollTop=72")
    await until(page+'.scrollTop>10')
  }
  await measure('heading-scroll')
  const narrow=width>650?470:900
  win.setContentSize(narrow,height)
  await until('innerWidth==='+narrow)
  await measure('heading-resize',false)
  await run(page+".scrollTop=0")
  await measure('heading-top',false)
  win.setContentSize(width,height)
  await until('innerWidth==='+width)
  await click('.rail-item[aria-label="主页"]')
  await until('document.querySelector(".home")')
  await delay(380)
  assert(!await run('document.querySelector(".page-curve")?.offsetHeight'))
  await nav('抽卡记录')
  await until('document.querySelector(".draw-toolbar")')
  await measure('heading-records')
  if (!baseline) {
    const caption=await run(`(()=>{
      const el=document.querySelector('.page-context.scroll-reveal[tabindex]')
      if(!el)return null
      const r=el.getBoundingClientRect()
      return {x:Math.round(r.x)+2,y:Math.round(r.y)+2,width:Math.min(82,Math.floor(r.width)-24),height:Math.floor(r.height)-4}
    })()`)
    const first=caption && (await win.webContents.capturePage(caption)).toBitmap()
    const reveal = await run(`(async()=>{
      const el=document.querySelector('.page-context.scroll-reveal')
      if(!el?.hasAttribute('tabindex'))return null
      const title=el.closest('.page-title')
      const before=title.getBoundingClientRect()
      el.focus({preventScroll:true,focusVisible:true})
      await new Promise(requestAnimationFrame)
      const animation=el.getAnimations().find(a=>a.animationName==='revealText')
      if(!animation) return {available:false,focused:el.matches(':focus-visible')}
      animation.finish()
      await new Promise(requestAnimationFrame)
      const copy=el.querySelector('.scroll-text-copy').getBoundingClientRect()
      const after=title.getBoundingClientRect()
      const stage=el.getBoundingClientRect()
      return {available:true,drift:Math.abs(after.height-before.height)+Math.abs(after.width-before.width),
        offset:Math.abs(copy.right-stage.right),copies:el.children.length}
    })()`)
    if(reveal){
      console.log('Long caption',JSON.stringify(reveal))
      assert(reveal.available && reveal.offset<=2 && reveal.copies===1 && reveal.drift<1)
      await save('heading-full',200)
      // A compositor can move the layout box but reuse a stale glyph mask.
      // Compare the painted beginning, keeping the focus ring and fade out.
      const last=(await win.webContents.capturePage(caption)).toBitmap()
      assert.equal(first.length,last.length)
      let changed=0
      for(let i=0;i<first.length;i+=4) {
        if(Math.max(...[0,1,2].map(k=>Math.abs(last[i+k]-first[i+k])))>48) changed++
      }
      console.log('Caption pixels',changed,'of',first.length/4)
      assert(changed > first.length/4*.035, 'the actual letters must roll to the end')
      await run("document.querySelector('.page-context').blur()")
    }
  }
  console.log('Axis alignment issues',JSON.stringify(issues))
  if(!baseline) assert.deepEqual(issues,[])
}
