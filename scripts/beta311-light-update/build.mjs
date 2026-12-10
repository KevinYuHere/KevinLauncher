import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * Build the one-off 3.1.1-beta.2 compatibility bridge.
 *
 * The bridge is deliberately generated from two frozen references:
 *   - the exact local beta.2 win-unpacked installer tree (LF host text);
 *   - the official frozen 3.1.1 tree / its published compatibility descriptor
 *     (CRLF host text).
 * The generated table embeds every installed host/app hash plus the frozen
 * project source inputs that scripts/afterPack.js includes in hostSha256. The
 * executable can therefore recompute both e2d0108e... and 088525b4... from the
 * user's installed files without downloading anything.
 *
 * Inputs are explicit so the build is reproducible on any machine:
 *   KL_BETA311_LOCAL_UNPACKED    frozen local beta.2 win-unpacked tree
 *   KL_BETA311_LOCAL_INSTALLER   matching installer EXE (SHA-256 pinned below)
 *   KL_BETA311_PUBLIC_TREE       frozen public 3.1.1 win-unpacked tree
 *   KL_BETA311_PUBLIC_MANIFEST   published 3.1.1 update-manifest.json
 *   KL_BETA311_FROZEN_PROJECT    frozen project snapshot for afterPack inputs
 *   KL_BETA311_LOCAL_VERIFICATION  optional; defaults to beta-verification.json
 *                                  next to the installer
 *
 * Artifacts go to a per-user OS temp directory by default. Override with
 * KL_BETA311_OUT or --out <directory>; no output is written into the input
 * trees or the repository.
 */

const here = import.meta.dirname
const repo = path.resolve(here, '..', '..')
const defaultOut = path.join(os.tmpdir(), 'kl-beta311-light-update')

function requiredPath(name, label) {
  const value = process.env[name]
  assert(value && value.trim() !== '', `缺少环境变量 ${name}：${label}`)
  return path.resolve(value)
}

const localBeta = requiredPath('KL_BETA311_LOCAL_UNPACKED', '冻结本地 3.1.1-beta.2 win-unpacked')
const localInstaller = requiredPath('KL_BETA311_LOCAL_INSTALLER', '匹配的 3.1.1-beta.2 安装程序')
const localVerification = process.env.KL_BETA311_LOCAL_VERIFICATION
  ? path.resolve(process.env.KL_BETA311_LOCAL_VERIFICATION)
  : path.join(path.dirname(localInstaller), 'beta-verification.json')
const publicTree = requiredPath('KL_BETA311_PUBLIC_TREE', '冻结公开 3.1.1 win-unpacked')
const publicManifestPath = requiredPath('KL_BETA311_PUBLIC_MANIFEST', '公开 3.1.1 update-manifest.json')
const frozenProject = requiredPath('KL_BETA311_FROZEN_PROJECT', '冻结项目快照')

const VERSION = '3.1.1-beta.2'
const PUBLIC_VERSION = '3.1.1'
const SOURCE_DESCRIPTOR =
  '{"shellProtocol":2,"installProtocol":3,"dataSchema":1,"hostSha256":"e2d0108ee1061218c65a2a9eb7c8fad855c915e5194ba64a475c6b9c13ff9cb2"}'
const PUBLIC_DESCRIPTOR =
  '{"shellProtocol":2,"installProtocol":3,"dataSchema":1,"hostSha256":"088525b4932ea477358567032534dd4316301e3bd1953dc64c57733d78d795c4"}'
const SOURCE_HOST = 'e2d0108ee1061218c65a2a9eb7c8fad855c915e5194ba64a475c6b9c13ff9cb2'
const PUBLIC_HOST = '088525b4932ea477358567032534dd4316301e3bd1953dc64c57733d78d795c4'
const RUNTIME = {
  relative: 'KevinLauncherRuntime.exe',
  size: 246302208,
  sha256: 'b0e5a4c493525aee170d606a2853bc2e4d2d2ee80f123332f75dc76a7ae7c521',
  productVersion: '44.7.0'
}
const ENTRY = {
  relative: 'KevinLauncher.exe',
  size: 47104,
  localSha256: 'af576e462e3c1bd29da19d9f4951070f8346b837beb16f809c49dd633f03ff5a',
  publicSha256: '8d5611969fe1a5ba26b813f0af6638678403456f33e9d800186bf122fc15fa6d'
}
const APP = {
  files: 57,
  directories: 7,
  bytes: 4642680,
  treeSha256: '3705d76def58f82e74469ba46891e281908ffbe4e2081b8b8704dfc9db76c176'
}
const INSTALLER = {
  size: 197368838,
  sha256: '1f823ff24cf46945918ebafb27f2f71ec080212fb5250423bfe3e85c62639c09'
}
const TEST_MARKER = '.beta311-bridge-test.json'
const TEST_MARKER_JSON = '{"schema":1,"purpose":"beta311-light-update-test"}'
const TEST_PREFIX = 'beta311-bridge-test-'

