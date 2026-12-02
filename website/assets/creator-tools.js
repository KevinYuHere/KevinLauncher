const dataURL = name => new URL('../data/'+name+'.json',import.meta.url)
const schemaURL = new URL('downloads/manifest.schema.json',import.meta.url)
const node = (tag,text,attrs={}) => {
  const el=document.createElement(tag)
  if(text!==null)el.textContent=text
  for(const [k,v] of Object.entries(attrs))el.setAttribute(k,v)
  return el
}
async function read(url){
  const res=await fetch(url)
  if(!res.ok)throw Error('读取工具数据失败，可刷新重试。')
  return res.json()
}
async function regions(root){
  const items=await read(dataURL('areas'))
  const board=node('div',null,{class:'ct-map','aria-label':'启动器区域示意图'})
  const info=node('div',null,{class:'ct-info','aria-live':'polite'})
  const selections=[]
  function choose(item){
    for(const el of selections)el.setAttribute('aria-pressed',String(el.dataset.id===item.id))
    const copy=node('button','复制区域 ID',{type:'button'})
    copy.onclick=async()=>{try{await navigator.clipboard.writeText(item.id);copy.textContent='已复制'}catch{copy.textContent=item.id}}
    const title=node('strong',item.label)
    info.replaceChildren(title,node('p',item.hint),node('code','areas/'+item.id+'.json'),node('p','区域配方可用 color、cut、radius、material、svg、css 和 shader；主玻璃以 glass、rim、sheen 配色。'),copy)
  }
  for(const group of [...new Set(items.map(a=>a.group))]){
    const panel=node('div',null,{class:'ct-zone'})
    panel.append(node('strong',group))
    for(const item of items.filter(a=>a.group===group)){
      const button=node('button',item.label,{type:'button','data-id':item.id,'aria-pressed':'false'})
      button.onclick=()=>choose(item);button.onfocus=()=>choose(item)
      button.onpointerenter=event=>{if(event.pointerType==='mouse')choose(item)}
      selections.push(button);panel.append(button)
    }
    board.append(panel)
  }
  root.append(board,info); choose(items[0])
}
function luminance(hex){
  const [r,g,b]=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4)
  return .2126*r+.7152*g+.0722*b
}
function colors(root){
  const tokens={brand:'#3a67ea',fg:'#eef3fb',fg2:'#b9c3da',fg3:'#94a4c5','chrome-fg':'#eef3fb','chrome-fg2':'#b9c3da',glass:'#141c38',rim:'#44c4d8',sheen:'#f4df58'}
  const select=node('select',null,{'aria-label':'设计令牌'})
  for(const key of Object.keys(tokens))select.append(node('option',key,{value:key}))
  const picker=node('input',null,{type:'color','aria-label':'令牌颜色'})
  const line=node('div',null,{class:'ct-controls'}), samples=node('div',null,{class:'ct-samples'})
  const sample=(name,bg)=>{
    const panel=node('div',null,{class:'ct-sample'}),text=node('strong','KevinLauncher'),detail=node('span'),hex=tokens[select.value]
    const surface=['glass','brand'].includes(select.value), bgColor=surface?hex:bg,fg=surface?(bg==='#f4f6fb'?'#162038':'#eef3fb'):hex
    panel.style.backgroundColor=bgColor;panel.style.color=fg;panel.style.borderColor=hex
    const a=luminance(bgColor),b=luminance(fg)
    detail.textContent=name+' · 对比度 '+((Math.max(a,b)+.05)/(Math.min(a,b)+.05)).toFixed(2)+' : 1'
    panel.append(text,detail);return panel
  }
  const output=node('code')
  function paint(){picker.value=tokens[select.value];output.textContent=select.value+'  '+picker.value;samples.replaceChildren(sample('浅色','#f4f6fb'),sample('深色','#10162c'))}
  select.onchange=paint;picker.oninput=()=>{tokens[select.value]=picker.value;paint()}
  line.append(select,picker,output);root.append(line,samples);paint()
}
function validate(value,schema,defs,path='manifest'){
  if(schema.$ref)return validate(value,defs[schema.$ref.split('/').at(-1)],defs,path)
  const errors=[]
  if(schema.const!==undefined&&value!==schema.const)errors.push(path+' 需要使用 '+schema.const)
  if(schema.enum&&!schema.enum.includes(value))errors.push(path+' 可选 '+schema.enum.join(' / '))
  if(schema.type==='object'){
    if(!value||Array.isArray(value)||typeof value!=='object')return [path+' 应当是一个 JSON 对象']
    for(const key of schema.required??[])if(!Object.hasOwn(value,key))errors.push('缺少 '+key)
    for(const [key,s] of Object.entries(schema.properties??{}))if(Object.hasOwn(value,key))errors.push(...validate(value[key],s,defs,key))
  }else if(schema.type==='array'){
    if(!Array.isArray(value))return [path+' 应当是列表']
    value.forEach((item,i)=>errors.push(...validate(item,schema.items,defs,path+'['+i+']')))
  }else if(schema.type==='string'){
    if(typeof value!=='string')return [path+' 应当是文本']
    if(value.length<(schema.minLength??0)||value.length>(schema.maxLength??Infinity))errors.push(path+' 长度不在允许范围')
    if(schema.pattern&&!new RegExp(schema.pattern).test(value))errors.push(path+' 格式有误，请参照示例')
  }
  return errors
}
async function manifest(root){
  const schema=await read(schemaURL)
  const input=node('textarea',null,{'aria-label':'主题清单 JSON',spellcheck:'false',rows:'13'})
  input.value=JSON.stringify({schemaVersion:1,id:'studio.first-snow',name:'初雪',version:'1.0.0',minLauncherVersion:'3.0.0-beta.19',author:'Studio',license:'MIT',capabilities:['materials','areas']},null,2)
  const result=node('output',null,{'aria-live':'polite'}),pick=node('input',null,{type:'file',accept:'.json,application/json','aria-label':'选择本机清单文件'})
  const run=()=>{try{const issues=validate(JSON.parse(input.value),schema,schema.$defs);result.textContent=issues.length?issues.join('\n'):'清单字段通过。导入启动器时还会检查实际资源、兼容版本和着色器。'}catch(e){result.textContent='JSON 无法解析。'+e.message}}
  async function load(file){if(!file)return;if(file.size>65536){result.textContent='请选择小于 64 KB 的清单文件。';return}input.value=await file.text();run()}
  pick.onchange=()=>void load(pick.files[0]);input.oninput=run
  root.ondragover=e=>e.preventDefault();root.ondrop=e=>{e.preventDefault();void load(e.dataTransfer.files[0])}
  root.append(node('p','粘贴文本、选择或拖入 manifest.json。文件在浏览器本地检查。'),pick,input,result);run()
}
export async function mountCreatorTool(root,kind){
  root.replaceChildren();root.classList.add('creator-tool')
  if(!document.querySelector('link[data-creator-styles]')){
    const css=node('link',null,{rel:'stylesheet',href:new URL('creator-tools.css',import.meta.url).href,'data-creator-styles':''});document.head.append(css)
  }
  try{if(kind==='areas')await regions(root);else if(kind==='tokens')colors(root);else if(kind==='manifest')await manifest(root)}catch(e){root.textContent=e.message}
}
