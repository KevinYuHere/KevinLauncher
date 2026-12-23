'use strict'
const allScenes=[
 ['cover','序章',cover,()=>art],
 ['joined','加入游戏库',joined,()=>D.games.find(g=>g.id===joinedGame).art],
 ['calendar','游玩日历',calendar,()=>art],
 ['longest','最长的一天',longest,()=>peakGames()[0].art],
 ['duration','游玩时长',durationPage,()=>ranked[timeIndex].art],
 ['visits','游玩天数',visitsPage,()=>frequent[dayIndex].art],
 ['rhythm','游玩时钟',night,()=>ranked[0]?.art],
 ['gallery','我的图库',galleryPage,()=>shots()[photoIndex].name],
 ['draws','抽卡记忆',luck,()=>draws[gIndex].art],
 ['setup','我的启动器',setupPage,()=>edition.decorated[profileIndex].art],
 ['paths','一起玩的游戏',pathsPage,()=>gameFor((edition.relay||edition.common||edition.combo||edition.crowded[0]).ids[1])?.art],
 ['moments','久别重逢与长夜',momentsPage,()=>gameFor((edition.marathon||edition.reunion).id)?.art],
 ['finale','年度游戏报告',finale,()=>art]
]
let book=[],chapters=[],lastPage=-1,edition
function compileBook(){
 book=allScenes.map(([id,title,paint,bg])=>edition.on[id]?[id,title,paint,bg]:[id,title,()=>emptyPage(id),()=>null])
 chapters=book.map(([id,title])=>id==='moments'?edition.momentTitle:title)
 lastPage=book.length-1
 mainPages=chapters.map((_,i)=>i)
}
let dayIndex=0,timeIndex=0,photoIndex=0,profileIndex=0
const swatches=['#76dfe9','#88b8fd','#bba5f5','#f6cf8b','#f090a0','#7ddec3']
const weekOf=d=>(new Date(d).getUTCDay()+6)%7
const shortDate=d=>d.slice(5).replace('-','.')
function durationIntro(){
 const g=ranked[timeIndex]
 return head('HOURS TOGETHER',timeIndex===0&&ranked.length>1?'陪你最久的，<br>是《'+safe(g.name)+'》。':'《'+safe(g.name)+'》', '在有记录的 '+g.days+' 天里，平均每天运行 <strong>'+compact(Math.floor(g.sec/g.days))+'</strong>。')+
 '<div class="ring-stat"><svg aria-hidden="true" viewBox="0 0 102 102"><circle cx="51" cy="51" r="45" stroke="#f3fbff24" stroke-width="8"/><circle pathLength="100" cx="51" cy="51" r="45" stroke="'+swatches[timeIndex%swatches.length]+'" stroke-width="8" stroke-dasharray="'+(g.sec*100/D.sec)+' 100"/></svg><span>'+icon(g)+'</span><div><b>'+(100*g.sec/D.sec<.1?'&lt;0.1%':pct(g.sec,D.sec))+'</b><small>占各游戏累计时长</small></div></div>'
}
function durationPage(){
 return '<div id="time-summary">'+durationIntro()+'</div><div class="data-pane rankpane"><div class="panel-head"><b>累计时长</b><small>共 '+compact(D.sec)+'</small></div><div id="ranks">'+ranked.map((g,i)=>'<button class="ranking" title="'+safe(g.name)+'" data-time="'+i+'" aria-pressed="'+(timeIndex===i)+'"><span>'+pad(i+1)+'</span>'+icon(g)+'<div class="barname">'+safe(g.name)+'<div class="rule"><b style="background:'+swatches[i%swatches.length]+';width:'+pct(g.sec,ranked[0].sec)+'"></b></div></div><b>'+compact(g.sec)+'</b></button>').join('')+'</div></div>'
}
function visitsIntro(){
 const g=frequent[dayIndex]
 return head('DAYS TOGETHER',dayIndex===0&&frequent.length>1?'最常见面的是<br>《'+safe(g.name)+'》。':'《'+safe(g.name)+'》','<span class="visits-count"><em>'+g.days+'</em> 天 <i>/</i> '+D.days+' 个游玩日</span>')+
 '<p class="visit-run">最长连续 <strong>'+g.bestRun.days+' 天</strong>'+(g.bestRun.days>1?'，'+md(g.bestRun.first)+' 至 '+md(g.bestRun.last):'')+'。</p>'
}
function visitGraph(){
 const g=frequent[dayIndex],delta=weekOf(D.first),weeks=Math.ceil((delta+D.more.range)/7)
 const buttons=[],first=Date.parse(D.first)
 const labels=weeks<7?[D.first,D.cutoff]:[D.first,...[1,2].map(n=>new Date(first+Math.round((D.more.range-1)*n/3)*86400000).toISOString().slice(0,10)),D.cutoff]
 for(let j=0;j<7*weeks;j++){
  const d=new Date(first+86400000*(j-delta)).toISOString().slice(0,10)
  if(j<delta||d>D.cutoff){buttons.push('<i></i>');continue}
  const time=g.byDay[d],isRun=g.bestRun.first<=d&&d<=g.bestRun.last
  if(!time){buttons.push('<i class="off" title="'+md(d)+' 没有记录"></i>');continue}
  const text=md(d)+' · '+safe(g.name)+' '+compact(time)
  buttons.push('<button class="'+(isRun?'run':'')+'" data-visit="'+d+'" title="'+text+'" aria-label="'+text+'"></button>')
 }
 return '<div class="visit-calendar" style="--weeks:'+weeks+'">'+
  '<div class="visit-months">'+labels.map(d=>'<small>'+shortDate(d)+'</small>').join('')+'</div>'+
  '<div class="visit-week">'+[...'一二三四五六日'].map(l=>'<small>'+l+'</small>').join('')+'</div>'+
  '<div class="visit-chart">'+buttons.join('')+'</div></div>'+
  '<div class="visit-key"><span><i></i>游玩日</span><span><i class="run"></i>最长连续</span><small>点圆点看当天</small></div>'
}
function visitsPage(){
 return '<div id="visits-summary">'+visitsIntro()+'</div><div class="data-pane visits-pane"><div class="visitors">'+frequent.map((g,i)=>'<button data-freq="'+i+'" aria-pressed="'+(dayIndex===i)+'" aria-label="'+safe(g.name)+' '+g.days+' 天" title="'+safe(g.name)+'">'+icon(g)+'<span>'+g.days+' 天</span></button>').join('')+'</div><div id="visit-view">'+visitGraph()+'</div></div>'
}
const shots=()=>edition.selected
function frame(){
 const shot=shots()[photoIndex]
 return '<img src="'+media(shot.name+'.jpg')+'" alt="图库选片 '+(photoIndex+1)+'"><span><b>'+dots(shot.date)+'</b><small>'+pad(photoIndex+1)+'　/　'+pad(shots().length)+'</small></span>'
}
function galleryPage(){
 const info=D.more.gallery
 if(shots().length===1)return head('PHOTO ALBUM','定格的瞬间','图库选片 · '+md(shots()[0].date))+'<div class="album"><div class="photo-stack"><div id="photo-card">'+frame()+'</div></div><p class="soft">按文件修改日期统计，可能与拍摄日期不同。</p></div>'
 return head('PHOTO ALBUM','定格的 <em>'+info.total+'</em> 个瞬间','游戏图库中，<strong>'+info.peakCount+' 张</strong>图片的修改日期都是 <span class="nosplit">'+md(info.peak)+'。</span><br>这里选了 '+shots().length+' 张，点照片翻看。')+
 '<div class="album"><div class="photo-stack"><img class="under-photo" alt="" src="'+media(shots()[(photoIndex+1)%shots().length].name+'.jpg')+'"><button id="photo-card" title="下一张" aria-label="下一张图库照片" data-action="photo">'+frame()+'</button></div><div class="film">'+shots().map((shot,i)=>'<button data-photo="'+i+'" aria-pressed="'+(photoIndex===i)+'" aria-label="查看第 '+(i+1)+' 张"><img src="'+media(shot.name+'.jpg')+'" alt=""></button>').join('')+'</div><p class="soft">按可读取的图库文件修改时间统计，可能与拍摄日期不同。</p></div>'
}
function choosePhoto(idx){
 const sign=idx>photoIndex?1:-1
 photoIndex=idx
 const card=$('#photo-card')
 card.innerHTML=frame()
 $('.under-photo').src=media(shots()[(idx+1)%shots().length].name+'.jpg')
 for(const b of stage.querySelectorAll('[data-photo]'))b.ariaPressed=String(+b.dataset.photo===photoIndex)
 wallpaper(shots()[photoIndex].name)
 tween(card,[{opacity:.45,transform:'translateY(12px) rotate('+sign*4+'deg) scale(.96)'},{opacity:1,transform:'rotate(-2deg)'}],490)
}

