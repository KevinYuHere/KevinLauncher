'use strict'

// Operate only in the invisible test renderer. All entries are synthetic.
const assert = require('node:assert/strict')

module.exports = async function keyboardReview({run, until, click, save, delay, web, baseline, captureProbe, luminance}) {
  const failures=[]
  const expect=(value,why)=>{ if(!value) failures.push(why) }
  // Compare the ring against the same render with just that outline hidden.
  // Sample the straight edges away from the corners, using actual device pixels.
  const measureRing=async name=>{
    const info=await run(`(()=>{
      const el=document.activeElement,s=getComputedStyle(el),r=el.getBoundingClientRect()
      return {color:s.outlineColor,width:parseFloat(s.outlineWidth),offset:parseFloat(s.outlineOffset),
        source:s.getPropertyValue('--focus-source'),ink:s.getPropertyValue('--focus-ink'),
        clip:s.clipPath.slice(0,32),inset:el.hasAttribute('data-inset-focus'),
        recipe:el.dataset.klKeyboardFocus,box:[r.left,r.top,r.width,r.height]}
    })()`)
    if (['corners','underline'].includes(info.recipe)) {
      expect(info.recipe!=='corners'||await has('.kl-keyboard-corners'),'Missing keyboard corners')
      console.log('focus treatment',name,JSON.stringify(info))
      return
    }
    const visible=await captureProbe(web,delay,'')
    const hidden=await captureProbe(web,delay,'html:root:root:root:root:root .app :focus-visible{outline-color:transparent!important}')
    const {width,height}=visible.frame.getSize()
    const read=(bytes,x,y)=>{
      const index=4*(width*Math.floor(y)+Math.floor(x))
      return luminance([bytes[index+2],bytes[index+1],bytes[index]])+.05
    }
    const [x,y,w,h]=info.box,d=info.offset+1
    const ratios=[]
    for(const t of [.32,.41,.5,.59,.68]){
      for(const [px,py] of [[x+w*t,y-d],[x+w*t,y+h+d],[x-d,y+h*t],[x+w+d,y+h*t]]) {
        if(px<0||py<0||px>=width||py>=height)continue
        const a=read(visible.bytes,px,py),b=read(hidden.bytes,px,py)
        ratios.push(Math.max(a,b)/Math.min(a,b))
      }
    }
    ratios.sort((a,b)=>a-b)
    const median=ratios[Math.floor(ratios.length/2)]||0
    console.log('ring',name,median.toFixed(2),ratios.length,JSON.stringify(info))
    expect(info.width>=2 && ratios.length>=15 && median>=3,name+' ring contrast or visible area')
  }
  const focus=async s=>{
    await run('document.querySelector('+JSON.stringify(s)+').focus({focusVisible:true})')
    await delay(50)
  }
  const key=async (key,extra={})=>{
    await run("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',"+
      JSON.stringify({bubbles:true,cancelable:true,key,...extra})+"))")
    await delay(60)
  }
  const tab=async (reverse=false)=>{
    for(const type of ['rawKeyDown','keyUp']){
      await web.debugger.sendCommand('Input.dispatchKeyEvent',{ type, windowsVirtualKeyCode:9,
        key:'Tab', code:'Tab', modifiers:reverse?8:0 })
    }
    await delay(120)
  }
  const edit='.modal .inline-edit .inline-edit-btn'
  const select='[aria-label="绑定游戏模块"]'
  const input='.modal .inline-edit-input'
  const text='.modal .inline-edit-text'
  const has=s=>run('!!document.querySelector('+JSON.stringify(s)+')')
  const focused=s=>run('document.activeElement.matches('+JSON.stringify(s)+')')
  const value=()=>run('document.querySelector('+JSON.stringify(text)+')?.textContent')
  const dialog=()=>has('.modal[role=dialog]')
  const open=async()=>{
    if(await dialog())return
    await focus('.game-add')
    await click('.game-add')
    await until('document.querySelector(".modal .inline-edit-text")')
    await delay(350)
  }
  const start=async text=>{
    await focus(edit)
    await click(edit)
    await until("document.activeElement.matches('.modal .inline-edit-input')")
    await run(`(()=>{
      const el=document.activeElement
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(text)})
      el.dispatchEvent(new Event('input',{bubbles:true}))
    })()`)
    await delay(45)
  }
  await open()
  const close='.modal[role=dialog] .modal-close'
  const was=await value()
  await start('未提交的草稿')
  await save('keyboard-edit',300)
  await key('Escape')
  await delay(380)
  expect(await dialog(),'Escape during inline editing dismissed the parent dialog')
  if (await dialog()){
    expect(await value()===was,'Cancelled text changed the outer draft')
    expect(await focused(edit),'Editing did not restore the edit button on Escape')
  }
  await open()
  await start('中文输入法')
  await key('Enter',{isComposing:true})
  expect(await has(input),'Enter committed the active composition')
  if(await has(input)){
    await key('Escape',{isComposing:true})
    await delay(380)
    expect(await has(input),'Escape closed a form while composing')
  }
  await open()
  if(!await has(input))await start('一个新名字')
  await key('Enter')
  expect(await focused(edit),'Editing did not restore the edit button on Enter')
  if(await focused(edit)){
    await delay(280)
    await measureRing('edit')
  }
  expect(['中文输入法','一个新名字'].includes(await value()),'Enter did not commit the edit')
  await focus(select)
  await delay(300)
  await measureRing('module')
  await key('ArrowDown')
  await until("document.querySelector('.select-menu')")
  await key('End')
  const active="document.getElementById(document.activeElement.getAttribute('aria-activedescendant'))"
  expect(await run(active+"?.matches('[role=option]:last-child')"),'End did not highlight the last option')
  await save('keyboard-select',300)
  await key('Escape')
  await delay(280)
  expect(!await has('.select-menu') && await focused(select),'Escape did not close only the listbox')
  await open()
  await focus(select)
  await key('ArrowDown')
  await key('End')
  await key('Escape')
  await key('ArrowDown')
  await delay(230)
  expect(await run(`(()=>{const el=${active};if(!el)return false
    const r=el.getBoundingClientRect(), p=el.closest('.select-options').getBoundingClientRect()
    return el.matches('[aria-selected=true]') && r.top>=p.top-1 && r.bottom<=p.bottom+1})()`),'Rapidly reopened menu hid its selected option')
  await tab()
  await delay(280)
  expect(!await has('.select-menu')&&await focused('.modal *')&&!await focused(select),'Tab remained in the list or left the dialog')
  await focus(close)
  await tab(true)
  expect(!await focused(close)&&await focused('.modal *'),'Shift+Tab failed to wrap inside dialog')
  await tab()
  expect(await focused(close),'Tab failed to wrap back to first action')
  await save('keyboard-close',220)
  await measureRing('close')
  await key('Escape')
  await until("!document.querySelector('.modal')")
  await delay(160)
  expect(await focused('.game-add'),'Closing the dialog did not refocus its opener')
  console.log('keyboard', JSON.stringify(failures))
  if(!baseline)assert.deepEqual(failures,[])
}
