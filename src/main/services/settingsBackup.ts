import { promises as fs, type Stats } from 'fs'
import { basename, dirname, join, sep } from 'path'
import { loadJsonSafe, renameWithRetry, writeFileAtomic } from './atomicFile'
import { isMediaFilename, MEDIA_DIRECTORIES } from '@shared/mediaReferences'
import { isObject, normalizeLauncherConfig, type LauncherConfig } from './configValidation'
import { themeId, validateChoice } from '@shared/themeChoice'
import { isSemVerVersion } from '@shared/version'
import { mediaReferences } from './mediaFiles'
import { validateThemeModuleStore } from './themeModuleState'
import { log } from './logger'
import { isPlayTimeData } from './playTimeStats'
import { ENDFIELD_SYNC_DIRECTORY, isEndfieldSyncAppId, validateEndfieldSyncState } from '../gacha/endfieldSyncState'

const WORK_DIR = 'import-staging'
const JOURNAL = 'journal.json'
const ROOT_FILES = new Set(['config.json', 'playtime.json', 'auth.json', 'theme-choice.json', 'theme-modules.json'])
const MEDIA_DIRS = new Set<string>(MEDIA_DIRECTORIES)
const ENDFIELD_SYNC_PATH = join('gacha', ENDFIELD_SYNC_DIRECTORY)

interface ImportEntry {
  name: string
  existed: boolean
  incoming?: boolean
}

interface Journal {
  entries: ImportEntry[]
  complete: boolean
}

export class SettingsImportRecoveryError extends Error {}

/** File names this importer owns. Accepts native and archive (`/`) separators. */
export function isImportFile(name: string): boolean {
  const [directory, file, ...children] = name.split(/[\\/]/)
  if (!file) return ROOT_FILES.has(name.toLowerCase())
  if (directory.toLowerCase() === 'gacha' && file.toLowerCase() === ENDFIELD_SYNC_DIRECTORY) {
    const [leaf] = children
    return children.length === 1 && isMediaFilename(leaf) && /\.json$/i.test(leaf) &&
      isEndfieldSyncAppId(leaf.slice(0, -5))
  }
  if (children.length || !isMediaFilename(file)) return false
  if (directory.toLowerCase()==='theme-packs') return /^[a-z][a-z0-9.-]+\.kltheme$/.test(file) && !file.startsWith('official.')
  if (MEDIA_DIRS.has(directory.toLowerCase())) return true
  return directory.toLowerCase() === 'gacha' && /^[a-z0-9_-]+\.json$/i.test(file)
}

async function lstat(path: string): Promise<Stats | null> {
  return fs.lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
}

/** Verify that an archive cannot replace or follow a directory junction. */
async function destinationFile(root: string, name: string): Promise<Stats | null> {
  let dir = ''
  for (const segment of name.split(/[\\/]/).slice(0, -1)) {
    dir = join(dir, segment)
    const parent = await lstat(join(root, dir))
    if (parent && !parent.isDirectory()) throw new Error(`数据目录无效：${dir}`)
  }
  const existing = await lstat(join(root, name))
  if (existing && !existing.isFile()) throw new Error(`数据文件无法替换：${name}`)
  return existing
}

function validVersion(value: unknown, latest: number): boolean {
  return value === undefined ||
    (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= latest)
}