const SHELL_FILES = [
  {
    relative: 'app/package.json', localSize: 198,
    localSha256: 'd1abd79581c5bdb432492337718afc99f836689c9b2f53824345da11a44734f8',
    publicSize: 205, publicSha256: '9dbb4fd118428c53cf373b598bf863165780d8b7bf60d4d62c6dd8564690026f'
  },
  {
    relative: 'app/loader.js', localSize: 6235,
    localSha256: '2f88e03e1133ee0e297abb5f11209f422e7203ff318b6f59a73f35c9510f27f3',
    publicSize: 6390, publicSha256: '31738d551c9b5605ffae58465230a91e137b26666a171eeafe01e32e64a16d78'
  },
  {
    relative: 'app/out/main/index.js', localSize: 353,
    localSha256: '4179fb604b3a5ecbd3f43a474be4b39fa04eb9aeaccf450c058efd8340e6a9ed',
    publicSize: 358, publicSha256: 'a3e118f529fb051a8f3a2f2c06e0b0f3ace23cef1c76ce2c180cda7d9b2f76df'
  }
]
const LICENSE_FILES = [
  {
    relative: 'wallpaper-models/licenses/Apache-2.0.txt', localSize: 11358,
    localSha256: 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30',
    publicSize: 11560, publicSha256: '3ddf9be5c28fe27dad143a5dc76eea25222ad1dd68934a047064e56ed2fa40c5'
  },
  {
    relative: 'wallpaper-models/licenses/NOTICE.md', localSize: 1331,
    localSha256: '88b88d4a9bceff5c57af447ad399a81fcdc19350f67593e7f34468196d31cfdf',
    publicSize: 1342, publicSha256: 'b25ebf768fcb91bbfbbb5cd614f9ae9a1122ee0975310e4a23f536b6222eb044'
  },
  {
    relative: 'wallpaper-models/licenses/ONNX-Runtime-MIT.txt', localSize: 1073,
    localSha256: '2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c',
    publicSize: 1094, publicSha256: 'c250d6278f0b47a6439fb7592b08b58a55eb9f535aa49a1db63211c3f982b674'
  },
  {
    relative: 'wallpaper-models/licenses/ONNX-Runtime-ThirdPartyNotices.txt', localSize: 338088,
    localSha256: '143764b952fdb1a7c69ce653bfba74a7744d6a8a573bfb73e235fba356c83de3',
    publicSize: 344457, publicSha256: 'c53a76501ef60db6f865f20599f220761201ac4057683acefdab37d861b86622'
  }
]
const BINARY_FILES = [
  { relative: 'hpatchz.exe', size: 515072, sha256: '9703c694b5955c576d9f0e26e98b60941f0bbb53b382b1f1988d75d461e580cb' },
  { relative: 'icon.ico', size: 30522, sha256: '265c3bfe4b6f43614b67780fffd6e2213edf88256558f2acfc78c7be27f1d6c7' },
  { relative: 'icon.png', size: 125922, sha256: '48a2b523db28943e73e4714964555f36aac22c9c100fa09f7c8eb8acd51e3411' },
  { relative: 'wallpaper-models/fill-cpu.onnx', size: 62074990, sha256: 'cab19978adc306622fe37ef60d4a52103b99c98141d499c2a2366a7ed1255dbe' },
  { relative: 'wallpaper-models/ort-wasm-simd-threaded.asyncify.mjs', size: 53457, sha256: '59cf781530e1a16df2a291d78798e3ec1152467edaec402d6f9599d85047c302' },
  { relative: 'wallpaper-models/ort-wasm-simd-threaded.asyncify.wasm', size: 28747738, sha256: 'ca319e9539cd0f1e291cf56074760121eaf39650f5dbf84b6e52c07f4b2944ec' },
  { relative: 'wallpaper-models/ort-wasm-simd-threaded.mjs', size: 24738, sha256: '30ed0b5cd1182ede931fea448afb567d4dc705ec957af09f108a2be5f770dac3' },
  { relative: 'wallpaper-models/ort-wasm-simd-threaded.wasm', size: 14848852, sha256: '4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d' },
  { relative: 'wallpaper-models/ort.wasm.min.mjs', size: 53725, sha256: 'c21d9c326d453a4a61398270c804d5979e118540597cb0c07f7b3d64e6098234' },
  { relative: 'wallpaper-models/ort.webgpu.min.mjs', size: 70742, sha256: '329cd956772397a1aedd668e911195d39afefb182f6fc14aafa4f08ac8d8f379' },
  { relative: 'wallpaper-models/subject-int8.onnx', size: 44189478, sha256: '2cce998a97b89f3d3afadbebfb39fcc41d232d7f1d1aec8fff64c9e8efc2b73a' }
]
const SOURCE_FILES = [
  { relative: 'scripts/hoyo-archive/WindowsArchive.cs', size: 11058, sha256: '1cb9d45499494ba5d2078494e02a21d9e452883d8a35b291e47f6d1eeeceaaca' },
  { relative: 'scripts/hoyo-archive/long-path.manifest', size: 365, sha256: '3242062989f717f0f1846b13ad2082e37438d32bdc33903effeaecaa6cfb7382' },
  { relative: 'scripts/build-windows-archive.mjs', size: 1137, sha256: 'e0381cf0809dff88aea8af296f668882a40564852a05c811b14841e6a6204a80' },
  { relative: 'scripts/build-native-tools.mjs', size: 1945, sha256: 'a6ce12b388b495fa8657041b964336a30fc269ecaacbc88d10e7fbb2e18f779c' },
  { relative: 'scripts/kevin-hud/build.mjs', size: 2301, sha256: '1446b54ac46b2ce8fa035040e8cb8d86895d02068e7f27e0c956ca1a240127e1' },
  { relative: 'scripts/kevin-hud/KevinHud.cs', size: 63345, sha256: '862a81a310145354c08d3a086456d0ea0adae7204e9bf4998e0f0daa1b0e06f7' },
  { relative: 'scripts/build-windows-entry.mjs', size: 1576, sha256: '15ffb8451de11b46e2a66e6ca7378f87afc17f4de1b4134a2ab4c91f4b0c5132' },
  { relative: 'scripts/windows-entry/WindowsEntry.cs', size: 22230, sha256: '2f7c5283eba1db6da70adda4ea8ba7116cf97636e065ea4af14e75f24f0bfb39' },
  { relative: 'scripts/windows-entry/elevated.manifest', size: 605, sha256: '3926cb2df3db59bd01bb13488693e3015063070e24e8f691d53de545e7f57917' },
  { relative: 'src/shared/windowsLayout.json', size: 199, sha256: '4cd31ddd51f2fb637cd107a28a341ae647ba4b669d22ff047c69c0b3300f466f' },
  { relative: 'scripts/windows-executable.js', size: 3277, sha256: '5567ea79688a74f3f29995355d72f7f22d7f2cb51d16168b9de0f5fcd291bbc9' }
]

