import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

/**
 * Packaging still embeds a recipe for the exact build so release verification
 * can prove the payload is intentional. Runtime selection is now the stable
 * registry in `src/shared/oneTimeMigrations.ts`; these tests only pin the
 * build-time shape and the 3.1.0 baseline dependency.
 */

const require = createRequire(import.meta.url)
const { embedMigrationRecipe, selectMigrationRecipe } = require('../scripts/release-migration-recipes.cjs') as {
  embedMigrationRecipe(projectDir: string, resources: string, version: string): {
    kind: 'exact' | 'shared'
    source: string
    policy: Record<string, unknown>
  } | null
  selectMigrationRecipe(projectDir: string, version: string): {
    kind: 'exact' | 'shared'
    source: string
    policy: Record<string, unknown>
  } | null
}

const recipeDir = join(process.cwd(), 'resources/release-migrations')
const stableRecipe = JSON.parse(readFileSync(join(recipeDir, '3.1.0.json'), 'utf8'))

let root: string

async function write(path: string, value: unknown): Promise<void> {
  await fs.mkdir(join(path, '..'), { recursive: true })
  await fs.writeFile(path, JSON.stringify(value))
}

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'kl-migration-recipes-'))
  const directory = join(root, 'resources/release-migrations')
  await fs.mkdir(directory, { recursive: true })
  for (const name of [
    '3.1.0.json', '3.1.0-beta.4.json', '3.1.1-beta.2.json',
    '3.1.1.json', '3.1.2.json', '3.1.3.json', '3.1.4.json', '3.1.5.json', '3.1.6.json'
  ]) {
    await fs.copyFile(join(recipeDir, name), join(directory, name))
  }
})

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

describe('build recipe selection', () => {
  it('packages the exact Beta and patch targets on the signed baseline', () => {
    expect(selectMigrationRecipe(root, '3.1.0-beta.4')).toMatchObject({
      kind: 'exact',
      policy: {
        schema: 3,
        version: '3.1.0-beta.4',
        operations: ['discover-games', 'wallpapers']
      }
    })
    for (const version of ['3.1.1-beta.2', '3.1.1', '3.1.2', '3.1.3', '3.1.4', '3.1.5', '3.1.6']) {
      const selected = selectMigrationRecipe(root, version)
      expect(selected, version).toMatchObject({
        kind: 'exact',
        policy: {
          schema: 3,
          version,
          baseline: '3.1.0',
          operations: ['repair-game-icons']
        }
      })
      expect(selected?.policy).not.toHaveProperty('appearance')
      expect(selected?.policy).not.toHaveProperty('wallpapers')
    }
    // Only named targets are packaged; a neighbouring Beta never inherits a
    // stable patch recipe.
    for (const version of ['3.1.1-beta.1', '3.1.2-beta.1', '3.1.3-beta.1', '3.1.4-beta.3', '3.1.5-beta.5', '3.1.6-beta.1']) {
      expect(selectMigrationRecipe(root, version), version).toBeNull()
    }
  })

  it('embeds the exact recipe into the versioned app payload', async () => {
    const selected = embedMigrationRecipe(root, join(root, 'install/resources'), '3.1.3')
    expect(selected).toMatchObject({ kind: 'exact' })
    expect(JSON.parse(await fs.readFile(
      join(root, 'install/resources/app-3.1.3/upgrade-migration.json'), 'utf8'
    ))).toEqual(selected?.policy)
  })

  it('rejects a patch without the baseline, its own operation, or the icon repair', async () => {
    const file = join(root, 'resources/release-migrations/3.1.3.json')
    await write(file, { schema: 3, version: '3.1.3', operations: ['repair-game-icons'] })
    expect(() => selectMigrationRecipe(root, '3.1.3'))
      .toThrow(/必须依赖 3\.1\.0 基础批次/)
    await write(file, {
      schema: 3, version: '3.1.3', baseline: '3.1.0', operations: ['discover-games']
    })
    expect(() => selectMigrationRecipe(root, '3.1.3'))
      .toThrow(/必须追加 3\.1\.0 之外的批次操作/)
    await write(file, {
      schema: 3, version: '3.1.3', baseline: '3.1.0', operations: ['appearance']
    })
    expect(() => selectMigrationRecipe(root, '3.1.3'))
      .toThrow(/外观主题标识无效|必须追加/)
  })

  it('keeps the stable 3.1.0 introduction exact and complete', async () => {
    expect(selectMigrationRecipe(root, '3.1.0')).toMatchObject({
      kind: 'exact',
      policy: {
        schema: 3,
        version: '3.1.0',
        operations: ['discover-games', 'appearance', 'wallpapers']
      }
    })
    await write(join(root, 'resources/release-migrations/3.1.0.json'), {
      ...stableRecipe,
      operations: ['discover-games', 'wallpapers'],
      appearance: undefined
    })
    expect(() => selectMigrationRecipe(root, '3.1.0'))
      .toThrow(/独立三项完整批次/)
    await write(join(root, 'resources/release-migrations/3.1.0.json'), {
      ...stableRecipe,
      appearance: { ...stableRecipe.appearance, pageTransitionDirection: 'sideways' }
    })
    expect(() => selectMigrationRecipe(root, '3.1.0')).toThrow(/方向无效/)
  })

  it('never shares the stable introduction with its Betas', () => {
    for (const beta of ['3.1.0-beta.5', '3.1.0-beta.12', '3.1.0-beta.37']) {
      expect(selectMigrationRecipe(root, beta), beta).toBeNull()
    }
  })
})
