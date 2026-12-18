'use strict'
// The page sequence and the print sequence share the same availability rules.
function makeEdition(data){
 const games=data.games||[]
 const ids=new Set(games.map(g=>g.id))
 const valid=feature=>feature?.ids?.length&&feature.ids.every(id=>ids.has(id))
 const joined=games.filter(g=>g.joined)
 const timed=games.filter(g=>g.sec>0)
 const recorded=timed.filter(g=>g.days&&g.bestRun)
 const hasDays=!!(data.days&&data.first&&data.dayNet?.[data.peak]&&data.more?.range&&timed.length)
 const draws=games.filter(g=>g.draws?.total>0)
 const gallery=data.more?.gallery
 const selected=gallery?.total?gallery.selected||[]:[]
 const decorated=games.filter(g=>g.art&&g.personal)
 const artKeys=[...new Set(games.map(g=>g.art).filter(Boolean))]
 const s=data.stories||{}
 const combo=valid(s.combo)&&s.combo.days?.length?s.combo:null
 const common=valid(s.common)&&s.common.days?.length?s.common:null
 const relay=valid(s.relay)&&s.relay.days?.length?s.relay:null
 const solo=(s.solo||[]).filter(g=>valid(g)&&g.days?.length)
 const crowded=(s.crowded||[]).filter(g=>valid(g)&&g.ids.length>1)
 const groups=[{type:0,title:'固定组合'},{type:1,title:crowded.length===2?'最热闹的两天':'最多同日'},{type:2,title:'独享一天'}]
 const reunion=s.reunions?.find(r=>r.gap>0&&ids.has(r.id))
 const marathon=s.marathons?.find(m=>m.sec>0&&ids.has(m.id))
 const momentTitle=reunion&&marathon?'久别重逢与长夜':reunion?'久别重逢':'最长的连续运行'
 const on={
  joined:!!joined.length,calendar:hasDays&&data.monthly?.some(Boolean),
  longest:hasDays&&data.days>1&&data.peakPieces?.length&&timed.some(g=>g.byDay[data.peak]),
  duration:!!timed.length&&data.sec>0&&timed.every(g=>g.days),visits:hasDays&&recorded.length>0&&data.days>1,
  rhythm:hasDays&&data.hours?.some(Boolean)&&data.days>1,
  gallery:selected.length>0,draws:draws.length>0,setup:decorated.length>0,
  paths:hasDays&&!!(common||relay||combo||crowded.length),moments:hasDays&&!!(reunion||marathon)
 }
 const hasContent=Object.values(on).some(Boolean)
 on.finale=hasDays;on.cover=true
 return {on,hasContent,hasDays,timed,recorded,draws,joined,selected,decorated,artKeys,
  combo,common,relay,solo,crowded,groups,reunion,marathon,momentTitle,
  duo:valid(data.duo)&&data.duo.sec>0?data.duo:null}
}
function coverStamp(){
 return edition.hasDays?dots(D.first)+' <i></i> '+dots(D.cutoff):'截至 '+dots(D.cutoff)
}
function materialName(p){
 return ({liquid:'液态玻璃',blur:'毛玻璃',mica:'云母',shine:'高光',starfrost:'星霜',astral:'星轨'})[p.material]
}
function textureCaption(games){
 const known=(key,label)=>games.every(g=>typeof g.personal[key]==='boolean')?games.filter(g=>g.personal[key]).length+' 款开启'+label:''
 return [known('smart','智能景深'),known('hud',' HUD'),games.every(g=>g.personal.material)?games.filter(g=>g.personal.material==='liquid').length+' 款使用液态玻璃':''].filter(Boolean)
}
function showFailure(){
 document.body.dataset.page='empty'
 document.querySelector('nav').hidden=true
 foot.replaceChildren()
 stage.innerHTML='<section class="scene scene-empty">'+head('YEAR IN PLAY','回顾暂时无法载入','本地记录读取失败，请稍后重试。')+cmd('retry','重新读取','primary')+'</section>'
 $('[data-action=retry]').onclick=()=>location.reload()
}
