import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * Offline acceptance for the beta.2 bridge.
 *
 * Inputs are explicit:
 *   KL_BETA311_LOCAL_UNPACKED  frozen local beta.2 win-unpacked tree (same
 *                              value used by build.mjs)
 *   KL_BETA311_OUT             directory containing the built bridge (defaults
 *                              to the same OS temp directory as build.mjs)
 *
 * Every mutation happens in a fresh disposable copy under the OS temp
 * directory. This script never resolves or inspects the real installation,
 * registry, launcher or user data. Only the asInvoker test harness is run; the
 * requireAdministrator production EXE is checked statically.
 */

const here = import.meta.dirname
const repo = path.resolve(here, '..', '..')

function requiredPath(name, label) {
  const value = process.env[name]
  if (!value || value.trim() === '') fail(`缺少环境变量 ${name}：${label}`)
  return path.resolve(value)
}

const localBeta = requiredPath('KL_BETA311_LOCAL_UNPACKED', '冻结本地 3.1.1-beta.2 win-unpacked')
const artifactDir = process.env.KL_BETA311_OUT
  ? path.resolve(process.env.KL_BETA311_OUT)
  : path.join(os.tmpdir(), 'kl-beta311-light-update')
const harness = path.join(artifactDir, 'KevinLauncher-Beta311Bridge-test-asInvoker.exe')
const production = path.join(artifactDir, 'KevinLauncher-3.1.1-beta.2轻量更新助手.exe')
const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '')
const scratchRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kl-beta311-bridge-tests-'))
const workName = `beta311-bridge-test-${stamp}`
const work = path.join(scratchRoot, workName)
const junctionName = `beta311-bridge-test-junction-${stamp}`
const junctionRoot = path.join(scratchRoot, junctionName)
const markerName = '.beta311-bridge-test.json'
const markerJson = '{"schema":1,"purpose":"beta311-light-update-test"}'
const sourceDescriptor =
  '{"shellProtocol":2,"installProtocol":3,"dataSchema":1,"hostSha256":"e2d0108ee1061218c65a2a9eb7c8fad855c915e5194ba64a475c6b9c13ff9cb2"}'
const publicDescriptor =
  '{"shellProtocol":2,"installProtocol":3,"dataSchema":1,"hostSha256":"088525b4932ea477358567032534dd4316301e3bd1953dc64c57733d78d795c4"}'
const sourceDescriptorBytes = Buffer.from(sourceDescriptor, 'utf8')
const publicDescriptorBytes = Buffer.from(publicDescriptor, 'utf8')
const targetRelative = path.join('resources', 'release-compatibility.json')
const pointerRelative = path.join('resources', 'app-version.txt')
const activationRelative = path.join('resources', 'app-activation.json')
const appPackageRelative = path.join('resources', 'app-3.1.1-beta.2')
const wallpaperRelative = path.join('resources', 'wallpaper-models')

