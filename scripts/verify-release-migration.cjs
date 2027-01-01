// Node orchestrates independent hidden Electron processes. Only the temporary
// profile and installation are writable. The real renderer, preload, model
// protocol, migration IPC, stores and CPU inference run in the child.
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const { createHash } = require('node:crypto')
const { execFileSync, spawn } = require('node:child_process')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const root = path.resolve(__dirname, '..')
const release = '3.1.0'
const version = process.argv[2] === '--child' ? process.argv[6] :
  process.argv[2] === '--beta' ? '3.1.0-beta.4' : release
const previous = version === release ? '2.0.5' : '3.1.0-beta.3'
const { selectMigrationRecipe } = require('./release-migration-recipes.cjs')
const journalName = target => `upgrade-migration-${target}.json`
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const read = async file => JSON.parse(await fs.readFile(file, 'utf8'))
const write = async (file, value) => fs.writeFile(file, JSON.stringify(value))
async function settled(api) {
  let state = await api.prepareUpgradeMigration()
  for (let attempt = 0; attempt < 100 && state.phase !== 'complete'; attempt++) {
    const discovery = state.operations?.find(op=>op.id==='discover-games')
    if (discovery && discovery.phase !== 'done') {
      // This script verifies the once-only ledger and appearance writer; the
      // interactive picker is covered by the real-renderer sections below.
      state = await api.upgradeMigrationAction('discover-games','skip')
    } else {
      await new Promise(resolve => setTimeout(resolve, 10))
      state = await api.upgradeMigrationStatus()
    }
  }
  return state
}

// Exercise the writer shipped in the source Beta. Its real main entry would
// register desktop hooks, so load only the prefix containing the updater.
async function switchFromBeta(betaPayload, resources, profile, targetVersion) {
  const { Module } = require('node:module')
  const beta = await read(path.join(betaPayload,'package.json'))
  const mainPath = await fs.realpath(path.join(betaPayload,'out/main/index.js'))
  const code = await fs.readFile(mainPath,'utf8')
  const stop = code.indexOf('async function confirmApplicationActivation(')
  assert.ok(stop > 0 && code.slice(0,stop).includes('async function prepareApplicationActivation('))
  const originalLoad = Module._load
  const previousResources = Object.getOwnPropertyDescriptor(process,'resourcesPath')
  const key = Symbol.for('kevin-launcher.loaded-application')
  const prior = Object.getOwnPropertyDescriptor(process,key)
  try {
    const electron = {app:{isPackaged:true,getPath:()=>profile,getVersion:()=>beta.version}}
    Module._load = function(request,parent,isMain) {
      return request === 'electron' ? electron : originalLoad.call(this,request,parent,isMain)
    }
    Object.defineProperty(process,'resourcesPath',{value:resources,configurable:true})
    Object.defineProperty(process,key,{value:{version:beta.version,directory:path.join(resources,'app-'+beta.version),
      pending:false},configurable:true})
    const mod = new Module(mainPath,module)
    mod.filename = mainPath
    mod.paths = Module._nodeModulePaths(path.dirname(mainPath))
    mod._compile(code.slice(0,stop)+'\nmodule.exports=prepareApplicationActivation',mainPath)
    await mod.exports(targetVersion)
    const receipt = await read(path.join(profile,'upgrade-source.json'))
    assert.deepEqual(receipt,{schema:1,from:beta.version,to:targetVersion,source:'hot'})
    assert.equal((await fs.readFile(path.join(resources,'app-version.txt'),'utf8')).trim(),targetVersion)
    return {receipt,sourceMainSha256:digest(code)}
  } finally {
    Module._load = originalLoad
    if (prior) Object.defineProperty(process,key,prior)
    else Reflect.deleteProperty(process,key)
    if (previousResources) Object.defineProperty(process,'resourcesPath',previousResources)
    else Reflect.deleteProperty(process,'resourcesPath')
  }
}