function fail(message) { throw new Error(message) }
function assert(condition, message) { if (!condition) fail(message) }
function read(file) { return fs.readFileSync(file) }
function stat(file) { return fs.statSync(file) }
function sha256(bytes) { return createHash('sha256').update(bytes).digest('hex') }
function sha256File(file) { return sha256(read(file)) }
function readText(file) { return read(file).toString('utf8') }
function assertFile(file, label = file) {
  const info = fs.lstatSync(file, { throwIfNoEntry: false })
  assert(info?.isFile() && !info.isSymbolicLink(), `缺少或不是普通文件：${label}`)
}
function assertDirectory(directory, label = directory) {
  const info = fs.lstatSync(directory, { throwIfNoEntry: false })
  assert(info?.isDirectory() && !info.isSymbolicLink(), `缺少或不是普通目录：${label}`)
}
function assertEqual(actual, expected, message) {
  if (actual !== expected) fail(`${message}\n  实际: ${actual}\n  预期: ${expected}`)
}
function assertHash(file, spec, label = spec.relative) {
  const info = stat(file)
  assertEqual(info.size, spec.size, `${label} 大小不符`)
  assertEqual(sha256File(file), spec.sha256, `${label} SHA-256 不符`)
}
function toCrlf(bytes) {
  const lf = bytes.toString('latin1').replace(/\r\n/g, '\n')
  return Buffer.from(lf.replace(/\n/g, '\r\n'), 'latin1')
}
function toLf(bytes) { return Buffer.from(bytes.toString('latin1').replace(/\r\n/g, '\n'), 'latin1') }
function assertLf(bytes, label) {
  assert(!bytes.includes(13), `${label} 不是冻结本地 LF 文本`)
}

