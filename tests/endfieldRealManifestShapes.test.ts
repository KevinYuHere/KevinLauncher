import { afterEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  applyEndfieldManifestPlan,
  applyEndfieldVfsManifest,
  createEndfieldDirectoryRecovery,
  EndfieldManifestVerificationError,
  planEndfieldVfsManifest,
  stageEndfieldStaticFiles,
  validateEndfieldPatchManifest,
  type EndfieldPatchManifest,
  type EndfieldPatchNode
} from '../src/main/update/endfieldManifest'

const VFS = 'Endfield_Data/StreamingAssets/VFS'
const DIFF_DIR = 'diff_1.7.2_1.6.4'
const tempDirs: string[] = []
const junctions: string[] = []

afterEach(async () => {
  for (const link of junctions.splice(0)) {
    await fs.rmdir(link).catch(async () => {
      await fs.rm(link, { force: true, recursive: false }).catch(() => undefined)
    })
  }
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

function md5(value: Buffer | string): string {
  return createHash('md5').update(value).digest('hex')
}

function fixtureBytes(label: string): Buffer {
  return Buffer.from(`${label}-${randomBytes(16).toString('hex')}`, 'utf8')
}

async function makeRoot(): Promise<string> {
  const root = await fs.mkdtemp(join(tmpdir(), 'kl-endfield-shape-'))
  tempDirs.push(root)
  return root
}

async function writeFile(root: string, relative: string, content: Buffer | string): Promise<string> {
  const path = join(root, ...relative.split('/'))
  await fs.mkdir(dirname(path), { recursive: true })
  await fs.writeFile(path, content)
  return path
}

async function readFile(root: string, relative: string): Promise<Buffer> {
  return fs.readFile(join(root, ...relative.split('/')))
}

async function exists(path: string): Promise<boolean> {
  return fs.lstat(path).then(() => true, () => false)
}

interface Roots {
  root: string
  game: string
  extract: string
  stage: string
}

async function makeRoots(): Promise<Roots> {
  const root = await makeRoot()
  const game = join(root, 'game')
  const extract = join(root, 'extract')
  const stage = join(root, 'stage')
  await fs.mkdir(game)
  await fs.mkdir(extract)
  await fs.mkdir(stage)
  return { root, game, extract, stage }
}

function fileNode(
  name: string,
  content: Buffer,
  extra: Partial<EndfieldPatchNode> = {}
): EndfieldPatchNode {
  return {
    name,
    md5: md5(content),
    size: content.length,
    diffType: 1,
    ...extra
  }
}

function makeManifest(files: EndfieldPatchNode[], vfsBase = ''): EndfieldPatchManifest {
  return { version: '1.7.2', schema_version: 1, vfs_base_path: vfsBase, files }
}

async function expectVerificationError(promise: Promise<unknown>): Promise<EndfieldManifestVerificationError> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(EndfieldManifestVerificationError)
    return error as EndfieldManifestVerificationError
  }
  throw new Error('expected a verification failure')
}

interface RealShapeFixture {
  roots: Roots
  manifest: EndfieldPatchManifest
  oldBase: Buffer
  newBase: Buffer
  fresh: Buffer
  unchanged: Buffer
  diff: Buffer
}

/**
 * Synthetic replica of the observed 1.6.4 -> 1.7.2 archive shape: one HDiff
 * payload below `vfs_files/vfs_patch`, one whole file at its `local_path`, and
 * unchanged files that are only described by the manifest.
 */
