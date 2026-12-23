'use strict'
const motionQuery=matchMedia('(prefers-reduced-motion: reduce)')
const canMove=()=>!motionQuery.matches && document.documentElement.dataset.motion!=='off'
function yearMark(year=D.year){
 return '<span>'+year+'</span><svg viewBox="0 0 560 244" class="orbit" aria-hidden="true"><defs><linearGradient id="halo"><stop stop-color="#ddd1fc" stop-opacity=".22"/><stop offset=".34" stop-color="#fff4d5"/><stop offset=".74" stop-color="#ccb8ff"/><stop offset="1" stop-color="#ebdbff" stop-opacity=".25"/></linearGradient></defs><g transform="rotate(-15 280 122)" fill="none" stroke="url(#halo)"><ellipse cx="280" cy="122" rx="277" ry="50" stroke-width="1"/><path d="M12 137 Q48 184 322 173" opacity=".44"/><circle cx="532" cy="101.3" r="3" fill="#fff6cf"/><circle cx="37" cy="146" r="2" fill="#e3dfff"/></g><path class="orbit-star" fill="#fff5d9" d="M498 24q1 14 13 15-12 1-13 16-1-15-13-16 12-1 13-15"/><path fill="#e4d3ff" d="M63 187q1 9 9 10-8 1-9 10-1-9-9-10 8-1 9-10"/></svg>'
}
let autoTimer,autoplay=false,iris=null
function sparkMark(){
 return '<svg viewBox="0 0 22 22" class="spark" aria-hidden="true"><path d="M11 0C10 8 9 10 0 11c9 1 10 2 11 11 1-9 2-10 11-11C13 10 12 8 11 0Z"/></svg>'
}
function clearSweep(){
 iris?.cancel();iris=null
 document.querySelectorAll('.past-sky,.past-scene,.iris-wave').forEach(e=>e.remove())
}
function tween(el,frames,ms,delay=0,easing='cubic-bezier(.19,1,.33,1)'){
 if(!el||!canMove())return
 return el.animate(frames,{duration:ms,delay,fill:'backwards',easing})
}
function freezeBackdrop(){
 const sky=document.createElement('div'),wall=$('#wall')
 sky.className='past-sky';sky.ariaHidden='true'
 const prev=wall.cloneNode(false);prev.removeAttribute('id')
 const styles=getComputedStyle(wall)
 Object.assign(prev.style,{
  position:'absolute',left:styles.left,top:styles.top,width:styles.width,height:styles.height,display:'block',
  objectFit:'cover',objectPosition:styles.objectPosition,filter:styles.filter,
  scale:styles.scale,translate:styles.translate,transform:styles.transform
 })
 const scrim=document.createElement('div')
 scrim.style.background=getComputedStyle($('#shade')).background
 sky.style.background=getComputedStyle($('#sky')).background
 if(!wall.hidden)sky.append(prev)
 sky.append(scrim);$('#sky').prepend(sky)
 return sky
}
function capturePageTurn(direction,initial){
 clearSweep()
 const old=stage.firstElementChild
 if(!canMove()||initial||!old)return
 const edge=Math.round(innerWidth*.12)
 const x=direction>0?innerWidth+edge:-edge
 const y=innerHeight*.54
 const r=Math.ceil(Math.hypot(innerWidth+edge,Math.max(y,innerHeight-y)))+8
 const sky=freezeBackdrop()
 const bounds=old.getBoundingClientRect(),cut=stage.getBoundingClientRect()
 const shell=document.createElement('div')
 shell.className='past-scene';shell.inert=true;shell.ariaHidden='true'
 shell.style.clipPath='inset('+cut.top+'px 0 '+(innerHeight-cut.bottom)+'px 0)'
 Object.assign(old.style,{position:'absolute',left:bounds.left+'px',top:bounds.top+'px',width:bounds.width+'px',height:bounds.height+'px',margin:0})
 // Freeze an unfinished reveal before reparenting, including a pending entry delay.
 for(const a of old.getAnimations({subtree:true}))a.pause()
 shell.append(old);document.body.appendChild(shell)
 for(const ring of old.querySelectorAll('.window-ring,.constellation svg,.orbit,.star-plate')) {
  const alpha=getComputedStyle(ring).opacity
  const fade=tween(ring,[{opacity:alpha},{opacity:0}],123,0,'ease-out')
  fade.effect.updateTiming({fill:'both'})
 }
 const past=tween(shell,[{opacity:1,transform:'none'},{opacity:0,transform:'translateX('+(-direction*42)+'px)'}],184,0,'cubic-bezier(.48,.05,.78,.52)')
 past.effect.updateTiming({fill:'both'})
 past.onfinish=()=>shell.remove()
 const halo=document.createElement('div');halo.className='iris-wave'
 halo.style.cssText='left:'+x+'px;top:'+y+'px;width:'+2*r+'px;height:'+2*r+'px;'
 $('#sky').append(halo)
 // Only the wallpaper is masked. Percentages keep the circle in the lens's
 // coordinate space at fractional display scales and during window resizes.
 const timing='cubic-bezier(.39,.08,.19,1)',ms=580
 const radius=100*Math.SQRT2*r/Math.hypot(innerWidth,innerHeight)
 const circle=q=>'circle('+q+'% at '+(100*x/innerWidth)+'% 54%)'
 iris=tween($('#lens'),[{clipPath:circle(0)},{clipPath:circle(radius)}],ms,0,timing)
 iris.onfinish=()=>sky.remove()
 // The untransformed ring extends back into the viewport on a reverse turn.
 // Keep the last frame through disposal, even if the finish event is delayed.
 const wave=tween(halo,[
  {transform:'translate(-50%,-50%) scale(0)',opacity:1},
  {opacity:1,offset:.74},
  {transform:'translate(-50%,-50%) scale(1)',opacity:0}
 ],ms,0,timing)
 wave.effect.updateTiming({fill:'both'})
 wave.onfinish=()=>halo.remove()
 return {x,y,r,ms}
}
function pop(el,delay=0,x=0,y=14,ms=505){
 return tween(el,[{opacity:0,transform:'translate3d('+x+'px,'+y+'px,0)'},{opacity:1,transform:'none'}],ms,delay)
}
function stagger(selector,delay,interval,x=0,y=16,scope=stage){
 scope.querySelectorAll(selector).forEach((el,i)=>pop(el,delay+Math.min(i*interval,550),x,y))
}
function roll(el,delay){
 const value=el.textContent
 if(!canMove()||!/^\d[\d,]*$/.test(value))return
 let last=0
 const box=document.createElement('span')
 box.className='digits';box.ariaHidden='true'
 for(const [i,d] of Array.from(value).entries()){
  if(d===','){box.append(d);continue}
  const slot=document.createElement('span'),tape=document.createElement('span')
  slot.className='slot'
  const turns=4+i
  for(let n=turns;n>=0;n--){
   const v=document.createElement('span');v.textContent=(Number(d)+10-n)%10;tape.append(v)
  }
  slot.append(tape);box.append(slot)
  const t=tween(tape,[{transform:'translateY(0)'},{transform:'translateY(-'+turns+'em)'}],590+i*90,delay+i*32,'cubic-bezier(.18,.72,.21,1)')
  tape.style.transform='translateY(-'+turns+'em)'
  last=t
 }
 el.setAttribute('aria-label',value);el.replaceChildren(box)
 if(last)last.onfinish=()=>{if(el.contains(box))el.textContent=value}
}
function illuminateDays(root,delay){
 root.querySelectorAll('button[data-date]:not(:disabled)').forEach((b,i)=>{
  tween(b,[{opacity:.04,transform:'scale(.65)'},{opacity:1,transform:'scale(1)'}],270,delay+13*i)
 })
}
function traceRings(scope,delay){
 for(const svg of scope.querySelectorAll('.window-ring,.constellation svg')){
  tween(svg,[{opacity:0},{opacity:1}],280,delay)
  svg.querySelectorAll('ellipse').forEach((ellipse,i)=>{
   const a=svg.clientWidth/2,b=svg.clientHeight/2
   const length=ellipse.closest('.windows')?Math.PI*(3*(a+b)-Math.sqrt((3*a+b)*(a+3*b))):ellipse.getTotalLength()
   const dash=String(Math.ceil(length)+4)
   tween(ellipse,[{strokeDasharray:dash,strokeDashoffset:dash},{strokeDasharray:dash,strokeDashoffset:0}],735,delay+i*85,'cubic-bezier(.3,.15,.18,1)')
  })
  for(const dot of svg.querySelectorAll('circle'))tween(dot,[{opacity:0},{opacity:1}],260,delay+430)
 }
}
function chapterIn(index,direction,initial,turn){
 if(!canMove())return
 const first=index===0

 const enter=initial?95:150
 const incoming=stage.firstElementChild
 // Foreground text and panels must never be cut by the background sweep.
 tween(incoming,[{opacity:0},{opacity:1}],initial?320:215,initial?0:130,'ease-out')
 const afterSweep=turn?.ms??340
 traceRings(incoming,afterSweep)
 stagger('.story-tabs,.orbit-stat,.orbit-text',enter+120,75,0,10)
 const wall=$('#wall')
 wall.getAnimations().filter(a=>a.transitionProperty!=='translate').forEach(a=>a.cancel())
 tween(wall,[{transform:'scale(1.055)'},{transform:'scale(1)'}],first?1650:1140)
 tween($('.brand img'),[{transform:'scale(.8) rotate(-12deg)'},{transform:'none'}],535,enter)
 if(first){
  pop($('.super'),enter,-22,0)
  pop(stage.querySelector('.year span'),enter+45,0,18,850)
  tween(stage.querySelector('.orbit'),[{opacity:0},{opacity:1}],310,enter+55)
  tween(stage.querySelector('.orbit ellipse'),[{strokeDasharray:'1200',strokeDashoffset:1200},{strokeDasharray:'1200',strokeDashoffset:0}],1350,enter+55)
  tween($('.orbit-star'),[{opacity:0,scale:'.1',rotate:'-90deg'},{opacity:1,scale:'1',rotate:'0deg'}],660,enter+275)
  stagger('.cover-main h1,.cover-main p,.cover-main .primary',enter+320,110)
 }else{
  pop(stage.querySelector('.eyebrow'),enter,22*direction,0)
  pop(stage.querySelector('h1'),enter+65,32*direction,0,605)
  pop(stage.querySelector('.lead p'),enter+136)
  const pane=stage.querySelector('.data-pane,.join-list')
  pop(pane,enter+65,26*direction,0,430)
  pop(stage.querySelector('.peak-time'),enter+100)
  stagger('.pair-note,.rhythm>.glass,.time-chart,.last-line,.end-cta',enter+220,84)
  stagger('.ring-stat,.visit-run,.gametabs,.chance-head,.cal-top,.time-chart .soft,.photo-stack .under-photo,.visit-key,.hourpane .tabs,#clockline',enter+216,45)
  stagger('.ribbon button,.ranking,.legend',enter+130,36,0,12)
  illuminateDays(stage,enter+180)
  for(const digit of stage.querySelectorAll('.peak-time em,.pair em'))roll(digit,enter+128)
  tween(stage.querySelector('.track'),[{clipPath:'inset(0 100% 0 0)'},{clipPath:'inset(0 0 0 0)'}],920,enter+195)
  stagger('.month-bars button',enter+185,18,0,10)
  stagger('.film button,.profile-choices button,.visitors button',enter+225,52,0,12)
  stagger('.visit-chart button',enter+260,8,0,7)
  stagger('.satellite img,.absence i',enter+130,32,0,9)
  stagger('.spectrum i,.wish-rule,.wish-end,.reel,.handoff,.handoff-line',enter+265,55,0,11)
  tween(stage.querySelector('.night-path path'),[{strokeDasharray:'1',strokeDashoffset:1},{strokeDasharray:'1',strokeDashoffset:0}],1100,enter+290)
  tween(stage.querySelector('.illustration'),[{opacity:0,transform:'translateY(24px) rotate(-6deg) scale(.92)'},{opacity:1,transform:'none'}],960,enter+90)
  stagger('.windows button',enter+38,72,0,32)
  stagger('#setup-detail,.peak-draw',enter+310,60)
  tween(stage.querySelector('#photo-card'),[{transform:'translateY(52px) rotate(6deg) scale(.95)',opacity:0},{transform:'rotate(-2deg)',opacity:1}],740,enter+55)
  if(index===lastPage)tween(stage.querySelector('.end-cta .primary'),[{boxShadow:'0 0 0 0 #69d9ff88'},{boxShadow:'0 0 12px 19px #69d9ff00'}],760,enter+744)
 }
 tween(foot.querySelector('[aria-current]'),[{transform:'scaleX(.18)'},{transform:'none'}],380)
}
function scheduleAuto(start){
 clearTimeout(autoTimer);autoplay=!!start&&canMove()&&!modal.open&&page<lastPage
 const button=$('#autoplay')
 button.querySelector('span').textContent=autoplay?'暂停':'连播'
 button.ariaPressed=String(autoplay);button.title=autoplay?'暂停连播':'自动播放';button.ariaLabel=button.title
 const progress=$('#play-progress')
 progress.getAnimations().forEach(t=>t.cancel())
 if(!autoplay)return
 const ms=page===0?4100:['paths','moments'].includes(book[page][0])?9700:book[page][0]==='gallery'?7900:6800
 tween(progress,[{transform:'scaleX(0)'},{transform:'scaleX(1)'}],ms,0,'linear')
 autoTimer=setTimeout(()=>{if(autoplay)goto(sibling(1))},ms)
}
function initDepth({backX,backY,bleed}){
 const wall=$('#wall'),dust=$('#dust')
 wall.style.setProperty('--bleed',bleed+'px')
 let frame=0,x=0,y=0
 const axis=(n,size)=>Math.max(-1,Math.min(1,2*n/size-1))
 function apply(){
  frame=0
  // Individual translate composes with the chapter zoom and gallery blur.
  const shift=x||y?x*backX+'px '+y*backY+'px':''
  wall.style.translate=shift
  dust.style.translate=shift
 }
 function center(){
  cancelAnimationFrame(frame)
  x=y=0
  apply()
 }
 window.addEventListener('pointermove',event=>{
  if(!canMove()||document.hidden||modal.open||event.pointerType==='touch')return
  x=axis(event.clientX,innerWidth)
  y=axis(event.clientY,innerHeight)
  if(!frame)frame=requestAnimationFrame(apply)
 },{passive:true})
 document.documentElement.addEventListener('pointerleave',center)
 window.addEventListener('blur',center)
 document.addEventListener('visibilitychange',center)
 motionQuery.addEventListener('change',center)
}
function initMotion(year,depth){
 initDepth(depth)
 const field=$('#dust')
 let seed=year;const random=()=>((seed=seed*16807%2147483647)/2147483647)
 for(let i=0;i<38;i++){
  const dot=document.createElement('b')
  dot.style.cssText='left:'+random()*100+'%;top:'+random()*100+'%;--z:'+(random()*2+1)+'px;animation-delay:-'+random()*9+'s'
  field.append(dot)
 }
 document.addEventListener('visibilitychange',()=>{if(document.hidden)scheduleAuto(false)})
 motionQuery.addEventListener('change',()=>{clearSweep();scheduleAuto(false);for(const t of stage.getAnimations({subtree:true}))if(t.playState==='running'&&t.effect.getTiming().iterations===1)t.finish()})
}