async function historicalSwitches(betaPayload, report) {
  if (!betaPayload) throw Error('用法：node scripts/verify-release-migration.cjs --historical <原 Beta 的 app-版本 目录> [JSON 验收报告]')
  const { Module } = require('node:module')
  const { build } = require('esbuild')
  const scratch = await fs.mkdtemp(path.join(tmpdir(),'kl-history-migration-'))
  const resources = path.join(scratch,'install/resources'), dataDir = path.join(scratch,'data')
  const target = path.join(resources,'app-' + version)
  const originalLoad = Module._load
  try {
    await fs.mkdir(dataDir)
    Object.defineProperty(process,'resourcesPath',{configurable:true,value:resources})
    let currentProfile = dataDir
    const electron = {app:{isPackaged:true,getVersion:()=>version,getPath:()=>currentProfile}}
    Module._load = function(request,parent,isMain) {
      return request==='electron' ? electron : originalLoad.call(this,request,parent,isMain)
    }
    await bundleServices(resources)
    const api = require(path.join(target,'out/main/index.js'))
    const before = '2.0.5', old = path.join(resources,'app-' + before)
    const original = path.join(scratch,'old.tar')
    const run = (bin,args) => execFileSync(bin,args,{cwd:root,windowsHide:true,encoding:'utf8'})
    const commit = run('git',['rev-parse','v2.0.5^{commit}']).trim()
    run('git',['archive','--format=tar','--output='+original,'v2.0.5','src'])
    run('tar.exe',['-xf',original,'-C',scratch])
    const oldMain = path.join(old,'out/main/index.js')
    await build({entryPoints:[path.join(scratch,'src/main/services/appUpdate.ts')],outfile:oldMain,format:'cjs',
      bundle:true,platform:'node',external:['electron'],nodePaths:[path.join(root,'node_modules')],
      alias:{'@shared':path.join(scratch,'src/shared')}})
    await write(path.join(old,'package.json'),{version:before})
    await write(path.join(target,'package.json'),{version})
    await write(path.join(resources,'../install.json'),{version:before,files:['resources/app/loader.js']})
    await write(path.join(dataDir,'config.json'),{version:14,apps:[]})
    const recipe = selectMigrationRecipe(root, version)
    assert.ok(recipe, `缺少 ${version} 的升级迁移配方`)
    const migrated = recipe.policy.appearance
    await fs.copyFile(recipe.source,path.join(target,'upgrade-migration.json'))
    const pointer = path.join(resources,'app-version.txt'), receipt = path.join(dataDir,'upgrade-source.json')
    await fs.writeFile(pointer,before)
    // Run the actual commit's atomic pointer operation without downloading a
    // release, relaunching the desktop process, or running its startup hooks.
    await new (require(oldMain).AppUpdateChecker)().switchTo(version)
    assert.equal(await fs.readFile(pointer,'utf8'),version)
    await assert.rejects(fs.access(receipt),{code:'ENOENT'})
    const legacy = await settled(api)
    assert.deepEqual([legacy.from,legacy.target,legacy.phase],[before,version,'complete'])
    // Probe the original Beta program (including its real disk writers) before
    // the following function and startup section can register desktop hooks.
    const beta = await read(path.join(betaPayload,'package.json'))
    assert.match(beta.version,/^3\.1\.0-beta\.\d+$/)
    currentProfile = path.join(scratch,'beta-profile')
    await fs.mkdir(currentProfile)
    await write(path.join(currentProfile,'config.json'),{version:14,apps:[{id:'beta',name:'测试应用'}]})
    await fs.writeFile(pointer,beta.version)
    const switched = await switchFromBeta(betaPayload,resources,currentProfile,version)
    const pending = (await read(path.join(resources,'app-activation.json'))).pending
    assert.equal(pending.previous,beta.version)
    assert.equal(pending.target,version)
    const selected = require('../shell/loader.js').selectApp(resources)
    assert.equal(selected.version,version)
    assert.equal(selected.pending,true)
    Object.defineProperty(process,Symbol.for('kevin-launcher.loaded-application'),{configurable:true,value:selected})
    const applied = await settled(api)
    assert.deepEqual([applied.from,applied.phase],[beta.version,'complete'])
    // The stable recipe applies the current official pack. The Beta recipe does
    // not, so a historical Beta run keeps its native appearance selections.
    if (migrated)
      assert.equal((await read(path.join(currentProfile,'theme-choice.json'))).click,migrated.clickWork)
    const result={stableCommit:commit,stable:{from:legacy.from,to:legacy.target,phase:legacy.phase},beta:{...switched,pending,phase:applied.phase}}
    if (report) await write(path.resolve(report),result)
    console.log(JSON.stringify(result,null,2))
  } finally {
    Module._load = originalLoad
    assert.equal(path.dirname(scratch),tmpdir())
    await fs.rm(scratch,{recursive:true,force:true,maxRetries:5})
  }
}