function fail(message) { throw new Error(message) }
function assert(condition, message) { if (!condition) fail(message) }
function sha256File(file) { return createHash('sha256').update(fs.readFileSync(file)).digest('hex') }
function read(file) { return fs.readFileSync(file) }
function flipByte(file, offset) {
  const handle = fs.openSync(file, 'r+')
  try {
    const byte = Buffer.alloc(1)
    fs.readSync(handle, byte, 0, 1, offset)
    byte[0] ^= 1
    fs.writeSync(handle, byte, 0, 1, offset)
  } finally {
    fs.closeSync(handle)
  }
}
function resolveInside(base, relative) {
  const full = path.resolve(base, relative)
  assert(full.toLowerCase().startsWith(base.toLowerCase() + path.sep), `路径越界：${full}`)
  return full
}
function predicate(condition) {
  try { condition(); return true } catch { return false }
}
function setOldTimes(prefix) {
  const old = new Date(Date.now() - 10 * 60 * 1000)
  fs.utimesSync(path.join(prefix, pointerRelative), old, old)
  fs.utimesSync(path.join(prefix, activationRelative), old, old)
}
function restoreFile(relative, prefix = work) {
  const source = path.join(localBeta, relative)
  const target = path.join(prefix, relative)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.copyFileSync(source, target)
  const info = fs.statSync(source)
  fs.utimesSync(target, info.atime, info.mtime)
}
function restoreTarget(prefix = work) {
  fs.writeFileSync(path.join(prefix, targetRelative), sourceDescriptorBytes, { flag: 'w' })
  const info = fs.statSync(path.join(localBeta, targetRelative))
  fs.utimesSync(path.join(prefix, targetRelative), info.atime, info.mtime)
}
function runHarness(directory = work) {
  const result = spawnSync(harness, ['--test-dir', directory], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 180000,
    maxBuffer: 8 * 1024 * 1024
  })
  if (result.error) throw result.error
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? ''
  }
}
function expectOk(result, label) {
  assert(result.status === 0, `${label} 应成功，实际退出码 ${result.status}\n${result.stdout}\n${result.stderr}`)
  assert(result.stdout.includes('完成。'), `${label} 缺少完成提示\n${result.stdout}`)
}
function expectFail(result, label) {
  assert(result.status !== 0, `${label} 应失败，实际退出码 0\n${result.stdout}\n${result.stderr}`)
  assert(result.stderr.includes('[失败]'), `${label} 缺少失败提示\n${result.stderr}`)
}
function assertTarget(prefix, expected, label) {
  const target = path.join(prefix, targetRelative)
  const actual = read(target)
  assert(actual.equals(expected), `${label} 兼容描述内容不符`)
}
function targetState(prefix) {
  const target = path.join(prefix, targetRelative)
  if (!fs.existsSync(target)) return 'missing'
  const bytes = read(target)
  if (bytes.equals(sourceDescriptorBytes)) return 'source'
  if (bytes.equals(publicDescriptorBytes)) return 'public'
  return 'other'
}
function noTempFiles(prefix) {
  const resources = path.resolve(prefix, 'resources')
  const found = fs.readdirSync(resources).filter(name => name.includes('.beta311.tmp'))
  assert(found.length === 0, `残留临时文件：${found.join(', ')}`)
}
function hashTree(prefix) {
  const result = new Map()
  const skip = path.resolve(prefix, targetRelative).toLowerCase()
  function visit(file) {
    const info = fs.lstatSync(file)
    assert(!info.isSymbolicLink(), `测试副本含路径别名：${file}`)
    if (info.isDirectory()) {
      for (const name of fs.readdirSync(file).sort()) visit(path.join(file, name))
      return
    }
    assert(info.isFile(), `测试副本含不支持项：${file}`)
    const absolute = path.resolve(file)
    if (absolute.toLowerCase() === skip) return
    result.set(path.relative(prefix, absolute).split(path.sep).join('/'), {
      size: info.size,
      sha256: sha256File(absolute)
    })
  }
  visit(path.join(prefix, 'resources', 'app'))
  visit(path.join(prefix, appPackageRelative))
  visit(path.join(prefix, wallpaperRelative))
  for (const relative of ['KevinLauncher.exe', 'KevinLauncherRuntime.exe',
    'resources/hpatchz.exe', 'resources/icon.ico', 'resources/icon.png',
    'resources/app-version.txt', 'resources/app-activation.json']) {
    visit(path.join(prefix, relative))
  }
  return result
}
function compareTrees(before, after, label) {
  assert(before.size === after.size, `${label} 文件数量变化 ${before.size} -> ${after.size}`)
  for (const [relative, spec] of before) {
    const actual = after.get(relative)
    assert(actual && actual.sha256 === spec.sha256 && actual.size === spec.size, `${label} 文件变化：${relative}`)
  }
}
function snapshotTree(base) {
  const entries = []
  function visit(directory) {
    for (const name of fs.readdirSync(directory).sort()) {
      const full = path.join(directory, name)
      const info = fs.lstatSync(full)
      const relative = path.relative(base, full).split(path.sep).join('/')
      if (info.isDirectory()) {
        entries.push(`D ${relative}`)
        visit(full)
      } else if (info.isFile()) {
        entries.push(`F ${relative} ${info.size} ${info.mtimeMs}`)
      } else {
        entries.push(`O ${relative}`)
      }
    }
  }
  visit(base)
  return entries
}
function isInside(base, candidate) {
  const relative = path.relative(base, candidate)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}
function verifyProductionManifest() {
  assert(fs.existsSync(production), '缺少生产 EXE')
  const output = execFileSync(process.execPath, [path.join(repo, 'scripts/windows-executable.js'), production], {
    encoding: 'utf8'
  })
  assert(output.includes('Verified requireAdministrator'), '生产 EXE 清单不是 requireAdministrator')
  const testOutput = execFileSync(process.execPath, [
    path.join(repo, 'scripts/windows-executable.js'), '--as-invoker', harness
  ], { encoding: 'utf8' })
  assert(testOutput.includes('Verified asInvoker'), '测试 EXE 清单不是 asInvoker')
  return {
    production: { size: fs.statSync(production).size, sha256: sha256File(production) },
    harness: { size: fs.statSync(harness).size, sha256: sha256File(harness) }
  }
}

