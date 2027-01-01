import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { access } from 'node:fs/promises'
import { pruneSdkMirrors, syncSdk } from './sync-sdk.mjs'

const website = fileURLToPath(new URL('../', import.meta.url))
const root = path.resolve(website, '..')
const output = path.join(root, '_site')
const data = path.join(output, 'data')
const sdk=path.join(root,'theme-sdk')
const offline = process.argv.includes('--offline') || process.env.WEBSITE_OFFLINE === '1'
const hasSdk = await access(path.join(sdk, 'KevinLauncher-Theme-SDK.zip')).then(() => true, () => false)
const sdkGuideSources = hasSdk ? await syncSdk(sdk, website) : new Map()
await mkdir(data, {recursive:true})
for (const name of await readdir(website)) {
  if (['tools','content'].includes(name)) continue
  await cp(path.join(website,name),path.join(output,name),{recursive:true})
}
await pruneSdkMirrors(path.join(website, 'assets', 'downloads'), path.join(output, 'assets', 'downloads'))
const json = (file, value) => writeFile(path.join(data,file+'.json'),JSON.stringify(value))
const docs = []
for (const group of ['user','creator']) {
  for (const file of (await readdir(path.join(website,'content',group))).filter(n=>n.endsWith('.md')).sort()) {
    const source = 'website/content/'+group+'/'+file
    const body = await readFile(path.join(root,source),'utf8')
    const title = /^# (.+)$/m.exec(body)?.[1]?.trim()
    if (!title) throw Error('Missing title in '+source)
    const authorSource = group === 'creator' ? sdkGuideSources.get(file) : undefined
    docs.push({group, slug:file.slice(0,-3), title, source:authorSource ?? source, body})
  }
}
await json('docs',docs)
const changelog = await readFile(path.join(root,'CHANGELOG.md'),'utf8')
const versions = [...changelog.matchAll(/^##\s+([^\r\n]+)/gm)]
await json('changelog',versions.map((match,i)=>{
  const [version,...rest]=match[1].split(/\s+[—–-]\s+/)
  return {version,date:rest.join(' '),body:changelog.slice(match.index+match[0].length,versions[i+1]?.index??changelog.length).trim()}
}))
if (offline) {
  const releasesFile = path.join(data, 'releases.json')
  const releases = await readFile(releasesFile, 'utf8').then(JSON.parse, () => {
    throw Error('Offline build needs an existing ' + releasesFile)
  })
  await json('releases', releases)
} else {
  const repo = 'KevinYuHere/KevinLauncher'
  const headers = {'User-Agent':'KevinLauncher-website', Accept:'application/vnd.github+json'}
  if(process.env.GITHUB_TOKEN) headers.Authorization='Bearer '+process.env.GITHUB_TOKEN
  async function api(route) {
    const res = await fetch('https://api.github.com/repos/'+repo+route,{headers,signal:AbortSignal.timeout(30000)})
    if(!res.ok) throw Error('GitHub '+route+': '+res.status)
    return res.json()
  }
  const [project,latest] = await Promise.all([api(''),api('/releases/latest')])
  const betas = []
  for(let page=1;;page++){
    const list = await api('/releases?per_page=100&page='+page)
    betas.push(...list.filter(r=>r.prerelease&&!r.draft&&/^v\d+\.\d+\.\d+-beta\.\d+$/.test(r.tag_name)))
    if(list.length<100)break
  }
  const rank = r=>r.tag_name.match(/\d+/g).map(Number)
  betas.sort((a,b)=>{const aa=rank(a),bb=rank(b);for(let i=0;i<4;i++)if(aa[i]!==bb[i])return bb[i]-aa[i];return 0})
  function release(r) {
    if(!r)return null
    return {tag:r.tag_name,name:r.name,url:r.html_url,publishedAt:r.published_at,assets:r.assets.filter(a=>a.state==='uploaded').map(a=>({name:a.name,url:a.browser_download_url,size:a.size}))}
  }
  await json('releases',{stable:release(latest),beta:release(betas[0]),stars:project.stargazers_count})
}
const examples = path.join(website, 'assets', 'downloads')
const sample = path.join(examples, 'creators.signal-deck')
const recipe = async (folder, file) => JSON.parse(await readFile(path.join(folder, file), 'utf8'))
const subjects = []
for (const [id, value] of Object.entries((await recipe(sample, 'areas/targets.json')).targets)) {
  subjects.push({ id, group: '界面元素', path: 'creators.signal-deck/areas/targets.json', value })
}
for (const entry of (await readdir(path.join(sample, 'effects'))).filter(file => file.endsWith('.json')).sort()) {
  const name = entry.slice(0, -5)
  const file = 'effects/' + entry
  subjects.push({ id: name, group: '交互与转场', path: 'creators.signal-deck/' + file, value: await recipe(sample, file) })
}
for (const value of (await recipe(sample, 'parameters.json')).parameters) {
  subjects.push({ id: value.scope + '/' + value.id, label: value.name, group: '可调参数', path: 'creators.signal-deck/parameters.json', value })
}
for (const entry of await readdir(path.join(examples, 'examples'), { withFileTypes: true })) {
  if (!entry.isDirectory()) continue
  const dir = path.join(examples, 'examples', entry.name)
  for (const [sub, group] of [['modules', '模块'], ['games', '游戏适配'], ['areas', '区域外观'], ['pages', '页面'], ['patches', '内容修改'], ['materials', '材质'], ['ambience', '场景氛围'], ['hud', 'HUD 皮肤']]) {
    const files = await readdir(path.join(dir, sub)).catch(error => { if (error.code === 'ENOENT') return []; throw error })
    for (const name of files.filter(file => file.endsWith('.json')).sort()) {
      const file = sub + '/' + name
      subjects.push({ id: entry.name + '/' + name.slice(0, -5), group, path: 'examples/' + entry.name + '/' + file, value: await recipe(dir, file) })
    }
  }
}
await json('recipes', subjects)
console.log('Built '+docs.length+' guides, '+subjects.length+' example recipes, '+versions.length+' changelog entries')
