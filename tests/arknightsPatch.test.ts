import { describe, expect, it } from 'vitest'
import { promises as fs } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { createHash } from 'crypto'
import {
  applyVfsManifest,
  validateArknightsManifest,
  readDeleteList,
  stageStaticFiles,
  type PatchManifest
} from '../src/main/update/arknightsPatch'
import {
  akStageFiles, arknightsRecoveryPending, createArknightsCommit, finishArknightsCommit
} from '../src/main/update/arknightsCommit'

const md5 = (data: string): string => createHash('md5').update(data).digest('hex')

async function makeDirs(): Promise<{ root: string; gameDir: string; extractDir: string; stageDir: string }> {
  const root = await fs.mkdtemp(join(tmpdir(), 'kl-akpatch-'))
  const gameDir = join(root, 'game')
  const extractDir = join(root, 'extract')
  const stageDir = await akStageFiles(gameDir)
  const vfs = 'Arknights_Data/StreamingAssets/AB/Windows'
  await fs.mkdir(join(gameDir, ...vfs.split('/')), { recursive: true })
  await fs.mkdir(extractDir, { recursive: true })
  await fs.mkdir(stageDir, { recursive: true })
  return { root, gameDir, extractDir, stageDir }
}

describe('arknights delta patch', () => {
  it('uses root-relative names from the 79 to 80 manifest for both inputs and outputs', async () => {
    const {root, gameDir, extractDir, stageDir} = await makeDirs()
    try {
      const name = 'Arknights_Data/old.bundle'
      await fs.writeFile(join(gameDir, name), 'base')
      await fs.mkdir(join(extractDir, 'vfs_files/vfs_patch'), { recursive: true })
      await fs.writeFile(join(extractDir, 'vfs_files/vfs_patch/change'), '')
      await fs.writeFile(join(extractDir, 'whole.bin'), 'whole')
      await applyVfsManifest({ gameDir, stageDir, extractDir, manifest: { vfs_base_path: '', files: [
        {name: 'Arknights_Data/new.bundle', size: 4, md5: md5('base'), patch: [{base_file:name,base_md5:md5('base'),patch:'change'}]},
        {name: 'Arknights_Data/added.bundle', size: 5, md5: md5('whole'),local_path:'whole.bin'}
      ] } })
      expect(await fs.readFile(join(stageDir, 'Arknights_Data/new.bundle'),'utf8')).toBe('base')
      expect(await fs.readFile(join(stageDir, 'Arknights_Data/added.bundle'),'utf8')).toBe('whole')
      for (const invalid of ['', '../bad', '/absolute', '_kl_stage/files/x']) {
        expect(() => validateArknightsManifest({vfs_base_path:'',files:[{name:invalid,size:1}]})).toThrow()
      }
    } finally { await fs.rm(root, {recursive:true,force:true}) }
  })
  it('stages, patches, commits and applies the delete list', async () => {
    const { root, gameDir, extractDir, stageDir } = await makeDirs()
    const vfs = 'Arknights_Data/StreamingAssets/AB/Windows'

    // Existing base file in the game + a legacy file to be deleted.
    await fs.writeFile(join(gameDir, ...vfs.split('/'), 'a.ab'), 'BASE')
    await fs.writeFile(join(gameDir, 'old.bin'), 'old')

    // Extracted patch archive.
    await fs.mkdir(join(extractDir, 'vfs_files', 'vfs_patch', 'diff_78.0.0_77.0.0'), {
      recursive: true
    })
    await fs.writeFile(
      join(extractDir, 'vfs_files', 'vfs_patch', 'diff_78.0.0_77.0.0', 'a.ab_patch'),
      'DIFF'
    )
    await fs.mkdir(join(extractDir, 'vfs_files', 'files', ...vfs.split('/')), { recursive: true })
    await fs.writeFile(join(extractDir, 'vfs_files', 'files', ...vfs.split('/'), 'new.ab'), 'NEW')
    await fs.writeFile(join(extractDir, 'Arknights.exe'), 'EXE')
    const newConfig = 'VERSION78'
    await fs.writeFile(join(extractDir, 'config.ini'), newConfig)
    await fs.writeFile(join(extractDir, 'patch.json'), '{}')
    await fs.writeFile(join(extractDir, 'delete_files.txt'), 'old.bin\n')

    const manifest: PatchManifest = {
      version: '78.0.0',
      vfs_base_path: vfs,
      files: [
        {
          name: 'a.ab',
          md5: md5('PATCHED'),
          size: 7,
          patch: [{ base_file: 'a.ab', base_md5: md5('BASE'), patch: 'diff_78.0.0_77.0.0/a.ab_patch' }]
        },
        {
          name: 'new.ab',
          md5: md5('NEW'),
          size: 3,
          local_path: `vfs_files/files/${vfs}/new.ab`
        }
      ]
    }

    await stageStaticFiles(extractDir, stageDir)
    await applyVfsManifest({
      extractDir,
      gameDir,
      stageDir,
      manifest,
      applyPatch: async (_base, _diff, out) => fs.writeFile(out, 'PATCHED')
    })
    // Still untouched on disk until the commit.
    expect(await fs.readFile(join(gameDir, ...vfs.split('/'), 'a.ab'), 'utf8')).toBe('BASE')

    await createArknightsCommit(gameDir, '78.0.0', await readDeleteList(extractDir))
    await finishArknightsCommit(gameDir)

    expect(await fs.readFile(join(gameDir, ...vfs.split('/'), 'a.ab'), 'utf8')).toBe('PATCHED')
    expect(await fs.readFile(join(gameDir, ...vfs.split('/'), 'new.ab'), 'utf8')).toBe('NEW')
    expect(await fs.readFile(join(gameDir, 'Arknights.exe'), 'utf8')).toBe('EXE')
    expect(await fs.readFile(join(gameDir, 'config.ini'), 'utf8')).toBe(newConfig)
    await expect(fs.access(join(gameDir, 'old.bin'))).rejects.toBeTruthy()
    await fs.rm(root, { recursive: true, force: true })
  })

  it('keeps the game untouched when a base file is missing', async () => {
    const { root, gameDir, extractDir, stageDir } = await makeDirs()
    const manifest: PatchManifest = {
      vfs_base_path: 'Arknights_Data/StreamingAssets/AB/Windows',
      files: [
        {
          name: 'missing.ab',
          size: 1,
          patch: [
            { base_file: 'missing.ab', base_md5: md5('x'), patch: 'diff/x.ab_patch' }
          ]
        }
      ]
    }
    await expect(
      applyVfsManifest({
        extractDir,
        gameDir,
        stageDir,
        manifest,
        applyPatch: async () => undefined
      })
    ).rejects.toThrow()
    // Nothing was written to the game directory.
    expect(await fs.readdir(join(gameDir, 'Arknights_Data', 'StreamingAssets', 'AB', 'Windows'))).toEqual([])
    await fs.rm(root, { recursive: true, force: true })
  })

  it('resumes an interrupted commit using staged outputs and updates the version marker last', async () => {
    const { root, gameDir, stageDir } = await makeDirs()
    try {
      await fs.writeFile(join(gameDir, 'config.ini'), 'old version')
      await fs.writeFile(join(gameDir, 'first.bin'), 'old content')
      await fs.mkdir(join(gameDir, 'second.bin'))
      await fs.writeFile(join(stageDir, 'first.bin'), 'updated content')
      await fs.writeFile(join(stageDir, 'second.bin'), 'staged content')
      await fs.writeFile(join(stageDir, 'config.ini'), 'new version')
      await createArknightsCommit(gameDir, '78.0.0', [])
      await expect(finishArknightsCommit(gameDir)).rejects.toThrow()
      expect(await arknightsRecoveryPending(gameDir)).toBe(true)
      expect(await fs.readFile(join(gameDir, 'first.bin'), 'utf8')).toBe('updated content')
      expect(await fs.readFile(join(gameDir, 'config.ini'), 'utf8')).toBe('old version')
      await fs.rmdir(join(gameDir, 'second.bin'))
      await finishArknightsCommit(gameDir)
      expect(await fs.readFile(join(gameDir, 'second.bin'), 'utf8')).toBe('staged content')
      expect(await fs.readFile(join(gameDir, 'config.ini'), 'utf8')).toBe('new version')
      expect(await arknightsRecoveryPending(gameDir)).toBe(false)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('validates a replacement again when interrupted between rename and checkpoint', async () => {
    const { root, gameDir, stageDir } = await makeDirs()
    try {
      await fs.writeFile(join(stageDir, 'file.bin'), 'prepared')
      await fs.writeFile(join(stageDir, 'config.ini'), 'new marker')
      await createArknightsCommit(gameDir, '1.2.3', [])
      await fs.rename(join(stageDir, 'file.bin'), join(gameDir, 'file.bin'))
      const pause = new AbortController()
      await expect(finishArknightsCommit(gameDir, pause.signal, () => pause.abort())).rejects.toThrow()
      expect(await arknightsRecoveryPending(gameDir)).toBe(true)
      await finishArknightsCommit(gameDir)
      expect(await fs.readFile(join(gameDir, 'config.ini'), 'utf8')).toBe('new marker')
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('keeps the journal if an already checkpointed file changed during the interruption', async () => {
    const { root, gameDir, stageDir } = await makeDirs()
    try {
      await fs.writeFile(join(stageDir, 'file.bin'), 'prepared')
      await fs.writeFile(join(stageDir, 'config.ini'), 'new marker')
      await createArknightsCommit(gameDir, '1.2.3', [])
      const pause = new AbortController()
      await expect(finishArknightsCommit(gameDir, pause.signal, () => pause.abort())).rejects.toThrow()
      await fs.writeFile(join(gameDir, 'file.bin'), 'replaced')
      await expect(finishArknightsCommit(gameDir)).rejects.toThrow(/file.bin/)
      expect(await arknightsRecoveryPending(gameDir)).toBe(true)
      await expect(fs.stat(join(gameDir, 'config.ini'))).rejects.toMatchObject({ code: 'ENOENT' })
    } finally { await fs.rm(root, { recursive: true, force: true }) }
  })
})