async function makeRealShapeFixture(): Promise<RealShapeFixture> {
  const roots = await makeRoots()
  const oldBase = fixtureBytes('old-base')
  const newBase = fixtureBytes('new-base')
  const fresh = fixtureBytes('fresh')
  const unchanged = fixtureBytes('unchanged')
  const diff = fixtureBytes('synthetic-hdiff')
  await writeFile(roots.game, `${VFS}/changed.chk`, oldBase)
  await writeFile(roots.game, `${VFS}/unchanged.chk`, unchanged)

  const stableNodes: EndfieldPatchNode[] = [fileNode('unchanged.chk', unchanged)]
  for (let index = 0; index < 24; index++) {
    const content = fixtureBytes(`stable-${index}`)
    await writeFile(roots.game, `${VFS}/stable-${index}.chk`, content)
    stableNodes.push(fileNode(`stable-${index}.chk`, content))
  }

  await writeFile(roots.extract, `vfs_files/files/${VFS}/fresh.chk`, fresh)
  await writeFile(
    roots.extract,
    `vfs_files/vfs_patch/${DIFF_DIR}/changed.chk_patch`,
    diff
  )
  // Decoys with the same basename in other directories must never be used.
  await writeFile(roots.extract, `unrelated/${DIFF_DIR}/changed.chk_patch`, fixtureBytes('wrong-other'))
  await writeFile(roots.extract, `${DIFF_DIR}/changed.chk_patch`, fixtureBytes('wrong-root'))

  return {
    roots,
    oldBase,
    newBase,
    fresh,
    unchanged,
    diff,
    manifest: makeManifest([
      fileNode('fresh.chk', fresh, {
        diffType: 2,
        local_path: `vfs_files/files/${VFS}/fresh.chk`
      }),
      fileNode('changed.chk', newBase, {
        patch: [{
          base_file: 'changed.chk',
          base_md5: md5(oldBase),
          base_size: oldBase.length,
          patch: `${DIFF_DIR}/changed.chk_patch`,
          patch_size: diff.length
        }]
      }),
      ...stableNodes
    ], VFS)
  }
}

function signal(): AbortSignal {
  return new AbortController().signal
}

