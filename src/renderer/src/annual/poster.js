'use strict'
// A single, full-length edition. All figures come from the same local snapshot as the story.
async function makePoster(data,coverKey,progress=()=>{}){
 const W=1200,L=82,R=W-L,C=W/2
 const view=makeEdition(data),on=view.on
 const byTime=view.timed.slice().sort((a,b)=>b.sec-a.sec)
 const byDays=view.recorded.slice().sort((a,b)=>b.days-a.days)
 const withDraws=view.draws
 const {gallery,avg,range,drawDays,multi}=data.more||{}
 const get=id=>data.games.find(g=>g.id===id)
 const dates=Object.keys(data.dayNet||{}).sort()
 const peak=data.peak
 const list=byTime.filter(g=>g.byDay?.[peak]).sort((a,b)=>b.byDay[peak]-a.byDay[peak])
 const images={}
 const paper='#fcf9ff',sub='#d8d9ed',muted='#b8b9d4',ink='#101129',moon='#c7c0ff',gold='#ffe8b1',aqua='#95e5ed',peach='#ffc4a3',line='#d7ddff35'
 const coverHeight=860,closingHeight=470,topGap=110,bottomGap=74
 const rankEnd=2858+(byTime.length-6)*109,drawEnd=8287+(withDraws.length-4)*377
 const setupEnd=view.joined.length?8754:8648
 // Anchor each section to its actual heading and last baseline. Its neighbours
 // can be full chapters or short interludes without changing either margin.
 const sections=[
  ['calendar',978,1789,panorama,moon],['duration',1965,rankEnd,playHours,aqua],
  ['visits',3055,3716,playDays,peach],['longest',3891,4585+Math.max(0,list.length-2)*77,longestDay,gold],
  ['rhythm',4748,5400,rhythms,aqua],['gallery',5593,6472,album,aqua],
  ['draws',6628,drawEnd,wishes,gold],['setup',8205,setupEnd,personalization,moon],
  ['paths',8953,9732,connections,gold],['moments',9918,view.marathon?10420:10344,timeCapsule,moon]
 ]
 if(!on.joined||!on.setup)sections.unshift(['joined',100,325,printJoins,moon])
 const heights=sections.map(([id,first,last])=>on[id]?topGap+last-first+bottomGap:420)
 const closingY=coverHeight+sum(heights),H=closingY+closingHeight
 const urls=new Set(['launcher.png',...data.games.map(g=>g.id+'.png'),...view.artKeys.map(k=>k+'.jpg'),...view.selected.map(x=>x.name+'.jpg')])
 const blanks=sections.filter(([id])=>!on[id]).map(([id])=>id)
 if(!coverKey)blanks.push('cover')
 await Promise.all(blanks.map(async id=>{
  const image=new Image()
  image.src='data:image/svg+xml;charset=UTF-8,'+encodeURIComponent(constellationArt(id))
  await image.decode();images[id]=image
 }))
 await Promise.all([document.fonts.ready,...[...urls].map(async file=>{
  const im=new Image();im.src=media(file)
  try{await im.decode();images[file]=im}catch{ /* Optional media. */ }
 })])
 const canvas=document.createElement('canvas');canvas.width=W;canvas.height=H
 const p=canvas.getContext('2d',{alpha:false})
 p.imageSmoothingEnabled=true;p.imageSmoothingQuality='high'
 const latin='"Baskerville Old Face",Baskerville,"Times New Roman",serif'
 const serif='"Noto Serif SC","Songti SC","STSong","SimSun",serif'
 const sans='"Segoe UI","Microsoft YaHei",sans-serif'
 function label(txt,x,y,size,color=paper,face=sans,weight=400,align='left',max=W-2*L){
  p.font=weight+' '+size+'px '+face;p.textAlign=align;p.fillStyle=color;p.fillText(txt,x,y,max)
 }
 function box(x,y,w,h,color,r=0){
  p.fillStyle=color;p.beginPath();p.roundRect(x,y,w,h,r);p.fill()
 }
 function dot(x,y,r,c){
  p.beginPath();p.arc(x,y,r,0,2*Math.PI);p.fillStyle=c;p.fill()
 }
 function fade(x,y,w,h,colors,horiz=false){
  const gradient=p.createLinearGradient(x,y,horiz?x+w:x,horiz?y:y+h)
  colors.forEach(([stop,color])=>gradient.addColorStop(stop,color))
  box(x,y,w,h,gradient)
 }
 function glow(x,y,r,c){
  const g=p.createRadialGradient(x,y,1,x,y,r);g.addColorStop(0,c);g.addColorStop(1,c.slice(0,7)+'00')
  box(x-r,y-r,2*r,2*r,g)
 }
 function spark(x,y,r,c=paper){
  p.fillStyle=c;p.beginPath();p.moveTo(x,y-r)
  for(const [u,v] of [[1,0],[0,1],[-1,0],[0,-1]])p.quadraticCurveTo(x,y,x+u*r,y+v*r)
  p.fill()
 }
 function trail(x,y,rx,ry,angle,alpha){
  p.save();p.translate(x,y);p.rotate(angle)
  p.globalAlpha=alpha;p.lineWidth=1.6
  const g=p.createLinearGradient(-rx,0,rx,0)
  g.addColorStop(0,'#8e9aff39');g.addColorStop(.34,'#d0e6ff');g.addColorStop(.8,'#fff1ce');g.addColorStop(1,'#d7bcff56')
  p.strokeStyle=g;p.beginPath();p.ellipse(0,0,rx,ry,0,0,Math.PI*2);p.stroke()
  spark(.83*rx,-.558*ry,20,gold);dot(.89*rx,-.456*ry,4.7,paper)
  spark(-.82*rx,.572*ry,11,moon)
  p.restore()
 }
 function mosaic(file,x,y,size){
  if(!images[file+'.png']){spark(x+size/2,y+size/2,size*.32,moon);return}
  p.save();p.beginPath();p.roundRect(x,y,size,size,size*.237);p.clip();p.drawImage(images[file+'.png'],x,y,size,size);p.restore()
 }
 // Fade each image itself into the shared sky, including both ends of the book.
 const layer=document.createElement('canvas')
 layer.width=W
 const brush=layer.getContext('2d')
 const feather=[[0,0],[.1,.12],[.31,.9],[.48,1],[.72,.6],[.92,.06],[1,0]]
 function backdrop(key,base,h,focus,offset,opacity,shadeLeft=false,stops=feather){
  const img=images[key+'.jpg']
  if(!img)return
  layer.height=h
  const scale=Math.max(W/img.width,h/img.height),sw=W/scale,sh=h/scale
  brush.drawImage(img,(img.width-sw)*focus,(img.height-sh)*offset,sw,sh,0,0,W,h)
  brush.globalCompositeOperation='destination-in'
  const veil=brush.createLinearGradient(0,0,0,h)
  for(const [stop,alpha] of stops)veil.addColorStop(stop,'rgba(0,0,0,'+alpha*opacity+')')
  brush.fillStyle=veil
  brush.fillRect(0,0,W,h)
  if(shadeLeft){
   const shade=brush.createLinearGradient(0,0,W,0)
   shade.addColorStop(0,'#0002');shade.addColorStop(.44,'#0006');shade.addColorStop(1,'#000')
   brush.fillStyle=shade
   brush.fillRect(0,0,W,h)
  }
  p.drawImage(layer,0,base)
 }
 function divider(y,tone){
  const edge=tone+'00',lit=tone+'70'
  fade(L,y,C-L-35,1.5,[[0,edge],[1,lit]],true)
  fade(C+35,y,R-C-35,1.5,[[0,lit],[1,edge]],true)
  spark(C,y,10,tone)
  for(const x of [C-23,C+23])dot(x,y,2.3,tone)
 }
 function heading(n,y,title,kicker,tone=moon){
  label(pad(n),L,y,36,tone,latin)
  spark(148,y-12,12,tone);label(title,185,y,51,paper,serif,600)
  label(kicker,R,y-6,27,sub,sans,400,'right',415)
 }
 function duration(seconds,x,y,s,accent){
  const seq=[[String(Math.floor(seconds/3600)),s],['小时',s*.26],[pad(Math.floor(seconds/60)%60),s],['分',s*.26]]
  for(const [txt,size] of seq){
   label(txt,x,y,size,size===s?paper:accent,size===s?latin:serif,size===s?400:600)
   x+=p.measureText(txt).width+(size===s?16:34)
  }
 }
 function fact(x,y,k,v,tone=paper){
  label(k,x,y,31,muted)
  label(v,x,y+76,47,tone,serif,600,'left',321)
 }
 function caption(text,y){
  label(text,L,y,31,sub)
 }
 function lineAt(y){box(L,y,R-L,1.6,line)}
 let seed=3771
 const random=()=>((seed=seed*16807%2147483647)/2147483647)
 function stars(start,end,count){
  for(let i=0;i<count;i++){
   const x=random()*W,y=start+random()*(end-start),r=random()*2.3+.8
   if(i%21===0)spark(x,y,7,'#e0daff67');else dot(x,y,r/2,'#d1ceff72')
  }
 }
 box(0,0,W,H,ink)
 glow(0,H*.15,880,'#5555ac3b');glow(1118,H*.23,810,'#3778e52a')
 glow(995,H*.42,870,'#5d519339');glow(8,H*.59,880,'#60385f68')
 glow(1193,H*.67,700,'#7d4a233b');glow(35,H*.79,780,'#3778e537')
 glow(1020,closingY-148,805,'#634e9952');glow(225,closingY+158,550,'#5a6fa839')
 stars(0,H,Math.round(H/10))
 function opening(){
  if(!coverKey){
   glow(770,395,560,'#615ca456')
   p.drawImage(images.cover,561,170,613,494)
  }else{
   backdrop(coverKey,0,coverHeight,.5,.43,1,true,[[0,.68],[.32,1],[.57,.78],[.84,.21],[1,0]])

  }
  mosaic('launcher',L,68,58);label('KevinLauncher',158,111,34,paper,sans,600)
  label('Y E A R    I N    P L A Y',87,310,27,sub,sans,600)
  p.save();p.letterSpacing='-17px';label(String(data.year),71,555,292,paper,latin);p.restore()
  trail(344,459,335,57,-.28,.9)
  label('年度游戏报告',L,694,84,paper,serif,600)
  label((view.hasDays?'游玩记录    '+dots(data.first)+'   —   ':'截至    ')+dots(data.cutoff),87,781,31,sub)
 }
 function panorama(){
  heading(1,978,'一起玩过的日子','已合并同时运行的时段')
  duration(data.union,77,1197,190,moon)
  label('从第一条记录算起，'+range+' 天里有 '+data.days+' 天玩过游戏。',L,1283,37,sub,serif,600)
  const first=Date.parse(data.first),high=data.dayNet[peak]
  const stride=(R-L)/range
  for(let i=0;i<range;i++){
   const d=new Date(first+i*86400000).toISOString().slice(0,10)
   const x=L+i*stride,secs=data.dayNet[d]||0
   const height=secs?Math.max(12,Math.sqrt(secs/high)*150):5
   const mark=d>=data.streakStart&&d<=data.streakEnd
   box(x,1496-height,Math.min(8,stride*.8),height,secs?(mark?gold:moon):'#a8b4ed50',4)
   if(d===peak)spark(x+4,1496-height-18,13,gold)
  }
  let prior=-150
  for(const date of [data.first,peak,data.streakStart].filter(Boolean).sort()){
   const x=L+Math.round((Date.parse(date)-first)/86400000)*stride
   if(x-prior<115||x>R-105)continue
   prior=x
   label(shortDate(date),x,1543,27,date===peak?gold:muted,sans,400,date===data.first?'left':'center')
  }
  label(shortDate(data.cutoff),R,1543,27,muted,sans,400,'right')
  fact(82,1630,'最长连续',data.streak+' 天',gold)
  fact(447,1630,'游玩日均',compact(avg),paper)
  fact(814,1630,'同日玩多款',multi+' 天',paper)
  caption('金色的 '+data.streak+' 天，从 '+md(data.streakStart)+' 一直连到 '+md(data.streakEnd)+'。',1789)
 }
 function playHours(){
  heading(2,1965,'陪你最久的游戏','按游戏分别计时')
  label('《'+byTime[0].name+'》占了累计时长的',L-16,2071,40,sub,serif,600)
  label(pct(byTime[0].sec,data.sec),R,2085,111,aqua,latin,400,'right',358)
  for(const [i,g] of byTime.entries()){
   const y=2200+i*109
   label(pad(i+1),L,y+13,31,sub,latin)
   mosaic(g.id,150,y-46,76)
   label(g.name,255,y-6,35,paper,sans,600)
   label(g.days+' 天',758,y-6,30,sub,sans,400,'right')
   label(compact(g.sec),R,y-6,35,paper,sans,500,'right')
   box(255,y+20,862,7,'#ddd5ff25',4);box(255,y+20,Math.max(7,862*g.sec/byTime[0].sec),7,swatches[i%swatches.length],4)
  }
  caption('合计 '+compact(data.sec)+'，多款游戏同时运行时分别计入。',rankEnd)
 }
 function playDays(base,height){
  const g=byDays[0]
  backdrop(g.art,base,height,.36,.4,.48,true)
  heading(3,3055,'最常见面的游戏','每个圆点代表一天',peach)
  label('《'+g.name+'》',L-15,3163,46,paper,serif,600)
  label(g.days,80,3388,200,paper,latin)
  label('天',319,3388,52,peach,serif,600)
  label('最长连续 '+g.bestRun.days+' 天',L,3479,37,gold,sans,500)
  const first=Date.parse(data.first),offset=weekOf(data.first)
  const x0=564,y0=3185,spacing=Math.min(48,530/Math.max(1,Math.floor((range+offset-1)/7)))
  for(let n=0;n<range;n++){
   const date=new Date(first+86400000*n).toISOString().slice(0,10)
   const x=x0+Math.floor((n+offset)/7)*spacing,y=y0+((n+offset)%7)*47
   dot(x,y,Math.min(14,spacing*.4),g.byDay[date]?date>=g.bestRun.first&&date<=g.bestRun.last?gold:peach:'#c2c9fc35')
  }
  label(shortDate(data.first),x0-14,3153,26,sub)
  label(shortDate(data.cutoff),R-6,3153,26,sub,sans,400,'right')
  for(const [i,g] of byDays.entries()){
   const x=L+(i+.5)*(R-L)/byDays.length
   mosaic(g.id,x-38,3578,76)
   label(g.days+' 天',x,3716,33,paper,sans,500,'center')
  }
 }
 function longestDay(base,height){
  const high=list[0].draws
  backdrop(list[0].art,base,height,.29,.37,.78,true)
  heading(4,3891,'最长的一天',md(peak)+'  ·  '+dayName(peak),gold)
  duration(data.dayNet[peak],L-4,4098,156,gold)
  list.forEach((g,i)=>{mosaic(g.id,L,4163+i*77,54);label(g.name+'    '+compact(g.byDay[peak]),158,4205+i*77,35)})
  p.translate(0,Math.max(0,list.length-2)*77)
  box(L,4346,R-L,15,'#e0dafa40',7)
  for(const [id,x,n] of data.peakPieces)box(L+(R-L)*x/86400,4346,Math.max(2,(R-L)*n/86400),15,list[0].id===id?gold:'#95c9ff')
  ;[0,6,12,18,24].forEach(h=>label(pad(h)+':00',L+(R-L)*h/24,4417,26,sub,sans,400,h===0?'left':h===24?'right':'center'))
  if(high?.label&&high.onLongest)label('那天，《'+list[0].name+'》的 '+high.onLongest+' '+high.unit+'里有 '+high.onLongestTop+' 次'+raritySuffix(high.label)+'。',L,4517,42,paper,serif,600)
  else label('这一天，《'+list[0].name+'》的运行时间最长。',L,4517,42,paper,serif,600)
  caption('运行可能包含挂机时间。',4585)
 }

 function rhythms(){
  const hh=data.hours.indexOf(Math.max(...data.hours)),week=Array(7).fill(0)
  for(const d of dates)week[weekOf(d)]+=data.daily[d]
  const wh=week.indexOf(Math.max(...week))
  heading(5,4748,'什么时候最热闹？','按游戏分别计时',aqua)
  label(pad(hh)+':00 – '+pad(hh+1)+':00',L,4877,65,paper,latin)
  label(weekLabel(wh),775,4874,48,paper,serif,600)
  label(compact(data.hours[hh]),L,4938,31,sub)
  label(compact(week[wh]),775,4938,31,sub)
  function bars(values,x,width,y,color){
   const step=width/values.length,max=Math.max(...values)
   values.forEach((n,i)=>{
    const h=Math.max(4,n/max*112)
    box(x+i*step,y-h,step*.68,h,n===max?gold:n?color:'#86a5e950',6)
   })
  }
  bars(data.hours,L,575,5084,moon);bars(week,773,355,5084,aqua)
  for(const i of [0,6,12,18,24])label(pad(i),L+575*i/24,5137,28,muted,sans,400,i===0?'left':i===24?'right':'center')
  ;[...'一二三四五六日'].forEach((d,i)=>label(d,791+50*i,5137,27,sub,sans,400,'center'))
  caption('晚上 8 点至午夜占 '+pct(sum(data.hours.slice(20)),data.sec)+'，周末占 '+pct(sum(week.slice(5)),data.sec)+'。',5236)
  if(!view.duo){spark(L+14,5339,14,gold);caption('还没有两款游戏同时运行的记录。',5400);return}
  const [a,b]=data.duo.ids.map(get)
  mosaic(a.id,L,5308,64);mosaic(b.id,L+52,5314,64)
  label('《'+a.name+'》和《'+b.name+'》同时运行最久',225,5340,34,paper,sans,600)
  label(data.duo.days+' 天里，它们同时运行了 '+compact(data.duo.sec)+'。',241,5398,31,sub)
 }
 function printFrame(i,x,y,w,angle){
  const im=gallery.selected[i],h=w*652/1160
  p.save();p.translate(x,y);p.rotate(angle)
  p.shadowBlur=27;p.shadowColor='#02051587';p.shadowOffsetY=17
  box(-w/2-13,-h/2-13,w+26,h+93,'#f9f6f5',5)
  p.shadowBlur=0;p.shadowColor='transparent';p.shadowOffsetY=0
  p.drawImage(images[im.name+'.jpg'],-w/2,-h/2,w,h)
  label(dots(im.date),-w/2+12,h/2+51,30,'#3a3952',latin)
  spark(w/2-22,h/2+37,12,'#aa8c6f')
  p.restore()
 }
 function album(base,height){
  backdrop(view.selected.at(-1).name,base,height,.4,.43,.55)
  stars(5520,6470,130)
  heading(6,5593,'定格的 '+gallery.total+' 个瞬间','游戏图库选片',aqua)
  if(gallery.peak&&gallery.bytes)label('图库共有 '+(gallery.bytes/1048576).toFixed(1)+' MB，'+md(gallery.peak)+' 这一天有 '+gallery.peakCount+' 张。',L,5689,35,sub)
  if(view.selected.length>=2)printFrame(1,313,5910,433,-.077)
  if(view.selected.length>=3)printFrame(Math.min(4,view.selected.length-1),874,5968,458,.081)
  printFrame(0,view.selected.length===2?792:587,view.selected.length===1?5996:6172,view.selected.length===1?810:555,-.037)
  caption('按可读取文件的修改日期统计，可能与实际拍摄日期不同。',6472)
 }
 function wishes(){
  heading(7,6628,'还记得那一抽吗？',drawDays?drawDays+' 天有抽卡记录':'本机抽卡记录',gold)
  label('共 '+drawTotal(withDraws)+'。每组从 1 月排到 12 月，金色是抽数最多的月份。',L,6711,33,sub)
  withDraws.forEach((g,i)=>{
   const y=6812+i*377,d=g.draws
   mosaic(g.id,L,y-30,78);label(g.name,190,y+4,37,paper,sans,600)
   label(shortDate(d.first)+' – '+shortDate(d.last),194,y+52,28,muted)
   label(num(d.total),778,y+32,70,paper,latin,400,'right',208)
   label(d.unit,795,y+28,31,sub)
   label(d.label?d.label+'  '+d.highest+' 次':'本机记录',R,y+27,39,gold,sans,600,'right')
   const monthlyX=85
   d.months.forEach((v,j)=>{
    const height=v?Math.max(8,v/d.peakMonthN*90):4
    box(monthlyX+j*35,y+182-height,22,height,j+1===d.peakMonth?gold:v?moon:'#d5dbff39',4)
   })
   label(md(d.peak)+' 最多，'+d.peakDraws+' '+d.unit,557,y+124,32,paper,sans,600)
   const detailed=!d.label?d.days+' 天有记录':d.repeat?'当天「'+d.repeat[0]+'」出现 '+d.repeat[1]+' 次':d.days+' 天有记录，'+d.topDays+' 天抽到'+raritySuffix(d.label)
   label(detailed,557,y+181,30,sub,sans,400,'left',551)
   const ends=drawEnds(d)
   if(!ends.length)label(!d.label?'未设置统一的最高稀有度。':'这一年的本地记录里还没有'+raritySuffix(d.label)+'。',L,y+251,31,moon)
   ends.forEach(({event,label:tag},j)=>{
    const left=L+530*j
    spark(left+10,y+241,11,gold)
    label(tag+raritySuffix(d.label)+'  '+(event?shortDate(event.day)+'   '+event.name:'暂无记录'),left+37,y+252,31,gold,sans,400,'left',465)
   })
   if(i!==withDraws.length-1)lineAt(y+306)
  })
  caption('各游戏覆盖期不同。最高稀有度包含角色与物品，按游戏单列。',drawEnd)
 }
 function personalization(){
  const gamesWithArt=view.decorated
  const groups=Object.entries(Object.groupBy(view.joined.slice().sort((a,b)=>a.joined.localeCompare(b.joined)),g=>g.joined))
  const art=Object.entries(Object.groupBy(gamesWithArt,g=>g.art))
  heading(8,8205,gamesWithArt.length+' 款游戏，'+art.length+' 幅风景','当前壁纸与设置',moon)
  const gap=Math.min(24,160/art.length),w=(R-L-gap*(art.length-1))/art.length
  trail(C,8395,554,115,-.08,.46)
  art.forEach(([name,games],i)=>{
   if(!images[name+'.jpg'])return
   const img=images[name+'.jpg'],x=L+(w+gap)*i
   const rise=i===1||i===2?32:0,h=212+rise,y=8297-rise
   const scale=Math.max(w/img.width,h/img.height),sw=w/scale,sh=h/scale
   p.save()
   p.beginPath();p.roundRect(x,y,w,h,[w/2,w/2,12,12]);p.clip()
   p.drawImage(img,(img.width-sw)*.5,(img.height-sh)*.45,sw,sh,x,y,w,h)
   p.lineWidth=3;p.strokeStyle='#ffffff6b';p.stroke();p.restore()
   data.palettes?.[name]?.forEach((color,n)=>{
    const length=(w-8)/5
    box(x+n*(length+2),8531,length,13,color,3)
   })
  })
  spark(C,8311,15,gold)
  let x=L
  if(groups.length*251+view.joined.length*82-74>R-L){
   view.joined.forEach((g,i)=>{const center=L+(i+.5)*(R-L)/view.joined.length;mosaic(g.id,center-33,8571,66);label(shortDate(g.joined),center,8677,28,sub,latin,400,'center')})
  }else for(const [date,games] of groups){
   label(md(date),x,8644,33,paper,serif,600)
   x+=177
   for(const g of games){mosaic(g.id,x,8595,67);x+=82}
   x+=74
  }
  caption((view.joined.length?'图标按加入日期排列。':'')+textureCaption(gamesWithArt).join('，')+'。',setupEnd)
 }
 function connections(){
  const {common,combo,crowded,solo,relay}=view
  const [a,b]=(relay||common||combo||crowded[0]).ids.map(get)
  heading(9,8953,'常常一起玩的游戏','按同一天的游玩记录统计',gold)
  if(common){
  label(common.days.length+' 天',L,9101,91,paper,serif,600)
  label(common.ids.map(id=>get(id).name).join(' 和 ')+' 都在。',L,9172,38,sub)
  }else caption('等一次同日相遇。',9140)
  trail(880,9090,195,71,-.21,.72)
  mosaic(a.id,730,9066,98);mosaic(b.id,937,9017,98)
  if(relay)label('有 '+relay.days.length+' 次，《'+a.name+'》结束后，15 分钟内接着打开了《'+b.name+'》。',L,9274,33,gold)
  else caption('暂时没有 15 分钟内接着打开另一款游戏的记录。',9274)
  if(combo){
   const step=Math.min(94,372/combo.ids.length)
   combo.ids.forEach((id,i)=>mosaic(id,L+i*step,9358,Math.max(1,Math.min(step-6,76))))
   label('恰好只玩这 '+combo.ids.length+' 款的日子，有 '+combo.days.length+' 天。',490,9411,36,paper,serif,600,'left',618)
  }else caption('暂时没有三款以上的固定组合。',9411)
  const extras=crowded.map(s=>s.ids.filter(id=>!combo?.ids.includes(id)))
  if(crowded.length&&combo&&extras.every(a=>a.length===1)&&crowded.every(s=>s.ids.length===combo.ids.length+1)){
   label('一天最多玩过 '+crowded[0].ids.length+' 款。除了上面这 '+combo.ids.length+' 款，还玩了',L,9525,34,sub)
   crowded.slice(0,2).forEach((g,i)=>{
    const x=L+520*i,id=extras[i][0]
    mosaic(id,x,9570,70);label(md(g.day)+'  ·  '+get(id).name,x+91,9618,34,paper)
   })
  }else if(crowded.length)caption(md(crowded[0].day)+' 玩过 '+crowded[0].ids.length+' 款游戏。',9562)
  else caption('还没有可以比较的同日记录。',9562)
  caption(solo.length?'另有 '+sum(solo.map(s=>s.days.length))+' 天只玩了一款游戏，其中 '+solo[0].days.length+' 天是《'+get(solo[0].ids[0]).name+'》。':'还没有只玩一款游戏的日子。',9732)
 }
 function timeCapsule(){
  const r=view.reunion,m=view.marathon
  heading(10,9918,view.momentTitle,'',moon)
  if(r){
  label('隔了 '+r.gap+' 天，又见《'+get(r.id).name+'》。',L,10024,47,paper,serif,600)
  label(md(r.before)+' 之后，'+md(r.after)+' 再次有了记录。',L,10088,32,sub)
  for(let i=0;i<Math.min(36,r.gap);i++)dot(L+38+i*19,10154,2.8,moon)
  spark(L+8,10154,12,gold);spark(L+49+Math.min(36,r.gap)*19,10154,12,gold)
  }else caption('等一次久别重逢。',10088)
  if(!m){caption('暂时没有可回看的连续运行记录。',10344);return}
  label('最长连续运行  ·  '+get(m.id).name+'   '+compact(m.sec),L,10267,42,paper,serif,600)
  const stamp=t=>md(t.slice(0,10))+' '+t.slice(11)
  label(stamp(m.start)+'  —  '+stamp(m.end),L,10344,35,gold)
  caption('按同款游戏相接或重叠的时段合并，可能包含挂机时间。',10420)
 }
 function endingSky(){
  const last=view.marathon||view.reunion
  const key=last?get(last.id).art:null
  const height=heights.at(-1)
  // When the cover and the final game share artwork, use a single continuous crop.
  if(key&&key===coverKey){
   backdrop(key,closingY-height,height+closingHeight,.62,.4,.68,true,
    [[0,0],[.12,.35],[.33,1],[.53,.74],[.82,.56],[1,.18]])
  }else{
   if(key)backdrop(key,closingY-height,height,.61,.36,.68,true)
   backdrop(coverKey,closingY-116,closingHeight+116,.65,.54,.42,false,
    [[0,0],[.2,.08],[.41,.72],[.62,1],[.86,.62],[1,.32]])
  }
  glow(C,closingY+231,482,'#7565bd33')
 }
 function closing(){
  trail(C,201,490,101,-.09,.53)
  label(closingLine,C,232,61,paper,serif,600,'center')
  mosaic('launcher',367,341,54)
  label('KevinLauncher   ·   '+data.year,447,383,36,sub,sans,600)
 }
 function printJoins(){
  heading(0,100,'加入游戏库','按加入日期排列')
  const games=view.joined.slice().sort((a,b)=>a.joined.localeCompare(b.joined))
  const step=(R-L)/games.length
  games.forEach((g,i)=>{
   const x=L+step*(i+.5)
   mosaic(g.id,x-42,171,84)
   label(shortDate(g.joined),x,325,32,sub,latin,400,'center',step-9)
  })
 }
 function blankPanel(id,i){
  const [kicker,title,why]=blankPages[id]
  const x=i%2?L:500,ax=i%2?711:50
  glow(ax+200,199,208,'#7767cd4f')
  p.drawImage(images[id],ax,36,430,347)
  label(kicker,x,96,26,moon,sans,600)
  const lines=title.split('<br>')
  lines.forEach((t,j)=>label(t,x,184+j*65,48,paper,serif,600,'left',598))
  label(why,x,333,29,sub,sans,400,'left',600)
 }
 await progress('正在绘制封面')
 opening()
 endingSky()
 let y=coverHeight
 for(const [i,[id,first,,draw,tone]] of sections.entries()){
  if(i%3===0)await progress('正在排版 · '+pad(i+1)+' / '+pad(sections.length))
  const base=first-topGap
  divider(y,on[id]?tone:moon)
  p.save()
  if(on[id]){p.translate(0,y-base);draw(base,heights[i])}
  else {p.translate(0,y);blankPanel(id,i)}
  p.restore()
  y+=heights[i]
 }
 layer.height=0
 divider(closingY,gold)
 p.translate(0,closingY);closing()
 await progress('正在生成高清 PNG')
 return new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('PNG export failed')),'image/png'))
}
