'use strict'

const assert = require('node:assert/strict')

// Exercise the editor with the generated landscape, without invoking the
// segmentation model, a save operation or a native picker.
module.exports=async function workbenchReview({run,until,click,button,nav,see,save,delay,baseline}){
  await nav('外观')
  await button('2.5D 视差')
  await see('.depth-settings [aria-label="显示方式"]','center')
  await click('.depth-settings [aria-label="显示方式"]')
  await button('智能抠图双层')
  await button('打开抠图工作台')
  await until("document.querySelector('.cutout-area canvas')?.width>300 && !document.querySelector('.cutout-tools .primary').disabled",run,14000)
  const errors=[]
  const check=async label=>{
    await save(label,460)
    const issues=await run(`(()=>{
      const bad=[]
      const bench=document.querySelector('.cutout-workbench')
      const panel=bench.querySelector('aside')
      const area=bench.querySelector('.cutout-area')
      const r=area.getBoundingClientRect()
      if(r.width<180||r.height<112||r.bottom>innerHeight) bad.push(['work area',r.width,r.height,r.bottom])
      for(const el of [bench,panel,...bench.querySelectorAll('header, .cutout-content, .cutout-tools, .segmented, .settings-row')]){
        if(el.offsetWidth&&el.scrollWidth>el.clientWidth+2) bad.push([el.className||el.tagName,el.clientWidth,el.scrollWidth])
      }
      const headers=[...bench.querySelectorAll('header button')].map(el=>el.getBoundingClientRect())
      if(headers.some(b=>b.left<0||b.right>innerWidth||b.top<0||b.bottom>r.top+1))bad.push(['header outside'])
      if(headers.some(b=>Math.abs(b.top+b.height/2-headers[0].top-headers[0].height/2)>1))bad.push(['unaligned actions'])
      if(!panel.hidden){
        const p=panel.getBoundingClientRect()
        if(p.width<140||p.height<110||p.bottom>innerHeight||p.right>innerWidth) bad.push(['panel',p.width,p.height,p.bottom,p.right])
        const title=panel.querySelector('.collapse.open .collapse-head')
        if(title&&panel.clientHeight<210&&title.getBoundingClientRect().top-p.top>3)bad.push(['sticky header gap',title.getBoundingClientRect().top-p.top])
      }
      return bad
    })()`)
    if(issues.length) errors.push([label,issues])
  }
  await check('cutout')
  await click('.cutout-tools [data-seg=manual]')
  await see('.cutout-tools [aria-label="修补工具"]','center')
  await click('.cutout-tools [aria-label="修补工具"]')
  await until('document.querySelector("[role=listbox]")')
  await check('cutout-menu')
  await click('[role=option][aria-selected=true]')
  await until('!document.querySelector("[role=listbox]")')
  await click('.cutout-tools [data-seg=preview]')
  await button('边缘与构图')
  await until('document.querySelector(".cutout-tools .collapse.open .collapse-inner")?.getBoundingClientRect().height > 200')
  await see('.cutout-tools .collapse.open [role=checkbox]','center')
  await until(`(()=>{
    const box=document.querySelector('.cutout-tools .collapse.open [role=checkbox]').getBoundingClientRect()
    const tools=document.querySelector('#cutout-tool-panel').getBoundingClientRect()
    return box.top >= tools.top && box.bottom <= tools.bottom
  })()`)
  await check('cutout-edges')
  await button('收起工具')
  await until('document.querySelector("#cutout-tool-panel").hidden')
  await run(`(()=>{
    const el=document.querySelector('.cutout-area')
    const b=el.getBoundingClientRect()
    el.dispatchEvent(new WheelEvent('wheel',{bubbles:true,clientX:b.left+b.width*.52,clientY:b.top+b.height*.46,deltaY:-260}))
  })()`)
  const zoom='getComputedStyle(document.querySelector(".cutout-area canvas")).transform'
  await until('new DOMMatrix('+zoom+').a>1.3')
  await check('cutout-zoom')
  await button('适应画布')
  await until('new DOMMatrix('+zoom+').a===1')
  await button('展开工具')
  await until('!document.querySelector("#cutout-tool-panel").hidden')
  if(!baseline){
    const key=async(k,count=1)=>run(`(()=>{
      const el=document.querySelector('.cutout-area canvas')
      el.focus({preventScroll:true})
      for(let i=0;i<${count};i++)el.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(k)},shiftKey:true,cancelable:true,bubbles:true}))
    })()`)
    await key('+')
    await until('new DOMMatrix('+zoom+').a>1.15 && document.querySelector(".cutout-readout b")?.textContent==="120%"')
    await key('ArrowLeft',30)
    await key('ArrowUp',30)
    await until('new DOMMatrix('+zoom+').e < -50 && new DOMMatrix('+zoom+').f < -30')
    await delay(120)
    const reachable=await run(`(()=>{
      const area=document.querySelector('.cutout-area')
      const stage=area.getBoundingClientRect(), image=area.querySelector('canvas').getBoundingClientRect()
      const lasso=area.querySelector('.cutout-lasso').getBoundingClientRect()
      return image.right>=stage.left+34 && image.bottom>=stage.top+34 &&
        ['left','right','top','bottom'].every(k=>Math.abs(lasso[k]-image[k])<1.1)
    })()`)
    assert(reachable, 'even a very large pan must keep the image reachable and the lasso aligned')
    await key('0')
    await until('new DOMMatrix('+zoom+').isIdentity && document.querySelector(".cutout-readout b")?.textContent==="100%"')
  }
  await delay(200)
  console.log('Workbench layout issues',JSON.stringify(errors))
  if(!baseline) assert.deepEqual(errors,[])
}
