import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import catalog from '@shared/wallpaperModelAssets.json'
import { wallpaperModelFiles } from '@shared/wallpaper'
import { wallpaperHostPresent } from '../src/main/services/wallpaperHost'
import { prepareWallpaperModel, serveWallpaperModel, validateWallpaperHost } from '../src/main/services/wallpaperModels'

const fixture = vi.hoisted(() => ({root:''}))
vi.mock('electron', () => ({app:{isPackaged:false,getAppPath:()=>fixture.root}}))
vi.mock('@shared/wallpaperModelAssets.json', async (importOriginal) => {
  const actual = await importOriginal<{ default: typeof catalog }>()
  const files = Object.keys(actual.default)
  return { default: Object.fromEntries(files.map(name => [name, {
    size: Buffer.byteLength(name), sha256: createHash('sha256').update(name).digest('hex')
  }])) }
})
const files = Object.keys(catalog)
let resources: string, models: string
beforeEach(async () => {
  fixture.root=await fs.mkdtemp(join(tmpdir(),'kl-offline-model-'))
  resources=join(fixture.root,'resources')
  models=join(resources,'wallpaper-models')
  await fs.mkdir(models,{recursive:true})
  await Promise.all(files.map(name=>fs.writeFile(join(models,name),name)))
})
afterEach(async () => {
  vi.unstubAllGlobals()
  await fs.rm(fixture.root,{recursive:true,force:true})
})

it('opens every offline model and runtime with no user-data cache or network', async () => {
  expect(files.filter(name => name.endsWith('.onnx')).sort()).toEqual(['fill-cpu.onnx', 'subject-int8.onnx'])
  const network=vi.fn(()=>{throw Error('unexpected network access')})
  vi.stubGlobal('fetch',network)
  for(const task of ['subject','fill'] as const) {
    for(const gpu of [false,true]) await prepareWallpaperModel(task,gpu)
  }
  await validateWallpaperHost(resources)
  for(const file of files) {
    const response=await serveWallpaperModel(file)
    expect(response.ok).toBe(true)
    expect(await response.text()).toBe(file)
  }
  expect(network).not.toHaveBeenCalled()
  expect(await fs.readdir(fixture.root)).toEqual(['resources'])
})

it('uses the same INT8 fill weights on both backends when upgrading an existing host', async () => {
  await fs.writeFile(join(models, 'fill-gpu.onnx'), 'old FP16 model')
  expect(await wallpaperHostPresent(resources)).toBe(true)
  await validateWallpaperHost(resources)
  for (const gpu of [true, false]) await prepareWallpaperModel('fill', gpu)
  expect((await serveWallpaperModel('fill-gpu.onnx')).status).toBe(404)

  await fs.unlink(join(models, 'fill-cpu.onnx'))
  expect(await wallpaperHostPresent(resources)).toBe(false)
  for (const gpu of [true, false]) {
    await expect(prepareWallpaperModel('fill', gpu)).rejects.toThrow('完整安装包')
    await prepareWallpaperModel('subject', gpu)
  }
})

it('requires the INT8 subject file on both backends when the old FP32 file is present', async () => {
  await fs.rename(join(models, wallpaperModelFiles.subject), join(models, 'subject.onnx'))
  expect(await wallpaperHostPresent(resources)).toBe(false)
  expect((await serveWallpaperModel('subject.onnx')).status).toBe(404)
  for (const gpu of [false, true]) {
    await expect(prepareWallpaperModel('subject', gpu)).rejects.toThrow('完整安装包')
    await prepareWallpaperModel('fill', gpu)
  }
  await fs.writeFile(join(models, wallpaperModelFiles.subject), wallpaperModelFiles.subject)
  expect(await wallpaperHostPresent(resources)).toBe(true)
  for (const gpu of [false, true]) await prepareWallpaperModel('subject', gpu)
})

it('detects corruption after caching and recovers after repair', async () => {
  await validateWallpaperHost(resources)
  const name=wallpaperModelFiles.subject, file=join(models,name)
  await fs.writeFile(file,'x'.repeat(name.length))
  await fs.utimes(file,new Date(0),new Date(0))
  for (const gpu of [false, true]) await expect(prepareWallpaperModel('subject',gpu)).rejects.toThrow('完整安装包')
  expect((await serveWallpaperModel(name)).status).toBe(409)
  await prepareWallpaperModel('fill',false)
  await fs.writeFile(file,name)
  await validateWallpaperHost(resources)
})

it('checks only the selected backend during use and denies other resources', async () => {
  await fs.unlink(join(models,'ort-wasm-simd-threaded.asyncify.wasm'))
  await prepareWallpaperModel('subject',false)
  await expect(prepareWallpaperModel('subject',true)).rejects.toThrow('完整安装包')
  await expect(validateWallpaperHost(resources)).rejects.toThrow()
  expect((await serveWallpaperModel('../config.json')).status).toBe(404)
})
