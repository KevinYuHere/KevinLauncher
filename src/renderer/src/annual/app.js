'use strict'
const $=q=>document.querySelector(q), $$=q=>[...document.querySelectorAll(q)]
const stage=$('#stage'),foot=$('#foot'),modal=$('#modal')
const pad=n=>String(n).padStart(2,'0')
const md=s=>Number(s.slice(5,7))+' 月 '+Number(s.slice(8,10))+' 日'
const dayName=s=>'星期'+'日一二三四五六'[new Date(s).getUTCDay()]
const dots=s=>s.replaceAll('-','.')
const pct=(a,b)=>(a/b*100).toFixed(1)+'%'
const sum=xs=>xs.reduce((a,b)=>a+b,0)
const safe=t=>String(t).replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]))
const compact=s=>s<60?s+' 秒':s<3600?Math.floor(s/60)+' 分钟':Math.floor(s/3600)+' 小时 '+Math.floor(s%3600/60)+' 分'
const bigTime=s=>s<3600?'<em>'+Math.floor(s/60)+'</em> 分 <em>'+s%60+'</em> 秒':'<em>'+Math.floor(s/3600)+'</em> 小时 <em>'+pad(Math.floor(s%3600/60))+'</em> 分'
const star=sparkMark()
const dl='<svg viewBox="0 0 24 24"><path d="M12 2v12m-5-5 5 5 5-5M4 15v4q0 2 2 2h12q2 0 2-2v-4"/></svg>'
const num=n=>n.toLocaleString('en-US')
let skins={}
let D,ranked,frequent,draws,page=0,art,picked='',gIndex=0,pickedMonth=0,hour=0,joinedGame
let mainPages=[]
const chapterNo=i=>pad(i+1)
const sibling=delta=>page+delta
let byWeek=false,weekday=0,weekly=[]
let request=0,posterData=null,posterURL='',clock=null,timer=0,noticeTimer=0
const showNote=t=>{clearTimeout(noticeTimer);$('#notice').textContent=t;noticeTimer=setTimeout(()=>$('#notice').textContent='',3500)}
function icon(g){return '<img class="game-ico" src="'+media(g.id+'.png')+'" alt="">'}
const head=(english,title,body='')=>'<div class="lead"><div class="eyebrow">'+star+english+'</div><h1>'+title+'</h1>'+(body?'<p>'+body+'</p>':'')+'</div>'
const cmd=(name,txt,cls='ghost')=>'<button class="'+cls+'" data-action="'+name+'">'+txt+'</button>'
function wallpaper(key,flip=false){
 key??=art
 if(!key){$('#wall').hidden=true;document.documentElement.style.setProperty('--accent','#d1c5ff');return}
 $('#wall').hidden=false
 const src=media(key+'.jpg')
 const img=$('#wall')
 if(img.getAttribute('src')!==src){
  if(!flip&&canMove()){
   clearSweep()
   const sky=freezeBackdrop()
   $('#sky').append(sky)
   tween(sky,[{opacity:1},{opacity:0}],460,0,'ease').onfinish=()=>sky.remove()
  }
  img.src=src
 }
 const accents=['#cbbcff','#ffdd93','#ffb594','#96dbff']
 document.documentElement.style.setProperty('--accent',accents[edition.artKeys.indexOf(key)%4]||'#cae2ff')
 img.style.setProperty('--focus','50%')

}
function setPage(i,initial=false){
 const direction=i>=page?1:-1
 const turn=capturePageTurn(direction,initial)
 page=i
 const [id,title,paint,background]=book[i]
 document.body.dataset.page=id
 const blank=!edition.on[id],noArt=blank||!edition.artKeys.length&&id!=='gallery'
 document.body.classList.toggle('empty-sky',noArt)
 $('#wall').hidden=noArt
 if(!noArt)wallpaper(background(),true)
 else document.documentElement.style.setProperty('--accent','#d1c5ff')
 stage.innerHTML='<section class="scene scene-'+id+(blank?' quiet-scene':'')+'" aria-label="'+title+'">'+paint()+'</section>'
 stage.scrollTop=0
 if(!initial)stage.focus({preventScroll:true})
 foot.innerHTML='<div class="steps"><span>'+chapterNo(page)+' <i>/</i> '+pad(mainPages.length)+'</span><div class="segments">'+mainPages.map(j=>'<button title="'+chapters[j]+'" aria-label="'+chapters[j]+'" data-jump="'+j+'" '+(j===page?'aria-current="step"':'')+'></button>').join('')+'</div></div>'+
 (page?'<div class="turns">'+cmd('prev','上一幕')+(page===lastPage?'':cmd('next','下一幕','glass'))+'</div>':edition.artKeys.length<2?'':'<div class="artpick"><span>封面壁纸</span>'+Object.keys(skins).filter(k=>edition.artKeys.includes(k)).map(k=>'<button title="'+skins[k]+'" data-art="'+k+'" aria-label="封面壁纸 · '+skins[k]+'" aria-pressed="'+(art===k)+'"><img src="'+media(k+'.jpg')+'" alt=""></button>').join('')+'</div>')
 chapterIn(page,direction,initial,turn)
 waitForChapter()
 scheduleAuto(initial?false:autoplay)
}
function cover(){
 return (!art?'<div class="illustration blank-cover">'+constellationArt('cover')+'</div>':'')+'<div class="cover-main"><div class="super">YEAR IN PLAY <b></b>'+star+'</div><div class="year">'+yearMark()+'</div><h1>年度游戏报告</h1><p>'+coverStamp()+'</p>'+cmd('next',star+'开启回顾','primary')+'</div>'
}
function joined(){
 const groups=Object.entries(Object.groupBy(edition.joined.slice().sort((a,b)=>a.joined.localeCompare(b.joined)),g=>g.joined))
 return head('THE FIRST DAY','这 <em>'+edition.joined.length+'</em> 款游戏，<br>何时与你相遇？','点按图标，查看年内首次游玩的日期。')+
 '<div class="join-list">'+groups.map(([date,items])=>'<div class="join-group"><div class="dateline">'+star+'<b>'+md(date)+'</b> <small>'+dayName(date)+'</small><span></span></div><div class="ribbon">'+items.map(g=>'<button data-joined="'+g.id+'" aria-pressed="'+(joinedGame===g.id)+'">'+icon(g)+'<span>'+safe(g.name)+'</span></button>').join('')+'</div></div>').join('')+'<div id="firstgame" aria-live="polite">'+firstRecord()+'</div></div>'
}
function firstRecord(){
 const g=D.games.find(x=>x.id===joinedGame),first=Object.keys(g.byDay).sort()[0],delay=(Date.parse(first)-Date.parse(g.joined))/86400000
 return '<b>'+safe(g.name)+' · '+md(g.joined)+' 加入</b><p>'+(first?delay<0?md(first)+' 有更早的游玩记录，早于当前条目的加入日期。':delay===0?'加入当天就有了第一段游玩记录。':md(first)+' 首次记录到游玩时长，距离加入过去了 '+delay+' 天。':'这一年没有它的游玩时长记录。')+'</p>'
}
function calendar(){
 const counts=Object.keys(D.daily).map(d=>[d,ranked.filter(g=>g.byDay[d]).length]).sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]))
 const many=counts.filter(([,v])=>v===counts[0][1])
 const note=counts[0][1]>1?'<span class="more-days">'+many.slice(0,2).map(([d])=>'<button class="date-link" data-lookup="'+d+'">'+md(d)+'</button>').join('、')+(many.length>2?' 等 '+many.length+' 天':many.length>1?' 都':'')+'有 <strong>'+many[0][1]+' 款</strong>游戏的记录。</span>':''
 return head('DAYS TO REMEMBER','<em>'+D.days+'</em> 天，<br>玩了些什么？','最长连续 <strong>'+D.streak+' 天</strong>，'+md(D.streakStart)+' 至 '+md(D.streakEnd)+'。'+note+'<span class="month-note" aria-live="polite">'+monthLine()+'</span>')+
 '<div class="data-pane calpane"><div class="cal-top">'+calendarTabs()+'</div><div id="calbody">'+calendarBody()+'</div></div>'
}
function calendarTabs(){
 return D.monthly.map((s,i)=>s?'<button data-month="'+(i+1)+'" aria-pressed="'+(pickedMonth===i+1)+'">'+(i+1)+' 月</button>':'').join('')
}
function monthLine(){
 const key=D.year+'-'+pad(pickedMonth)+'-'
 const days=Object.keys(D.daily).filter(date=>date.startsWith(key))
 const s=g=>sum(days.map(date=>g.byDay[date]||0))
 const top=ranked.slice().sort((a,b)=>s(b)-s(a))[0]
 return pickedMonth+' 月玩了 '+days.length+' 天，累计 '+compact(D.monthly[pickedMonth-1])+'。<br>玩得最久的是《'+safe(top.name)+'》。'
}
function calendarBody(){
 const key=D.year+'-'+pad(pickedMonth)+'-', blanks=(new Date(key+'01').getUTCDay()+6)%7
 const count=new Date(Date.UTC(D.year,pickedMonth,0)).getUTCDate(),max=D.dayNet[D.peak]
 return '<div class="calendar">'+[...'一二三四五六日'].map(day=>'<small>'+day+'</small>').join('')+'<div></div>'.repeat(blanks)+Array.from({length:count},(_,i)=>{
 const d=key+pad(i+1),v=D.dayNet[d],disabled=d>D.cutoff||d<D.first
 return '<button data-date="'+d+'" class="'+(v/max>.23?'lit':'')+'" style="--f:'+(v?(.13+.77*Math.sqrt(v/max)).toFixed(3):0)+'" aria-label="'+md(d)+' '+(v?compact(v):'无记录')+'" aria-pressed="'+(picked===d)+'" '+(disabled?'disabled':'')+'>'+(d===D.peak?star:'')+(i+1)+'</button>'
 }).join('')+'</div><div id="dayline" aria-live="polite">'+dayLine()+'</div>'
}
function dayLine(){
 const gs=ranked.filter(g=>g.byDay[picked]).sort((a,b)=>b.byDay[picked]-a.byDay[picked])
 return '<div class="day-heading"><b>'+md(picked)+' · '+(gs.length?compact(D.dayNet[picked]):'没有游玩记录')+'</b>'+(gs.length&&D.strips?.[picked]?cmd('slice','24 小时轨迹','date-link'):'')+'</div><p>'+gs.map(g=>'<span>'+safe(g.name)+' '+compact(g.byDay[picked])+'</span>').join('')+'</p>'
}
function daySlice(d){
 const tracks=D.strips[d]
 const rows=ranked.filter(g=>tracks[g.id]).sort((a,b)=>b.byDay[d]-a.byDay[d])
 const list=rows.map((g,i)=>{
  const band=tracks[g.id].map(([a,b])=>'<i style="left:'+a/14.4+'%;width:'+(b-a)/14.4+'%"></i>').join('')
  return '<div class="slice-row" style="--band:'+swatches[i%swatches.length]+'"><div class="legend">'+icon(g)+safe(g.name)+'<strong>'+compact(g.byDay[d]||0)+'</strong></div><div class="bands">'+band+'</div></div>'
 }).join('')
 dialog(md(d)+' · '+dayName(d),'<div class="sliced"><p>合并重叠时段后 <strong>'+compact(D.dayNet[d])+'</strong></p><div class="times">'+[0,6,12,18,24].map(n=>'<small>'+pad(n)+':00</small>').join('')+'</div>'+list+'<p class="soft">按本机当地时间标出运行时段。色条按分钟绘制，短时段会加宽以便辨认。重叠只表示进程同时运行。</p></div>')
 stagger('.slice-row',40,47,9,0,modal)
}
function peakGames(){return D.games.filter(g=>g.byDay[D.peak]).sort((a,b)=>b.byDay[D.peak]-a.byDay[D.peak])}
function longest(){
 const gs=peakGames()
 return head('THE LONGEST DAY',md(D.peak)+'，'+dayName(D.peak)+'。','合并同时运行的时段后，这一天玩得最久。')+
 '<div class="peak-time">'+bigTime(D.dayNet[D.peak])+'</div><div class="time-chart"><div class="times">'+[0,6,12,18,24].map(n=>'<small>'+pad(n)+':00</small>').join('')+'</div><div class="track">'+D.peakPieces.map(([id,x,s])=>'<span class="paint" style="background:'+swatches[gs.findIndex(g=>g.id===id)%swatches.length]+';left:'+x/864+'%;width:'+s/864+'%"></span>').join('')+'</div>'+
 gs.map((g,i)=>'<div class="legend"><i style="background:'+swatches[i%swatches.length]+'"></i>'+icon(g)+safe(g.name)+'<strong>'+compact(g.byDay[D.peak])+'</strong></div>').join('')+
 bestDayStory()+'<p class="soft">时长按进程运行计算，可能包含挂机时间。</p></div>'
}
function night(){
 const tabs='<div class="tabs">'+['按小时','按星期'].map((k,i)=>'<button data-mode="'+i+'" aria-pressed="'+(byWeek===Boolean(i))+'">'+k+'</button>').join('')+'</div>'
 return '<div class="rhythm"><div id="clockStory">'+clockStory()+'</div>'+duoNote()+'</div><div class="data-pane hourpane">'+tabs+'<div id="clockBody">'+clockBody()+'</div></div>'
}
const weekLabel=n=>'星期'+'一二三四五六日'[n]
function duoNote(){
 if(!edition.duo)return quietNote('还没有两款游戏同时运行的记录。')
 const g=D.duo.ids.map(id=>D.games.find(x=>x.id===id))
 return '<div class="pair-note"><p>'+g.map(x=>'《'+safe(x.name)+'》').join('和')+'同时运行最久，<span class="nosplit">'+D.duo.days+' 天合计 <strong>'+compact(D.duo.sec)+'</strong>。</span></p>'+(D.strips?.[D.duo.example]?cmd('together','查看 '+md(D.duo.example)+' 的时间轴','date-link'):'')+'</div>'
}
function clockStory(){
 if(byWeek){
  const peak=weekly.indexOf(Math.max(...weekly))
  return head('WEEK BY WEEK',weekLabel(peak)+'，<br>玩得最久。','所有'+weekLabel(peak)+'加起来，共有 <strong>'+compact(weekly[peak])+'</strong> 的游玩记录。周末两天占总时长的 <strong>'+pct(sum(weekly.slice(5)),D.sec)+'</strong>。')
 }
 return head('AFTER HOURS',(hourPeak()>=18?'晚上 <em>'+(hourPeak()-12):'<em>'+hourPeak())+'</em> 点，<br>游戏正热闹。','晚上 8 点到午夜，占累计时长的 <strong>'+pct(sum(D.hours.slice(20)),D.sec)+'</strong>。点按柱子，看看各时段玩得最多的游戏。')
}
function clockBody(){
 const data=byWeek?weekly:D.hours,peak=Math.max(...data)
 return '<div class="hourbars'+(byWeek?' days':'')+'">'+data.map((s,h)=>'<button aria-label="'+(byWeek?weekLabel(h):h+' 点')+'，'+compact(s)+'" data-hour="'+h+'" aria-pressed="'+(h===(byWeek?weekday:hour))+'"><span style="height:'+Math.max(1,s/peak*100)+'%"></span></button>').join('')+'</div><div class="times'+(byWeek?' days':'')+'">'+
 (byWeek?[...'一二三四五六日'].map(n=>'<small>'+n+'</small>').join(''):[0,6,12,18,24].map(n=>'<small>'+pad(n)+':00</small>').join(''))+'</div><div id="clockline" aria-live="polite">'+hourLine()+'</div>'
}
function hourPeak(){return D.hours.indexOf(Math.max(...D.hours))}
function hourLine(){
 if(byWeek){
  const days=Object.keys(D.daily).filter(d=>(new Date(d).getUTCDay()+6)%7===weekday)
  const s=g=>sum(days.map(d=>g.byDay[d]||0))
  const top=ranked.slice().sort((a,b)=>s(b)-s(a))[0]
  return '<b>'+weekLabel(weekday)+' · '+days.length+' 天有记录</b><p>累计 '+compact(weekly[weekday])+'，其中《'+safe(top.name)+'》最多。</p>'
 }
 const who=ranked.slice().sort((a,b)=>b.hours[hour]-a.hours[hour])[0]
 return '<b>'+pad(hour)+':00 – '+pad(hour+1)+':00</b><p>'+(D.hours[hour]?'累计 '+compact(D.hours[hour])+'，其中《'+safe(who.name)+'》最多。':'这段时间没有游玩记录。')+'</p>'
}
function luck(){
 return '<div class="wish-intro">'+head('A LITTLE LUCK','还记得<br>那一抽吗？',(D.more?.drawDays?'在 <strong>'+D.more.drawDays+' 天</strong>里，':'')+draws.length+' 款游戏共记录 <strong>'+drawTotal(draws)+'</strong>。<br>点选游戏和月份，查看各自的记录。')+'<div id="first-star" aria-live="polite">'+firstStar()+'</div></div>'+
 '<div class="data-pane luckpane"><div class="gametabs">'+draws.map((g,i)=>'<button aria-label="'+safe(g.name)+'" title="'+safe(g.name)+'" aria-pressed="'+(i===gIndex)+'" data-gacha="'+i+'">'+icon(g)+'</button>').join('')+'</div><div id="luckdetail">'+chanceDetail()+'</div></div>'
}
const closingLine='每一程，我们都在'
function finale(){
 return head('ALWAYS WITH YOU',closingLine)+'<div class="peak-time">'+bigTime(D.union)+'</div><p class="last-line">一起玩过的 <strong>'+D.days+'</strong> 天里，平均每天 <span class="nosplit">'+compact(D.more.avg)+'。</span><br>'+ranked.length+' 款游戏分别计时，累计 <span class="nosplit">'+compact(D.sec)+'。</span></p><div class="end-cta">'+cmd('preview',dl+'预览并导出长图','primary')+cmd('again','再看一遍')+'</div>'
}
function dialog(title,html,actions='',cls=''){
 $('#dlgactions').hidden=false
 $('#dlgtitle').textContent=title;$('#dlgbody').innerHTML=html;$('#dlgactions').innerHTML=actions;modal.className=cls
 if(!modal.open)modal.showModal()
 $('#dlgbody').scrollTop=0
}
let editionYear
function openYear(settings){
 editionYear=settings
 const button=$('#report-year')
 button.hidden=false
 button.disabled=true
 button.querySelector('span').textContent=settings.year+' 年'
 button.setAttribute('aria-label','选择报告年份，当前 '+settings.year+' 年')
 $('.opening .year').innerHTML=yearMark(settings.year).replaceAll('halo','opening-halo')
 $('.starlane').innerHTML=star
 initMotion(settings.year,settings.depth)
}
function chooseYear(){
 scheduleAuto(false)
 const {year,currentYear,firstYear}=editionYear
 const years=Array.from({length:currentYear-firstYear+1},(_,i)=>currentYear-i)
 dialog('选择报告年份','<div class="chapters years">'+years.map(y=>
  '<button data-year="'+y+'" '+(year===y?'aria-current="true"':'')+'>'+y+' 年</button>'
 ).join('')+'</div>')
 const selected=$('.years [aria-current]')
 selected.focus({preventScroll:true})
 selected.scrollIntoView({block:'nearest'})
}
function updateOpening(message){
 const caption=$('.opening [role=status]')
 if(caption)caption.textContent=message
}
function finishOpening(){
 const opening=$('.opening')
 if(!canMove()||!opening)return
 const rect=opening.getBoundingClientRect()
 opening.inert=true
 opening.setAttribute('aria-hidden','true')
 Object.assign(opening.style,{position:'fixed',top:rect.top+'px',width:'100%',margin:0,pointerEvents:'none'})
 document.body.append(opening)
 tween(opening,[{opacity:1},{opacity:0,transform:'translateY(-14px) scale(1.05)'}],240,0,'ease-out')
  .finished.finally(()=>opening.remove())
}
function info(){
 const issues=(D.issues||[]).map(s=>'<p>'+safe(s)+'</p>').join('')
 if(!edition.hasDays)return dialog('这份报告怎么看','<div class="notes"><h3>统计到 '+dots(D.cutoff)+'</h3>'+issues+'<p>没有记录的章节会保留为星空插页。图案不表示实际数值。</p>'+(draws.length?'<p>抽卡只统计本地保存的记录，各游戏独立计算最高稀有度。</p>':'')+'<p>预览和导出的长图也会保留这些插页。</p></div>')
 dialog('这份报告怎么看', '<div class="notes"><h3>统计到 '+dots(D.cutoff)+'</h3>'+issues+'<p>时长记录始于 '+dots(D.first)+'，按本机当地时间切开跨天记录。只计本机已保存、能匹配到当前游戏库的记录；未匹配的 '+(D.orphan||0)+' 秒不计入。</p>'+
 '<h3>累计运行和实际经过的时间</h3><p>终章、最长的一天、日历按各游戏运行时段的并集计算。月度、时钟和榜单按游戏分别计时。各款游戏累计 '+compact(D.sec)+'。多款同时运行时各自计时，合并重叠时段后为 '+compact(D.union)+'。这些时间可能包含挂机。启动器分段保存记录，同款游戏相接或重叠的片段合为一段连续运行。</p>'+
 '<h3>同日搭档与接力</h3><p>同日只要求当天都有记录。接力按开始时间相邻且在同一天开始的两段记录统计，前一款结束到后一款开始相隔 0 至 15 分钟。重逢间隔按两次记录之间没有该游戏的完整日期计算。</p><h3>加入日期与抽卡记录</h3><p>加入日期来自游戏在启动器中的创建时间。抽卡取自 '+D.year+' 年本地保存的各游戏记录，可能早于使用启动器的时间，也可能不完整。合并同一应用已保存的各账号记录。异环统计可识别的研募记录，星布谷地按手动记录条数统计。各游戏独立统计最高稀有度，包含角色和其他物品。首个和最后一个按年内已保存记录的时间确定。同一时刻有多件时并列显示。</p>'+
 '<h3>图库与个性化</h3><p>图库按已配置且可读目录中的文件修改日期统计。壁纸、材质、颜色和 HUD 取自制作报告时的配置，无法还原历史修改次数。画下的五种颜色提取自壁纸，圆点是游戏当前主题色。</p><h3>只保存在这台电脑上</h3><p>封面取自游戏库当前绑定的壁纸，重复图片合并展示。图库选片已裁边，分享前请检查画面中是否仍有个人信息。长图包含本机壁纸、图库选片、游戏名、游玩、设置和抽卡统计。统计文字不含账号、UID、文件路径和抽卡流水，长图会展示年内首个和最后一个最高稀有度物品的名称与日期。</p></div>')
}
async function renderPoster(){
 const token=++request
 const target=$('#poster-view'), btn=$('[data-action="save"]')
 btn.disabled=true
 $('#dlgactions').hidden=true
 target.innerHTML='<div class="opening printing" role="status"><div class="year" aria-hidden="true">'+yearMark()+'</div><h2>正在制作年度长图</h2><div class="starlane" aria-hidden="true">'+star+'</div><p>正在读取图片</p></div>'
 const caption=target.querySelector('p')
 const progress=async text=>{
  if(!modal.open||token!==request)throw new Error('Preview closed')
  caption.textContent=text
  await new Promise(requestAnimationFrame)
 }
 try{
 const blob=await makePoster(D,art,progress)
 if(!modal.open||token!==request)return
 if(posterURL)URL.revokeObjectURL(posterURL)
 posterURL=URL.createObjectURL(blob);posterData=blob
 caption.textContent='正在载入预览'
 const img=new Image();img.src=posterURL;img.alt=D.year+' 年度游戏报告长图';await img.decode()
 if(!modal.open||token!==request)return
 target.replaceChildren(img);btn.disabled=false
 $('#dlgactions').hidden=false
 tween(img,[{opacity:0,transform:'translateY(9px)'},{opacity:1,transform:'none'}],320)
 $('#size').textContent=img.naturalWidth+' × '+img.naturalHeight+' px'
 }catch(e){
  if(token!==request||!modal.open)return
  console.error(e)
  target.innerHTML='<p>长图生成失败，请关闭预览后重试。</p>'
 }
}
function preview(){
 dialog('年度游戏报告','<div id="poster-view"></div>','<div class="savebar"><div><b>年度长图'+(draws.length?' · 含抽卡统计':'')+'</b><small id="size"></small></div>'+cmd('save',dl+'保存 PNG 长图','primary')+'</div>','preview')
 renderPoster()
}
modal.addEventListener('close',()=>{request++;if(posterURL)URL.revokeObjectURL(posterURL);posterURL='';posterData=null;$('#dlgbody').replaceChildren()})
function audio(){
 const b=$('#music')
 if(clock){
 clearInterval(timer);clock.close().catch(()=>{});clock=null;b.setAttribute('aria-pressed','false');b.title='开启音乐';b.setAttribute('aria-label',b.title);return
 }
 try{
 clock=new AudioContext()
 const out=clock.createGain();out.gain.value=.13;out.connect(clock.destination)
 let pos=0
 function note(hz,t,d,v){
  const tone=clock.createOscillator(),amp=clock.createGain()
  tone.frequency.value=hz
  amp.gain.setValueAtTime(.0001,t);amp.gain.exponentialRampToValueAtTime(v,t+.19);amp.gain.exponentialRampToValueAtTime(.0001,t+d)
  tone.connect(amp).connect(out);tone.start(t);tone.stop(t+d+.02)
 }
 function phrase(){
 const seq=[[220,329.63,493.88,659.25],[174.61,261.63,440,523.25],[130.81,196,392,587.33],[196,293.66,440,493.88]][pos%4],now=clock.currentTime
 note(seq[0]/2,now,5,.55);note(seq[0],now+.1,4,.28);note(seq[1],now+.5,3.4,.35)
 note(seq[3],now+1.1,3,.22);note(seq[2],now+2.15,3,.32)
 if(pos%2)note(seq[1]*2,now+3,2.5,.18)
 pos++
 }
 phrase();timer=setInterval(phrase,4100);b.setAttribute('aria-pressed','true');b.title='关闭音乐';b.setAttribute('aria-label',b.title)
 }catch{showNote('当前浏览器不可播放音乐')}
}
let turning=false
function waitForChapter(){
 const effects=[...stage.getAnimations({subtree:true}),...$('#lens').getAnimations({subtree:true})]
  .filter(a=>Number.isFinite(a.effect?.getComputedTiming().endTime)&&a.playState!=='paused'&&a.transitionProperty!=='translate')
 if(!canMove()||!effects.length)return
 turning=true
 const buttons=document.querySelectorAll('[data-action=next],[data-action=prev],[data-action=again],[data-jump]')
 for(const b of buttons)b.disabled=true
 Promise.allSettled(effects.map(a=>a.finished)).then(()=>{
  turning=false
  for(const b of buttons)b.disabled=false
 })
}
function goto(n){
 if(turning||n===page||!Number.isInteger(n)||n<0||n>=chapters.length||!D)return
 if(modal.open)modal.close()
 setPage(n)
}
document.addEventListener('click',e=>{
 const b=e.target.closest('button');if(!b||b.disabled)return
 const k=b.dataset
 if(k.action==='exit')return host?.postMessage({type:'close'})
 if(k.action==='years')return chooseYear()
 if(k.year){
  modal.close()
  if(+k.year!==editionYear.year)host.postMessage({type:'year',year:+k.year})
  return
 }
 if(k.action==='close')return modal.close()
 if(!edition)return
 if(k.jump!==undefined){scheduleAuto(false);return goto(+k.jump)}
 if(k.action!=='auto'&&k.action!=='music')scheduleAuto(false)
 if(k.art){
  art=k.art;wallpaper(art);$$('[data-art]').forEach(el=>el.setAttribute('aria-pressed',el===b));return
 }
 if(k.joined){
  joinedGame=k.joined;$$('[data-joined]').forEach(el=>el.setAttribute('aria-pressed',el===b));$('#firstgame').innerHTML=firstRecord();pop($('#firstgame'));wallpaper(D.games.find(g=>g.id===joinedGame).art);return
 }
 if(k.lookup){
  pickedMonth=+k.lookup.slice(5,7);picked=k.lookup
  $('.cal-top').innerHTML=calendarTabs();$('#calbody').innerHTML=calendarBody();$('.month-note').innerHTML=monthLine();illuminateDays(stage,0)
  $('#dayline').scrollIntoView({block:'nearest'});return
 }
 if(k.month){
  pickedMonth=+k.month
  picked=Object.keys(D.daily).filter(x=>Number(x.slice(5,7))===pickedMonth).sort((a,b)=>D.dayNet[b]-D.dayNet[a])[0]
  $$('[data-month]').forEach(el=>el.setAttribute('aria-pressed',el===b))
  $('#calbody').innerHTML=calendarBody();$('.month-note').innerHTML=monthLine();illuminateDays(stage,0);return
 }
 if(k.date){picked=k.date;$$('[data-date]').forEach(el=>el.setAttribute('aria-pressed',el===b));$('#dayline').innerHTML=dayLine();$('#dayline').scrollIntoView({block:'nearest'});return}
 if(chapterChoice(k,b))return
 if(k.mode!==undefined){
  byWeek=k.mode==='1';$$('[data-mode]').forEach(el=>el.setAttribute('aria-pressed',el===b));$('#clockStory').innerHTML=clockStory();$('#clockBody').innerHTML=clockBody();pop($('#clockStory'));return
 }
 if(k.hour!==undefined){
 if(byWeek)weekday=+k.hour;else hour=+k.hour;$$('[data-hour]').forEach(el=>el.setAttribute('aria-pressed',el===b));$('#clockline').innerHTML=hourLine();return
 }
 if(k.gacha!==undefined){
 gIndex=+k.gacha;$('#first-star').innerHTML=firstStar();pop($('#first-star'));$$('[data-gacha]').forEach(el=>el.setAttribute('aria-pressed',el===b));$('#luckdetail').innerHTML=chanceDetail();pop($('#luckdetail'));stagger('.month-bars button',40,19,0,8);wallpaper(draws[gIndex].art);return
 }
 switch(k.action){
 case 'slice':return daySlice(picked)
 case 'together':return daySlice(D.duo.example)
 case 'auto':{
  if(page===lastPage&&!autoplay)goto(0)
  scheduleAuto(!autoplay);return
 }
 case 'next':return goto(sibling(1))
 case 'prev':return goto(sibling(-1))
 case 'again':return goto(0)
 case 'music':return audio()
 case 'info':return info()
 case 'toc':return dialog('回顾目录','<div class="chapters">'+chapters.map((name,i)=>'<button data-jump="'+i+'" '+(i===page?'aria-current="step"':'')+'><i>'+chapterNo(i)+'</i>'+name+(page===i?star:'')+'</button>').join('')+'</div>')
 case 'preview':return preview()
 case 'save':{
 if(!posterData||!posterURL)return
 return savePoster(b)
 }
 }
})
document.addEventListener('keydown',e=>{
 if(modal.open||!edition||e.altKey||e.ctrlKey||e.metaKey||e.shiftKey)return
 if(['ArrowLeft','ArrowRight','PageUp','PageDown','Home','End',' '].includes(e.key))scheduleAuto(false)
 if(['ArrowLeft','PageUp'].includes(e.key)){e.preventDefault();goto(sibling(-1))}
 else if(['ArrowRight','PageDown'].includes(e.key)){e.preventDefault();goto(sibling(1))}
 else if(e.key==='Home'||e.key==='End'){e.preventDefault();goto(e.key==='Home'?0:lastPage)}
 else if(e.key===' '&&!e.target.closest('button')){e.preventDefault();if(page<lastPage)goto(sibling(1));else preview()}
})
let touch
stage.addEventListener('touchstart',e=>{scheduleAuto(false);touch=e.touches.length===1?[e.touches[0].clientX,e.touches[0].clientY]:null},{passive:true})
stage.addEventListener('touchend',e=>{
 if(!touch||modal.open)return
 const dx=e.changedTouches[0].clientX-touch[0],dy=e.changedTouches[0].clientY-touch[1];touch=null
 if(Math.abs(dx)>68&&Math.abs(dx)>Math.abs(dy)*1.6)goto(sibling(dx<0?1:-1))
},{passive:true})
async function startReport(snapshot){
 D=snapshot
 if(!Array.isArray(D?.games)||!D.year||!D.cutoff)throw Error('报告数据不完整')
 editionYear.firstYear=D.firstYear
 $('#report-year').disabled=false
 await prepareMedia(D)
 for(const g of D.games){g.byDay??={};g.days=Object.keys(g.byDay).length}
 edition=makeEdition(D)

 compileBook()
 ranked=edition.timed.slice().sort((a,b)=>b.sec-a.sec)
 frequent=edition.recorded.slice().sort((a,b)=>b.days-a.days)
 draws=edition.draws
 skins=Object.fromEntries(edition.artKeys.map(k=>[k,D.games.filter(g=>g.art===k).map(g=>safe(g.name)).join('、')]))
 art=gameFor(D.current)?.art||ranked.find(g=>g.art)?.art||edition.artKeys[0]
 joinedGame=edition.joined.find(g=>g.id===D.current)?.id??edition.joined[0]?.id
 weekly=Array(7).fill(0)
 for(const [date,sec] of Object.entries(D.daily||{}))weekly[(new Date(date).getUTCDay()+6)%7]+=sec
 weekday=weekly.indexOf(Math.max(...weekly))
 hour=edition.on.rhythm?hourPeak():0
 picked=D.peak;pickedMonth=+(picked?.slice(5,7)||0)
 const game=D.current
 gIndex=Math.max(0,draws.findIndex(g=>g.id===game))
 profileIndex=Math.max(0,edition.decorated.findIndex(g=>g.id===(game||ranked[0]?.id)))
 circleChoice=edition.groups[0]?.type??0
 finishOpening()
 setPage(0,true)
}
