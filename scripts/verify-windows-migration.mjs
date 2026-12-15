import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

/**
 * Windows release acceptance for the stable 3.1.0 one-time upgrade.
 *
 * This module is deliberately separate from the installer verifier: the
 * orchestration below only talks to the packaged product through the public
 * `window.api` bridge and reads the durable user-data files. It never imports
 * product internals, never calls model inference, and never changes the formal
 * release workflow.
 */

export const STABLE_MIGRATION_VERSION = '3.1.0'
export const STABLE_MIGRATION_OPERATIONS = Object.freeze([
  'discover-games',
  'appearance',
  'wallpapers'
])
/**
 * The stable 3.1.0 release introduction must name these capabilities in this
 * order. The exact copy stays owned by the bundled release policy; acceptance
 * only proves the policy covers these titles and that the real dialog renders
 * the policy's own lines.
 */
export const STABLE_FEATURE_INTRO_TITLES = Object.freeze([
  '开放扩展包能力',
  '景深壁纸',
  '数据骇客主题'
])
const STABLE_APPEARANCE_PACK = 'creators.signal-deck'
const SWEEP_DIRECTIONS = new Set(['left', 'right', 'up', 'down'])
/** Triggers that deliberately rotate the shown wallpaper on a real startup. */
const STARTUP_ROTATION_TRIGGERS = new Set(['appSwitch', 'launcherStart', 'interval'])

export function migrationParameterKey(packId, scope, id) {
  return [packId, scope, id].join('/')
}