function profileDetail(){
 const g=edition.decorated[profileIndex],p=g.personal
 const facts=[materialName(p),p.smart==null?'':p.smart?'智能景深':'单层壁纸',p.hud==null?'':p.hud?'HUD 开启':'HUD 关闭',p.methods?p.methods+' 种启动方式':''].filter(Boolean)
 const color=p.color?'<span title="'+(p.auto?'自动取色':'自选颜色')+'"><i style="--paint:'+p.color+'"></i>'+p.color.toUpperCase()+'</span>':''
 return spectrum(g.art)+'<div class="profile-title"><h2>'+safe(g.name)+'</h2>'+color+'</div><div class="profile-facts">'+facts.map(v=>'<span>'+v+'</span>').join('')+'</div>'+memberships(g)
}
function setupPage(){
 const items=Object.entries(Object.groupBy(edition.decorated,g=>g.art))
 const selected=edition.decorated[profileIndex].art
 const panes=items.map(([key,games])=>{
  const hint=games.map(g=>safe(g.name)).join('、')+(games.length>1?'，再点一次切换游戏':'')
  return '<button data-landscape="'+key+'" aria-label="'+hint+'" title="'+hint+'" aria-pressed="'+(key===selected)+'" style="--focus:50%"><img src="'+media(key+'.jpg')+'" alt="">'+star+'</button>'
 }).join('')
 const icons=edition.decorated.map((g,i)=>'<button data-profile="'+i+'" title="'+safe(g.name)+'" aria-label="'+safe(g.name)+'" aria-pressed="'+(profileIndex===i)+'">'+icon(g)+'</button>').join('')
 return '<div class="setup-copy">'+head('MADE BY YOU','<em>'+edition.decorated.length+'</em> 款游戏，<br><em>'+items.length+'</em> 幅风景。','当前设置 · '+textureCaption(edition.decorated).slice(0,2).join('，<br>'))+
 '<div class="profile-choices" role="group" aria-label="选择游戏，查看壁纸和设置">'+icons+'</div></div>'+
 '<div class="exhibition"><div class="windows"><svg class="window-ring" viewBox="0 0 500 200" preserveAspectRatio="none" aria-hidden="true"><ellipse cx="250" cy="100" rx="249" ry="99" vector-effect="non-scaling-stroke"/></svg>'+panes+'</div><div id="setup-detail" aria-live="polite">'+profileDetail()+'</div></div>'
}
function changeProfile(idx){
 if(profileIndex===idx)return
 const g=edition.decorated[idx],swap=edition.decorated[profileIndex].art!==g.art
 profileIndex=idx
 for(const b of stage.querySelectorAll('[data-profile]'))b.ariaPressed=String(+b.dataset.profile===idx)
 for(const b of stage.querySelectorAll('[data-landscape]'))b.ariaPressed=String(b.dataset.landscape===g.art)
 if(swap)wallpaper(g.art)
 $('#setup-detail').innerHTML=profileDetail()
 pop($('#setup-detail'),0,0,9)
}
function chooseScene(key){
 const indices=edition.decorated.map((g,i)=>g.art===key?i:-1).filter(i=>i>=0)
 changeProfile(indices[(indices.indexOf(profileIndex)+1)%indices.length])
}
function chanceDetail(){
 const g=draws[gIndex],d=g.draws,months=d.months
 const peakNote=!d.label?'':d.repeat?'其中「'+safe(d.repeat[0])+'」出现了 '+d.repeat[1]+' 次。':'当天共有 '+d.peakTop+' 次'+raritySuffix(d.label)+'。'
 const bars=months.map((v,i)=>'<button data-dmonth="'+i+'" title="'+(i+1)+' 月 · '+(v?v+' 抽':'无本地记录')+'" aria-pressed="'+(d.peakMonth===i+1)+'"><i style="height:'+Math.max(2,100*v/d.peakMonthN)+'%"></i><span>'+(i+1)+'</span></button>').join('')
 return '<div class="chance-head"><h2>'+safe(g.name)+'</h2><span>'+shortDate(d.first)+' — '+shortDate(d.last)+'</span></div><div class="pair"><span><em>'+num(d.total)+'</em> '+d.unit+'</span><span>'+(d.label?'<em>'+d.highest+'</em> 次'+raritySuffix(d.label):'本机记录')+'</span></div><div class="month-bars">'+bars+'</div><p id="month-draw">'+monthDrawNote(d,d.peakMonth-1)+'</p><div class="high-draw">'+star+'<p>'+md(d.peak)+' 最多，有 <strong>'+d.peakDraws+' '+d.unit+'</strong>。'+peakNote+'</p></div>'
}
function monthDrawNote(d,i){
 const count=d.months[i],high=d.highMonths[i]
 return '<b>'+(i+1)+' 月</b>　'+(count?(count+' '+d.unit+(d.label?'　'+d.label+' '+high+' 次':'')):'没有保存这个月的记录')
}
function bestDayStory(){
 const g=peakGames()[0],stats=g.draws
 return stats?.label&&stats.onLongest&&D.peak===stats.peak?'<div class="peak-draw">'+star+'<span>同一天，《'+safe(g.name)+'》也留下了最多的抽卡记录。<br><strong>'+stats.onLongest+' '+stats.unit+'</strong>里有 <strong>'+stats.onLongestTop+' 次'+raritySuffix(stats.label)+'</strong>。</span></div>':''
}
function chapterChoice(k,b){
 const select=name=>{for(const el of stage.querySelectorAll('[data-'+name+']'))el.ariaPressed=String(el===b)}
 if(k.time!==undefined){
  timeIndex=+k.time;select('time')
  $('#time-summary').innerHTML=durationIntro();wallpaper(ranked[timeIndex].art);pop($('#time-summary'))
 }else if(k.freq!==undefined){
  dayIndex=+k.freq;select('freq')
  $('#visits-summary').innerHTML=visitsIntro();$('#visit-view').innerHTML=visitGraph()
  wallpaper(frequent[dayIndex].art);pop($('#visits-summary'));stagger('.visit-chart button',0,8,0,5)
 }else if(k.visit)daySlice(k.visit)
 else if(k.photo!==undefined)choosePhoto(+k.photo)
 else if(k.action==='photo')choosePhoto((photoIndex+1)%shots().length)
 else if(k.profile!==undefined)changeProfile(+k.profile)
 else if(k.peer!==undefined){changeProfile(+k.peer);stage.querySelector('[data-peer="'+k.peer+'"]').focus({preventScroll:true})}
 else if(k.landscape)chooseScene(k.landscape)
 else if(k.dmonth!==undefined){
  select('dmonth');$('#month-draw').innerHTML=monthDrawNote(draws[gIndex].draws,+k.dmonth);pop($('#month-draw'),0,0,6)
 }else return storyChoice(k)
 return true
}
