import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, cp, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { STABLE_VERSION } from '../src/main/services/appUpdateManifest.ts'
import { buildWindowsInstaller } from './build-windows-installer.mjs'
import { isWallpaperBuildInput } from './verify-wallpaper-host.mjs'

const betaPattern = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)-beta\.[1-9]\d*$/
const sourceDirectories = ['scripts', 'src', 'resources', 'shell', 'tests', 'theme-sdk']
const buildConfigs = ['electron-builder.yml', 'electron.vite.config.ts', 'vitest.config.ts']
// The isolated suite reads the authoritative release workflows in its pipeline tests.
const workflowFixtures = ['.github/workflows/release.yml', '.github/workflows/publish-beta.yml']
const excludedInputs = /^(?:\.env(?:\.|$)|\.git$|\.DS_Store$|node_modules$|__pycache__$)|\.(?:local|log)$/i

function compareCoreVersions(a, b) {
  const left = a.split('-')[0].split('.').map(part => BigInt(part))
  const right = b.split('-')[0].split('.').map(part => BigInt(part))
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const x = left[index] ?? 0n
    const y = right[index] ?? 0n
    if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

export function betaPackageMetadata(manifest, lock, requested) {
  const version = manifest.version
  if (!STABLE_VERSION.test(version) || version !== lock.version || version !== lock.packages?.['']?.version) {
    throw new Error('package.json 和 package-lock.json 必须使用同一正式版本号')
  }
  const nextCore = version.split('.').map(part => BigInt(part))
  nextCore[2] += 1n
  const next = nextCore.map(String).join('.')
  const beta = requested ?? next + '-beta.1'
  if (!betaPattern.test(beta)) {
    throw new Error('Beta 版本号必须使用 x.y.z-beta.n 格式，例如 ' + version + '-beta.1 或 ' + next + '-beta.1')
  }
  // An in-tree stable target may still be unpublished, so an explicit Beta of
  // that same core is valid; only a strictly older core is rejected.
  if (compareCoreVersions(beta, version) < 0) {
    throw new Error('Beta 版本号的主版本不能低于 ' + version + '，例如 ' + version + '-beta.1 或 ' + next + '-beta.1')
  }
  return [
    { ...manifest, version: beta },
    { ...lock, version: beta, packages: { ...lock.packages, '': { ...lock.packages[''], version: beta } } }
  ]
}

export async function copyBetaBuildInputs(root, source) {
  await mkdir(source)
  for (const directory of sourceDirectories) {
    await cp(join(root, directory), join(source, directory), {
      recursive: true,
      filter: async path => {
        if (excludedInputs.test(basename(path)) || path === join(root, 'scripts', 'verify.ps1')) return false
        const relativePath = relative(root, path).split(sep).join('/')
        const models = 'resources/wallpaper-models/'
        if (relativePath.startsWith(models) && !isWallpaperBuildInput(relativePath.slice(models.length))) return false
        if ((await lstat(path)).isSymbolicLink()) throw new Error('Beta 构建输入不能为符号链接：' + path)
        return true
      }
    })
  }
  const rootFiles = await readdir(root)
  const configs = buildConfigs.concat(rootFiles.filter(file => /^tsconfig(?:\.[\w-]+)*\.json$/.test(file)))
  if (rootFiles.includes('theme-policy.json')) configs.push('theme-policy.json')
  for (const file of configs.concat(workflowFixtures)) {
    const from = join(root, file)
    if (!(await lstat(from)).isFile()) throw new Error('Beta 构建输入必须是普通文件：' + file)
    const target = join(source, file)
    await mkdir(dirname(target), { recursive: true })
    await copyFile(from, target)
  }
}

/**
 * Move a build artifact, falling back to a copy when the source is on another volume.
 * `renamePath` is injectable so the fallback can be exercised without a second volume.
 */
export async function moveArtifact(from, to, renamePath = rename) {
  try {
    await renamePath(from, to)
  } catch (error) {
    if (error.code !== 'EXDEV') throw error
    await cp(from, to, { recursive: true, force: true })
    await rm(from, { recursive: true, force: true, maxRetries: 3 })
  }
}

async function main() {
  if (process.platform !== 'win32') throw new Error('本地 Beta 安装包须在 Windows 上构建')
  const { values } = parseArgs({ options: {
    version: { type: 'string' }, 'keep-unpacked': { type: 'boolean' }, 'build-only': { type: 'boolean' }
  } })
  const root = resolve(import.meta.dirname, '..')
  const [manifest, lock] = await Promise.all(['package.json', 'package-lock.json'].map(async file =>
    JSON.parse(await readFile(join(root, file), 'utf8'))))
  const [betaManifest, betaLock] = betaPackageMetadata(manifest, lock, values.version)

  const output = await mkdtemp(join(root, 'release-beta-'))
  // The workspace root can carry an inherited low mandatory label (for example
  // from a sandbox profile). Every file created below it then runs at low
  // integrity, and native tools copied for the isolated build cannot write to
  // the normal temp directory. Stage the disposable source in the host temp
  // directory so tests and packaged native tools keep their normal integrity.
  const staging = await mkdtemp(join(tmpdir(), 'kevin-launcher-beta-'))
  const source = join(staging, 'source')
  const modules = join(source, 'node_modules')
  let installer
  try {
    await copyBetaBuildInputs(root, source)
    for (const [file, content] of [['package.json', betaManifest], ['package-lock.json', betaLock]]) {
      await writeFile(join(source, file), JSON.stringify(content, null, 2) + '\n')
    }
    await cp(join(root, 'node_modules'), modules, { recursive: true })
    if (values['build-only']) {
      // Hosted acceptance skips the duplicate full suite only after the exact
      // main push CI succeeded; the real package and its verifier still run.
      console.log('--build-only：仅限已通过精确 main push CI 的托管验收，跳过重复的 typecheck 与测试')
    } else {
      for (const command of ['npm.cmd run typecheck', 'npm.cmd test']) {
        execFileSync('cmd.exe', ['/d', '/s', '/c', command], { cwd: source, stdio: 'inherit' })
      }
    }
    const build = buildWindowsInstaller(source)
    const filename = basename(build.installer)
    const sha = createHash('sha256')
    for await (const chunk of createReadStream(build.installer)) sha.update(chunk)
    if (values['keep-unpacked']) await moveArtifact(build.unpacked, join(output, 'win-unpacked'))
    const verification = {
      version: betaManifest.version, installer: filename, ...build.modes,
      size: (await stat(build.installer)).size, sha256: sha.digest('hex')
    }
    installer = join(output, filename)
    await moveArtifact(build.installer, installer)
    await writeFile(join(output, 'beta-verification.json'), JSON.stringify(verification, null, 2) + '\n')
  } catch (error) {
    if (installer) await rm(installer, { force: true })
    throw error
  } finally {
    await rm(staging, { recursive: true, force: true, maxRetries: 3 })
  }
  console.log(installer)
}

if (import.meta.main) await main()