async function bundleServices(resources) {
  const { build } = require('esbuild')
  const file = path.join(resources, 'app-' + version, 'out/main/index.js')
  const volume = path.join(resources,'..','合成磁盘')
  await fs.mkdir(volume,{recursive:true})
  await build({
    stdin: { contents: [
      "export * from './src/main/services/upgradeMigration'",
      "export * from './src/main/services/appActivation'",
      "export { installLauncher } from './src/main/services/installerFlow'",
      "export { registerUpgradeMigrationIpc } from './src/main/ipc/upgradeMigration'",
      "export { registerAppsIpc } from './src/main/ipc/apps'",
      "export { registerWallpaperIpc } from './src/main/ipc/wallpaper'",
      "export { prepareWallpaperModel, serveWallpaperModel } from './src/main/services/wallpaperModels'",
      "export { wallpaperHostPresent } from './src/main/services/wallpaperHost'",
      "export { bindWindowRole } from './src/main/services/windowRole'",
      "export { serveMediaFile } from './src/main/services/mediaProtocol'",
      "export { chooseTheme, snapshot } from './src/main/services/themeRegistry'",
      "export { AppStore } from './src/main/services/appStore'"
    ].join('\n'), resolveDir: root }, outfile: file, platform: 'node', format: 'cjs',
    external: ['electron'], bundle: true, tsconfig: path.join(root, 'tsconfig.node.json'),
    define: { __KEVIN_TRIAL_BUILD__: 'false' },
    plugins: [{ name: 'acceptance-environment', setup(b) {
      // The installer transaction, backup and receipt are real. Keep its four
      // Windows integration boundaries outside the user's desktop and registry.
      b.onResolve({filter:/^\.\/(install|dataDir)$/}, args => args.importer.endsWith('installerFlow.ts') ?
        {path:args.path,namespace:'fixture-install'} : null)
      b.onLoad({filter:/.*/,namespace:'fixture-install'}, args => ({resolveDir:root,contents:args.path === './install' ? `
        export {applyPayload,installedVersion,normalizeInstallDir} from './src/main/services/install'
        export const closeRunningInstances=async()=>true, writeShortcuts=()=>{}, writeUninstallEntry=async()=>{}
      ` : `
        export * from './src/main/services/dataDir'
        export const writeDataDir=async()=>{}
      `}))
      b.onResolve({filter:/^\.\/installedGameScan$/}, () => ({path:'isolated-scan',namespace:'fixture-scan'}))
      b.onLoad({filter:/.*/,namespace:'fixture-scan'}, () => ({resolveDir:root,contents:`
        import {InstalledGameScanner} from './src/main/services/installedGameScan'
        import {writeFile} from 'node:fs/promises'
        let inventoryCalls = 0
        const scanner = new InstalledGameScanner(async () => {
          inventoryCalls++
          throw Error('Automatic upgrade discovery requested a disk inventory')
        }, {environment:{}, registry:{readCandidates:async()=>[{game:'genshin',path:${JSON.stringify(path.join(volume,'任意目录','游戏','自定义安装路径'))}}]}, identityVInstall:false})
        export const scanInstalledGames = async options => {
          const start = performance.now()
          const result = await scanner.scan({...options,picturesDirectories:[]})
          await writeFile(${JSON.stringify(path.join(resources,'discovery-timing.json'))},JSON.stringify({mode:result.mode,elapsedMs:performance.now()-start,inventoryCalls}))
          return result
        }
      `}))
      b.onResolve({filter:/\?asset$/}, args => ({
        path: path.resolve(args.resolveDir, args.path.slice(0,-6)), namespace:'asset-path'
      }))
      b.onLoad({filter:/.*/,namespace:'asset-path'}, args => ({contents:'export default ' + JSON.stringify(args.path)}))
      b.onResolve({filter:/^\.\/context$/}, args => args.resolveDir.endsWith('ipc') ?
        {path:'broadcast',namespace:'fixture'} : null)
      b.onLoad({filter:/.*/,namespace:'fixture'}, () => ({contents:`import {BrowserWindow} from 'electron'
        export const broadcast=(channel,payload)=>BrowserWindow.getAllWindows().forEach(w=>w.webContents.send(channel,payload))
        export const notifyAppsChanged=()=>broadcast('apps:changed')`}))
      b.onResolve({filter:/^\.\/util$/}, args => args.resolveDir.endsWith('ipc') ?
        {path:'desktop',namespace:'fixture-desktop'} : null)
      b.onLoad({filter:/.*/,namespace:'fixture-desktop'}, () => ({contents:`
        export const getDesktopWallpaper=async()=>null
        export const decodeDataUrl=()=>{throw Error('unused')}
        export const errorText=error=>String(error)
      `}))
    }}]
  })
}

function runChild(stage, scratch, out) {
  return new Promise((resolve, reject) => {
    const child = spawn(require('electron'), [__filename, '--child', stage, scratch, out, version], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc']
    })
    let result, output = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => {
      output = (output + bytes.toString()).slice(-8000)
    })
    const timeout = setTimeout(() => { child.kill(); reject(Error(stage + ' timed out\n' + output)) }, 230000)
    child.on('error', error => { clearTimeout(timeout); reject(error) })
    child.on('message', msg => {
      if (!msg.result) return
      result = msg.result
      if (stage === 'kill') child.kill('SIGKILL')
    })
    child.on('exit', (code, signal) => {
      clearTimeout(timeout)
      if (!result || (stage !== 'kill' && code !== 0))
        return reject(Error(stage + ' failed (' + [code, signal] + ')\n' + output))
      resolve({...result, pid:child.pid, exitCode:code, signal})
    })
  })
}

