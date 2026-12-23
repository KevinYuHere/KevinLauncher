'use strict'
const assets = new Map()
let host
const media = file => assets.get(file) || assets.get('launcher.png')

function palette(image) {
 const canvas=document.createElement('canvas')
 canvas.width=64
 canvas.height=36
 const ctx=canvas.getContext('2d')
 ctx.drawImage(image,0,0,64,36)
 const bytes=ctx.getImageData(0,0,64,36).data
 const pixels=Array.from({length:64*36},(_,i)=>Array.from(bytes.subarray(i*4,i*4+3)))
 const l=c=>.21*c[0]+.72*c[1]+.07*c[2]
 pixels.sort((x,y)=>l(x)-l(y))
 const dist=(a,b)=>(a[0]-b[0])**2+(a[1]-b[1])**2+(a[2]-b[2])**2
 let centers=[.1,.3,.5,.7,.9].map(i=>pixels[Math.floor(i*pixels.length)])
 for(let step=0;step<14;step++){
  const bins=centers.map(()=>[0,0,0,0])
  for(const x of pixels){
   let k=0
   for(let j=1;j<centers.length;j++)if(dist(x,centers[j])<dist(x,centers[k]))k=j
   for(let c=0;c<3;c++)bins[k][c]+=x[c]
   bins[k][3]++
  }
  centers=bins.map((b,i)=>b[3]?b.slice(0,3).map(v=>v/b[3]):centers[i])
 }
 return centers.sort((x,y)=>l(x)-l(y)).map(c=>'#'+c.map(v=>Math.round(v).toString(16).padStart(2,'0')).join(''))
}

async function prepareMedia(data) {
 const logo=media('launcher.png')
 if(logo){
  const icon=$('.brand img')
  icon.src=logo
  icon.hidden=false
 }
 else $('.brand img').hidden=true
 data.palettes={}
 for(const key of new Set(data.games.map(g=>g.art).filter(Boolean))){
  const image=new Image()
  image.src=media(key+'.jpg')
  try {
   await image.decode()
   data.palettes[key]=palette(image)
  } catch {
   for(const game of data.games) if(game.art===key) delete game.art
  }
 }
}
function saveStatus(message) {
 const button=$('[data-action=save]')
 if(button) button.disabled=false
 const size=$('#size')
 if(size&&message) size.textContent=message
}
function savePoster(button){
 button.disabled=true
 posterData.arrayBuffer().then(buffer=>{
  host.postMessage({type:'save',png:new Uint8Array(buffer)},[buffer])
 }).catch(()=>saveStatus('无法读取长图，请重试'))
}
window.addEventListener('message',event=>{
 if(host||event.source!==parent||event.data!=='kevin-annual'||!event.ports[0])return
 host=event.ports[0]
 host.onmessage=({data})=>{
  if(data.type==='opening')return openYear(data)
  if(data.type==='progress')return updateOpening(data.message)
  if(data.type==='saved')return saveStatus(data.failed?'保存失败，请重试':data.saved?'长图已保存':'')
  if(data.type==='error')return showFailure()
  if(data.type!=='report')return
  updateOpening('正在为年度报告排版')
  for(const [file,blob] of data.media)assets.set(file,URL.createObjectURL(blob))
  startReport(data.report).catch(error=>{console.error(error);showFailure()})
 }
})
window.addEventListener('pagehide',()=>{
 for(const url of assets.values())URL.revokeObjectURL(url)
 host?.close()
})
window.addEventListener('keydown',event=>{
 if(event.key==='Escape'&&!modal.open)host?.postMessage({type:'close'})
})