function record(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** The installed recipe is part of the release proof, not a verifier assumption. */
export function assertStableMigrationPolicy(policy, version = STABLE_MIGRATION_VERSION) {
  assert.ok(record(policy), '3.1.0 升级配方必须是对象')
  assert.equal(policy.schema, 3, '3.1.0 必须使用独立批次配方（schema 3）')
  assert.equal(policy.version, version, '3.1.0 升级配方版本不符')
  assert.equal(policy.firstBeta, undefined, '独立批次不能携带 firstBeta')
  assert.deepEqual([...policy.operations], [...STABLE_MIGRATION_OPERATIONS],
    '3.1.0 一次性任务必须按固定顺序执行查找、外观、壁纸')
  assert.deepEqual(policy.wallpapers, { video: 'single', image: 'smart' },
    '3.1.0 壁纸迁移策略不符')
  const appearance = policy.appearance
  assert.ok(record(appearance), '3.1.0 升级配方缺少外观任务')
  for (const key of ['themeId', 'clickWork', 'launchWork', 'hudSkin', 'sceneAtmosphere']) {
    assert.equal(typeof appearance[key], 'string', `升级外观缺少 ${key}`)
    assert.ok(appearance[key].length > 0, `升级外观的 ${key} 为空`)
  }
  assert.equal(appearance.themeId, STABLE_APPEARANCE_PACK,
    '正式版一次性外观必须使用当前内置官方骇客主题')
  assert.equal(appearance.clickWork, appearance.themeId, '点击/长按作品应使用同一官方作品')
  assert.equal(appearance.launchWork, appearance.themeId, '启动作品应使用同一官方作品')
  assert.equal(appearance.hudSkin, appearance.themeId, 'HUD 皮肤应使用同一官方作品')
  assert.equal(appearance.sceneAtmosphere, appearance.themeId, '场景氛围应使用同一官方作品')
  assert.ok(SWEEP_DIRECTIONS.has(appearance.pageTransitionDirection), '切页码雨方向无效')
  assert.ok(SWEEP_DIRECTIONS.has(appearance.launchTransitionDirection), '启动码雨方向无效')
  return appearance
}

/**
 * The stable 3.1.0 introduction is an exact-version payload. Its prose belongs
 * to the installed policy, so acceptance only requires the three ordered
 * capability titles (and that the policy actually has displayable copy).
 */
export function assertStableFeatureIntroPolicy(intro, version = STABLE_MIGRATION_VERSION) {
  assert.ok(record(intro), '3.1.0 内置功能介绍必须是对象')
  assert.equal(typeof intro.title, 'string', '3.1.0 内置功能介绍缺少标题')
  const title = intro.title.trim()
  assert.ok(title, '3.1.0 内置功能介绍标题为空')
  const body = typeof intro.body === 'string' ? intro.body.trim() : ''
  const features = Array.isArray(intro.features)
    ? intro.features
      .filter(line => typeof line === 'string' && line.trim())
      .map(line => line.trim())
    : []
  assert.ok(body || features.length > 0, '3.1.0 内置功能介绍没有可显示文案')
  const text = [body, ...features].filter(Boolean).join('\n')
  let cursor = 0
  for (const expected of STABLE_FEATURE_INTRO_TITLES) {
    const at = text.indexOf(expected, cursor)
    assert.ok(at >= cursor, `3.1.0 内置功能介绍缺少或未按顺序包含「${expected}」`)
    cursor = at + expected.length
  }
  return {
    version,
    title,
    body: body || null,
    features,
    titles: [...STABLE_FEATURE_INTRO_TITLES]
  }
}

/**
 * Assert the state the product reports after the appearance task. The expected
 * values come from the recipe that was actually installed, so a release cannot
 * silently ship a different pack while the verifier still passes.
 */
export function assertMigratedAppearance(policy, snapshot, preserved = {}) {
  const appearance = assertStableMigrationPolicy(policy)
  assert.ok(record(snapshot), '缺少迁移后的外观快照')
  const { choice, settings, apps } = snapshot
  assert.ok(record(choice), '缺少主题选择快照')
  assert.ok(record(settings), '缺少启动器设置快照')
  assert.ok(Array.isArray(apps) && apps.length > 0, '迁移后应至少保留一个应用')

  assert.equal(choice.global, appearance.themeId, '全局主题未切换到正式版外观')
  assert.equal(choice.click, appearance.clickWork, '全局点击/长按反馈未切换')
  assert.equal(choice.hold, appearance.clickWork, '全局松开反馈未切换')
  assert.equal(choice.pageTransition, null, '页面转场应回落到统一全局主题')
  assert.equal(choice.launchTransition, null, '启动转场应回落到统一全局主题')
  assert.deepEqual(choice.areas ?? {}, {}, '旧区域混搭应清空')
  assert.deepEqual(choice.scopes ?? {}, {}, '旧分槽主题应按统一主题清空')
  assert.equal(choice.materials, null, '统一主题下不应保留旧的独立材质槽')
  assert.equal(choice.ambience, null, '统一主题下不应保留旧的独立氛围槽')
  assert.equal(
    choice.params?.[migrationParameterKey(appearance.themeId, 'transition.page', 'direction')],
    appearance.pageTransitionDirection,
    '切页码雨方向未写入主题参数'
  )

  assert.equal(settings.sceneAtmosphere, appearance.sceneAtmosphere,
    '启动器全局场景氛围未切换到正式版主题')
  assert.deepEqual(settings.themeAreas ?? {}, {}, '旧启动器区域主题应清空')
  assert.deepEqual(settings.themeLocks ?? {}, {}, '旧区域锁定应清空')
  assert.equal(settings.legacyClickWork, undefined, '旧全局点击作品应被清除')

  for (const app of apps) {
    assert.equal(app.launchWork, appearance.launchWork,
      `应用 ${app.name ?? app.id} 的启动作品未切换`)
    assert.equal(app.launchEffect, 'none',
      `应用 ${app.name ?? app.id} 不应保留覆盖主题的本地启动特效`)
    assert.equal(app.kevinHud?.skin, appearance.hudSkin,
      `应用 ${app.name ?? app.id} 的 HUD 皮肤未切换`)
    assert.equal(
      app.themeWorkParams?.[migrationParameterKey(appearance.launchWork, 'transition.launch', 'direction')],
      appearance.launchTransitionDirection,
      `应用 ${app.name ?? app.id} 的启动码雨方向未写入`
    )
    assert.equal(app.clickWork, undefined, `应用 ${app.name ?? app.id} 的旧点击作品应被清除`)
    assert.equal(app.ambienceWork, undefined, `应用 ${app.name ?? app.id} 的旧氛围作品应被清除`)

    const keep = preserved[app.id]
    if (keep && Object.hasOwn(keep, 'themeColor')) {
      assert.equal(app.themeColor, keep.themeColor, `应用 ${app.name ?? app.id} 的主题色不应被迁移覆盖`)
    }
    if (keep && Object.hasOwn(keep, 'glassMaterial')) {
      assert.equal(app.glass?.material, keep.glassMaterial,
        `应用 ${app.name ?? app.id} 的用户材质不应被迁移覆盖`)
    }
  }

  return {
    themeId: appearance.themeId,
    sceneAtmosphere: settings.sceneAtmosphere,
    clickWork: choice.click,
    holdWork: choice.hold,
    pageTransitionDirection: appearance.pageTransitionDirection,
    launchTransitionDirection: appearance.launchTransitionDirection,
    hudSkin: apps[0].kevinHud?.skin ?? null,
    apps: apps.length
  }
}

/** A completed ledger is the durable one-time receipt; nothing may be replayed. */
export function assertStableMigrationJournal(journal, { version, from, wallpaper, policy } = {}) {
  assert.ok(record(journal), '缺少 3.1.0 升级日志')
  assert.equal(journal.schema, 1)
  assert.equal(journal.target, version ?? STABLE_MIGRATION_VERSION)
  assert.equal(journal.from, from)
  if (policy) assert.deepEqual(journal.policy, policy, '升级日志保存的配方与安装包不一致')
  assert.equal(journal.phase, 'complete', '3.1.0 一次性任务未完成')
  assert.equal(journal.fatalError, null, '3.1.0 一次性任务仍报告致命错误')
  assert.equal(journal.appearanceDone, true, '外观任务未记录完成')
  assert.deepEqual(journal.operations?.map(operation => operation.id),
    [...STABLE_MIGRATION_OPERATIONS], '已保存的升级任务顺序不符')
  assert.ok(journal.operations.every(operation => operation.phase === 'done'),
    '存在未完成的 3.1.0 一次性任务')
  assert.ok(Array.isArray(journal.tasks), '缺少壁纸任务记录')
  for (const task of journal.tasks) {
    assert.ok(task.outcome === 'done' || task.outcome === 'skipped',
      `壁纸任务 ${task.wallpaperName} 未完成：${task.outcome}`)
  }
  if (wallpaper) {
    const task = journal.tasks.find(item => item.wallpaperId === wallpaper.wallpaperId)
    assert.ok(task, '升级日志缺少视频壁纸任务')
    assert.equal(task.kind, 'video', '测试视频壁纸被识别为图片')
    assert.equal(task.file, wallpaper.file, '视频壁纸文件在升级日志中被替换')
    assert.equal(task.local, true, '视频壁纸应由主进程直接迁移，不能进入模型队列')
    assert.equal(task.outcome, 'done', '视频壁纸任务未完成')
  }
  return journal
}

/** Video wallpapers must become one-layer depth without changing the source. */
export function assertSingleDepthWallpaper(config, wallpaper) {
  const app = config?.apps?.find(entry => entry.id === wallpaper.appId)
  assert.ok(app, '迁移后找不到测试应用')
  const item = app.wallpapers?.find(entry => entry.id === wallpaper.wallpaperId)
  assert.ok(item, '迁移后找不到测试壁纸')
  assert.equal(item.file, wallpaper.file, '迁移不得替换壁纸源文件')
  assert.equal(item.name, wallpaper.name, '迁移不得改写壁纸显示名')
  assert.equal(item.depth?.settings?.mode, 'single', '视频壁纸应落为单层景深')
  return item
}

function assertWallpaperIndex(app, label) {
  const count = Array.isArray(app.wallpapers) ? app.wallpapers.length : 0
  assert.ok(Number.isSafeInteger(app.wallpaperIndex) && app.wallpaperIndex >= 0,
    `${label} 的当前壁纸序号无效`)
  assert.ok(app.wallpaperIndex < Math.max(1, count),
    `${label} 的当前壁纸序号超出壁纸列表`)
}

/**
 * A real restart must preserve the migrated appearance, HUD, wallpaper
 * sources/list/depth/rotation strategy and every other saved setting.
 *
 * The one permitted drift is the runtime selection: `appSwitch`,
 * `launcherStart` and `interval` intentionally advance the shown wallpaper on
 * each real startup, and the app store writes the generic `updatedAt` with that
 * rotation. Those two fields are therefore excluded only for startup-rotation
 * triggers; the selection must still point inside the unchanged wallpaper list,
 * and every other trigger still has to keep both fields byte-identical.
 */
export function assertRestartStableAppearance(before, after) {
  assert.ok(record(before) && record(after), '缺少重启前后的外观快照')
  assert.deepEqual(after.choice, before.choice, '重启不得改变主题选择、HUD 或外观参数')
  assert.deepEqual(after.settings, before.settings, '重启不得改变启动器设置')
  assert.ok(Array.isArray(before.apps) && Array.isArray(after.apps), '缺少重启前后的应用快照')
  assert.equal(after.apps.length, before.apps.length, '重启不得增删应用')

  for (const [index, prior] of before.apps.entries()) {
    const next = after.apps[index]
    assert.ok(record(prior) && record(next), '重启前后的应用快照格式无效')
    assert.equal(next.id, prior.id, '重启不得重排应用列表')
    const label = `应用 ${prior.name ?? prior.id}`
    const {
      wallpaperIndex: priorIndex,
      updatedAt: priorUpdatedAt,
      ...priorRest
    } = prior
    const {
      wallpaperIndex: nextIndex,
      updatedAt: nextUpdatedAt,
      ...nextRest
    } = next

    assert.deepEqual(nextRest, priorRest,
      `重启不得改变${label}的壁纸来源/列表/景深/轮换策略或外观配置`)
    assertWallpaperIndex(next, label)

    const startupRotation = STARTUP_ROTATION_TRIGGERS.has(next.wallpaperSettings?.trigger)
    if (!startupRotation) {
      assert.equal(nextIndex, priorIndex, `重启不得改变${label}的壁纸选择`)
      assert.equal(nextUpdatedAt, priorUpdatedAt, `重启不得改写${label}的更新时间`)
      continue
    }
    // A no-op rotation (fewer than two wallpapers) still saves `updatedAt`, but
    // cannot move the selection.
    if (!Array.isArray(next.wallpapers) || next.wallpapers.length <= 1) {
      assert.equal(nextIndex, priorIndex, `重启不得改变${label}的壁纸选择`)
    }
    if (nextUpdatedAt !== priorUpdatedAt) {
      const from = Date.parse(priorUpdatedAt)
      const to = Date.parse(nextUpdatedAt)
      assert.ok(Number.isFinite(from) && Number.isFinite(to) && to >= from,
        `重启后${label}的更新时间无效或回退`)
    }
  }

  return after
}

export async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8'))
}