async function parent() {
  const beta = process.argv[2] === '--beta'
  const [betaPayload, targetPayload, betaImage, betaReport, stablePayload] = beta ? process.argv.slice(3) : []
  const [outArg, image, report] = beta ? [path.join(targetPayload,'out'), betaImage, betaReport] : process.argv.slice(2)
  if (!outArg || !image) throw Error('用法：node scripts/verify-release-migration.cjs <out 目录> <主体清晰的测试照片> [JSON 验收报告]')
  const out = await fs.realpath(outArg)
  const scratch = await fs.mkdtemp(path.join(tmpdir(), 'kl-real-migration-'))
  const resources = path.join(scratch, 'install/resources'), profile = path.join(scratch, 'data')
  const bg = path.join(profile, 'bg'), old = path.join(resources, 'app-'+previous)
  const target = path.join(resources, 'app-' + version)
  try {
    await fs.mkdir(bg, {recursive:true})
    await fs.mkdir(path.join(old, 'out/main'), {recursive:true})
    await bundleServices(resources)
    const gameDir = path.join(resources,'..','合成磁盘','任意目录','游戏','自定义安装路径')
    await fs.mkdir(path.join(gameDir,'YuanShen_Data'),{recursive:true})
    await fs.writeFile(path.join(gameDir,'YuanShen.exe'),'test file, never executed')
    await fs.writeFile(path.join(gameDir,'config.ini'),'[General]\ngame_biz=hk4e_cn\nchannel=1\n')
    const recipe = selectMigrationRecipe(root, version)
    assert.ok(recipe, `缺少 ${version} 的升级迁移配方`)
    const migrated = recipe.policy.appearance
    const manifest = beta ? path.join(targetPayload,'upgrade-migration.json') : recipe.source
    if (beta) {
      assert.equal((await read(path.join(betaPayload,'package.json'))).version,previous)
      assert.equal((await read(path.join(targetPayload,'package.json'))).version,version)
      assert.deepEqual(await read(manifest),await read(recipe.source))
    }
    await fs.copyFile(manifest, path.join(target,'upgrade-migration.json'))
    await write(path.join(old,'package.json'), {version:previous})
    await fs.writeFile(path.join(old,'out/main/index.js'), '// archived version entry fixture')
    await write(path.join(target,'package.json'), {version})
    await write(path.join(resources,'../install.json'), {version:previous, files:['resources/app/loader.js',`resources/app-${previous}/out/main/index.js`]})
    await fs.writeFile(path.join(resources,'app-version.txt'), beta ? previous : version)
    const input = await fs.readFile(image)
    await fs.writeFile(path.join(bg,'portrait.jpg'), input)
    const video = await fs.readFile(path.join(root,'tests/fixtures/single-depth.webm'))
    await fs.writeFile(path.join(bg,'video.webm'), video)
    await write(path.join(profile,'config.json'), {version:14, apps:[
      {id:'one',name:'应用甲',wallpapers:[
        {id:'video',name:'视频',file:'video.webm'}, {id:'first',name:'第一张',file:'portrait.jpg'}
      ], ambienceWork:'off', clickWork:'off', launchWork:'none', kevinHud:{enabled:false,metrics:['fps']}},
      {id:'two',name:'应用乙',wallpapers:[{id:'second',name:'第二张',file:'portrait.jpg'}]}
    ]})
    const installer = beta ? await runChild('install',scratch,out) : null
    const activation = beta ? await switchFromBeta(betaPayload, resources, profile, version) : null
    const missing = await runChild('missing', scratch, out)
    const assetDir = path.join(resources,'wallpaper-models')
    await fs.mkdir(assetDir)
    for (const name of Object.keys(require('../src/shared/wallpaperModelAssets.json'))) {
      // Keep the legacy-install test offline, including same-version host completion.
      const host = beta ? path.join(targetPayload,'..','wallpaper-models') : path.join(root,'resources/wallpaper-models')
      await fs.copyFile(path.join(host,name), path.join(assetDir,name))
    }
    const killed = await runChild('kill', scratch, out)
    const first = (await read(path.join(profile,'config.json'))).apps[0].wallpapers[1]
    const layerHashes = async item => Promise.all(Object.values(item.depth.layers).map(async name => digest(await fs.readFile(path.join(bg,name)))))
    const hashes = await layerHashes(first)
    const resumed = await runChild('resume', scratch, out)
    const completed = await read(path.join(profile,journalName(version)))
    assert.equal(completed.phase,'complete')
    assert.deepEqual(completed.tasks.map(t => [t.outcome,t.attempts]), [
      ['done',0],['done',1],['done',killed.durable[2]==='running' ? 2 : 1]
    ])
    const settings = await read(path.join(profile,'config.json'))
    assert.deepEqual(await layerHashes(settings.apps[0].wallpapers[1]), hashes)
    assert.equal(new Set(hashes).size,3)
    assert.equal(settings.apps[0].kevinHud.enabled,false)
    assert.equal(settings.apps[0].wallpapers[0].depth.settings.mode,'single')
    assert.equal(settings.apps[1].wallpapers[0].depth.settings.mode,'smart')
    assert.equal(settings.apps[0].wallpapers[1].depth.settings.mode,'off')
    assert.equal((await read(path.join(profile,'theme-choice.json'))).global,'default')
    const retained = await runChild('retain', scratch, out)
    const afterRestart = await read(path.join(profile,'config.json'))
    for (const [index, entry] of afterRestart.apps.slice(0,2).entries()) {
      const previous = settings.apps[index]
      assert.deepEqual(entry.wallpapers,previous.wallpapers)
      assert.deepEqual(entry.kevinHud,previous.kevinHud)
      if (migrated) {
        assert.equal(entry.clickWork,undefined)
        assert.equal(entry.launchWork,migrated.launchWork)
        assert.equal(entry.kevinHud?.skin,migrated.hudSkin)
      } else {
        // A current recipe only migrates discovery and wallpaper depth. The
        // user's valid native selections stay exactly as they were.
        assert.ok(entry.clickWork===undefined||entry.clickWork==='off')
        assert.ok(entry.launchWork===undefined||entry.launchWork==='none')
        assert.equal(entry.kevinHud?.skin,undefined)
      }
    }
    assert.equal(settings.apps.length,2)
    assert.equal(afterRestart.apps.length,3)
    assert.equal(afterRestart.apps[2].gameDirectory,gameDir)
    const confirmed = await read(path.join(profile,journalName(version)))
    assert.equal(confirmed.operations.find(op=>op.id==='discover-games').reviewed,true)
    assert.deepEqual(confirmed.tasks,completed.tasks)
    assert.equal((await read(path.join(profile,'theme-choice.json'))).global,'default')
    assert.equal(digest(await fs.readFile(path.join(bg,'portrait.jpg'))), digest(input))
    assert.equal(digest(await fs.readFile(path.join(bg,'video.webm'))),digest(video))
    let stable = null
    if (beta) {
      const stableDir = path.join(resources,'app-'+release)
      await fs.cp(target,stableDir,{recursive:true})
      const stableRecipe = selectMigrationRecipe(root, release)
      assert.ok(stableRecipe, '缺少正式版升级迁移配方')
      const stableAppearance = stableRecipe.policy.appearance
      assert.ok(stableAppearance, '正式版升级迁移配方缺少外观任务')
      if (stablePayload) {
        assert.equal((await read(path.join(stablePayload,'package.json'))).version,release)
        assert.deepEqual(await read(path.join(stablePayload,'upgrade-migration.json')),await read(stableRecipe.source))
        await fs.copyFile(path.join(stablePayload,'package.json'),path.join(stableDir,'package.json'))
        await fs.copyFile(path.join(stablePayload,'upgrade-migration.json'),path.join(stableDir,'upgrade-migration.json'))
      } else {
        await write(path.join(stableDir,'package.json'),{version:release})
        await fs.copyFile(stableRecipe.source,path.join(stableDir,'upgrade-migration.json'))
      }
      await switchFromBeta(targetPayload, resources, profile, release)
      stable = await runChild('stable',scratch,stablePayload ? path.resolve(stablePayload,'out') : out)
      stable.packagedRenderer = Boolean(stablePayload)
      // The stable release starts its own exact ledger, even though beta4
      // completed a different batch. It applies all three tasks once.
      const stableJournal = await read(path.join(profile,journalName(release)))
      assert.equal(stableJournal.phase,'complete')
      assert.deepEqual(stableJournal.operations.map(op=>[op.id,op.phase]),[
        ['discover-games','done'],['appearance','done'],['wallpapers','done']
      ])
      const stableConfig = await read(path.join(profile,'config.json'))
      for (const entry of stableConfig.apps.slice(0,2)) {
        assert.equal(entry.launchWork,stableAppearance.launchWork)
        assert.equal(entry.launchEffect,'none')
        assert.equal(entry.kevinHud?.skin,stableAppearance.hudSkin)
        assert.equal(entry.themeWorkParams?.[stableAppearance.launchWork+'/transition.launch/direction'],'down')
      }
      assert.equal(stableConfig.apps[0].kevinHud.enabled,false)
      assert.equal(stableConfig.launcher.sceneAtmosphere,stableAppearance.sceneAtmosphere)
      assert.equal(stableConfig.apps.length,afterRestart.apps.length)
      const stableChoice = await read(path.join(profile,'theme-choice.json'))
      assert.equal(stableChoice.global,stableAppearance.themeId)
      assert.equal(stableChoice.click,stableAppearance.clickWork)
      assert.equal(stableChoice.hold,stableAppearance.clickWork)
      assert.equal(stableChoice.params?.[stableAppearance.themeId+'/transition.page/direction'],'right')
      // Beta history remains intact, and a second stable launch does not replay.
      assert.deepEqual(await read(path.join(profile,journalName(version))),confirmed)
      const stableRetained = await runChild('stable',scratch,stablePayload ? path.resolve(stablePayload,'out') : out)
      assert.deepEqual(await read(path.join(profile,journalName(release))),stableJournal)
      assert.deepEqual(await read(path.join(profile,'config.json')),stableConfig)
      stable.retained = stableRetained.replayed === false
    }
    const futureDir = path.join(resources,'app-3.2.0')
    await fs.mkdir(path.join(futureDir,'out/main'),{recursive:true})
    await fs.copyFile(path.join(target,'out/main/index.js'),path.join(futureDir,'out/main/index.js'))
    await write(path.join(futureDir,'package.json'),{version:'3.2.0'})
    const baseRecipe = await read(path.join(target,'upgrade-migration.json'))
    const futureRecipe = {
      schema: 3,
      version: '3.2.0',
      operations: ['wallpapers','appearance'],
      appearance: baseRecipe.appearance,
      wallpapers: baseRecipe.wallpapers
    }
    await write(path.join(futureDir,'upgrade-migration.json'),futureRecipe)
    const futureProfile = path.join(scratch,'synthetic-future')
    await fs.mkdir(path.join(futureProfile,'bg'),{recursive:true})
    await fs.writeFile(path.join(futureProfile,'bg','photo.jpg'),input)
    await write(path.join(futureProfile,'config.json'),{version:14,apps:[{id:'future',name:'应用',
      wallpapers:[{id:'photo',file:'photo.jpg',name:'测试照片'}]}]})
    await write(path.join(futureProfile,'upgrade-source.json'),{schema:1,source:'install',from:version,to:'3.2.0'})
    await fs.writeFile(path.join(resources,'app-version.txt'),'3.2.0')
    const future = await runChild('future',scratch,out)
    const evidence = {source:completed.from, target:version, batch:completed.target, installer, activation, stable, missing, killed, resumed, retained,
      quickDiscovery:await read(path.join(resources,'discovery-timing.json')),
      tasks:completed.tasks.map(({wallpaperId,attempts,outcome})=>({wallpaperId,attempts,outcome})), layerHashes:hashes,
      releaseOperations:confirmed.operations.map(({id,phase,attempts,reviewed})=>({id,phase,attempts,reviewed})),future}
    if (report) await write(path.resolve(report), evidence)
    console.log(JSON.stringify(evidence,null,2))
  } finally {
    assert.equal(path.dirname(scratch), tmpdir())
    await fs.rm(scratch,{recursive:true,force:true,maxRetries:5,retryDelay:200})
  }
}