/** A V1 choice is archival data. Its shader keys lack the V2 parameter scope. */
function legacyThemeChoice(data: Record<string, unknown>): boolean {
  const oldParams = isObject(data.params) && Object.keys(data.params).some(k => /^[^/]+\/u_custom_/.test(k))
  if (!Object.hasOwn(data, 'effects') && !Object.hasOwn(data, 'transitions') && !oldParams) return false
  if (['scopes','click','hold','pageTransition','launchTransition'].some(k => Object.hasOwn(data,k)))
    throw new Error('备份混用了两个版本的主题选择')
  for (const key of ['effects','transitions']) if (data[key]!=null && !themeId(data[key]))
    throw new Error('旧版主题选择标识无效')
  if (data.params!==undefined && !isObject(data.params)) throw new Error('旧版主题参数格式无效')
  for (const [key,value] of Object.entries(data.params??{})) {
    const [owner,uniform,...extra]=key.split('/')
    if (!themeId(owner)||extra.length||!/^u_custom_\w{1,32}$/.test(uniform??'')||
      !(typeof value==='number' && Number.isFinite(value) && Math.abs(value)<=10000 ||
        typeof value==='string' && /^#[\da-f]{6}$/i.test(value))) throw new Error('旧版主题参数无效')
  }
  validateChoice({...data,params:{}})
  return true
}

function validateJson(name: string, data: unknown): void {
  if (!isObject(data)) throw new Error(`备份文件格式不正确：${name}`)
  let valid: boolean
  const store = name.toLowerCase()
  if (store === 'config.json') {
    normalizeLauncherConfig(data)
    return
  } else if (store === 'playtime.json') {
    valid = isPlayTimeData(data)
  } else if (store === 'auth.json') {
    valid = Object.values(data).every((value) => typeof value === 'string')
  } else if (store === 'theme-choice.json') {
    validateChoice(data)
    return
  } else if (store === 'theme-modules.json') {
    validateThemeModuleStore(data)
    return
  } else if (dirname(store) === ENDFIELD_SYNC_PATH) {
    validateEndfieldSyncState(data, basename(name).slice(0, -5))
    return
  } else {
    valid = validVersion(data.version, 1) && Array.isArray(data.records) && data.records.every(
      (record) => isObject(record) && typeof record.id === 'string' &&
        typeof record.time === 'string' && typeof record.gachaType === 'string'
    )
  }
  if (!valid) throw new Error(`备份文件格式或版本不受支持：${name}`)
}

/** A backup may include old ephemeral files. Read only the persisted stores and media. */
async function readOwnedFiles(extracted: string, strict: boolean): Promise<Map<string, string>> {
  const files = new Map<string, string>()
  const add = (name: string): void => {
    const key = name.toLowerCase()
    if (files.has(key)) throw new Error(`备份存在重复文件：${name}`)
    files.set(key, name)
  }
  async function readDirectory(directory: string): Promise<void> {
    for (const entry of await fs.readdir(join(extracted, directory), { withFileTypes: true })) {
      const name = join(directory, entry.name)
      if (name.toLowerCase() === ENDFIELD_SYNC_PATH) {
        if (!entry.isDirectory()) throw new Error(`备份目录无效：${name}`)
        await readDirectory(name)
      } else if (entry.isFile() && entry.name.endsWith('.tmp')) {
        continue
      } else if (isImportFile(name)) {
        if (!entry.isFile()) throw new Error(`备份文件无效：${name}`)
        add(name)
      } else if (strict && !(entry.isFile() && entry.name.includes('.corrupt'))) {
        throw new Error(`备份路径无效：${name}`)
      }
    }
  }
  for (const entry of await fs.readdir(extracted, { withFileTypes: true })) {
    const rootName = entry.name.toLowerCase()
    if (ROOT_FILES.has(rootName)) {
      if (!entry.isFile()) throw new Error(`备份文件无效：${entry.name}`)
      add(entry.name)
    } else if (MEDIA_DIRS.has(rootName) || rootName === 'theme-packs' || rootName === 'gacha') {
      if (!entry.isDirectory()) throw new Error(`备份目录无效：${entry.name}`)
      await readDirectory(entry.name)
    }
  }
  if (strict && !files.has('config.json')) throw new Error('备份缺少 config.json')
  return files
}

export async function verifySnapshot(root: string): Promise<void> {
  const files = await readOwnedFiles(root, true)
  await validateFiles(root, files)
}

/** Identify a genuinely fresh profile even when Chromium initialized its caches. */
export async function hasPersistedSettings(root: string): Promise<boolean> {
  const entries = await fs.readdir(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return []
  })
  return entries.some((name) => {
    const key = name.toLowerCase()
    return ROOT_FILES.has(key) || MEDIA_DIRS.has(key) || key === 'gacha' || key==='theme-packs' || key.startsWith('config.json.corrupt')
  })
}

async function validateFiles(root: string, files: Map<string, string>): Promise<Set<string>> {
  const archived = new Set<string>()
  let config: LauncherConfig | undefined
  for (const [key, name] of files) {
    if (key.startsWith('theme-packs'+sep)) {
      const [{readThemeArchive},{compileTheme,safeThemePath},{currentAppVersion}]=await Promise.all([
        import('./settingsBackupArchive'),import('./themePackage'),import('./appVersion')])
      const entries=await readThemeArchive(join(root,name))
      const manifestBytes=entries.get('manifest.json')
      if(!manifestBytes) throw new Error('备份的扩展包缺少 manifest.json')
      const manifest:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(manifestBytes))
      if(!isObject(manifest)||!themeId(manifest.id)||name.split(sep).at(-1)!==manifest.id+'.kltheme'||manifest.id.startsWith('official.'))
        throw new Error('备份中的主题标识不匹配')
      if(manifest.schemaVersion===1) {
        if(!isSemVerVersion(manifest.version)||!isSemVerVersion(manifest.minLauncherVersion)||
           ![manifest.name,manifest.author,manifest.license].every(v=>typeof v==='string'&&v.trim())||
           !Array.isArray(manifest.capabilities)||![...entries.keys()].every(safeThemePath)) throw new Error('旧版扩展包的元数据或路径无效')
        archived.add(key)
      } else compileTheme(entries,currentAppVersion())
      continue
    }
    if (!ROOT_FILES.has(key) && !key.startsWith(`gacha${sep}`)) continue
    const result = await loadJsonSafe<unknown>(join(root, name))
    if (result.status !== 'ok') throw new Error(`无法读取备份文件：${name}`)
    if (key === 'config.json') config = normalizeLauncherConfig(result.value)
    else if(key==='theme-choice.json' && isObject(result.value) && legacyThemeChoice(result.value)) archived.add(key)
    else validateJson(name, result.value)
  }
  if (!config) throw new Error('备份缺少 config.json')
  for (const [dir, refs] of mediaReferences(config)) {
    for (const file of refs.values()) {
      if (!files.has(join(dir, file).toLowerCase())) throw new Error(`备份缺少引用的媒体：${dir}/${file}`)
    }
  }
  if(archived.size)log('备份包含旧版主题数据。原始文件可保存在备份中，导入时将跳过这些外观设置：'+[...archived].join('、'))
  return archived
}

