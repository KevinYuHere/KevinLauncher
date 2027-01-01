const fs = require('node:fs')
const path = require('node:path')
const { compareVersions, isSemVerVersion, migrationRelease } = require('../src/shared/version.ts')

/**
 * Select the migration recipe a build must embed for `version`.
 *
 * Two deliberate forms are supported:
 *
 * - an exact `schema: 3` file named after the complete build version, used for
 *   one independent batch. The stable 3.1.0 introduction is one of these; it is
 *   *not* inherited by any 3.1.0 Beta;
 * - a `schema: 2` file named after the stable core release, shared by the
 *   stable release and every Beta at/after its `firstBeta`. Builds without an
 *   exact file embed this unchanged, so a direct jump from 2.x/3.0 still
 *   receives the first batch.
 *
 * A later core release never inherits another core's shared recipe. An exact
 * file that is present but malformed/mismatched fails the build instead of
 * silently dropping the introduction. The stable 3.1.0 recipe additionally has
 * to be an exact three-operation batch: a Beta must never receive the stable
 * appearance/discovery/wallpaper introduction through the shared fallback.
 */

const OPERATIONS = new Set(['appearance', 'wallpapers', 'discover-games', 'repair-game-icons'])
const SWEEP_DIRECTIONS = new Set(['left', 'right', 'up', 'down'])
const THEME_ID = /^(?:[a-z][a-z0-9-]{0,31}\.)+[a-z][a-z0-9-]{0,31}$/
const RECIPE_DIRECTORY = path.join('resources', 'release-migrations')
/** Patch releases that must layer onto the exact 3.1.0 introduction. */
const BASELINE_PATCH_CORES = new Set(['3.1.1', '3.1.2', '3.1.3', '3.1.4', '3.1.5', '3.1.6'])
const recipeLabel = name => `${RECIPE_DIRECTORY.split(path.sep).join('/')}/${name}`

function fail(file, detail) {
  throw new Error(`afterPack: 升级迁移策略 ${file} ${detail}`)
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    fail(file, `无法解析（${error.message}）`)
  }
}

