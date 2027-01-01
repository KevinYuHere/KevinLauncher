'use strict'

// All inputs are generated in the offscreen renderer. Never show a file picker.
const assert = require('node:assert/strict')
const {ipcMain} = require('electron')

module.exports = async function cropReview({run,until,click,save,delay,web,buffers,baseline}) {
  const picker = '.modal .icon-picker-sm .launcher-icon'
  const src = '.modal .icon-picker-sm .launcher-icon img'
  const dialog = '.modal[aria-label="裁剪图标"]'
  let image=buffers.main
  ipcMain.handle('dialog:pickIconSource', () => ({dataUrl:'data:image/png;base64,'+image,path:'D:/Pictures/练习图.png'}))
  const open = async () => {
    await run('document.querySelector('+JSON.stringify(picker)+').focus()')
    await click(picker)
    await until('document.querySelector(".crop-img")?.naturalWidth>0')
    await delay(340)
  }
  const bounds = () => run('('+function measureCrop(){
    const rect=sel=>document.querySelector(sel).getBoundingClientRect()
    const body=document.querySelector('.crop-stage').parentElement
    const stage=rect('.crop-stage'), crop=rect('.crop-box'), img=rect('.crop-img')
    const slider=rect('.crop-zoom'), hint=rect('.crop-hint')
    return {vertical:body.scrollHeight-body.clientHeight,horizontal:body.scrollWidth-body.clientWidth,
      side:stage.width,cropHeight:crop.height,crop:crop.width,zoom:img.width/crop.width,
      x:(img.x+img.width/2-crop.x-crop.width/2)/crop.width,
      y:(img.y+img.height/2-crop.y-crop.height/2)/crop.height,
      controlsVisible:hint.bottom<=body.getBoundingClientRect().bottom&&slider.top>=stage.bottom}
  }.toString()+')()')
  const key = async (key,shiftKey=false)=>run('document.querySelector(".crop-stage").dispatchEvent(new KeyboardEvent("keydown",'+
    JSON.stringify({key,shiftKey,cancelable:true,bubbles:true})+'))')
  const finish=async()=>{
    await click(dialog+' .modal-footer .primary')
    await until('!document.querySelector(".crop-stage") && document.querySelector('+JSON.stringify(src)+')?.naturalWidth===256')
    await delay(250)
    return run('('+function result(){
      const img=document.querySelector('.modal .icon-picker-sm .launcher-icon img')
      const c=document.createElement('canvas')
      c.width=c.height=256
      const ctx=c.getContext('2d',{willReadFrequently:true})
      ctx.drawImage(img,0,0)
      const alpha=(x,y)=>ctx.getImageData(x,y,1,1).data[3]
      return [img.naturalWidth,img.naturalHeight,alpha(128,8),alpha(128,128),alpha(128,247)]
    }.toString()+')()')
  }

  await open()
  await save('crop-fit',300)
  const initial=await bounds()
  console.log('crop geometry',JSON.stringify(initial))
  assert(Math.abs(initial.zoom-1)<.003,'fit the whole image in the square')
  assert(Math.abs(initial.x)<.002&&Math.abs(initial.y)<.002)
  if(!baseline){
    assert(initial.vertical<=1&&initial.horizontal<=1&&initial.controlsVisible,'full crop and controls must fit in the dialog')
    assert(Math.abs(initial.crop-initial.cropHeight)<1,'crop must stay square')
    assert(initial.crop>=144,'keep an editable selection on compact screens')
  }
  assert.deepEqual(await finish(),[256,256,0,255,0])
  await save('crop-result',280)
  const original=await run('document.querySelector('+JSON.stringify(src)+').src')
  await open()
  const centre=await run('(()=>{const r=document.querySelector(".crop-box").getBoundingClientRect();return [Math.round(r.left+r.width/2),Math.round(r.top+r.height/2)]})()')
  const wheel=async deltaY=>run('document.querySelector(".crop-stage").dispatchEvent(new WheelEvent("wheel",{clientX:'+centre[0]+',clientY:'+centre[1]+',deltaY:'+deltaY+',bubbles:true,cancelable:true}))')
  await wheel(-550)
  await delay(180)
  await key('ArrowRight',true)
  await key('ArrowDown')
  await delay(130)
  const moved=await bounds()
  assert(moved.zoom>2&&moved.x>0&&moved.y>0)
  await save('crop-zoom',240)
  if(!baseline){
    // Send the gesture only to this test's invisible renderer.
    const drag=async(type,dx,dy,buttons)=>web.debugger.sendCommand('Input.dispatchMouseEvent',{
      type,x:centre[0]+dx,y:centre[1]+dy,button:'left',buttons,clickCount:1
    })
    await drag('mousePressed',0,0,1)
    await drag('mouseMoved',-34,12,1)
    await drag('mouseReleased',-34,12,0)
    await delay(150)
    const dragged=await bounds()
    assert(Math.abs(dragged.x-moved.x+34/moved.crop)<.01&&Math.abs(dragged.y-moved.y-12/moved.crop)<.01,
      'drag must use the displayed crop scale: '+JSON.stringify({moved,dragged}))
    await click('.crop-zoom button')
    await delay(100)
    const reset=await bounds()
    assert(Math.abs(reset.zoom-1)<.003&&Math.abs(reset.x)<.002&&Math.abs(reset.y)<.002)
  }
  await key('Escape')
  await until('!document.querySelector(".crop-stage")')
  assert.equal(await run('document.querySelector('+JSON.stringify(src)+')?.src'),original,'cancel preserves the previous icon')
  if(!baseline)assert(await run('document.activeElement?.matches('+JSON.stringify(picker)+')'),'return focus to the icon button')
  await open()
  await wheel(-800)
  await delay(140)
  assert.deepEqual(await finish(),[256,256,255,255,255])
  image=buffers.icons[0]
  await open()
  assert.deepEqual(await finish(),[256,256,255,255,255])
  if(!baseline){
    image='aW52YWxpZA=='
    await click(picker)
    await until('document.querySelector('+JSON.stringify(dialog+' [role=status]')+')')
    await save('crop-error',240)
    assert(!await run('document.querySelector('+JSON.stringify(dialog+' .modal-footer .primary')+')'))
    await click(dialog+' .modal-footer .btn')
    await until('!document.querySelector('+JSON.stringify(dialog)+')')
    assert(await run('document.querySelector('+JSON.stringify(src)+')?.naturalWidth===256'))
  }
}
