'use strict'
const blankPages={
 cover:['YEAR IN PLAY','年度游戏报告','给这一年，留一片星空。'],
 joined:['THE FIRST DAY','等第一款游戏，<br>住进你的游戏库。','还没有可用的加入日期。','游戏加入启动器后，这里会记下相遇的那一天。'],
 calendar:['DAYS TO REMEMBER','日历的第一颗星，<br>留给哪一天？','这一年还没有游玩日记录。','每个有游玩记录的日子，都会在日历上亮起来。'],
 longest:['THE LONGEST DAY','有些日子，<br>会比别的长一点。','还没有足够的每日时长可供比较。','有了不同日期的记录，就能把最长的那一天重新展开。'],
 duration:['HOURS TOGETHER','时间会记得，<br>你在哪里停留。','还没有可统计的游戏时长。','有了运行记录，就能看到每款游戏分到了多少时间。'],
 visits:['DAYS TOGETHER','期待下一次，<br>再见面。','还没有足够的游玩日期。','同一天来过几次都算一天。连续的日子会连成一串。'],
 rhythm:['AFTER HOURS','清晨，还是深夜？','还没有足够的分时记录。','等不同时段留下足迹，就能看到你最常游玩的时间。'],
 gallery:['PHOTO ALBUM','给喜欢的画面，<br>留个位置。','本年度还没有可展示的图库照片。','设置好截图目录后，报告会从可读取的图片里选片。'],
 draws:['A LITTLE LUCK','下一颗星，<br>会是谁？','还没有本年度的本地抽卡记录。','在支持的游戏里同步抽卡记录后，就能回看每个月的收获。'],
 setup:['MADE BY YOU','留一扇窗，<br>给你的风景。','还没有可展示的壁纸和设置。','为游戏选一张壁纸，报告会从画面中提取属于它的颜色。'],
 paths:['IN GOOD COMPANY','两条轨迹，<br>等一次相遇。','还没有同一天玩过多款游戏的记录。','等两款游戏在同一天出现，这里就会连起它们。'],
 moments:['MOMENTS IN TIME','下一段故事，<br>从哪天开始？','还没有可回看的连续运行或重逢记录。','日后再打开一款久未见面的游戏，就能看到相隔了多少天。'],
 finale:['ALWAYS WITH YOU','每一程，<br>我们都在','这一年还没有可汇总的游玩时长。','愿下次翻开时，这里已经有了你的故事。']
}
const svgStar=(x,y,r,color='#ffebc1')=>'<path fill="'+color+'" stroke="none" transform="translate('+x+' '+y+') scale('+r/10+')" d="M0 -10Q.6 -.7 10 0Q.7 .6 0 10Q-.6 .7 -10 0Q-.7 -.6 0 -10"/>'
function constellationArt(id){
 const pale='#e8e6ff',warm='#ffe5ae'
 const ring=(x,y,r,attrs='')=>'<circle cx="'+x+'" cy="'+y+'" r="'+r+'" '+attrs+'/>'
 const ticks=(n,r,step=1)=>Array.from({length:n},(_,i)=>'<path transform="rotate('+i*360/n+' 260 210)" d="M260 '+(210-r)+'v'+(i%step?4:10)+'"/>').join('')
 const sweep='<g transform="rotate(-18 260 210)"><ellipse cx="260" cy="210" rx="230" ry="64" opacity=".52"/>'+svgStar(429,167,10)+ring(72,247,3,'fill="'+pale+'"')+'</g>'
 const frame=(x,y)=>'<g transform="translate('+x+' '+y+')"><rect width="142" height="177" rx="8" fill="#202043"/><path d="M10 10H132V137H10ZM10 111L48 64L92 105L111 86L132 109"/>'+ring(92,44,14,'fill="#ffdfab" stroke="none"')+svgStar(71,157,8)+'</g>'
 const chart=Array.from({length:28},(_,i)=>ring(161+i%7*33,172+Math.floor(i/7)*32,3.2,'fill="'+pale+'" opacity=".42"')).join('')
 let center=''
 switch(id){
 case 'joined':center='<g transform="rotate(-8 260 210)"><path fill="#252345" d="M125 142Q190 113 260 150Q331 113 395 142V302Q325 279 260 310Q190 279 125 302Z"/><path d="M260 150V310M112 160V316Q183 293 260 321Q339 294 408 316V160M149 177Q199 160 238 181M149 201Q199 185 238 205M149 225Q184 214 212 223M337 130V205L351 193L365 205V129"/></g>'+svgStar(209,100,31)+svgStar(302,69,13);break
 case 'calendar':center='<g transform="rotate(-7 260 210)"><rect x="120" y="95" width="280" height="230" rx="24" fill="#202043"/><path d="M120 140H400M172 75V115M348 75V115" stroke-width="4"/>'+chart+svgStar(293,204,18)+'</g>';break
 case 'longest':center=ring(260,205,102,'fill="url(#wash)" stroke="'+warm+'"')+'<path d="M56 219H464 M104 237H418M162 255H358M203 273H317M233 291H287" stroke-width="2"/><g stroke="'+warm+'" opacity=".7">'+ticks(32,137,2)+'</g>'+svgStar(331,129,16);break
 case 'duration':center='<path d="M169 86H351M169 334H351M184 89C184 184 249 184 249 210S184 237 184 331H336C336 235 271 236 271 210S336 183 336 89Z" fill="#292343" stroke-width="2.5"/><path d="M207 144Q257 154 313 144Q304 162 260 194Q220 168 207 144M199 320Q262 263 321 320Z" fill="url(#wash)" stroke="'+warm+'"/><path d="M260 201V268" stroke-dasharray="1 8" stroke="'+warm+'" stroke-width="3"/>'+svgStar(260,279,13)+svgStar(326,139,14);break
 case 'visits':center='<path d="M86 283Q155 321 186 247T259 211T335 157Q354 90 421 124" stroke-dasharray="3 7"/>'+[[86,283],[156,287],[200,220],[259,211],[306,209],[354,120],[421,124]].map(([x,y],i)=>ring(x,y,10,'fill="#262049"')+(i===3?svgStar(x,y,25):ring(x,y,3,'fill="'+warm+'"'))).join('');break
 case 'rhythm':center=ring(260,210,133)+ring(260,210,115,'fill="#28264a"')+ticks(60,107,5)+'<path d="M208 179L260 210L308 142" stroke="'+warm+'" stroke-width="3"/>'+svgStar(260,210,12)+svgStar(359,120,19);break
 case 'gallery':center='<g transform="rotate(-14 225 229)">'+frame(130,111)+'</g><g transform="rotate(12 300 201)">'+frame(240,115)+'</g>'+svgStar(218,98,14)+svgStar(392,278,17);break
 case 'draws':center='<path d="M78 322Q212 126 402 100Q215 169 78 322Z" fill="url(#wash)" stroke="'+warm+'"/><path d="M134 313Q234 186 403 113M91 249Q206 121 342 100" opacity=".6"/>'+svgStar(400,103,45)+svgStar(227,151,11)+svgStar(283,247,20)+svgStar(348,172,7);break
 case 'setup':center=[0,1,2,3].map(i=>'<rect x="'+(94+i*87)+'" y="'+(i===1||i===2?79:112)+'" width="71" height="'+(i===1||i===2?262:196)+'" rx="35.5" fill="url(#windowLight)"/>').join('')+svgStar(303,78,16)+svgStar(181,280,10);break
 case 'paths':center='<g transform="rotate(-22 260 210)">'+ring(191,210,110)+ring(330,210,110,'stroke="'+warm+'"')+svgStar(113,132,19)+svgStar(408,288,19)+svgStar(260,210,28)+'</g>';break
 case 'moments':center='<path d="M298 79A133 133 0 1 0 393 256A118 118 0 0 1 298 79" stroke="'+warm+'" fill="url(#wash)"/>'+svgStar(333,169,42)+svgStar(273,125,10)+svgStar(380,208,11);break
 default:center=ring(260,210,132,'fill="url(#windowLight)"')+ring(260,210,125,'stroke-opacity=".3"')+svgStar(260,210,60)+svgStar(332,145,14)+svgStar(194,272,11)
 }
 return '<svg xmlns="http://www.w3.org/2000/svg" class="star-plate" viewBox="0 0 520 420" width="520" height="420" fill="none" stroke="'+pale+'" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><defs><linearGradient id="wash" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#ffe1a8" stop-opacity=".75"/><stop offset="1" stop-color="#edb4ff" stop-opacity=".04"/></linearGradient><linearGradient id="windowLight" x1="0" y1="0" x2=".55" y2="1"><stop stop-color="#fff1d8" stop-opacity=".65"/><stop offset=".52" stop-color="#a196ee" stop-opacity=".35"/><stop offset="1" stop-color="#5b79c6" stop-opacity=".04"/></linearGradient></defs><g stroke-opacity=".37" stroke-width="1">'+ring(260,210,168,'stroke-dasharray="1 8"')+ring(260,210,178,'stroke-opacity=".13"')+'</g>'+sweep+'<g class="drawing">'+center+'</g>'+svgStar(96,145,14)+svgStar(414,303,10)+svgStar(160,343,7)+svgStar(357,55,7)+'</svg>'
}
function emptyPage(id){
 const [kicker,title,reason,tip]=blankPages[id]
 const action=id==='finale'?'<div class="end-cta">'+cmd('preview',dl+'预览并导出长图','primary')+cmd('again','再看一遍')+'</div>':''
 return '<div class="quiet-copy">'+head(kicker,title,reason+'<br>'+tip)+action+'</div><div class="illustration">'+constellationArt(id)+'</div>'
}
function quietNote(text){return '<span class="quiet-note">'+star+text+'</span>'}
function memberships(game){
 const peers=edition.decorated.filter(g=>g.art===game.art)
 if(peers.length<2)return ''
 return '<div class="shared-art"><span>共用这张壁纸</span><div>'+peers.map(g=>'<button data-peer="'+edition.decorated.indexOf(g)+'" aria-pressed="'+(g===game)+'">'+safe(g.name)+'</button>').join('')+'</div></div>'
}