export async function stageSettingsBackup(userData: string, stage: string, includeThemes = false): Promise<void> {
  const files = await readOwnedFiles(userData, true)
  await validateFiles(userData, files)
  for (const name of files.values()) {
    if (!includeThemes && name.toLowerCase().startsWith(`theme-packs${sep}`)) continue
    const target = join(stage, name)
    await fs.mkdir(dirname(target), { recursive: true })
    await fs.copyFile(join(userData, name), target)
  }
}

async function restorePrevious(userData: string, work: string, entries: ImportEntry[]): Promise<void> {
  const failures: string[] = []
  for (const { name, existed } of [...entries].reverse()) {
    try {
      const original = join(work, 'previous', name)
      const current = join(userData, name)
      if (existed ? await lstat(original) : !(await lstat(join(work, 'next', name)))) {
        await destinationFile(userData, name)
        if (existed) await renameWithRetry(original, current)
        else await fs.rm(current, { force: true })
      }
    } catch (error) {
      failures.push(name)
      log(`import: could not restore ${name} (${String(error)})`)
    }
  }
  if (failures.length) throw new SettingsImportRecoveryError(`部分文件暂时无法恢复：${failures.join('、')}`)
}

/** Complete rollback before any store loads on startup. */
export async function recoverSettingsImport(userData: string): Promise<void> {
  const work = join(userData, WORK_DIR)
  const directory = await lstat(work)
  if (!directory) return
  if (!directory.isDirectory()) throw new SettingsImportRecoveryError('导入恢复目录无效')
  const result = await loadJsonSafe<Journal>(join(work, JOURNAL))
  if (result.status === 'ok') {
    if (!result.value || typeof result.value.complete !== 'boolean' ||
      !Array.isArray(result.value.entries) || !result.value.entries.every(
        (entry) => entry && typeof entry.name === 'string' &&
        (isImportFile(entry.name) || entry.name.toLowerCase() === 'appearance-presets.json') &&
          typeof entry.existed === 'boolean' && (entry.incoming === undefined || typeof entry.incoming === 'boolean')
      )
    ) throw new SettingsImportRecoveryError('导入恢复记录无效')
    if (!result.value.complete) {
      log('import: restoring user data left by an interrupted import')
      await restorePrevious(userData, work, result.value.entries)
      await writeFileAtomic(join(work, JOURNAL), JSON.stringify({ ...result.value, complete: true }))
    }
  } else if (result.status !== 'missing') {
    throw new SettingsImportRecoveryError('导入恢复记录不可读')
  }
  await fs.rm(work, { recursive: true, force: true }).catch((error) => {
    log(`import: could not remove the completed recovery workspace (${String(error)})`)
  })
}

