import { checkCreatorManifest } from './manifest-preflight.mjs'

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
async function recipes(root){
  const items=await read(dataURL('recipes'))
  const board=node('div',null,{class:'ct-map','aria-label':'范例中的配方'})
  const info=node('div',null,{class:'ct-info','aria-live':'polite'})
  const selections=[]
  function choose(item){
    for(const el of selections)el.setAttribute('aria-pressed',String(el.dataset.key===item.group+'/'+item.id))
    const copy=node('button','复制 JSON',{type:'button'})
    const json = JSON.stringify(item.value, null, 2)
    copy.onclick=async()=>{try{await navigator.clipboard.writeText(json);copy.textContent='已复制'}catch{copy.textContent='请选中下方代码复制'}}
    const code=node('pre'), title=node('strong',item.label??item.id)
    code.append(node('code',json))
    const source=node('a','打开源文件',{href:new URL('downloads/'+item.path,import.meta.url).href})
    info.replaceChildren(title,copy,code,source)
  }
  for(const group of [...new Set(items.map(a=>a.group))]){
    const panel=node('div',null,{class:'ct-zone'})
    panel.append(node('strong',group))
    for(const item of items.filter(a=>a.group===group)){
      const button=node('button',item.label??item.id,{type:'button','data-key':item.group+'/'+item.id,'aria-pressed':'false'})
      button.onclick=()=>choose(item);button.onfocus=()=>choose(item)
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
  const tokens={brand:'#3778e5',fg:'#eef7ff',fg2:'#b9c3da',fg3:'#94a4c5','chrome-fg':'#eef7ff','chrome-fg2':'#b9c3da',glass:'#0b1d2e',rim:'#65d4ff',sheen:'#d6b96f'}
  const select=node('select',null,{'aria-label':'设计令牌'})
  for(const key of Object.keys(tokens))select.append(node('option',key,{value:key}))
  const picker=node('input',null,{type:'color','aria-label':'令牌颜色'})
  const line=node('div',null,{class:'ct-controls'}), samples=node('div',null,{class:'ct-samples'})
  const sample=(name,bg)=>{
    const panel=node('div',null,{class:'ct-sample'})
    const preview=node('strong','KevinLauncher',{class:'ct-color-preview'})
    const detail=node('span'), token=select.value, hex=tokens[token]
    const surface=token==='glass'||token==='brand'
    const decoration=token==='rim'||token==='sheen'
    const background=surface?hex:bg
    const foreground=surface||decoration?(name==='浅色'?'#162038':'#eef3fb'):hex
    preview.style.backgroundColor=background
    preview.style.color=foreground
    if(token==='rim')preview.style.boxShadow='inset 0 0 0 2px '+hex
    if(token==='sheen')preview.style.backgroundImage='linear-gradient(130deg,'+hex+',transparent 55%)'
    const a=luminance(background),b=luminance(decoration?hex:foreground)
    const ratio=((Math.max(a,b)+.05)/(Math.min(a,b)+.05)).toFixed(2)
    detail.textContent=name+'示例 · '+(decoration?'装饰与底色':'文字与底色')+'对比度 '+ratio+' : 1'
    panel.append(preview,detail);return panel
  }
  const output=node('code')
  function paint(){picker.value=tokens[select.value];output.textContent=select.value+'  '+picker.value;samples.replaceChildren(sample('浅色','#f4f6fb'),sample('深色','#10162c'))}
  select.onchange=paint;picker.oninput=()=>{tokens[select.value]=picker.value;paint()}
  line.append(select,picker,output);root.append(line,samples);paint()
}
async function manifest(root){
  const [schema, example] = await Promise.all([read(schemaURL), read(new URL('downloads/examples/creators.timer/manifest.json', import.meta.url))])
  const input=node('textarea',null,{'aria-label':'扩展包清单 JSON',spellcheck:'false',rows:'13'})
  input.value=JSON.stringify(example,null,2)
  const result=node('output',null,{'aria-live':'polite'}),pick=node('input',null,{type:'file',accept:'.json,application/json','aria-label':'选择本机清单文件'})
  const run=()=>{try{const issues=checkCreatorManifest(JSON.parse(input.value),schema);result.textContent=issues.length?issues.join('\n'):'清单字段通过。导入时，启动器还会核对版本、包内文件及其引用。'}catch(e){result.textContent='JSON 无法解析。'+e.message}}
  async function load(file){
    if(!file)return
    if(file.size>512*1024){result.textContent='清单文件最大为 512 KiB，请精简后重试。';return}
    try{input.value=await file.text();run()}catch{result.textContent='读取文件失败，请重新选择或粘贴文本。'}
  }
  pick.onchange=()=>void load(pick.files[0]);input.oninput=run
  root.ondragover=e=>e.preventDefault();root.ondrop=e=>{e.preventDefault();void load(e.dataTransfer.files[0])}
  root.append(node('p','粘贴文本、选择或拖入 manifest.json。文件在浏览器本地检查。'),pick,input,result);run()
}
export async function mountCreatorTool(root,kind){
  root.replaceChildren();root.classList.add('creator-tool')
  if(!document.querySelector('link[data-creator-styles]')){
    const css=node('link',null,{rel:'stylesheet',href:new URL('creator-tools.css',import.meta.url).href,'data-creator-styles':''});document.head.append(css)
  }
  try{if(kind==='recipes')await recipes(root);else if(kind==='tokens')colors(root);else if(kind==='manifest')await manifest(root)}catch(e){root.textContent=e.message}
}