function walkTree(base) {
  const files = []
  const directories = []
  function visit(directory) {
    const entries = fs.readdirSync(directory, { withFileTypes: true })
      .sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0)
    for (const entry of entries) {
      const full = path.join(directory, entry.name)
      const info = fs.lstatSync(full)
      assert(!info.isSymbolicLink(), `引用树含路径别名：${full}`)
      const relative = path.relative(base, full).split(path.sep).join('/')
      if (info.isDirectory()) {
        directories.push(relative)
        visit(full)
      } else if (info.isFile()) {
        const bytes = read(full)
        files.push({ relative, size: bytes.length, sha256: sha256(bytes) })
      } else {
        fail(`引用树含不支持的文件类型：${full}`)
      }
    }
  }
  visit(base)
  return { files, directories }
}

function appTreeDigest(files, directories) {
  const sortedFiles = files.slice().sort((left, right) => left.relative < right.relative ? -1 : left.relative > right.relative ? 1 : 0)
  const sortedDirectories = directories.slice().sort((left, right) => left < right ? -1 : left > right ? 1 : 0)
  const hash = createHash('sha256')
  for (const file of sortedFiles) hash.update(`${file.relative}\0${file.size}\0${file.sha256}\n`)
  for (const directory of sortedDirectories) hash.update(`D\0${directory}\n`)
  return hash.digest('hex')
}

function computeHostFingerprint(unpacked, sourceLineEnding, licenseLineEnding) {
  const resources = path.join(unpacked, 'resources')
  const hash = createHash('sha256')
  const add = bytes => hash.update(`${bytes.length}:`).update(bytes)
  for (const relative of ['app/package.json', 'app/loader.js', 'app/out/main/index.js', 'hpatchz.exe', 'icon.ico', 'icon.png']) {
    let bytes = read(path.join(resources, relative))
    if (relative.startsWith('app/') && sourceLineEnding === 'crlf') bytes = toCrlf(bytes)
    add(bytes)
  }
  for (const spec of SOURCE_FILES) {
    let bytes = read(path.join(frozenProject, spec.relative))
    if (sourceLineEnding === 'crlf') bytes = toCrlf(bytes)
    add(bytes)
  }
  const catalog = JSON.parse(readText(path.join(frozenProject, 'src/shared/wallpaperModelAssets.json')))
  const names = Object.keys(catalog).sort((left, right) => left < right ? -1 : left > right ? 1 : 0)
  const inventory = []
  for (const name of names) {
    const bytes = read(path.join(resources, 'wallpaper-models', name))
    inventory.push([name, bytes.length, sha256(bytes)])
  }
  for (const spec of LICENSE_FILES) {
    const file = path.join(resources, spec.relative)
    const bytes = read(file)
    if (licenseLineEnding === 'crlf') {
      const crlf = toCrlf(bytes)
      inventory.push(['licenses/' + path.basename(spec.relative), crlf.length, sha256(crlf)])
    } else {
      inventory.push(['licenses/' + path.basename(spec.relative), bytes.length, sha256(bytes)])
    }
  }
  hash.update('wallpaper-models\0').update(JSON.stringify(inventory))
  return hash.digest('hex')
}

function csString(value) {
  return '"' + value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t') + '"'
}