export async function assertUpgradeReceiptConsumed(dataDir) {
  const file = join(dataDir, 'upgrade-source.json')
  const end = Date.now() + 10_000
  while (Date.now() < end) {
    try {
      await stat(file)
      await delay(200)
    } catch (error) {
      if (error.code === 'ENOENT') return
      throw error
    }
  }
  assert.fail('一次性升级凭证应在完成后清除')
}

async function statusOf(ui) {
  return ui.run('window.api.upgradeMigrationStatus()')
}

async function advanceIfPending(ui, status) {
  if (status?.active && status.operations?.some(operation => operation.phase === 'pending')) {
    return ui.run('window.api.upgradeMigrationAdvance()')
  }
  return status
}

function reviewDomExpression() {
  return `(() => {
    const workspace = document.querySelector('.upgrade-loading')
    const review = workspace?.querySelector('.game-discovery')
    if (!workspace || !review) return null
    const rect = review.getBoundingClientRect()
    return {
      review: workspace.getAttribute('data-review'),
      visible: rect.width > 0 && rect.height > 0 && review.checkVisibility({ visibilityProperty: true }),
      candidates: review.querySelectorAll('.game-discovery-item').length,
      completeButton: [...review.querySelectorAll('button')].some(button =>
        button.textContent.trim() === '完成核对' && !button.disabled &&
        button.checkVisibility({ visibilityProperty: true }))
    }
  })()`
}

