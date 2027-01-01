const fs = require('node:fs')
const path = require('node:path')
const { assertExecutionLevel, prepareWindowsExecutable } = require('./windows-executable.js')
const windowsLayout = require('../src/shared/windowsLayout.json')
const { embedMigrationRecipe } = require('./release-migration-recipes.cjs')

/**
 * electron-builder afterPack hook.
 *
 * 1. Ensures `resources/app/package.json` exists (electron-builder skips
 *    `package.json` when copying a `files` FileSet, but Electron needs it to
 *    recognise `resources/app/` as the application entry).
 * 2. Writes `resources/app-version.txt` — the pointer read by shell/loader.js.
 * 3. Validates that the versioned application directory shipped correctly
 *    (`resources/app-<version>/`, provided through `extraResources`), including
 *    the archive/HUD native helpers and the standalone HUD document/preload.
 * 4. Embeds the release policy for the exact packaged version, preferring
 *    `resources/release-policies/<version>.json` over the legacy root
 *    `theme-policy.json`, as `resources/app-<version>/theme-policy.json`.
 */
module.exports = async function afterPack(context) {
  const projectDir = context.packager.info.projectDir
  const resources = path.join(context.appOutDir, 'resources')
  const version = context.packager.appInfo.version

  const appDir = path.join(resources, 'app')
  fs.mkdirSync(appDir, { recursive: true })
  const appPackageJson = path.join(appDir, 'package.json')
  if (!fs.existsSync(appPackageJson)) {
    fs.copyFileSync(path.join(projectDir, 'shell', 'package.json'), appPackageJson)
    console.log('afterPack: 写入 resources/app/package.json')
  }

  const entry = path.join(appDir, 'out', 'main', 'index.js')
  if (!fs.existsSync(entry)) {
    throw new Error(`afterPack: 缺少入口 ${entry}（检查 files 配置）`)
  }

  const versionedEntry = path.join(resources, `app-${version}`, 'out', 'main', 'index.js')
  if (!fs.existsSync(versionedEntry)) {
    throw new Error(`afterPack: 缺少应用目录 app-${version}（检查 extraResources 配置）`)
  }
  const mainDirectory = path.dirname(versionedEntry)
  const mainCode = fs.readdirSync(mainDirectory, { recursive: true })
    .filter(file => file.endsWith('.js'))
    .map(file => fs.readFileSync(path.join(mainDirectory, file), 'utf8'))
    .join('\n')
  const simulation = ['simulate-app-update.json', "'simulate.json'", '"simulate.json"', 'update:simulate']
  if (simulation.some(marker => mainCode.includes(marker))) {
    throw new Error('应用构建身份与安装程序配置不一致')
  }
  const versionedOut = path.join(resources, `app-${version}`, 'out')
  const standardGame = path.join(versionedOut, 'native', 'KevinStandardGame.exe')
  const requiredPayload = [
    ['普通权限游戏启动程序', standardGame],
    ['Windows 解压工具', path.join(versionedOut, 'native', 'KevinArchive.exe')],
    ['米游差量补丁工具', path.join(versionedOut, 'native', 'KevinPatch.exe')],
    ['补丁工具许可声明', path.join(versionedOut, 'native', 'KevinPatch.NOTICE.txt')],
    ['Windows HUD 辅助程序', path.join(versionedOut, 'native', 'KevinHud.exe')],
    ['HUD 镜片合成程序', path.join(versionedOut, 'native', 'KevinHudLens.exe')],
    ['HUD 页面', path.join(versionedOut, 'renderer', 'hud.html')],
    ['HUD 预加载脚本', path.join(versionedOut, 'preload', 'kevinHud.js')]
  ]
  for (const [label, file] of requiredPayload) {
    const stat = fs.statSync(file, { throwIfNoEntry: false })
    if (!stat?.isFile() || stat.size === 0) {
      throw new Error(`afterPack: 缺少${label} ${file}（检查构建输出与 extraResources 配置）`)
    }
  }
  console.log('afterPack: 已验证原生工具与 HUD 页面/预加载')
  const nativeSources = []
  if (context.electronPlatformName === 'win32') {
    assertExecutionLevel(standardGame, 'asInvoker')
    const name = `${context.packager.appInfo.productFilename}.exe`
    const entryName = windowsLayout.entry
    const runtimeName = windowsLayout.runtime
    if (name !== entryName) throw new Error('Windows 入口文件名与构建身份不一致')
    const entry = path.join(context.appOutDir, name)
    const runtime = path.join(context.appOutDir, runtimeName)
    const icon = path.join(projectDir, 'resources', 'icon.ico')
    const { buildWindowsEntry, windowsEntrySourceFiles } = await import('./build-windows-entry.mjs')
    fs.renameSync(entry, runtime)
    prepareWindowsExecutable(runtime, icon, 'asInvoker')
    buildWindowsEntry(entry)
    assertExecutionLevel(entry, 'requireAdministrator')
    assertExecutionLevel(runtime, 'asInvoker')
    nativeSources.push(...windowsEntrySourceFiles,
      path.join(projectDir, 'src/shared/windowsLayout.json'), path.join(__dirname, 'windows-executable.js'))
  }
  const { kevinHudHelperSourceFiles } = await import('./kevin-hud/build.mjs')
  const { computeHostCompatibility, LEGACY_HOST_BASELINE } = await import('./host-fingerprint.mjs')
  // Only these audited text inputs participate in newline equivalents. Runtime
  // and icon binaries stay byte-identical; the wallpaper model binaries are
  // measured once by getWallpaperHostInventory and never re-converted.
  const hostFiles = [
    { file: path.join(resources, 'app/package.json'), text: true },
    { file: path.join(resources, 'app/loader.js'), text: true },
    { file: path.join(resources, 'app/out/main/index.js'), text: true },
    { file: path.join(resources, 'hpatchz.exe'), text: false },
    { file: path.join(resources, 'icon.ico'), text: false },
    { file: path.join(resources, 'icon.png'), text: false },
    ...['scripts/hoyo-archive/WindowsArchive.cs', 'scripts/hoyo-archive/long-path.manifest',
      'scripts/build-windows-archive.mjs', 'scripts/build-native-tools.mjs']
      .map(file => ({ file: path.join(projectDir, file), text: true })),
    ...kevinHudHelperSourceFiles.map(file => ({ file, text: true })),
    ...nativeSources.map(file => ({ file, text: true }))
  ]
  const hostInputs = hostFiles.map(({ file }) => fs.readFileSync(file))
  const hostText = new Set(hostFiles.flatMap(({ text }, index) => text ? [index] : []))
  // The HUD helper sources build application-owned payload, not the shared
  // host. They are allowed to differ from the released v3.1.2 bytes; every
  // other host input must still prove the published shared subset.
  const hudSourceIndexes = kevinHudHelperSourceFiles.map(file => {
    const index = hostFiles.findIndex(entry => entry.file === file)
    if (index < 0) throw new Error(`afterPack: 宿主清单缺少 HUD 辅助程序源码 ${file}`)
    return index
  })
  if (new Set(hudSourceIndexes).size !== hudSourceIndexes.length) {
    throw new Error('afterPack: HUD 辅助程序源码在宿主清单中重复')
  }
  const hudSourceRelative = hudSourceIndexes.map(index =>
    path.relative(projectDir, hostFiles[index].file).split(path.sep).join('/'))
  if (hudSourceRelative.some(relative => !relative.startsWith('scripts/kevin-hud/')) ||
      LEGACY_HOST_BASELINE.appOwnedFiles.some(relative => !hudSourceRelative.includes(relative))) {
    throw new Error('afterPack: HUD 辅助程序源码边界已变化，拒绝沿用旧宿主指纹')
  }
  const protocols = JSON.parse(fs.readFileSync(path.join(projectDir, 'scripts/release-compatibility.json'), 'utf8'))
  const { assertNoWallpaperHostInPayload, copyWallpaperHost, getWallpaperHostInventory,
    wallpaperInventoryJson } = await import('./verify-wallpaper-host.mjs')
  assertNoWallpaperHostInPayload(fs.readdirSync(versionedOut, { recursive: true }))
  await copyWallpaperHost(projectDir, resources)
  const wallpaper = await getWallpaperHostInventory(resources)
  const { hostSha256, hostSha256Alternates, legacyProjection } = computeHostCompatibility({
    files: hostInputs,
    textIndexes: hostText,
    inventory: wallpaper.inventory,
    inventoryForEnding: ending => wallpaperInventoryJson(wallpaper, ending),
    legacy: { excludedIndexes: hudSourceIndexes, baseline: LEGACY_HOST_BASELINE }
  })
  if (legacyProjection) {
    console.log(`afterPack: 共享宿主与已发布 v${legacyProjection} 一致，沿用其宿主指纹（HUD 辅助程序源码除外）`)
  }
  const compatibilityValue = { ...protocols, hostSha256 }
  if (hostSha256Alternates.length) compatibilityValue.hostSha256Alternates = hostSha256Alternates
  const compatibility = JSON.stringify(compatibilityValue)
  fs.writeFileSync(path.join(resources, 'release-compatibility.json'), compatibility, 'utf8')
  fs.writeFileSync(path.join(resources, `app-${version}`, 'release-compatibility.json'), compatibility, 'utf8')
  fs.writeFileSync(path.join(resources, 'app-activation.json'), '{"schema":1}', 'utf8')

  // Release policy: the preferred file is `resources/release-policies/<version>.json`.
  // It is keyed by the exact complete version, so a later build can never inherit
  // (or re-apply) another release's settings. The legacy root `theme-policy.json`
  // remains supported when no exact-version policy exists.
  const versionedPolicySource = path.join(
    projectDir, 'resources', 'release-policies', `${version}.json`
  )
  const legacyPolicySource = path.join(projectDir, 'theme-policy.json')
  const policySource = fs.existsSync(versionedPolicySource)
    ? versionedPolicySource
    : fs.existsSync(legacyPolicySource)
      ? legacyPolicySource
      : null
  if (policySource) {
    const policyLabel = policySource === versionedPolicySource
      ? `resources/release-policies/${version}.json`
      : 'theme-policy.json'
    let policy
    try {
      policy = JSON.parse(fs.readFileSync(policySource, 'utf8'))
    } catch (error) {
      throw new Error(`afterPack: ${policyLabel} 无法解析（${error.message}）`)
    }
    if (policy && policy.version === version) {
      fs.copyFileSync(policySource, path.join(resources, `app-${version}`, 'theme-policy.json'))
      console.log(`afterPack: 内嵌 ${policyLabel}`)
    } else if (policySource === versionedPolicySource) {
      throw new Error(
        `afterPack: ${policyLabel} 属于 ${policy?.version ?? '未知版本'}，与本次 ${version} 不符 - 已拒绝打包`
      )
    } else {
      console.log(
        `afterPack: theme-policy.json 属于 ${policy?.version ?? '未知版本'}，与本次 ${version} 不符 - 未内嵌`
      )
    }
  }

  // Exact batches and the shared 3.1 revision are selected by one build-side
  // helper so the runtime receipt and the packaged bytes cannot drift.
  const migration = embedMigrationRecipe(projectDir, resources, version)
  if (migration) {
    console.log(`afterPack: 内嵌 ${migration.label}（${migration.kind === 'exact' ? '独立批次' : '共用配方'}）`)
  }

  fs.writeFileSync(path.join(resources, 'app-version.txt'), version, 'utf8')
  console.log(`afterPack: app-version.txt -> ${version}`)
}