describe('Endfield real manifest shapes', () => {
  it('plans exact vfs_patch diffs, exact local_path files and verified reuse', async () => {
    const fixture = await makeRealShapeFixture()
    const progress: [number, number][] = []
    const plan = await planEndfieldVfsManifest({
      extractDir: fixture.roots.extract,
      gameDir: fixture.roots.game,
      manifest: fixture.manifest,
      signal: signal(),
      concurrency: 3,
      onVerifyProgress: (done, total) => progress.push([done, total])
    })

    expect(plan.entries).toHaveLength(fixture.manifest.files.length)
    expect(plan.patchCount).toBe(1)
    expect(plan.localCount).toBe(1)
    expect(plan.reuseCount).toBe(fixture.manifest.files.length - 2)
    expect(plan.applyBytes).toBe(fixture.newBase.length + fixture.fresh.length)
    expect(progress.at(-1)).toEqual([
      fixture.manifest.files.length,
      fixture.manifest.files.length
    ])

    const patch = plan.entries.find((entry) => entry.kind === 'patch')
    expect(patch?.diffSource).toBe(`vfs_files/vfs_patch/${DIFF_DIR}/changed.chk_patch`)
    const local = plan.entries.find((entry) => entry.kind === 'local')
    expect(local?.localSource).toBe(`vfs_files/files/${VFS}/fresh.chk`)
  })

  it('applies the planned outputs to staging only and never reads the decoys', async () => {
    const fixture = await makeRealShapeFixture()
    const seenDiffs: string[] = []
    await applyEndfieldVfsManifest({
      extractDir: fixture.roots.extract,
      gameDir: fixture.roots.game,
      stageDir: fixture.roots.stage,
      manifest: fixture.manifest,
      signal: signal(),
      applyPatch: async (baseFile, diffFile, outFile) => {
        seenDiffs.push(diffFile.replace(/\\/g, '/'))
        expect(await fs.readFile(baseFile)).toEqual(fixture.oldBase)
        expect(await fs.readFile(diffFile)).toEqual(fixture.diff)
        await fs.writeFile(outFile, fixture.newBase)
      }
    })

    expect(seenDiffs).toHaveLength(1)
    expect(seenDiffs[0]).toContain(`vfs_files/vfs_patch/${DIFF_DIR}/changed.chk_patch`)
    expect(await readFile(fixture.roots.stage, `${VFS}/changed.chk`)).toEqual(fixture.newBase)
    expect(await readFile(fixture.roots.stage, `${VFS}/fresh.chk`)).toEqual(fixture.fresh)
    expect(await exists(join(fixture.roots.stage, VFS, 'unchanged.chk'))).toBe(false)

    // The live installation stays untouched until the separate commit step.
    expect(await readFile(fixture.roots.game, `${VFS}/changed.chk`)).toEqual(fixture.oldBase)
    expect(await readFile(fixture.roots.game, `${VFS}/unchanged.chk`)).toEqual(fixture.unchanged)
  })

  it('aborts if a reused installed file changes between planning and applying', async () => {
    const fixture = await makeRealShapeFixture()
    const plan = await planEndfieldVfsManifest({
      extractDir: fixture.roots.extract,
      gameDir: fixture.roots.game,
      manifest: fixture.manifest,
      signal: signal()
    })
    const changedPath = join(fixture.roots.game, VFS, 'unchanged.chk')
    const changed = Buffer.from(await fs.readFile(changedPath))
    changed[0] ^= 0xff
    await fs.writeFile(changedPath, changed)
    await expect(applyEndfieldManifestPlan({
      plan,
      stageDir: fixture.roots.stage,
      signal: signal(),
      applyPatch: async (_base, _diff, outFile) => {
        await fs.writeFile(outFile, fixture.newBase)
      }
    })).rejects.toThrow(/更新期间发生变化/)
    expect(await readFile(fixture.roots.game, `${VFS}/changed.chk`)).toEqual(fixture.oldBase)
  })

  it('reuses already-correct targets even when their archive source is absent', async () => {
    const roots = await makeRoots()
    const patched = fixtureBytes('already-current-patch')
    const whole = fixtureBytes('already-current-local')
    await writeFile(roots.game, `${VFS}/patched.chk`, patched)
    await writeFile(roots.game, `${VFS}/whole.chk`, whole)
    const manifest = makeManifest([
      fileNode('patched.chk', patched, {
        patch: [{
          base_file: 'patched.chk',
          base_md5: 'a'.repeat(32),
          base_size: 1,
          patch: `${DIFF_DIR}/absent.chk_patch`
        }]
      }),
      fileNode('whole.chk', whole, {
        diffType: 2,
        local_path: `vfs_files/files/${VFS}/absent.chk`
      })
    ], VFS)

    const plan = await planEndfieldVfsManifest({
      extractDir: roots.extract,
      gameDir: roots.game,
      manifest,
      signal: signal()
    })
    expect(plan.reuseCount).toBe(2)
    await applyEndfieldVfsManifest({
      extractDir: roots.extract,
      gameDir: roots.game,
      stageDir: roots.stage,
      manifest,
      signal: signal(),
      applyPatch: async () => {
        throw new Error('an already-correct target must not be patched')
      }
    })
    expect(await fs.readdir(roots.stage)).toEqual([])
  })

  it('carries a base file across for an empty differential payload', async () => {
    const roots = await makeRoots()
    const base = fixtureBytes('empty-diff-base')
    await writeFile(roots.game, `${VFS}/source.chk`, base)
    await writeFile(roots.extract, `vfs_files/vfs_patch/${DIFF_DIR}/empty.chk_patch`, Buffer.alloc(0))
    const manifest = makeManifest([
      fileNode('renamed.chk', base, {
        patch: [{
          base_file: 'source.chk',
          base_md5: md5(base),
          base_size: base.length,
          patch: `${DIFF_DIR}/empty.chk_patch`,
          patch_size: 0
        }]
      })
    ], VFS)
    await applyEndfieldVfsManifest({
      extractDir: roots.extract,
      gameDir: roots.game,
      stageDir: roots.stage,
      manifest,
      signal: signal(),
      applyPatch: async () => {
        throw new Error('an empty diff must not invoke the patcher')
      }
    })
    expect(await readFile(roots.stage, `${VFS}/renamed.chk`)).toEqual(base)
  })

  it('keeps supporting the older archive layout with a root-level diff', async () => {
    const roots = await makeRoots()
    const oldBase = fixtureBytes('legacy-old')
    const newBase = fixtureBytes('legacy-new')
    const diff = fixtureBytes('legacy-diff')
    await writeFile(roots.game, `${VFS}/legacy.chk`, oldBase)
    await writeFile(roots.extract, `${DIFF_DIR}/legacy.chk_patch`, diff)
    const manifest = makeManifest([
      fileNode('legacy.chk', newBase, {
        patch: [{
          base_file: 'legacy.chk',
          base_md5: md5(oldBase),
          base_size: oldBase.length,
          patch: `${DIFF_DIR}/legacy.chk_patch`,
          patch_size: diff.length
        }]
      })
    ], VFS)
    const seen: string[] = []
    await applyEndfieldVfsManifest({
      extractDir: roots.extract,
      gameDir: roots.game,
      stageDir: roots.stage,
      manifest,
      signal: signal(),
      applyPatch: async (_base, diffFile, outFile) => {
        seen.push(diffFile.replace(/\\/g, '/'))
        await fs.writeFile(outFile, newBase)
      }
    })
    expect(seen[0]).toMatch(new RegExp(`${DIFF_DIR}/legacy\\.chk_patch$`))
    expect(await readFile(roots.stage, `${VFS}/legacy.chk`)).toEqual(newBase)
  })

  it('stops before staging when an unchanged installed file is missing or corrupt', async () => {
    const fixture = await makeRealShapeFixture()
    await fs.rm(join(fixture.roots.game, ...`${VFS}/unchanged.chk`.split('/')))
    const corruptPath = join(fixture.roots.game, ...`${VFS}/stable-0.chk`.split('/'))
    const corrupt = Buffer.from(await fs.readFile(corruptPath))
    corrupt[0] ^= 0xff
    await fs.writeFile(corruptPath, corrupt)

    const error = await expectVerificationError(applyEndfieldVfsManifest({
      extractDir: fixture.roots.extract,
      gameDir: fixture.roots.game,
      stageDir: fixture.roots.stage,
      manifest: fixture.manifest,
      signal: signal(),
      applyPatch: async (_base, _diff, outFile) => {
        await fs.writeFile(outFile, fixture.newBase)
      }
    }))
    expect(error.failures.some((failure) => failure.target.endsWith('/unchanged.chk'))).toBe(true)
    expect(error.failures.some((failure) => failure.reason === 'md5')).toBe(true)
    expect(error.message).toContain('无法验证')
    expect(await fs.readdir(fixture.roots.stage)).toEqual([])
    expect(await readFile(fixture.roots.game, `${VFS}/changed.chk`)).toEqual(fixture.oldBase)
  })

  it('never falls back to a same-basename file in another directory', async () => {
    const roots = await makeRoots()
    const oldBase = fixtureBytes('missing-sources-old')
    const newBase = fixtureBytes('missing-sources-new')
    const fresh = fixtureBytes('missing-local')
    await writeFile(roots.game, `${VFS}/changed.chk`, oldBase)
    // Wrong locations only: the exact local_path and vfs_patch path are absent.
    await writeFile(roots.extract, `decoy/diff/${DIFF_DIR}/changed.chk_patch`, fixtureBytes('wrong-diff'))
    await writeFile(roots.extract, `decoy/files/${VFS}/fresh.chk`, fresh)
    const manifest = makeManifest([
      fileNode('fresh.chk', fresh, {
        diffType: 2,
        local_path: `vfs_files/files/${VFS}/fresh.chk`
      }),
      fileNode('changed.chk', newBase, {
        patch: [{
          base_file: 'changed.chk',
          base_md5: md5(oldBase),
          base_size: oldBase.length,
          patch: `${DIFF_DIR}/changed.chk_patch`
        }]
      })
    ], VFS)

    const error = await expectVerificationError(applyEndfieldVfsManifest({
      extractDir: roots.extract,
      gameDir: roots.game,
      stageDir: roots.stage,
      manifest,
      signal: signal(),
      applyPatch: async () => {
        throw new Error('a decoy must not be patched')
      }
    }))
    const details = error.failures.map((failure) => failure.detail).join('\n')
    expect(details).toContain('补丁差分文件缺失')
    expect(details).toContain('补丁新文件校验失败')
    expect(await fs.readdir(roots.stage)).toEqual([])
  })

  it('recovers a missing unchanged file only from an explicitly verified source', async () => {
    const fixture = await makeRealShapeFixture()
    await fs.rm(join(fixture.roots.game, ...`${VFS}/unchanged.chk`.split('/')))

    const withoutRecovery = await expectVerificationError(applyEndfieldVfsManifest({
      extractDir: fixture.roots.extract,
      gameDir: fixture.roots.game,
      stageDir: fixture.roots.stage,
      manifest: fixture.manifest,
      signal: signal(),
      applyPatch: async (_base, _diff, outFile) => {
        await fs.writeFile(outFile, fixture.newBase)
      }
    }))
    expect(withoutRecovery.failures.some((failure) =>
      failure.target.endsWith('/unchanged.chk'))).toBe(true)
    expect(await fs.readdir(fixture.roots.stage)).toEqual([])

    const fullDir = join(fixture.roots.root, 'verified-full')
    await writeFile(fullDir, `${VFS}/unchanged.chk`, fixture.unchanged)
    await applyEndfieldVfsManifest({
      extractDir: fixture.roots.extract,
      gameDir: fixture.roots.game,
      stageDir: fixture.roots.stage,
      manifest: fixture.manifest,
      signal: signal(),
      recover: createEndfieldDirectoryRecovery(fullDir),
      applyPatch: async (_base, _diff, outFile) => {
        await fs.writeFile(outFile, fixture.newBase)
      }
    })
    expect(await readFile(fixture.roots.stage, `${VFS}/unchanged.chk`)).toEqual(fixture.unchanged)
    // Recovery writes to staging; the live install remains the old version.
    expect(await exists(join(fixture.roots.game, VFS, 'unchanged.chk'))).toBe(false)
  })

  it('rejects a recovery source whose bytes do not match the target manifest', async () => {
    const fixture = await makeRealShapeFixture()
    await fs.rm(join(fixture.roots.game, ...`${VFS}/unchanged.chk`.split('/')))
    const fullDir = join(fixture.roots.root, 'bad-full')
    const wrong = Buffer.from(fixture.unchanged)
    wrong[0] ^= 0xff
    await writeFile(fullDir, `${VFS}/unchanged.chk`, wrong)

    const error = await expectVerificationError(applyEndfieldVfsManifest({
      extractDir: fixture.roots.extract,
      gameDir: fixture.roots.game,
      stageDir: fixture.roots.stage,
      manifest: fixture.manifest,
      signal: signal(),
      recover: createEndfieldDirectoryRecovery(fullDir),
      applyPatch: async (_base, _diff, outFile) => {
        await fs.writeFile(outFile, fixture.newBase)
      }
    }))
    expect(error.failures.some((failure) => failure.detail.includes('回补'))).toBe(true)
    expect(await exists(join(fixture.roots.stage, VFS, 'unchanged.chk'))).toBe(false)
    expect(await readFile(fixture.roots.game, `${VFS}/changed.chk`)).toEqual(fixture.oldBase)
  })

  it('rejects traversal, colon, device and reparse-point paths before writing', async (ctx) => {
    const valid = { name: 'ok.chk', md5: 'a'.repeat(32), size: 1, diffType: 1 }
    expect(() => validateEndfieldPatchManifest({
      version: '1.7.2',
      files: [{ ...valid, name: 'a/../b.chk' }]
    }, '1.7.2')).toThrow(/路径/)
    expect(() => validateEndfieldPatchManifest({
      version: '1.7.2',
      files: [{ ...valid, name: 'dir/CON' }]
    }, '1.7.2')).toThrow(/路径/)
    expect(() => validateEndfieldPatchManifest({
      version: '1.7.2',
      files: [{ ...valid, name: 'dir/a:b.chk' }]
    }, '1.7.2')).toThrow(/路径/)
    expect(() => validateEndfieldPatchManifest({
      version: '1.7.2',
      files: [{ ...valid, local_path: '../escape.chk' }]
    }, '1.7.2')).toThrow(/路径/)
    expect(() => validateEndfieldPatchManifest({
      version: '1.7.2',
      files: [{
        ...valid,
        patch: [{
          base_file: 'base.chk',
          base_md5: 'b'.repeat(32),
          base_size: 1,
          patch: 'C:\\escape.chk_patch'
        }]
      }]
    }, '1.7.2')).toThrow(/路径/)

    const roots = await makeRoots()
    const outside = join(roots.root, 'outside')
    const content = fixtureBytes('junction')
    await writeFile(outside, 'unchanged.chk', content)
    await fs.mkdir(join(roots.game, ...VFS.split('/')), { recursive: true })
    const link = join(roots.game, ...`${VFS}/linked`.split('/'))
    try {
      await fs.symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
    } catch {
      ctx.skip()
      return
    }
    junctions.push(link)
    const manifest = makeManifest([fileNode('linked/unchanged.chk', content)], VFS)
    const error = await expectVerificationError(planEndfieldVfsManifest({
      extractDir: roots.extract,
      gameDir: roots.game,
      manifest,
      signal: signal()
    }))
    expect(error.message).toContain('重解析点')
    expect(await fs.readdir(roots.stage)).toEqual([])
  })

  it('stages static archive files while skipping VFS and diff payload trees', async () => {
    const roots = await makeRoots()
    await writeFile(roots.extract, 'Endfield.exe', 'MZ fixture')
    await writeFile(roots.extract, 'Endfield_Data/config.ini', 'config')
    await writeFile(roots.extract, `vfs_files/vfs_patch/${DIFF_DIR}/x_patch`, 'diff')
    await writeFile(roots.extract, `vfs_files/files/${VFS}/x.chk`, 'local')
    await writeFile(roots.extract, `${DIFF_DIR}/x_patch`, 'legacy diff')
    await writeFile(roots.extract, 'patch.json', '{}')
    await writeFile(roots.extract, 'delete_files.txt', 'old.chk\n')

    await stageEndfieldStaticFiles(roots.extract, roots.stage, signal())

    expect(await readFile(roots.stage, 'Endfield.exe')).toEqual(Buffer.from('MZ fixture'))
    expect(await readFile(roots.stage, 'Endfield_Data/config.ini')).toEqual(Buffer.from('config'))
    expect(await exists(join(roots.stage, 'vfs_files'))).toBe(false)
    expect(await exists(join(roots.stage, DIFF_DIR))).toBe(false)
    expect(await exists(join(roots.stage, 'patch.json'))).toBe(false)
    expect(await exists(join(roots.stage, 'delete_files.txt'))).toBe(false)
  })

  it('honours cancellation before reading or writing anything', async () => {
    const roots = await makeRoots()
    const manifest = makeManifest([fileNode('missing.chk', fixtureBytes('missing'))], VFS)
    const controller = new AbortController()
    controller.abort(new Error('cancelled by fixture'))
    await expect(planEndfieldVfsManifest({
      extractDir: roots.extract,
      gameDir: roots.game,
      manifest,
      signal: controller.signal
    })).rejects.toThrow('cancelled by fixture')
    expect(await fs.readdir(roots.stage)).toEqual([])
  })
})