async function waitActive(ui, version, from) {
  const end = Date.now() + 90_000
  let last = null
  while (Date.now() < end) {
    const status = await statusOf(ui)
    last = status
    if (status?.fatalError) throw new Error('3.1.0 升级准备失败：' + status.fatalError)
    if (status?.active && status.target === version && status.from === from) return status
    if (status?.phase === 'complete') {
      throw new Error('3.1.0 一次性任务在复核前已经完成，无法验证查找/恢复流程')
    }
    await delay(300)
  }
  throw new Error('等待 3.1.0 一次性任务启动超时：' + JSON.stringify(last))
}

async function waitForDiscoveryReview(ui) {
  const end = Date.now() + 120_000
  let last = null
  while (Date.now() < end) {
    let status = await statusOf(ui)
    last = status
    if (status?.fatalError) throw new Error('3.1.0 游戏查找失败：' + status.fatalError)
    const operation = status?.operations?.find(item => item.id === 'discover-games')
    if (!operation) throw new Error('3.1.0 升级任务缺少游戏查找步骤')
    if (operation.phase === 'failed') throw new Error('3.1.0 游戏查找失败：' + operation.message)
    if (operation.phase === 'done') {
      throw new Error('3.1.0 游戏查找没有可复核的结果，验收夹具未被识别')
    }
    if (operation.phase === 'running' && operation.result) {
      const dom = await ui.run(reviewDomExpression())
      if (dom?.visible && dom.review === 'true' && dom.candidates > 0) {
        return { status, operation, dom }
      }
    }
    status = await advanceIfPending(ui, status)
    if (status?.fatalError) throw new Error('3.1.0 游戏查找失败：' + status.fatalError)
    await delay(300)
  }
  throw new Error('等待 3.1.0 游戏查找复核界面超时：' + JSON.stringify(last))
}