export async function restoreSettingsBackup(
  extracted: string,
  userData: string,
  reload: () => Promise<void>
): Promise<void> {
  const incoming = await readOwnedFiles(extracted, true)
  const archived = await validateFiles(extracted, incoming)
  await recoverSettingsImport(userData)
  const work = join(userData, WORK_DIR)
  await fs.mkdir(work)
  const entries: ImportEntry[] = []
  let started = false
  let keepJournal = false
  try {
    // Stage the entire archive on the destination volume before moving a live file.
    const current = await readOwnedFiles(userData, false)
    for (const [key, archiveName] of incoming) {
      if(archived.has(key)) continue
      const name = current.get(key) ?? archiveName
      const existing = await destinationFile(userData, name)
      const source = join(extracted, archiveName)
      const next = join(work, 'next', name)
      if (ROOT_FILES.has(name.toLowerCase()) || name.toLowerCase().startsWith(`gacha${sep}`)) {
        const result = await loadJsonSafe<unknown>(source)
        if (result.status !== 'ok') throw new Error(`无法读取备份文件：${name}`)
        await writeFileAtomic(next, JSON.stringify(result.value, null, 2))
      } else {
        await fs.mkdir(dirname(next), { recursive: true })
        await fs.copyFile(source, next)
      }
      entries.push({ name, existed: !!existing, incoming: true })
    }
    for (const [key, name] of current) {
      if (incoming.has(key) || key.startsWith(`theme-packs${sep}`)) continue
      await destinationFile(userData, name)
      entries.push({ name, existed: true, incoming: false })
    }
    await writeFileAtomic(join(work, JOURNAL), JSON.stringify({ entries, complete: false }))
    started = true
    for (const { name, existed, incoming } of entries) {
      const target = join(userData, name)
      await fs.mkdir(dirname(target), { recursive: true })
      if (existed) {
        const original = join(work, 'previous', name)
        await fs.mkdir(dirname(original), { recursive: true })
        await renameWithRetry(target, original)
      }
      if (incoming) await renameWithRetry(join(work, 'next', name), target)
    }
    await reload()
    await writeFileAtomic(join(work, JOURNAL), JSON.stringify({ entries, complete: true }))
  } catch (error) {
    if (started) {
      try {
        await restorePrevious(userData, work, entries)
        await writeFileAtomic(join(work, JOURNAL), JSON.stringify({ entries, complete: true }))
      } catch (rollbackError) {
        keepJournal = true
        if (rollbackError instanceof SettingsImportRecoveryError) throw rollbackError
        throw new SettingsImportRecoveryError(`无法记录导入恢复结果：${String(rollbackError)}`)
      }
      await reload().catch((reloadError) => {
        throw new SettingsImportRecoveryError(`已恢复原文件，重新载入失败：${String(reloadError)}`)
      })
    }
    throw error
  } finally {
    if (!keepJournal) await fs.rm(work, { recursive: true, force: true }).catch((error) => {
      log(`import: could not clean the import workspace (${String(error)})`)
    })
  }
}