function record(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function validThemeId(value) {
  return typeof value === 'string' && value.length <= 80 && THEME_ID.test(value)
}

function validateAppearance(file, appearance) {
  if (!record(appearance) || !validThemeId(appearance.themeId)) {
    fail(file, '的外观主题标识无效')
  }
  for (const key of ['clickWork', 'launchWork', 'hudSkin']) {
    if (appearance[key] !== undefined && !validThemeId(appearance[key])) {
      fail(file, `的外观 ${key} 标识无效`)
    }
  }
  if (appearance.sceneAtmosphere !== undefined && !validThemeId(appearance.sceneAtmosphere)) {
    fail(file, '的场景氛围标识无效')
  }
  for (const key of ['pageTransitionDirection', 'launchTransitionDirection']) {
    const direction = appearance[key]
    if (direction !== undefined && !SWEEP_DIRECTIONS.has(direction)) {
      fail(file, `的外观 ${key} 方向无效`)
    }
  }
}

function validateWallpapers(file, wallpapers) {
  if (!record(wallpapers) || wallpapers.video !== 'single' || wallpapers.image !== 'smart') {
    fail(file, '的壁纸迁移策略无效')
  }
}

function readPolicy(file) {
  const parsed = readJson(file)
  if (!record(parsed)) fail(file, '必须是 JSON 对象')
  if (parsed.schema !== 1 && parsed.schema !== 2 && parsed.schema !== 3) {
    fail(file, '的 schema 无效')
  }
  if (parsed.baseline !== undefined &&
      (parsed.schema !== 3 || !isSemVerVersion(parsed.baseline))) {
    fail(file, '的依赖批次无效')
  }
  const operations = parsed.operations
  if (!Array.isArray(operations) || operations.length === 0 ||
      new Set(operations).size !== operations.length ||
      !operations.every(id => typeof id === 'string' && OPERATIONS.has(id))) {
    fail(file, '的操作列表无效')
  }
  if (operations.includes('appearance')) validateAppearance(file, parsed.appearance)
  if (operations.includes('wallpapers')) validateWallpapers(file, parsed.wallpapers)
  return parsed
}

function assertShared(file, policy, version) {
  const core = version.split('+')[0].split('-')[0]
  const firstBeta = policy.firstBeta
  if (policy.schema !== 2 || !isSemVerVersion(policy.version) || policy.version !== core ||
      !Number.isSafeInteger(firstBeta) || firstBeta < 1 ||
      !isSemVerVersion(policy.replayFrom) || migrationRelease(policy.replayFrom) !== core) {
    fail(file, `属于 ${policy.version ?? '未知版本'}，与本次 ${version} 不符`)
  }
  if (version !== core) {
    const beta = new RegExp(`^${core.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-beta\\.(0|[1-9]\\d*)$`).exec(version)
    if (!beta || Number(beta[1]) < firstBeta) {
      fail(file, `从 Beta ${firstBeta} 起才适用，与本次 ${version} 不符`)
    }
  }
}

/** The stable 3.1.0 batch is one exact three-operation introduction. */
function assertStableIntroduction(file, policy) {
  const required = ['discover-games', 'appearance', 'wallpapers']
  if (policy.schema !== 3 || policy.version !== '3.1.0' ||
      policy.operations.length !== required.length ||
      !required.every(id => policy.operations.includes(id))) {
    fail(file, '必须是 3.1.0 的独立三项完整批次')
  }
  if (policy.appearance?.themeId !== 'creators.signal-deck') {
    fail(file, '的 3.1.0 外观必须使用当前内置官方骇客主题')
  }
  const appearance = policy.appearance
  for (const key of ['clickWork', 'launchWork', 'hudSkin', 'sceneAtmosphere']) {
    if (appearance[key] !== 'creators.signal-deck') {
      fail(file, `的 3.1.0 外观 ${key} 不完整`)
    }
  }
  if (appearance.pageTransitionDirection !== 'right' ||
      appearance.launchTransitionDirection !== 'down') {
    fail(file, '的 3.1.0 默认码雨方向不完整')
  }
  if (policy.wallpapers?.video !== 'single' || policy.wallpapers?.image !== 'smart') {
    fail(file, '的 3.1.0 壁纸策略不完整')
  }
}

/**
 * A patch recipe may depend on one earlier exact signed recipe instead of
 * duplicating its appearance/wallpaper definitions. The dependency is resolved
 * at runtime from the statically imported 3.1.0 batch; packaging still proves
 * the file exists and is the exact stable introduction.
 */
function assertBaseline(file, policy, version, directory) {
  const baseline = policy.baseline
  if (baseline === undefined) return
  if (!isSemVerVersion(baseline) || migrationRelease(baseline) !== baseline ||
      compareVersions(baseline, version) >= 0) {
    fail(file, `的依赖批次 ${baseline} 无效`)
  }
  // The runtime only compiles the exact 3.1.0 introduction as its baseline.
  // Reject any other dependency at packaging time instead of failing later.
  if (baseline !== '3.1.0') {
    fail(file, `的依赖批次 ${baseline} 不是内置 3.1.0 批次`)
  }
  const baselineFile = path.join(directory, `${baseline}.json`)
  if (!fs.existsSync(baselineFile)) {
    fail(file, `依赖的 ${baseline} 策略不存在`)
  }
  const base = readPolicy(baselineFile)
  if (base.schema !== 3 || base.version !== baseline || base.firstBeta !== undefined) {
    fail(file, `依赖的 ${baseline} 策略不是独立批次`)
  }
  assertStableIntroduction(baselineFile, base)
  const inherited = new Set(base.operations)
  if (!policy.operations.some(id => !inherited.has(id))) {
    fail(file, `必须追加 ${baseline} 之外的批次操作`)
  }
  const core = version.split('+')[0].split('-')[0]
  if (BASELINE_PATCH_CORES.has(core) && !policy.operations.includes('repair-game-icons')) {
    fail(file, `的 ${core} 批次必须包含游戏图标修复`)
  }
}

function selected(file, policy, version, kind, label) {
  return {
    kind,
    source: file,
    label,
    policy
  }
}

function selectMigrationRecipe(projectDir, version) {
  if (!isSemVerVersion(version)) throw new Error(`afterPack: 应用版本无效 ${version}`)
  const directory = path.join(projectDir, RECIPE_DIRECTORY)
  const exact = path.join(directory, `${version}.json`)
  if (fs.existsSync(exact)) {
    const policy = readPolicy(exact)
    if (policy.schema === 3) {
      if (!isSemVerVersion(policy.version) || policy.version !== version || policy.firstBeta !== undefined) {
        fail(exact, `属于 ${policy.version ?? '未知版本'}，与本次 ${version} 不符`)
      }
      if (version === '3.1.0') assertStableIntroduction(exact, policy)
      const core = version.split('+')[0].split('-')[0]
      if (BASELINE_PATCH_CORES.has(core) && policy.baseline === undefined) {
        fail(exact, `的 ${core} 批次必须依赖 3.1.0 基础批次`)
      }
      assertBaseline(exact, policy, version, directory)
      return selected(exact, policy, version, 'exact', recipeLabel(`${version}.json`))
    }
    // `3.1.0.json` can also be a shared recipe for later Betas, but only in its
    // legacy schema-2 form. The stable 3.1.0 introduction is schema 3.
    assertShared(exact, policy, version)
    if (version === '3.1.0') fail(exact, '的 3.1.0 策略必须是独立三项完整批次')
    return selected(exact, policy, version, 'shared', recipeLabel(`${version}.json`))
  }

  const core = version.split('+')[0].split('-')[0]
  const shared = path.join(directory, `${core}.json`)
  if (!fs.existsSync(shared)) return null
  // Inspect the form before full validation: a stable exact recipe is not a
  // shared recipe, so a Beta simply embeds nothing instead of inheriting it.
  const raw = readJson(shared)
  if (record(raw) && raw.schema === 3 && version !== core) return null
  const policy = readPolicy(shared)
  if (policy.schema === 3) return null
  assertShared(shared, policy, version)
  if (version === '3.1.0') fail(shared, '的 3.1.0 策略必须是独立三项完整批次')
  return selected(shared, policy, version, 'shared', recipeLabel(`${core}.json`))
}

/** Embed the selected recipe into `resources/app-<version>/` for packaging. */
function embedMigrationRecipe(projectDir, resources, version) {
  const migration = selectMigrationRecipe(projectDir, version)
  if (!migration) return null
  const target = path.join(resources, `app-${version}`, 'upgrade-migration.json')
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.copyFileSync(migration.source, target)
  return migration
}

module.exports = { embedMigrationRecipe, selectMigrationRecipe }