async function waitComplete(ui) {
  const end = Date.now() + 120_000
  let last = null
  while (Date.now() < end) {
    let status = await statusOf(ui)
    last = status
    if (status?.fatalError) throw new Error('3.1.0 一次性任务失败：' + status.fatalError)
    if (!status?.active && status?.phase === 'complete') return status
    status = await advanceIfPending(ui, status)
    if (!status?.active && status?.phase === 'complete') return status
    if (status?.canRetry) throw new Error('3.1.0 一次性任务需要重试：' + (status.errors ?? []).join('；'))
    await delay(300)
  }
  throw new Error('等待 3.1.0 一次性任务完成超时：' + JSON.stringify(last))
}

async function appearanceSnapshot(ui) {
  return ui.run(`(async () => {
    const registry = await window.api.themeRegistry()
    const settings = await window.api.getLauncherSettings()
    const apps = await window.api.listApps()
    return { choice: registry.choice, settings, apps }
  })()`)
}

async function waitNormalUi(ui) {
  const end = Date.now() + 60_000
  while (Date.now() < end) {
    const rendered = await ui.run('(document.querySelector("#root")?.childElementCount ?? 0) > 0')
    if (rendered) {
      const migration = await ui.run('Boolean(document.querySelector(".upgrade-loading"))')
      if (!migration) return
    }
    await delay(300)
  }
  throw new Error('重启后没有进入正常启动器界面，升级工作区仍然存在')
}

/**
 * Drive the real one-time upgrade on an installed candidate.
 *
 * The caller supplies `restart`, which must launch the same installed entry and
 * resolve to a fresh debug bridge. The helper restarts once while the discovery
 * review is visible (resume) and once after completion (one-time proof).
 *
 * A stable release introduction cannot wait for that final restart: the normal
 * renderer auto-acknowledges it as soon as it is shown. When `featureIntro` is
 * supplied, its `capture` callback runs after the batch settles and before the
 * helper closes the window; `restarted` then checks the fresh process.
 */