assert(fs.existsSync(harness), `缺少测试工具：${harness}`)
assert(fs.existsSync(production), `缺少生产 EXE：${production}`)
assert(fs.existsSync(localBeta), `缺少冻结 beta.2：${localBeta}`)
assert(!isInside(localBeta, scratchRoot), '测试副本不能位于冻结参考树内')
assert(isInside(scratchRoot, work), '测试副本必须位于一次性临时目录内')

const sourceBefore = snapshotTree(localBeta)

const report = {
  startedAt: new Date().toISOString(),
  sourceReference: localBeta,
  scratchRoot,
  isolatedCopy: work,
  sourceReferenceUntouched: false,
  launcherStarted: false,
  productionManifest: null,
  success: null,
  cases: [],
  finalDescriptor: null,
  limitations: ['生产 requireAdministrator EXE 只做静态清单校验，未启动（避免 UAC）。']
}
function recordCase(name, result, extra = {}) {
  report.cases.push({
    name,
    exitCode: result.status,
    ok: extra.ok === true,
    stdout: result.stdout.trim().split(/\r?\n/).slice(-6),
    stderr: result.stderr.trim().split(/\r?\n/).slice(-6),
    ...extra
  })
}

try {
  report.productionManifest = verifyProductionManifest()
  fs.cpSync(localBeta, work, { recursive: true, preserveTimestamps: true, errorOnExist: true })
  fs.writeFileSync(path.join(work, markerName), markerJson, { encoding: 'utf8' })
  fs.utimesSync(path.join(work, markerName), new Date(Date.now() - 10 * 60 * 1000), new Date(Date.now() - 10 * 60 * 1000))
  setOldTimes(work)
  assertTarget(work, sourceDescriptorBytes, '初始副本')

  const before = hashTree(work)
  const first = runHarness()
  expectOk(first, '首次转换')
  assertTarget(work, publicDescriptorBytes, '首次转换')
  noTempFiles(work)
  const after = hashTree(work)
  compareTrees(before, after, '首次转换')
  const firstMtime = fs.statSync(path.join(work, targetRelative)).mtimeMs
  report.success = {
    beforeFiles: before.size,
    afterFiles: after.size,
    target: 'public 088525b4...',
    targetMtimeMs: firstMtime,
    output: first.stdout.trim().split(/\r?\n/)
  }
  recordCase('successful_translation', first, { ok: true, target: 'public', unchangedOtherFiles: true })

  const second = runHarness()
  expectOk(second, '幂等重跑')
  assertTarget(work, publicDescriptorBytes, '幂等重跑')
  const secondMtime = fs.statSync(path.join(work, targetRelative)).mtimeMs
  assert(secondMtime === firstMtime, '幂等重跑不应改变兼容描述时间戳')
  noTempFiles(work)
  compareTrees(before, hashTree(work), '幂等重跑')
  recordCase('idempotent_second_run', second, { ok: true, target: 'public', mtimeUnchanged: true })

  restoreTarget()
  restoreFile(pointerRelative)
  restoreFile(activationRelative)
  setOldTimes(work)

  // Wrong version pointer.
  fs.writeFileSync(path.join(work, pointerRelative), '3.1.1-beta.3', 'utf8')
  setOldTimes(work)
  let result = runHarness()
  expectFail(result, '错误版本指针')
  assert(targetState(work) === 'source', '错误版本指针时不应写兼容描述')
  recordCase('wrong_version_pointer', result, { ok: true, target: 'source' })
  restoreFile(pointerRelative)
  setOldTimes(work)

  // Tampered app file.
  const appFile = path.join(work, appPackageRelative, 'out', 'main', 'index.js')
  const appOriginal = read(appFile)
  const appTampered = Buffer.from(appOriginal)
  appTampered[Math.floor(appTampered.length / 2)] ^= 1
  fs.writeFileSync(appFile, appTampered)
  result = runHarness()
  expectFail(result, '篡改应用包')
  assert(targetState(work) === 'source', '篡改应用包时不应写兼容描述')
  recordCase('tampered_app_package', result, { ok: true, target: 'source' })
  restoreFile(path.join(appPackageRelative, 'out', 'main', 'index.js'))

  // Tampered model.
  const modelRelative = path.join(wallpaperRelative, 'subject-int8.onnx')
  const modelPath = path.join(work, modelRelative)
  flipByte(modelPath, 4096)
  result = runHarness()
  expectFail(result, '篡改壁纸模型')
  assert(targetState(work) === 'source', '篡改壁纸模型时不应写兼容描述')
  recordCase('tampered_wallpaper_model', result, { ok: true, target: 'source' })
  restoreFile(modelRelative)

  // Tampered runtime.
  const runtimeRelative = 'KevinLauncherRuntime.exe'
  const runtimePath = path.join(work, runtimeRelative)
  flipByte(runtimePath, 4096)
  result = runHarness()
  expectFail(result, '篡改运行库')
  assert(targetState(work) === 'source', '篡改运行库时不应写兼容描述')
  recordCase('tampered_runtime', result, { ok: true, target: 'source' })
  restoreFile(runtimeRelative)

  // Tampered entry executable.
  const entryRelative = 'KevinLauncher.exe'
  const entryPath = path.join(work, entryRelative)
  flipByte(entryPath, 4096)
  result = runHarness()
  expectFail(result, '篡改入口')
  assert(targetState(work) === 'source', '篡改入口时不应写兼容描述')
  recordCase('tampered_entry', result, { ok: true, target: 'source' })
  restoreFile(entryRelative)

  // Tampered license text.
  const licenseRelative = path.join('resources', 'wallpaper-models', 'licenses', 'NOTICE.md')
  const licensePath = path.join(work, licenseRelative)
  flipByte(licensePath, 10)
  result = runHarness()
  expectFail(result, '篡改许可证')
  assert(targetState(work) === 'source', '篡改许可证时不应写兼容描述')
  recordCase('tampered_license_text', result, { ok: true, target: 'source' })
  restoreFile(licenseRelative)

  // Tampered shell text.
  const shellRelative = path.join('resources', 'app', 'loader.js')
  const shellPath = path.join(work, shellRelative)
  const shellOriginal = read(shellPath)
  const shellTampered = Buffer.from(shellOriginal)
  shellTampered[10] ^= 1
  fs.writeFileSync(shellPath, shellTampered)
  result = runHarness()
  expectFail(result, '篡改外壳文本')
  assert(targetState(work) === 'source', '篡改外壳文本时不应写兼容描述')
  recordCase('tampered_shell_text', result, { ok: true, target: 'source' })
  restoreFile(shellRelative)

  // Public-equivalent CRLF shell text is still not the exact frozen local host.
  fs.writeFileSync(shellPath, Buffer.from(shellOriginal.toString('latin1').replace(/\r\n/g, '\n').replace(/\n/g, '\r\n'), 'latin1'))
  result = runHarness()
  expectFail(result, 'CRLF 外壳文本')
  assert(targetState(work) === 'source', 'CRLF 外壳文本时不应写兼容描述')
  recordCase('crlf_shell_is_not_exact_local', result, { ok: true, target: 'source' })
  restoreFile(shellRelative)

  // Unknown compatibility digest.
  const wrongDescriptor = Buffer.from(sourceDescriptor.replace(
    'e2d0108ee1061218c65a2a9eb7c8fad855c915e5194ba64a475c6b9c13ff9cb2',
    '0000000000000000000000000000000000000000000000000000000000000000'
  ), 'utf8')
  fs.writeFileSync(path.join(work, targetRelative), wrongDescriptor)
  result = runHarness()
  expectFail(result, '错误兼容描述')
  assert(targetState(work) === 'other', '错误兼容描述不应被改写')
  recordCase('wrong_descriptor_digest', result, { ok: true, target: 'other' })
  restoreTarget()

  // Missing compatibility descriptor.
  fs.renameSync(path.join(work, targetRelative), path.join(work, targetRelative + '.bak'))
  result = runHarness()
  expectFail(result, '缺少兼容描述')
  assert(targetState(work) === 'missing', '缺少兼容描述时不应创建文件')
  recordCase('missing_descriptor', result, { ok: true, target: 'missing' })
  fs.renameSync(path.join(work, targetRelative + '.bak'), path.join(work, targetRelative))
  restoreTarget()

  // Extra file in the exact app package.
  const extraApp = path.join(work, appPackageRelative, 'unexpected.txt')
  fs.writeFileSync(extraApp, 'unexpected', 'utf8')
  result = runHarness()
  expectFail(result, '应用包多出文件')
  assert(targetState(work) === 'source', '应用包多出文件时不应写兼容描述')
  recordCase('extra_app_file', result, { ok: true, target: 'source' })
  fs.rmSync(extraApp, { force: true })

  // Extra file in wallpaper host.
  const extraWallpaper = path.join(work, wallpaperRelative, 'unexpected.bin')
  fs.writeFileSync(extraWallpaper, 'unexpected', 'utf8')
  result = runHarness()
  expectFail(result, '壁纸目录多出文件')
  assert(targetState(work) === 'source', '壁纸目录多出文件时不应写兼容描述')
  recordCase('extra_wallpaper_file', result, { ok: true, target: 'source' })
  fs.rmSync(extraWallpaper, { force: true })

  // Missing test marker.
  const markerPath = path.join(work, markerName)
  fs.renameSync(markerPath, markerPath + '.bak')
  result = runHarness()
  expectFail(result, '测试标记缺失')
  assert(targetState(work) === 'source', '测试标记缺失时不应写兼容描述')
  recordCase('missing_test_marker', result, { ok: true, target: 'source' })
  fs.renameSync(markerPath + '.bak', markerPath)

  // Recently switched pointer.
  const pointerPath = path.join(work, pointerRelative)
  const pointerInfo = fs.statSync(pointerPath)
  fs.utimesSync(pointerPath, new Date(), new Date())
  result = runHarness()
  expectFail(result, '最近切换')
  assert(targetState(work) === 'source', '最近切换时不应写兼容描述')
  recordCase('recently_switched', result, { ok: true, target: 'source' })
  fs.utimesSync(pointerPath, pointerInfo.atime, pointerInfo.mtime)

  // Reparse alias: resources is a junction, so no write may occur through it.
  fs.mkdirSync(junctionRoot)
  fs.writeFileSync(path.join(junctionRoot, markerName), markerJson, { encoding: 'utf8' })
  fs.symlinkSync(path.join(work, 'resources'), path.join(junctionRoot, 'resources'), 'junction')
  result = runHarness(junctionRoot)
  expectFail(result, 'reparse 路径别名')
  assert(fs.existsSync(path.join(work, 'resources', 'app-version.txt')), 'junction 测试不应影响真实副本')
  recordCase('reparse_alias', result, { ok: true, target: 'unchanged' })

  report.finalDescriptor = targetState(work)
  assert(report.finalDescriptor === 'source', '最终副本兼容描述应恢复到冻结源状态')
  noTempFiles(work)
  const sourceAfter = snapshotTree(localBeta)
  assert(JSON.stringify(sourceBefore) === JSON.stringify(sourceAfter), '测试期间冻结参考树发生变化')
  report.sourceReferenceUntouched = true
  const artifactAfter = {
    production: { size: fs.statSync(production).size, sha256: sha256File(production) },
    harness: { size: fs.statSync(harness).size, sha256: sha256File(harness) }
  }
  assert(JSON.stringify(artifactAfter) === JSON.stringify(report.productionManifest), '测试期间构建产物发生变化')
  report.finishedAt = new Date().toISOString()
  report.ok = report.cases.every(entry => entry.ok)
  assert(report.ok, '存在失败测试用例')
  fs.writeFileSync(path.join(artifactDir, 'test-report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8')
  fs.writeFileSync(path.join(artifactDir, 'test.log'),
    report.cases.map(entry => `${entry.ok ? 'PASS' : 'FAIL'} ${entry.name} exit=${entry.exitCode}`).join('\n') + '\n', 'utf8')
  console.log(`PASS ${report.cases.length} cases`)
  console.log(`disposable copy cleaned: ${work}`)
  console.log(`report: ${path.join(artifactDir, 'test-report.json')}`)
} catch (error) {
  report.ok = false
  report.error = error instanceof Error ? error.message : String(error)
  report.finishedAt = new Date().toISOString()
  try {
    fs.writeFileSync(path.join(artifactDir, 'test-report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8')
    fs.writeFileSync(path.join(artifactDir, 'test.log'),
      report.cases.map(entry => `${entry.ok ? 'PASS' : 'FAIL'} ${entry.name} exit=${entry.exitCode}`).join('\n') +
      `\nFAIL ${report.error}\n`, 'utf8')
  } catch { }
  throw error
} finally {
  if (fs.existsSync(junctionRoot)) {
    const link = path.join(junctionRoot, 'resources')
    if (fs.existsSync(link) || predicate(() => fs.lstatSync(link))) {
      try { fs.rmdirSync(link) } catch { try { fs.unlinkSync(link) } catch { } }
    }
    fs.rmSync(junctionRoot, { recursive: true, force: true })
  }
  try { fs.rmSync(scratchRoot, { recursive: true, force: true }) } catch { }
}