function generateManifest(appFiles, appDirectories, entryManifestLf) {
  const lines = []
  lines.push('// Generated by scripts/beta311-light-update/build.mjs. Do not edit.')
  lines.push('namespace KevinLauncher.Beta311Bridge')
  lines.push('{')
  lines.push('    internal static class VerifiedManifest')
  lines.push('    {')
  lines.push(`        internal const string Version = ${csString(VERSION)};`)
  lines.push(`        internal const string SourceCompatibilityJson = ${csString(SOURCE_DESCRIPTOR)};`)
  lines.push(`        internal const string CanonicalCompatibilityJson = ${csString(PUBLIC_DESCRIPTOR)};`)
  lines.push(`        internal const string SourceHostSha256 = ${csString(SOURCE_HOST)};`)
  lines.push(`        internal const string PublicHostSha256 = ${csString(PUBLIC_HOST)};`)
  lines.push(`        internal const string RuntimeRelativePath = ${csString(RUNTIME.relative)};`)
  lines.push(`        internal const long RuntimeSize = ${RUNTIME.size}L;`)
  lines.push(`        internal const string RuntimeSha256 = ${csString(RUNTIME.sha256)};`)
  lines.push(`        internal const string RuntimeProductVersion = ${csString(RUNTIME.productVersion)};`)
  lines.push(`        internal const string EntryRelativePath = ${csString(ENTRY.relative)};`)
  lines.push(`        internal const long EntrySize = ${ENTRY.size}L;`)
  lines.push(`        internal const string EntrySha256 = ${csString(ENTRY.localSha256)};`)
  lines.push(`        internal const string TestMarkerFileName = ${csString(TEST_MARKER)};`)
  lines.push(`        internal const string TestMarkerJson = ${csString(TEST_MARKER_JSON)};`)
  lines.push(`        internal const string TestDirectoryPrefix = ${csString(TEST_PREFIX)};`)
  lines.push(`        internal const string EntryManifestLf = ${csString(entryManifestLf)};`)
  lines.push('')
  lines.push('        internal static readonly FileSpec[] BinaryHostFiles = new FileSpec[]')
  lines.push('        {')
  for (const spec of BINARY_FILES) {
    lines.push(`            new FileSpec(${csString(spec.relative)}, ${spec.size}L, ${csString(spec.sha256)}),`)
  }
  lines.push('        };')
  lines.push('')
  lines.push('        internal static readonly TextSpec[] ShellTextFiles = new TextSpec[]')
  lines.push('        {')
  for (const spec of SHELL_FILES) {
    lines.push(`            new TextSpec(${csString(spec.relative)}, ${spec.localSize}L, ${csString(spec.localSha256)}, ${spec.publicSize}L, ${csString(spec.publicSha256)}),`)
  }
  lines.push('        };')
  lines.push('')
  lines.push('        internal static readonly TextSpec[] LicenseTextFiles = new TextSpec[]')
  lines.push('        {')
  for (const spec of LICENSE_FILES) {
    lines.push(`            new TextSpec(${csString(spec.relative)}, ${spec.localSize}L, ${csString(spec.localSha256)}, ${spec.publicSize}L, ${csString(spec.publicSha256)}),`)
  }
  lines.push('        };')
  lines.push('')
  lines.push('        internal static readonly SourceInput[] SourceInputs = new SourceInput[]')
  lines.push('        {')
  for (const spec of SOURCE_FILES) {
    const bytes = read(path.join(frozenProject, spec.relative))
    lines.push(`            new SourceInput(${csString(spec.relative)}, ${bytes.length}L, ${csString(sha256(bytes))}, ${csString(bytes.toString('base64'))}),`)
  }
  lines.push('        };')
  lines.push('')
  lines.push('        internal static readonly FileSpec[] AppFiles = new FileSpec[]')
  lines.push('        {')
  for (const file of appFiles) {
    lines.push(`            new FileSpec(${csString(file.relative)}, ${file.size}L, ${csString(file.sha256)}),`)
  }
  lines.push('        };')
  lines.push('')
  lines.push('        internal static readonly string[] AppDirectories = new string[]')
  lines.push('        {')
  for (const directory of appDirectories) lines.push(`            ${csString(directory)},`)
  lines.push('        };')
  lines.push('')
  const topLevel = [...BINARY_FILES
    .filter(spec => spec.relative.startsWith('wallpaper-models/'))
    .map(spec => spec.relative.substring('wallpaper-models/'.length)), 'licenses']
    .sort((left, right) => left < right ? -1 : left > right ? 1 : 0)
  lines.push('        internal static readonly string[] WallpaperTopLevelEntries = new string[]')
  lines.push('        {')
  for (const name of topLevel) lines.push(`            ${csString(name)},`)
  lines.push('        };')
  lines.push('')
  lines.push('        internal static readonly string[] LicenseFileNames = new string[]')
  lines.push('        {')
  for (const spec of LICENSE_FILES) lines.push(`            ${csString(path.basename(spec.relative))},`)
  lines.push('        };')
  lines.push('    }')
  lines.push('}')
  lines.push('')
  return lines.join('\n')
}

function parseArgs(argv) {
  let out = process.env.KL_BETA311_OUT
    ? path.resolve(process.env.KL_BETA311_OUT)
    : defaultOut
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] === '--out') {
      if (index + 1 >= argv.length) fail('--out 缺少目录')
      out = path.resolve(argv[++index])
    } else if (argv[index].startsWith('--out=')) {
      out = path.resolve(argv[index].substring('--out='.length))
    } else {
      fail(`无法识别参数：${argv[index]}`)
    }
  }
  return { out }
}

