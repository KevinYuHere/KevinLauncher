// Verify visible airborne particles independently of the accumulated snow caps.
const assert = require('node:assert/strict')
const sleep = ms => new Promise(resolve => setTimeout(resolve,ms))

exports.trackSnowFrames = `
  window.snowFrame = { paints:0, points:[] };
  const proto=CanvasRenderingContext2D.prototype;
  for (const method of ['clearRect','ellipse','drawImage']) {
    const original=proto[method];
    proto[method]=function(...args){
      if(this.canvas.className==='kl-weather'){
        if(method==='clearRect'){ window.snowFrame.paints++; window.snowFrame.points=[]; }
        if(method==='ellipse')window.snowFrame.points.push([args[0],args[1]]);
        if(method==='drawImage'){
          const t=this.getTransform(), scale=this.canvas.width/innerWidth;
          window.snowFrame.points.push([t.e/scale,t.f/scale]);
        }
      }
      return original.apply(this,args);
    }
  }
  true`

exports.verifyFallingSnow = async function(win, expectMotion) {
  const run = source => win.webContents.executeJavaScript(source)
  const count = () => run('window.snowFrame.paints')
  async function moves(page) {
    const start=await run('structuredClone(window.snowFrame)')
    await sleep(420)
    const end=await run('structuredClone(window.snowFrame)')
    const moved=end.points.filter(([x,y],i)=>{
      const p=start.points[i]
      return p && Math.hypot(x-p[0],y-p[1])>1
    }).length
    if (!expectMotion) {
      assert.equal(end.paints-start.paints,0,page+' paused')
      return {page,frames:0}
    }
    assert.ok(end.paints>start.paints && end.points.length>230 && moved>200,
      JSON.stringify({page,frames:end.paints-start.paints,points:end.points.length,moved}))
    // Freeze only this canvas at its real stacking position. Compare an actual
    // composed frame with and without it, at the observed particle positions.
    const frozen=await run(`(()=>{
      const live=document.querySelector('.kl-weather'), copy=document.createElement('canvas');
      copy.id='snow-check-frame';copy.width=live.width;copy.height=live.height;
      copy.getContext('2d').drawImage(live,0,0);
      const s=copy.style;s.position='fixed';s.inset='0';s.width='100%';s.height='100%';
      s.pointerEvents='none';s.zIndex=getComputedStyle(live).zIndex;
      live.after(copy);live.style.visibility='hidden';
      return {points:window.snowFrame.points,width:innerWidth,height:innerHeight};
    })()`)
    const present=()=>run('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))')
    await present()
    const shown=await win.webContents.capturePage()
    await run("document.getElementById('snow-check-frame').style.visibility='hidden'")
    await present()
    const hidden=await win.webContents.capturePage()
    await run("document.getElementById('snow-check-frame').remove();document.querySelector('.kl-weather').style.visibility=''")
    const a=shown.toBitmap(), b=hidden.toBitmap(), {width,height}=shown.getSize()
    const visible=frozen.points.filter(([x,y])=>{
      const cx=Math.round(x*width/frozen.width),cy=Math.round(y*height/frozen.height)
      for(let py=Math.max(0,cy-2);py<Math.min(height,cy+3);py++)
        for(let px=Math.max(0,cx-2);px<Math.min(width,cx+3);px++){
          const i=(py*width+px)*4
          if(Math.max(a[i]-b[i],a[i+1]-b[i+1],a[i+2]-b[i+2])>=10)return true
        }
      return false
    }).length
    assert.ok(visible>15, page+' visible flakes '+visible)
    return {page,frames:end.paints-start.paints,particles:end.points.length,moved,visible}
  }
  async function paused(trigger) {
    await sleep(200)
    const start=await count()
    await sleep(250)
    assert.equal(await count(),start,trigger+' still painting')
  }
  await sleep(550)
  const output=[await moves('home')]
  await run("document.querySelector('.rail-item[aria-label=外观]').click()")
  await sleep(750)
  assert.ok(await run("!!document.querySelector('.appearance-page')"))
  output.push(await moves('appearance'))
  if (expectMotion) {
    win.webContents.send('window:activity',false)
    await paused('power-saving')
    win.webContents.send('window:activity',true)
    await sleep(350)
    output.push(await moves('awake'))
    const emulate = value=>win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',
      {features:[{name:'prefers-reduced-motion',value}]})
    await emulate('reduce')
    await paused('reduced-motion')
    await emulate('no-preference')
    await sleep(350)
    output.push(await moves('normal-motion'))
  }
  return output
}