async function electronChild() {
  const { app, BrowserWindow, ipcMain, protocol, session, nativeImage } = require('electron')
  const [, stage, scratch, out] = process.argv.slice(2)
  const future = stage === 'future'
  const targetVersion = future ? '3.2.0' : stage === 'stable' ? release : version
  const profile = path.join(scratch,future ? 'synthetic-future' : 'data'), resources = path.join(scratch,'install/resources')
  app.setPath('userData',profile)
  app.setPath('sessionData',path.join(scratch,'chromium-' + stage))
  Object.defineProperty(process,'resourcesPath',{value:resources,configurable:true})
  Object.defineProperty(app,'isPackaged',{value:true,configurable:true})
  app.commandLine.appendSwitch('disable-gpu')
  protocol.registerSchemesAsPrivileged([{scheme:'kevin-media',privileges:{standard:true,secure:true,supportFetchAPI:true,corsEnabled:true,stream:true,bypassCSP:true}}])
  await app.whenReady()
  const api = require(path.join(resources,'app-'+targetVersion,'out/main/index.js'))
  if (stage === 'install') {
    const full = path.join(scratch,'full','KevinLauncher')
    const profile = path.join(scratch,'full-profile')
    await fs.mkdir(path.join(full,'resources'),{recursive:true})
    await fs.cp(path.join(scratch,'data'),profile,{recursive:true})
    await fs.writeFile(path.join(full,'resources','app-version.txt'),previous)
    await write(path.join(full,'install.json'),{version:previous,files:['resources/app-version.txt']})
    app.setPath('userData',profile)
    const packagedRoot = path.resolve(out,'../../..')
    assert.equal((await fs.readFile(path.join(packagedRoot,'resources/app-version.txt'),'utf8')).trim(),version)
    const original = process.execPath
    try {
      process.execPath = path.join(packagedRoot,'KevinLauncher.exe')
      assert.equal(await api.installLauncher(full,profile,()=>{}),full)
    } finally {process.execPath = original}
    const receipt = await read(path.join(profile,'upgrade-source.json'))
    assert.deepEqual(receipt,{schema:1,from:previous,to:version,source:'install'})
    assert.ok((await read(path.join(profile,'update-backup','config.json'))).apps.length)
    assert.equal((await read(path.join(full,'install.json'))).version,version)
    Object.defineProperty(process,'resourcesPath',{configurable:true,value:path.join(full,'resources')})
    const started = await api.prepareUpgradeMigration(true)
    assert.equal(started.active,true)
    assert.deepEqual([started.from,started.target],[previous,version])
    const manifest = await read(path.join(full,'resources','app-'+version,'upgrade-migration.json'))
    await new Promise(resolve=>process.send({result:{receipt,manifest:manifest.version,operation:started.operation}},resolve))
    return app.exit(0)
  }
  const startup = await api.prepareUpgradeMigration(true)
  if (stage === 'stable') {
    const stableJournalFile = path.join(profile,journalName(release))
    if (!startup.active) {
      // A completed exact ledger is inert on every later launch.
      const journal = await read(stableJournalFile)
      assert.equal(journal.phase,'complete')
      await new Promise(resolve=>process.send({result:{replayed:false,target:release,phase:journal.phase}},resolve))
      return app.exit(0)
    }
    assert.equal(startup.target,release)
    let state = startup
    const discovery = state.operations?.find(op=>op.id==='discover-games')
    if (discovery && discovery.phase !== 'done') {
      state = await api.upgradeMigrationAction('discover-games','skip')
    }
    for (let attempt=0; attempt<100 && state.phase!=='complete'; attempt++) {
      state = await api.upgradeMigrationAdvance()
      await new Promise(resolve=>setTimeout(resolve,10))
    }
    assert.equal(state.phase,'complete',JSON.stringify(state))
    const journal = await read(stableJournalFile)
    await new Promise(resolve=>process.send({result:{replayed:true,target:release,phase:journal.phase,
      operations:journal.operations.map(op=>[op.id,op.phase])}},resolve))
    return app.exit(0)
  }
  assert.equal(startup.target,targetVersion)
  assert.equal(startup.from, future ? version : previous)
  const journalFile = path.join(profile, future ? 'upgrade-migration-3.2.0.json' : journalName(targetVersion))
  const modelFiles = new Set(), seen = new Set()
  let repairRequested = false
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']}, (_details,cb)=>cb({cancel:true}))
  protocol.handle('kevin-media', request => {
    const url = new URL(request.url), name = decodeURIComponent(url.pathname.slice(1))
    if (name !== path.basename(name)) return new Response(null,{status:404})
    if (url.hostname === 'wallpaper-model') {
      modelFiles.add(name)
      return api.serveWallpaperModel(name)
    }
    return url.hostname === 'bg' ? api.serveMediaFile(path.join(profile,'bg',name),request) : new Response(null,{status:404})
  })
  api.registerUpgradeMigrationIpc()
  api.registerWallpaperIpc()
  api.registerAppsIpc()
  const answers = {
    'app:version':targetVersion,'window:activity':true,'runtime:list':[], 'linked:list':[],
    'playtime:totals':{}, 'dataDir:get':{},'housekeeping:usage':{}, 'app:upgradeFeatures':null,
    'appUpdate:status':{},'appUpdate:state':{phase:'idle'}, 'update:status':{phase:'idle'},'window:isMaximized':false,
    'modules:data':{version:1,instances:{},disabledPacks:[]}, 'fonts:list':[],'window:trackParallax':null
  }
  for (const [channel,value] of Object.entries(answers)) ipcMain.handle(channel,()=>value)
  ipcMain.handle('app:ready',()=>api.confirmApplicationActivation())
  ipcMain.handle('appUpdate:hostNeeded',async()=>!await api.wallpaperHostPresent(resources))
  ipcMain.handle('appUpdate:completeHost',()=>{ repairRequested = true })
  ipcMain.handle('themes:list',()=>api.snapshot())
  ipcMain.handle('themes:choose',(_e,edit)=>api.chooseTheme(edit))
  const html = path.join(out,'renderer/index.html')
  const win = new BrowserWindow({width:700,height:540,show:false,focusable:false,skipTaskbar:true,
    webPreferences:{preload:path.join(out,'preload/index.js'),offscreen:true,sandbox:true,backgroundThrottling:false}})
  api.bindWindowRole(win.webContents,'app',pathToFileURL(html).href)
  await win.loadFile(html)
  const evalPage = source => win.webContents.executeJavaScript(source)
  const ui = async source => {
    for (let i=0; i<80; i++) {
      if (await evalPage(source)) return
      await new Promise(resolve=>setTimeout(resolve,50))
    }
    throw Error('UI action timed out: '+source+'\n'+await evalPage('document.body.innerText'))
  }
  const clickButton = label => ui(`(() => {
    const b = [...document.querySelectorAll('button')].find(el=>el.textContent.trim()===${JSON.stringify(label)} ||
      el.getAttribute('aria-label')===${JSON.stringify(label)})
    if (!b || b.disabled) return false
    b.click();return true
  })()`)
  async function reviewDiscovery(confirm) {
    const stored = (await api.upgradeMigrationStatus()).operations.find(op=>op.id==='discover-games')
    assert.equal(stored.result.mode,'quick')
    assert.equal(stored.result.coverage,undefined)
    assert.equal((await read(path.join(resources,'discovery-timing.json'))).inventoryCalls,0)
    assert.equal(stored.result.candidates.length,1)
    assert.equal(stored.result.candidates[0].source,'registry')
    assert.equal((await api.AppStore.load()).apps.length,2)
    // The verification must happen on the one-time loading screen itself: the
    // result may not be hidden behind Settings or a later manual visit.
    await ui("document.querySelector('.game-discovery') !== null")
    await ui("document.querySelector('.game-discovery-item')?.textContent.includes('自定义安装路径')")
    await ui("document.querySelector('.upgrade-loading')?.textContent.includes('只有勾选并确认')")
    // The one-time batch uses the quick registry/known-path scan. Disk-wide
    // search stays a separate, explicit action in Settings after the batch.
    assert.equal(await evalPage("document.body.innerText.includes('正在检查本机磁盘')"),false)
    assert.equal(await evalPage("document.querySelector('.game-discovery-confirm .primary').disabled"),true)
    if (!confirm) {
      await clickButton('跳过本次导入')
      await ui("!document.querySelector('.game-discovery')")
      assert.equal((await api.AppStore.load()).apps.length,2)
      return {discovered:1,confirmed:false,appCount:2}
    }
    await ui("(() => {const b=document.querySelector('.game-discovery-item [role=checkbox]'); if (!b || b.disabled) return false; b.click(); return true})()")
    assert.equal(await evalPage("document.querySelector('.game-discovery-confirm .primary').disabled"),true)
    await ui("(() => {const b=document.querySelector('.game-discovery-confirm [role=checkbox]'); if (!b || b.disabled) return false; b.click(); return true})()")
    await clickButton('添加所选（1）')
    await ui("document.querySelector('.game-discovery-item.added') !== null")
    await clickButton('完成核对')
    await ui("!document.querySelector('.game-discovery')")
    assert.equal((await api.AppStore.load()).apps.length,3)
    return {discovered:1,confirmed:true,appCount:3}
  }
  const deadline = Date.now()+200000
  let observedFutureTasks = false
  let reviewEvidence = null
  while (Date.now()<deadline) {
    const view = await evalPage(`({text:document.body.innerText, progress:document.querySelector('[aria-label="升级进度"]')?.getAttribute('aria-valuenow'), app:!!document.querySelector('.app')})`)
    if (view.progress) seen.add(view.progress)
    if (future && view.text.includes('3.2.0 版任务') && view.text.includes('迁移壁纸') &&
      view.text.includes('应用升级外观')) observedFutureTasks = true
    const journal = await read(journalFile).catch(error => error.code==='ENOENT' ? null : Promise.reject(error))
    const finish = async evidence => {
      const result={...evidence, initialDone:startup.done, visibleProgress:[...seen], modelFiles:[...modelFiles]}
      await new Promise(resolve => process.send({result},resolve))
      if (stage === 'kill') return new Promise(()=>{})
      app.exit(0)
    }
    if (future && view.app && journal?.phase==='complete') {
      assert.ok(observedFutureTasks)
      assert.deepEqual(journal.operations.map(op=>[op.id,op.phase]),[['wallpapers','done'],['appearance','done']])
      return finish({home:true,target:targetVersion,observedFutureTasks})
    }
    if (stage === 'stable' && view.app) {
      // The stable payload carries the shared recipe for direct old upgrades,
      // but beta4 already completed this introduction: no second ledger and no
      // model work may happen here.
      assert.equal(journal,null)
      assert.equal(modelFiles.size,0)
      return finish({home:true,target:targetVersion,replayed:false})
    }
    if (stage === 'missing' && view.text.includes('补全当前版本安装')) {
      assert.ok(journal)
      await evalPage("Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='补全当前版本安装').click()")
      if (!repairRequested) { await new Promise(r=>setTimeout(r,50)); continue }
      assert.equal(journal.tasks[1].attempts,0)
      return finish({repairRequested, durable:journal.phase})
    }
    if (stage==='kill' && journal?.tasks[1]?.outcome==='done' && journal.tasks[2]?.outcome!=='done') {
      assert.ok(modelFiles.has('subject-int8.onnx') && modelFiles.has('fill-cpu.onnx'))
      assert.ok(seen.has('33'))
      const appEntry = (await api.AppStore.load()).apps[0]
      const layers=appEntry.wallpapers[1].depth.layers
      const samples = await Promise.all(['front','back','mask'].map(async key => nativeImage.createFromBuffer(await fs.readFile(path.join(profile,'bg',layers[key])))))
      assert.ok(samples.every(img => !img.isEmpty()))
      const mask = samples[2].toBitmap(), front=samples[0].toBitmap()
      assert.ok(mask.some((n,i)=>i%4===0&&n<20) && mask.some((n,i)=>i%4===0&&n>200))
      assert.ok(front.some((n,i)=>i%4===3&&n<20) && front.some((n,i)=>i%4===3&&n>200))
      return finish({durable:journal.tasks.map(t=>t.outcome),pixelSize:samples[0].getSize()})
    }
    if (stage==='resume' && !view.app && reviewEvidence===null &&
        await evalPage("document.querySelector('.game-discovery') !== null")) {
      // The quick scan is complete and the loading screen owns the selection;
      // finish it here instead of navigating to Settings.
      reviewEvidence = await reviewDiscovery(true)
      continue
    }
    if ((stage==='resume' || stage==='retain') && view.app && journal?.phase==='complete') {
      if (stage==='resume') {
        assert.ok(modelFiles.has('subject-int8.onnx') && modelFiles.has('fill-cpu.onnx') && seen.has('67'))
        await evalPage(`(async()=>{const apps=await window.api.listApps(); await window.api.themeChoose({global:'default'}); await window.api.setWallpaperDepth('one','first',{...apps[0].wallpapers[1].depth.settings,mode:'off'})})()`)
      } else assert.equal(modelFiles.size,0)
      const review = reviewEvidence ?? {discovered:1,confirmed:true,appCount:3}
      return finish({home:true,review})
    }
    if (view.text.includes('需要重试') || view.text.includes('升级未完成')) throw Error(view.text)
    await new Promise(resolve=>setTimeout(resolve,40))
  }
  throw Error(stage+' timed out: '+await evalPage('document.body.innerText'))
}

if (process.argv[2]==='--historical') historicalSwitches(...process.argv.slice(3)).catch(error=>{ console.error(error);process.exitCode=1 })
else if (process.argv.includes('--child')) electronChild().catch(error=>{ console.error(error);require('electron').app.exit(1) })
else parent().catch(error=>{console.error(error);process.exitCode=1})