export async function runStableMigrationAcceptance(ui, {
  version,
  fromVersion,
  dataDir,
  policy,
  restart,
  preserved = {},
  wallpaper,
  receiptConsumed = true,
  featureIntro
}) {
  const appearance = assertStableMigrationPolicy(policy, version)
  let current = ui
  const initial = await waitActive(current, version, fromVersion)
  assert.deepEqual(initial.operations?.map(operation => operation.id),
    [...STABLE_MIGRATION_OPERATIONS], '运行中的 3.1.0 任务顺序不符')

  const firstReview = await waitForDiscoveryReview(current)
  assert.equal(firstReview.dom.completeButton, true, '游戏查找复核页缺少可用的完成核对按钮')
  assert.ok(firstReview.operation.result.candidates.length >= firstReview.dom.candidates,
    '复核列表缺少查找结果中的候选游戏')
  const appsBefore = (await current.run('window.api.listApps()')).length
  const beforeAppearance = await appearanceSnapshot(current)
  assert.notEqual(beforeAppearance.choice?.global, appearance.themeId,
    '外观任务不应在游戏查找复核之前执行')

  await current.close()
  current = await restart()
  const resumed = await waitActive(current, version, fromVersion)
  assert.deepEqual(resumed.operations?.map(operation => operation.id),
    [...STABLE_MIGRATION_OPERATIONS], '恢复后的 3.1.0 任务顺序不符')
  const secondReview = await waitForDiscoveryReview(current)
  assert.deepEqual(secondReview.operation.result, firstReview.operation.result,
    '重启后应恢复同一份游戏查找结果，而不是重新扫描或被清空')
  assert.equal(secondReview.dom.candidates, firstReview.dom.candidates,
    '重启后复核列表中的候选数量发生了变化')
  assert.equal((await current.run('window.api.listApps()')).length, appsBefore,
    '未确认的游戏查找不得自动导入应用')

  const review = await current.run(
    "window.api.upgradeMigrationAction('discover-games','reviewed')"
  )
  assert.equal(review?.operations?.find(operation => operation.id === 'discover-games')?.phase,
    'done', '完成后游戏查找步骤应标记完成')
  const completed = await waitComplete(current)
  assert.equal(completed.phase, 'complete')
  assert.equal(completed.active, false)
  assert.ok(completed.operations.every(operation => operation.phase === 'done'),
    '3.1.0 一次性任务没有全部完成')
  assert.equal((await current.run('window.api.listApps()')).length, appsBefore,
    '只完成核对、不勾选时不得自动添加游戏')

  const appliedAppearance = await appearanceSnapshot(current)
  const migrated = assertMigratedAppearance(policy, appliedAppearance, preserved)

  const journalFile = join(dataDir, `upgrade-migration-${version}.json`)
  const journal = await readJson(journalFile)
  assertStableMigrationJournal(journal, { version, from: fromVersion, wallpaper, policy })
  const config = await readJson(join(dataDir, 'config.json'))
  const wallpaperProof = wallpaper ? assertSingleDepthWallpaper(config, wallpaper) : null

  // The real dialog appears once the migration workspace releases the renderer.
  // Capture it before the final close/restart consumes its one-time marker.
  const introProof = featureIntro ? await featureIntro.capture(current) : null
  if (receiptConsumed) await assertUpgradeReceiptConsumed(dataDir)

  // Baseline after the introduction marker is confirmed: booting the normal UI
  // legitimately advances an `appSwitch` / `launcherStart` / `interval`
  // wallpaper once, and that write must not be blamed on the restart.
  const afterAppearance = await appearanceSnapshot(current)
  const journalBytes = await readFile(journalFile)
  await current.close()
  current = await restart()
  await waitNormalUi(current)
  const restarted = await statusOf(current)
  assert.equal(restarted.active, false, '重启后不应再次进入 3.1.0 一次性任务')
  assert.equal(restarted.phase, 'complete', '重启后应保留已完成批次记录')
  assertRestartStableAppearance(afterAppearance, await appearanceSnapshot(current))
  assert.deepEqual(await readFile(journalFile), journalBytes,
    '重启不得重写或回退已完成的升级日志')
  if (featureIntro) await featureIntro.restarted(current, introProof)
  if (receiptConsumed) await assertUpgradeReceiptConsumed(dataDir)

  return {
    ui: current,
    proof: {
      target: version,
      from: fromVersion,
      operations: [...STABLE_MIGRATION_OPERATIONS],
      appearance: migrated,
      discovery: {
        candidates: firstReview.dom.candidates,
        reviewVisible: true,
        resumed: true,
        reviewed: true,
        autoImported: false
      },
      wallpaper: wallpaper ? {
        appId: wallpaper.appId,
        wallpaperId: wallpaper.wallpaperId,
        file: wallpaperProof.file,
        mode: wallpaperProof.depth.settings.mode
      } : null,
      journal: { phase: journal.phase, tasks: journal.tasks.length, stableAfterRestart: true },
      receiptConsumed: receiptConsumed,
      ...(introProof ? { featureIntro: introProof } : {})
    }
  }
}
