'use strict'

const assert = require('node:assert/strict')

// Synthetic read-only history fixtures. No image picker, network or persistent
// history handler is installed. The last step always dismisses the preview.
function populate(answers, long) {
  const analysis = answers['gameHistory:screenshot:analyze']
  const pool = '天际来信' + (long ? '·星轨上的信号'.repeat(6) : '')
  analysis.categories = [{id:'fork',label:long ? '限定角色与特殊活动卡池'.repeat(3) : '角色限定'}, {id:'base',label:'常驻'}]
  const seed = analysis.preview.rows[0]
  analysis.preview.rows = ['雾岚','星尘','集点赠礼','霜月','雪花'].map((itemName,position)=>({
    ...seed, key:'row'+position, position, kind:position===2?'gift':'pull',
    count:position===2?3:1, uid:'102936405', rankType:position===0?5:4, itemName, category:'fork', poolName:pool
  }))
  answers['gameHistory:petit:ocr'].lines = [
    '画眉与白桦', '星海唤舟', '2026-12-21 19:40:25', '雪地', '小夜灯', '5', '1',
    '向日葵与花园', '远山露水', '烛火', '2026-12-16 12:31:12', '初雪', '拾光', '窗棂',
    long ? 'FirstLightOfSpring'.repeat(20) : '春日记事'
  ].map((text,index)=>({line:index+1,text}))
}

async function review({run, until, click, button, nav, see, save, delay, baseline}) {
  const failures=[]
  const manage=async (index,label)=>{
    await click('.rail-item[aria-label="主页"]')
    await until('document.querySelector(".home")')
    await run('document.querySelectorAll(".game-chip:not(.daily-chip)")['+index+'].click()')
    await until("document.querySelector('.hi-title')?.textContent.startsWith("+JSON.stringify(label)+")")
    await nav('抽卡记录')
    await click('.draw-toolbar button[data-seg="manage"]')
    await until('document.querySelector(".draw-toolbar [data-seg=manage].active")')
  }
  const field=async (label,value)=>{
    const ref='document.querySelector('+JSON.stringify('[aria-label="'+label+'"]')+')'
    await until(ref)
    await run(`(()=>{
      const el=${ref}
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)})
      el.dispatchEvent(new Event('input',{bubbles:true}))
    })()`)
    await until(ref+'.value==='+JSON.stringify(value))
  }
  const inspect=async (label,target)=>{
    if(target) await see(target,'center')
    await save(label,340)
    const issues=await run(`(()=>{
      const scope=document.querySelector('[role=dialog]')||document.querySelector('.page')
      const overflow=[scope,...scope.querySelectorAll('.history-fields,.modal-body,.modal-footer,[role=table],[role=row],[role=cell],div')].filter(el=>
        el.clientWidth && el.scrollWidth>el.clientWidth+2 && ['auto','scroll'].includes(getComputedStyle(el).overflowX))
      const list=overflow.map(el=>[el.className||el.role||el.tagName,el.clientWidth,el.scrollWidth])
      for(const el of scope.querySelectorAll('.modal-footer button,.modal-close,.select-menu:not(.closing)')){
        const r=el.getBoundingClientRect()
        if(r.left<-1||r.top<-1||r.bottom>innerHeight+1||r.right>innerWidth+1) list.push([el.className,'outside'])
      }
      return list
    })()`)
    if(issues.length) failures.push([label,issues])
  }
  const close=async name=>{
    await click('[aria-label="'+name+'"]')
    await until('!document.querySelector("[role=dialog]")')
  }
  await manage(1,'异环')
  await button('选择历史截图并识别')
  await until('document.querySelector("#nte-batch-category")')
  const submit='document.querySelector(".history-dialog .modal-footer .primary")'
  assert(await run(submit+'.disabled'))
  await inspect('nte')
  if(!baseline) {
    const choose=async (selector,rank)=>{
      await see(selector,'center')
      await click(selector)
      await until('document.querySelectorAll("[role=option]").length===6')
      await run('document.querySelectorAll("[role=option]")['+rank+'].click()')
      await until('!document.querySelector("[role=listbox]")')
    }
    const chosen=()=>run(`[...document.querySelectorAll('.history-record [aria-label$="行星级"]')].map(el=>el.innerText.trim())`)
    await choose('#nte-batch-rank',5)
    assert.deepEqual(await chosen(),['5★','5★','5★','5★'])
    await choose('[aria-label="第 1 行星级"]',3)
    await choose('#nte-batch-rank',4)
    assert.deepEqual(await chosen(),['3★','4★','4★','4★'])
  }
  await inspect('nte-rows','[aria-label="第 1 行星级"]')
  await click('[aria-label="第 1 行卡池类型"]')
  await until('document.querySelector("[role=listbox]")')
  await inspect('nte-options')
  await click('[role=option][aria-selected=true]')
  await until('!document.querySelector("[role=listbox]")')
  await click('.history-dialog [role=checkbox]')
  await until('!'+submit+'.disabled')
  await inspect('nte-gift','[aria-label="第 4 行道具名"]')
  await close('关闭截图核对')
  await manage(2,'星布谷地')
  await inspect('petit','#petit-manual-category')
  await button('从图片提取文字')
  await until('document.querySelector("#petit-ocr-source")')
  await inspect('ocr')
  await inspect('ocr-fields','#petit-ocr-field')
  await click('#petit-ocr-field')
  await until('document.querySelectorAll("[role=option]").length>=6')
  await inspect('ocr-options')
  await run('document.querySelectorAll("[role=option]")[1].click()')
  await until('!document.querySelector("[role=listbox]")')
  await button('加入待填列表')
  await inspect('ocr-staged','[aria-label="星布谷地图片文字待填列表"]')
  await button('确认填入草稿')
  await until('!document.querySelector("[role=dialog]")')
  assert.equal(await run('document.querySelector(\'[aria-label="第 1 条物品名称"]\').value'),'画眉与白桦')
  await field('第 1 条祈愿或活动名称','星海唤舟')
  await field('第 1 条当地时间','2026-12-21 19:40:25')
  await inspect('manual','[aria-label="第 1 条当地时间"]')
  await button('预览并确认')
  await until('document.querySelector(\'[aria-label="关闭手动记录核对"]\')')
  await inspect('manual-check','[aria-label="星布谷地手动记录核对表"]')
  await close('关闭手动记录核对')
  await manage(3,'明日方舟')
  await inspect('endfield','[aria-label="当前终末地角色 ID"]')
  console.log('History layout issues',JSON.stringify(failures))
  if(!baseline) assert.deepEqual(failures,[])
}

module.exports={populate,review}
