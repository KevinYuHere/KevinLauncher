'use strict'
const gameFor=id=>D.games.find(g=>g.id===id)
const gameLabel=id=>safe(gameFor(id).name)
const nameList=ids=>ids.map(gameLabel).join('、')
const dateLink=d=>!D.strips?.[d]?md(d):'<button class="date-link" data-replay="'+d+'">'+md(d)+'</button>'
const raritySuffix=label=>/^[A-Za-z]/.test(label)?' '+label:label
function drawTotal(games){
 const grouped=Object.groupBy(games,g=>g.draws.unit)
 return Object.entries(grouped).map(([unit,group])=>num(sum(group.map(g=>g.draws.total)))+' '+unit+(unit==='条'?'记录':'')).join('、')
}
function drawEnds(d){
 if(!d.highest)return []
 if(d.singleHighMoment||d.highest===1)return [{event:d.firstHigh||d.lastHigh,label:d.highest===1?'唯一一次':'同一时刻'}]
 return [{event:d.firstHigh,label:'首个'},{event:d.lastHigh,label:'最后一个'}]
}
function firstStar(){
 const d=draws[gIndex].draws
 const ends=drawEnds(d)
 if(!d.label)return quietNote('这款游戏没有统一的最高稀有度，按本机记录条数展示。')
 if(!ends.length)return quietNote('这一年保存的记录里还没有'+raritySuffix(d.label)+'。')
 return '<div class="lucky-ends"><div class="wish-rule">'+star+'<span>年内记录</span><i></i>'+star+'</div><div class="wish-pair">'+ends.map(({event,label})=>'<div class="wish-end"><small>'+label+raritySuffix(d.label)+(event?'　'+shortDate(event.day):'')+'</small><h2>'+(event?safe(event.name):'暂无记录')+'</h2></div>').join('')+'</div></div>'
}
function spectrum(key){
 if(!D.palettes?.[key]?.length)return quietNote('壁纸配色暂未提取。')
 return '<button class="spectrum" data-colors="'+key+'" title="查看壁纸配色" aria-label="查看这幅壁纸提取的五种颜色">'+D.palettes[key].map(c=>'<i style="background:'+c+'"></i>').join('')+'</button>'
}
function showColors(key){
 const colors=D.palettes[key],g=edition.decorated[profileIndex]
 const prompt='<p>从画面里提取的 5 种代表色，按亮度排列。</p><div class="pigments">'+colors.map(c=>'<span><i style="background:'+c+'"></i>'+c.toUpperCase()+'</span>').join('')+'</div>'
 dialog('壁纸里的颜色','<div class="colors-view"><img src="'+media(key+'.jpg')+'" alt="当前壁纸">'+prompt+'<p>'+safe(g.name)+' · '+(g.personal.auto?'自动取色':'自选主题色')+' <b>'+(g.personal.color?.toUpperCase()||'暂无记录')+'</b></p></div>')
}
let circleChoice=0,crowdIndex=0,soloIndex=0
function orbitStory(){
 const {combo,solo,crowded}=edition
 if(![combo,crowded[0],solo[0]][circleChoice]){
  const msg=['还没有三款及以上游戏的同日组合。','还没有可以比较的同日记录。','还没有只玩一款游戏的日子。'][circleChoice]
  return '<div class="orbit-quiet">'+constellationArt(['paths','calendar','visits'][circleChoice])+quietNote(msg)+'</div>'
 }
 let ids,digit,title,detail
 if(circleChoice===0){
  ids=combo.ids;digit=combo.days.length;title='同样的 '+ids.length+' 款游戏';detail=nameList(ids)+'。<br>这 '+digit+' 天，游戏记录里恰好只有它们。'
 }else if(circleChoice===1){
  const chosen=crowded[crowdIndex]
  ids=chosen.ids;digit=ids.length;title='一天最多的游戏'
  const rare=ids.filter(id=>!crowded.every(c=>c.ids.includes(id)))
  detail='<div class="which-day">'+crowded.slice(0,3).map(({day},i)=>'<button data-crowd="'+i+'" aria-pressed="'+(i===crowdIndex)+'">'+md(day)+'</button>').join('')+'</div>'+(rare.length===1?'多出来的一款是《'+gameLabel(rare[0])+'》。':nameList(ids)+'。')+(D.strips?.[chosen.day]?' <button class="date-link" data-replay="'+chosen.day+'">看当天</button>':'')
 }else{
  ids=solo[soloIndex].ids;digit=solo[soloIndex].days.length;title=gameLabel(ids[0])
  detail='共有 '+sum(solo.map(s=>s.days.length))+' 天只运行了一款游戏。<div class="solo-list">'+solo.map(({ids,days},i)=>'<button data-alone="'+i+'" aria-pressed="'+(i===soloIndex)+'" title="'+gameLabel(ids[0])+'" aria-label="'+gameLabel(ids[0])+' '+days.length+' 天">'+icon(gameFor(ids[0]))+days.length+' 天</button>').join('')+'</div>'
 }
 const offsets=ids.length===5?[[11,60],[32,19],[70,15],[90,42],[63,85]]:ids.length===1?[[50,8]]:[[10,55],[39,13],[90,40],[60,86]]
 if(ids.length>5)for(let i=0;i<ids.length;i++)offsets[i]=[50+44*Math.cos(2*Math.PI*i/ids.length),50+40*Math.sin(2*Math.PI*i/ids.length)]
 const names=ids.map((id,i)=>'<span class="satellite" style="left:'+offsets[i][0]+'%;top:'+offsets[i][1]+'%" title="'+gameLabel(id)+'"><img src="'+media(id+'.png')+'" alt="'+gameLabel(id)+'" class="game-ico"></span>').join('')
 return '<div class="constellation"><svg aria-hidden="true" viewBox="0 0 460 296"><g transform="rotate(-9 230 148)"><ellipse cx="230" cy="148" rx="190" ry="108"/><ellipse cx="230" cy="148" rx="220" ry="86" transform="rotate(-13 230 148)"/><circle cx="78" cy="83" r="2.5"/><circle cx="370" cy="221" r="3"/></g></svg>'+names+
 '<div class="orbit-stat"><div><em>'+digit+'</em> '+(circleChoice===1?'款':'天')+'</div><span>'+title+'</span></div></div><div class="orbit-text">'+detail+'</div>'
}
function pathsPage(){
 const {common,relay}=edition
 const [a,b]=relay?.ids||[]
 const names=common?.ids.slice().sort((x,y)=>(relay?.ids||[]).indexOf(x)-(relay?.ids||[]).indexOf(y))
 const title=common?head('IN GOOD COMPANY','有 <em>'+common.days.length+'</em> 天，<br>它们都在。','《'+gameLabel(names[0])+'》和《'+gameLabel(names[1])+'》<br>是同一天出现次数最多的搭档。'):head('IN GOOD COMPANY','等两条轨迹<br>交会。','还没有可比较的同日搭档。')
 const handoff=relay?'<div class="handoff">'+icon(gameFor(a))+'<span><i></i>'+star+'</span>'+icon(gameFor(b))+'</div><p class="handoff-line">有 <strong>'+relay.days.length+' 次</strong>，《'+gameLabel(a)+'》结束后，<br>你在 15 分钟内接着打开了《'+gameLabel(b)+'》。</p>':quietNote('还没有在 15 分钟内接着打开另一款游戏的记录。')
 return '<div class="path-intro">'+title+handoff+'</div>'+
 '<div class="orbit-picks"><div class="story-tabs" role="group" aria-label="查看游戏组合">'+edition.groups.map(({title:x},i)=>'<button data-circle="'+i+'" aria-pressed="'+(circleChoice===i)+'">'+x+'</button>').join('')+'</div><div id="orbit-view" aria-live="polite">'+orbitStory()+'</div></div>'
}
function timeStory(){
 if(!edition.marathon)return '<div class="orbit-quiet">'+constellationArt('rhythm')+quietNote('还没有可回看的连续运行记录。')+'</div>'
 const m=edition.marathon,begin=m.start.slice(0,10),end=m.end.slice(0,10)
 return '<div class="reel"><div class="night-label">'+star+'最长的连续运行 · '+gameLabel(m.id)+'</div><div class="long-time">'+bigTime(m.sec)+'</div>'+
 '<div class="night-path"><svg viewBox="0 0 452 96" aria-hidden="true"><path d="M8 86 Q175 -40 444 86" pathLength="1"/><circle cx="8" cy="86" r="4"/><circle cx="444" cy="86" r="4"/><circle cx="201" cy="23" r="5"/></svg>'+star+'</div>'+
 '<div class="clock-pair">'+[m.start,m.end].map(t=>'<button data-replay="'+t.slice(0,10)+'"><b>'+t.slice(11)+'</b><span>'+md(t.slice(0,10))+'</span></button>').join('')+'</div><p class="soft">'+(begin!==end?'这段记录跨过了零点。':'')+'运行时长可能包含挂机。</p></div>'
}
function momentsPage(){
 const r=edition.reunion
 if(!r)return '<div class="return-copy">'+head('WELCOME BACK','等一次重逢。','暂时还没有间隔至少一个整天后，<br>再次打开同一款游戏的记录。')+'</div>'+timeStory()
 return '<div class="return-copy">'+head('WELCOME BACK','隔了 <em>'+r.gap+'</em> 天，<br>又见《'+gameLabel(r.id)+'》。',dateLink(r.before)+' 之后，直到 '+dateLink(r.after)+'，<br>才再次留下它的游玩记录。')+
 '<div class="absence" aria-hidden="true">'+star+'<div>'+'<i></i>'.repeat(Math.min(40,r.gap))+'</div>'+star+'</div></div>'+timeStory()
}
function updateOrbit(){
 const view=$('#orbit-view')
 view.innerHTML=orbitStory()
 pop(view,0,0,8)
 traceRings(view,100)
 stagger('.satellite img',55,47,0,12)
}
function storyChoice(k){
 if(k.colors)showColors(k.colors)
 else if(k.replay){if(D.strips?.[k.replay])daySlice(k.replay);else showNote('这一天没有可回放的时间轴。')}
 else if(k.circle!==undefined){
  circleChoice=+k.circle
  for(const b of stage.querySelectorAll('[data-circle]'))b.ariaPressed=String(+b.dataset.circle===circleChoice)
  updateOrbit()
 }else if(k.crowd!==undefined||k.alone!==undefined){
  if(k.crowd!==undefined)crowdIndex=+k.crowd
  else soloIndex=+k.alone
  const selector=k.crowd!==undefined?'[data-crowd="'+crowdIndex+'"]':'[data-alone="'+soloIndex+'"]'
  updateOrbit()
  stage.querySelector(selector).focus({preventScroll:true})
 }else return false
 return true
}
