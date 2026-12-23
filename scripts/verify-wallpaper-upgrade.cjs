// Exercise installer file transactions and cold offline resource reads inside an isolated directory.
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const {execFileSync} = require('node:child_process')
const {Module} = require('node:module')
const {build} = require('esbuild')
const root=path.resolve(__dirname,'..')

async function services(version,resources) {
  globalThis.fixtureApp={isPackaged:true,getVersion:()=>version,getPath:()=>path.dirname(resources)}
  Object.defineProperty(process,'resourcesPath',{configurable:true,value:resources})
  const source=await build({stdin:{contents:[
    "export { applyPayload } from './src/main/services/install'",
    "export { prepareWallpaperModel,validateWallpaperHost } from './src/main/services/wallpaperModels'",
    "export { wallpaperHostPresent } from './src/main/services/wallpaperHost'"].join('\n'),resolveDir:root},
    format:'cjs',platform:'node',bundle:true,write:false,alias:{'@shared':path.join(root,'src/shared')},
    plugins:[{name:'isolated-electron',setup(b){b.onResolve({filter:/^electron$/},()=>({path:'local',namespace:'fixture'}))
      b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export const app=globalThis.fixtureApp;export const shell={};'}))}}]})
  const result=new Module(__filename,module)
  result._compile(source.outputFiles[0].text,__filename)
  return result.exports
}
async function run() {
  const [mode,folder,expected]=process.argv.slice(2)
  if(mode==='--restart') {
    const resources=path.join(folder,'resources')
    const api=await services(expected,resources)
    globalThis.fetch=()=>{throw Error('Offline probe attempted a network request')}
    for (const name of ['subject.onnx','fill-gpu.onnx']) {
      await assert.rejects(fs.access(path.join(resources,'wallpaper-models',name)), { code: 'ENOENT' })
    }
    assert.equal(await api.wallpaperHostPresent(resources),true)
    await api.validateWallpaperHost(resources)
    for(const task of ['subject','fill'])for(const gpu of [false,true])await api.prepareWallpaperModel(task,gpu)
    const selected=require(path.join(resources,'app/loader.js')).selectApp(resources)
    assert.equal(selected.version,expected)
    console.log('Fresh process selected '+expected+' and loaded all four offline model combinations.')
    return
  }
  if(mode!=='--batch'||!folder)throw Error('用法：node scripts/verify-wallpaper-upgrade.cjs --batch <release-beta-目录>')
  const batch=await fs.realpath(folder), source=path.join(batch,'win-unpacked')
  const {version}=JSON.parse(await fs.readFile(path.join(batch,'beta-verification.json'),'utf8'))
  const scratch=await fs.mkdtemp(path.join(path.dirname(batch),'host-install-test-'))
  const target=path.join(scratch,'隔离安装'),resources=path.join(target,'resources')
  try {
    const api=await services(version,path.join(source,'resources'))
    const restart=folder=>execFileSync(process.execPath,[__filename,'--restart',folder,version],{windowsHide:true,stdio:'inherit'})
    const fresh=path.join(scratch,'全新安装')
    await api.applyPayload(source,fresh)
    restart(fresh)
    const oldModels = ['resources/wallpaper-models/subject.onnx','resources/wallpaper-models/fill-gpu.onnx']
    await fs.mkdir(path.join(resources,'wallpaper-models'),{recursive:true})
    for (const oldModel of oldModels) await fs.writeFile(path.join(target,oldModel),'retired managed model fixture')
    await fs.writeFile(path.join(resources,'app-version.txt'),'3.0.0-beta.20')
    await fs.writeFile(path.join(target,'install.json'),JSON.stringify({version:'3.0.0-beta.20', files:oldModels}))
    await fs.writeFile(path.join(target,'fixture-user-file'),'preserved')
    assert.equal(await api.wallpaperHostPresent(resources),false)
    await api.applyPayload(source,target)
    assert.equal(await fs.readFile(path.join(target,'fixture-user-file'),'utf8'),'preserved')
    restart(target)
    const weights = await fs.open(path.join(resources,'wallpaper-models','subject-int8.onnx'),'r+')
    try { await weights.write(Buffer.from('corrupt'),0,7,0) } finally { await weights.close() }
    await assert.rejects(api.validateWallpaperHost(resources), /完整安装包/)
    await fs.unlink(path.join(resources,'wallpaper-models','ort.webgpu.min.mjs'))
    assert.equal(await api.wallpaperHostPresent(resources),false)
    await api.applyPayload(source,target)
    restart(target)
    const files=execFileSync('tar.exe',['-tf',path.join(batch,'KevinLauncher-'+version+'-app.zip')],{encoding:'utf8',windowsHide:true}).split(/\r?\n/)
    const { assertNoWallpaperHostInPayload } = await import('./verify-wallpaper-host.mjs')
    assert.ok(files.some(name=>name.endsWith('out/main/index.js')))
    assertNoWallpaperHostInPayload(files)
    console.log('Verified fresh installation, old-install overlay, same-version repair and lightweight ZIP isolation.')
  } finally {
    if(path.dirname(scratch)!==path.dirname(batch)||!path.basename(scratch).startsWith('host-install-test-')) throw Error('Unexpected test folder')
    await fs.rm(scratch,{recursive:true,force:true,maxRetries:4})
  }
}
run().catch(error=>{console.error(error);process.exitCode=1})
