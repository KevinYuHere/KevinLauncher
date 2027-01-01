import { copyFile, lstat, mkdir, readdir, readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { sha256File } from '../src/main/services/hash.ts'
import { join } from 'node:path'
import { convertTextNewlines } from './host-fingerprint.mjs'
import catalog from '../src/shared/wallpaperModelAssets.json' with { type: 'json' }

const licenses = ['Apache-2.0.txt', 'NOTICE.md', 'ONNX-Runtime-MIT.txt', 'ONNX-Runtime-ThirdPartyNotices.txt']
const hostFiles = new Set([...Object.keys(catalog), ...licenses.map(name => 'licenses/' + name)])

export function isWallpaperBuildInput(relativePath) {
  return relativePath === 'licenses' || hostFiles.has(relativePath)
}

export async function copyWallpaperHost(project, resources) {
  const source = join(project, 'resources', 'wallpaper-models')
  const target = join(resources, 'wallpaper-models')
  await mkdir(join(target, 'licenses'), { recursive: true })
  for (const file of hostFiles) await copyFile(join(source, file), join(target, file))
}

export function assertNoWallpaperHostInPayload(files) {
  for (const file of files) {
    const parts = file.toLowerCase().split(/[\\/]/)
    const name = parts.at(-1)
    if (parts.includes('wallpaper-models') || /\.onnx(?:\.|$)/.test(name) || Object.hasOwn(catalog, name)) {
      throw Error('固定的壁纸模型或运行组件进入应用更新载荷：' + file)
    }
  }
}

/**
 * Build the exact inventory JSON returned by `verifyWallpaperHost`, optionally
 * with every fixed license text in one consistent newline state. Model entries
 * arrive already measured, so neither the raw check nor its variants re-read or
 * re-hash the large ONNX/runtime binaries.
 *
 * @param {{ models: [string, number, string][], licenses: { name: string, bytes: Buffer }[] }} snapshot
 * @param {'lf' | 'crlf' | null} ending
 */
export function wallpaperInventoryJson({ models, licenses: licenseEntries }, ending = null) {
  const entries = licenseEntries.map(({ name, bytes }) => {
    const content = ending === null ? bytes : convertTextNewlines(bytes, ending)
    return ['licenses/' + name, content.length, createHash('sha256').update(content).digest('hex')]
  })
  return JSON.stringify([...models, ...entries])
}

/**
 * Verify the immutable host resources once and return both the exact raw
 * inventory string and the measured model/license inputs needed to derive
 * bounded newline variants.
 */
export async function getWallpaperHostInventory(resources) {
  const folder=join(resources,'wallpaper-models')
  if(!(await lstat(folder)).isDirectory()) throw Error('壁纸资源目录无效')
  const names=(await readdir(folder)).sort()
  const expected=[...Object.keys(catalog),'licenses'].sort()
  if(JSON.stringify(names)!==JSON.stringify(expected)) throw Error('壁纸资源目录内容与锁定清单不一致')
  const models=[]
  for(const [name,spec] of Object.entries(catalog).sort(([a],[b])=>a<b?-1:1)) {
    const filename=join(folder,name), st=await lstat(filename)
    if(!st.isFile()||st.size!==spec.size) throw Error('内置资源大小不符：'+name)
    const hash=await sha256File(filename)
    if(hash!==spec.sha256)throw Error('内置资源校验不符：'+name)
    models.push([name,spec.size,hash])
  }
  const licenseDir = join(folder, 'licenses')
  if (!(await lstat(licenseDir)).isDirectory()) throw Error('缺少内置资源许可证')
  const entries = await readdir(licenseDir, { withFileTypes: true })
  if (entries.length !== licenses.length || entries.some(entry => !entry.isFile() || !licenses.includes(entry.name))) {
    throw Error('内置资源许可证与清单不一致')
  }
  const licenseEntries=[]
  for (const name of licenses) {
    const bytes=await readFile(join(licenseDir,name))
    if(!bytes.length)throw Error('许可证为空：'+name)
    licenseEntries.push({ name, bytes })
  }
  const snapshot = { models, licenses: licenseEntries }
  return { ...snapshot, inventory: wallpaperInventoryJson(snapshot) }
}

/** Fingerprint only the immutable host resources, independent of the application version. */
export async function verifyWallpaperHost(resources) {
  return (await getWallpaperHostInventory(resources)).inventory
}