function contains(base, candidate) {
  const relative = path.relative(base, candidate)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

const options = parseArgs(process.argv.slice(2))
for (const [label, input] of [
  ['本地 beta.2 win-unpacked', localBeta],
  ['公开 3.1.1 冻结树', publicTree],
  ['冻结项目源', frozenProject]
]) {
  assert(!contains(input, options.out), `输出目录不能位于${label}内：${options.out}`)
}

const localResources = path.join(localBeta, 'resources')
const publicResources = path.join(publicTree, 'resources')
const appDirectory = path.join(localResources, `app-${VERSION}`)

assertDirectory(localBeta, '本地 beta.2 win-unpacked')
assertDirectory(publicTree, '公开 3.1.1 冻结树')
assertDirectory(frozenProject, '冻结项目源')
assertFile(path.join(localResources, 'app-version.txt'), '本地版本指针')
assertFile(path.join(localResources, 'release-compatibility.json'), '本地兼容描述')
assertFile(path.join(publicResources, 'app-version.txt'), '公开版本指针')
assertFile(path.join(publicResources, 'release-compatibility.json'), '公开兼容描述')
assertFile(localInstaller, '本地 beta.2 安装程序')
assertFile(localVerification, '本地 beta.2 验证清单')
assertFile(publicManifestPath, '公开 3.1.1 更新清单')
assertFile(path.join(repo, 'scripts/windows-entry/elevated.manifest'), '现有 elevated.manifest')
assertFile(path.join(repo, 'resources/icon.ico'), '现有图标')

assertEqual(readText(path.join(localResources, 'app-version.txt')), VERSION, '本地版本指针不符')
assertEqual(readText(path.join(localResources, 'release-compatibility.json')), SOURCE_DESCRIPTOR, '本地兼容描述不符')
assertEqual(readText(path.join(publicResources, 'app-version.txt')), PUBLIC_VERSION, '公开版本指针不符')
assertEqual(readText(path.join(publicResources, 'release-compatibility.json')), PUBLIC_DESCRIPTOR, '公开兼容描述不符')
assertEqual(readText(path.join(repo, 'scripts/windows-entry/elevated.manifest'))
  .replace(/\r\n/g, '\n').trim(), readText(path.join(frozenProject, 'scripts/windows-entry/elevated.manifest'))
  .replace(/\r\n/g, '\n').trim(), '现有 elevated.manifest 与冻结源不符')
assertEqual(sha256File(path.join(repo, 'scripts/windows-entry/elevated.manifest')),
  '3926cb2df3db59bd01bb13488693e3015063070e24e8f691d53de545e7f57917', '现有 elevated.manifest 哈希不符')
assertEqual(sha256File(path.join(repo, 'resources/icon.ico')),
  '265c3bfe4b6f43614b67780fffd6e2213edf88256558f2acfc78c7be27f1d6c7', '现有 icon.ico 哈希不符')

const verification = JSON.parse(readText(localVerification))
assertEqual(verification.version, VERSION, '本地验证清单版本不符')
assertEqual(verification.installer, path.basename(localInstaller), '本地验证清单安装程序名不符')
assertEqual(verification.size, INSTALLER.size, '本地验证清单安装程序大小不符')
assertEqual(String(verification.sha256).toLowerCase(), INSTALLER.sha256, '本地验证清单安装程序哈希不符')
assertEqual(stat(localInstaller).size, INSTALLER.size, '本地安装程序大小不符')
assertEqual(sha256File(localInstaller), INSTALLER.sha256, '本地安装程序哈希不符')

const publicManifest = JSON.parse(readText(publicManifestPath))
assertEqual(publicManifest.version, PUBLIC_VERSION, '公开更新清单版本不符')
assertEqual(publicManifest.electron, RUNTIME.productVersion, '公开更新清单运行库版本不符')
assertEqual(publicManifest.compatibility?.hostSha256, PUBLIC_HOST, '公开更新清单宿主指纹不符')
assertEqual(publicManifest.compatibility?.shellProtocol, 2, '公开更新清单 shellProtocol 不符')
assertEqual(publicManifest.compatibility?.installProtocol, 3, '公开更新清单 installProtocol 不符')
assertEqual(publicManifest.compatibility?.dataSchema, 1, '公开更新清单 dataSchema 不符')

for (const spec of SHELL_FILES.concat(LICENSE_FILES)) {
  const localFile = path.join(localResources, spec.relative)
  const publicFile = path.join(publicResources, spec.relative)
  assertHash(localFile, { size: spec.localSize, sha256: spec.localSha256, relative: spec.relative }, `本地 ${spec.relative}`)
  assertHash(publicFile, { size: spec.publicSize, sha256: spec.publicSha256, relative: spec.relative }, `公开 ${spec.relative}`)
  const localBytes = read(localFile)
  assertLf(localBytes, spec.relative)
  assertEqual(sha256(toCrlf(localBytes)), spec.publicSha256, `${spec.relative} LF->CRLF 不等价公开宿主`)
}
for (const spec of BINARY_FILES) {
  const localFile = path.join(localResources, spec.relative)
  const publicFile = path.join(publicResources, spec.relative)
  assertHash(localFile, spec, `本地 ${spec.relative}`)
  assertHash(publicFile, spec, `公开 ${spec.relative}`)
  assert(read(localFile).equals(read(publicFile)), `${spec.relative} 本地与公开字节不同`)
}
assertEqual(stat(path.join(localBeta, RUNTIME.relative)).size, RUNTIME.size, '本地运行库大小不符')
assertEqual(stat(path.join(publicTree, RUNTIME.relative)).size, RUNTIME.size, '公开运行库大小不符')
assertEqual(sha256File(path.join(localBeta, RUNTIME.relative)), RUNTIME.sha256, '本地运行库哈希不符')
assertEqual(sha256File(path.join(publicTree, RUNTIME.relative)), RUNTIME.sha256, '公开运行库哈希不符')
assertEqual(stat(path.join(localBeta, ENTRY.relative)).size, ENTRY.size, '本地入口大小不符')
assertEqual(stat(path.join(publicTree, ENTRY.relative)).size, ENTRY.size, '公开入口大小不符')
assertEqual(sha256File(path.join(localBeta, ENTRY.relative)), ENTRY.localSha256, '本地入口哈希不符')
assertEqual(sha256File(path.join(publicTree, ENTRY.relative)), ENTRY.publicSha256, '公开入口哈希不符')

const app = walkTree(appDirectory)
assertEqual(app.files.length, APP.files, '应用包文件数不符')
assertEqual(app.directories.length, APP.directories, '应用包目录数不符')
assertEqual(app.files.reduce((sum, file) => sum + file.size, 0), APP.bytes, '应用包字节数不符')
assertEqual(appTreeDigest(app.files, app.directories), APP.treeSha256, '应用包树哈希不符')
assertEqual(JSON.parse(readText(path.join(appDirectory, 'package.json'))).version, VERSION, '应用包版本不符')
assertEqual(readText(path.join(appDirectory, 'release-compatibility.json')), SOURCE_DESCRIPTOR, '应用包兼容描述不符')

const localFingerprint = computeHostFingerprint(localBeta, 'lf', 'lf')
const publicFingerprint = computeHostFingerprint(publicTree, 'crlf', 'crlf')
assertEqual(localFingerprint, SOURCE_HOST, '本地完整宿主指纹重算不符')
assertEqual(publicFingerprint, PUBLIC_HOST, '公开完整宿主指纹重算不符')

for (const spec of SOURCE_FILES) {
  const bytes = read(path.join(frozenProject, spec.relative))
  assertEqual(bytes.length, spec.size, `${spec.relative} 大小不符`)
  assertEqual(sha256(bytes), spec.sha256, `${spec.relative} SHA-256 不符`)
}
const entryManifestLf = readText(path.join(frozenProject, 'scripts/windows-entry/elevated.manifest'))
  .replace(/\r\n/g, '\n').trim()
assert(entryManifestLf.includes('requireAdministrator'), '冻结入口清单缺少 requireAdministrator')

fs.mkdirSync(options.out, { recursive: true })
const temp = fs.mkdtempSync(path.join(options.out, '.build-'))
const csc = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
assertFile(csc, '.NET Framework csc.exe')
const manifestPath = path.join(temp, 'VerifiedManifest.g.cs')
const assemblyInfoPath = path.join(temp, 'AssemblyInfo.cs')
fs.writeFileSync(manifestPath, generateManifest(app.files, app.directories, entryManifestLf), 'utf8')
fs.writeFileSync(assemblyInfoPath, [
  'using System.Reflection;',
  '[assembly: AssemblyTitle("KevinLauncher 3.1.1-beta.2 轻量更新助手")]',
  '[assembly: AssemblyDescription("One-off CRLF compatibility translation for the exact local 3.1.1-beta.2 host")]',
  '[assembly: AssemblyProduct("KevinLauncher")]',
  '[assembly: AssemblyCompany("Kevin")]',
  '[assembly: AssemblyVersion("3.1.1.2")]',
  '[assembly: AssemblyFileVersion("3.1.1.2")]',
  '[assembly: AssemblyInformationalVersion("3.1.1-beta.2 bridge")]',
  ''
].join('\n'), 'utf8')

function compile(output, manifest, define) {
  const staged = path.join(temp, path.basename(output))
  const args = [
    '/nologo', '/optimize+', '/target:exe', '/platform:x64', '/codepage:65001',
    '/out:' + staged, '/win32manifest:' + manifest,
    '/win32icon:' + path.join(repo, 'resources/icon.ico'),
    ...(define ? ['/define:' + define] : []),
    path.join(here, 'Bridge.cs'), manifestPath, assemblyInfoPath
  ]
  execFileSync(csc, args, { stdio: 'inherit', windowsHide: true })
  fs.rmSync(output, { force: true })
  fs.renameSync(staged, output)
}

const productionName = 'KevinLauncher-3.1.1-beta.2轻量更新助手.exe'
const testName = 'KevinLauncher-Beta311Bridge-test-asInvoker.exe'
const production = path.join(options.out, productionName)
const testHarness = path.join(options.out, testName)
try {
  compile(production, path.join(repo, 'scripts/windows-entry/elevated.manifest'), null)
  compile(testHarness, path.join(here, 'test-asinvoker.manifest'), 'TEST_HARNESS')
  execFileSync(process.execPath, [path.join(repo, 'scripts/windows-executable.js'), production], { stdio: 'inherit' })
  execFileSync(process.execPath, [path.join(repo, 'scripts/windows-executable.js'), '--as-invoker', testHarness], { stdio: 'inherit' })

  const receipt = {
    generatedAt: new Date().toISOString(),
    version: VERSION,
    source: {
      localUnpacked: localBeta,
      localInstaller,
      localInstallerSize: INSTALLER.size,
      localInstallerSha256: INSTALLER.sha256,
      publicTree,
      publicManifest: publicManifestPath,
      frozenProject,
      sourceDescriptor: SOURCE_DESCRIPTOR,
      publicDescriptor: PUBLIC_DESCRIPTOR,
      localHostSha256: localFingerprint,
      publicHostSha256: publicFingerprint
    },
    appTree: {
      files: app.files.length,
      directories: app.directories.length,
      bytes: app.files.reduce((sum, file) => sum + file.size, 0),
      treeSha256: APP.treeSha256
    },
    outputs: {
      production: { name: productionName, size: stat(production).size, sha256: sha256File(production) },
      testHarness: { name: testName, size: stat(testHarness).size, sha256: sha256File(testHarness) }
    },
    network: 'none',
    note: 'The bridge verifies every installed host/app hash, recomputes both frozen host fingerprints, and only then atomically replaces resources/release-compatibility.json.'
  }
  fs.writeFileSync(path.join(options.out, 'build-receipt.json'), JSON.stringify(receipt, null, 2) + '\n', 'utf8')
  fs.writeFileSync(path.join(options.out, 'verified-manifest.json'), JSON.stringify({
    version: VERSION,
    localHostSha256: SOURCE_HOST,
    publicHostSha256: PUBLIC_HOST,
    shellFiles: SHELL_FILES,
    licenseFiles: LICENSE_FILES,
    binaryFiles: BINARY_FILES,
    runtime: RUNTIME,
    entry: ENTRY,
    appFiles: app.files,
    appDirectories: app.directories,
    sourceInputs: SOURCE_FILES
  }, null, 2) + '\n', 'utf8')
  fs.writeFileSync(path.join(options.out, 'sha256sums.txt'),
    `${sha256File(production)}  ${productionName}\n${sha256File(testHarness)}  ${testName}\n`, 'utf8')
  console.log('')
  console.log('artifact directory: ' + options.out)
  console.log('production: ' + productionName + '  ' + stat(production).size + ' bytes  ' + sha256File(production))
  console.log('test harness: ' + testName + '  ' + stat(testHarness).size + ' bytes  ' + sha256File(testHarness))
  console.log('host fingerprints: local=' + localFingerprint + ' public=' + publicFingerprint)
} finally {
  fs.rmSync(temp, { recursive: true, force: true })
}
