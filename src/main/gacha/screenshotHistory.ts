import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { GachaRecord } from '@shared/types'
import { gachaWallTime } from './gachaTime'
import {
  inspectScreenshotSelection,
  materializeScreenshot,
  normalizeScreenshotSelection,
  SCREENSHOT_HISTORY_IMAGE_LIMITS,
  type MaterializedScreenshot
} from './screenshotHistoryImage'
import {
  recognizeScreenshotWithWindowsOcr,
  ScreenshotHistoryOcrError,
  type ScreenshotHistoryOcrPage
} from './screenshotHistoryOcr'
import { parseScreenshotHistoryPage, type ParsedScreenshotHistoryPage } from './screenshotHistoryParser'
import {
  screenshotHistoryProfile,
  type ScreenshotHistoryConfirmation,
  type ScreenshotHistoryIssue,
  type ScreenshotHistoryPreview,
  type ScreenshotHistoryPreviewRow,
  type ScreenshotHistoryProfile,
  type ScreenshotHistoryProgress,
  type ScreenshotHistoryRowEdit,
  type ScreenshotHistorySource
} from './screenshotHistoryTypes'
import { asGachaGame } from './newGames'

/**
 * Offline screenshot history import for 《异环》 (stable id `nte`), reusable for
 * a future new game by adding a profile.
 *
 * Source notes (behaviour only; no third-party code, fixtures or game data is
 * copied):
 * - Verified player screenshot fields: up to five rows per page (fewer only when
 *   the page indicator proves it is the last page), item name, quantity,
 *   second-level obtain time, a die icon or explicit 集点赠礼 text on the left,
 *   and a bottom page indicator such as `1/3`.
 *   https://www.taptap.cn/moment/796387743037915689
 * - wzyboy/nte-dice-analysis@b2c3dde9196684c4fce8f7c8b6a509164f3e72bc
 *   README.md: player-selected complete Simplified-Chinese screenshots are
 *   recognised locally; no console/screen capture or credential access.
 *
 * A row whose left column explicitly says 集点赠礼 is not a roll. Rarity 5 is
 * only an item rarity (vehicle/glider paints and outfits can be 5★), and a
 * fork/arc row is one item, not one 研募. The screenshot proves only its own
 * page/row position; no server roll identifier or timezone is invented.
 *
 * The importer never reads the screen, clipboard, account, network or game
 * process. It only copies the user's selected files (read-only) into a private
 * temporary directory, runs Windows.Media.Ocr on demand, and returns preview
 * rows. It does not persist a record; the caller must show the preview and get
 * explicit confirmation before calling buildScreenshotHistoryRecords().
 */

const MAX_UID = 128
const MAX_ITEM_NAME = 256
const MAX_POOL_NAME = 200
const MAX_POOL_ID = 200
const MAX_COUNT = 9999
const WALL_CLOCK = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/
const FINGERPRINT = /^[a-f0-9]{64}$/
const UID_PATTERN = /^[a-zA-Z0-9_-]{0,128}$/
const SCREENSHOT_RECORD_ID = /^([a-z0-9_-]+)::screenshot:([a-f0-9]{64}):(\d+)$/i

export interface ScreenshotHistoryAnalyzeInput {
  /** Stable game id; currently only `nte` has a verified screenshot profile. */
  game: unknown
  /** Paths returned by the player's own file picker. Validated again here. */
  files: unknown
  signal?: AbortSignal
  onProgress?: (progress: ScreenshotHistoryProgress) => void
}

export interface ScreenshotHistoryDependencies {
  /** Test seam; production uses Windows.Media.Ocr only. */
  ocrFile?: (path: string, signal?: AbortSignal) => Promise<ScreenshotHistoryOcrPage>
  /** Test seam for the private temporary directory. */
  createTempDirectory?: () => Promise<string>
  removeTempDirectory?: (path: string) => Promise<void>
}

interface MaterializedPage extends MaterializedScreenshot {
  sourceIndex: number
  tempPath: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function requireAppId(appId: unknown): string {
  if (typeof appId !== 'string' || !/^[a-z0-9_-]{1,128}$/i.test(appId)) {
    throw new Error('无效的应用编号')
  }
  return appId
}

function checkedText(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string') throw new Error(`${label}无效`)
  const text = value.trim()
  if (!text || text.length > max || /[\u0000-\u001f\u007f]/.test(text)) {
    throw new Error(`${label}无效`)
  }
  return text
}

function checkedUid(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new Error('UID 格式无效')
  const uid = value.trim()
  if (!UID_PATTERN.test(uid) || uid.length > MAX_UID) throw new Error('UID 格式无效，可直接留空')
  return uid
}

function checkedRank(value: unknown, topRank: number, label: string): number {
  if (value === undefined || value === null || value === '') return 0
  const rank = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN
  if (!Number.isSafeInteger(rank) || rank < 0 || rank > topRank) {
    throw new Error(`${label}稀有度需在 0–${topRank} 之间；0 表示未确认`)
  }
  return rank
}

function checkedCount(value: unknown): number {
  const count = typeof value === 'number'
    ? value
    : typeof value === 'string' && /^[1-9]\d{0,3}$/.test(value.trim()) ? Number(value) : NaN
  if (!Number.isSafeInteger(count) || count < 1 || count > MAX_COUNT) {
    throw new Error(`数量需为 1–${MAX_COUNT} 的整数`)
  }
  return count
}

function checkedTime(value: unknown): string {
  if (typeof value !== 'string') throw new Error('取得时间无效')
  const time = value.trim()
  if (!WALL_CLOCK.test(time) || gachaWallTime(time) === undefined) {
    throw new Error('取得时间需为有效的 YYYY-MM-DD HH:MM:SS')
  }
  return time
}

function categories(profile: ScreenshotHistoryProfile): Set<string> {
  return new Set(profile.categories.map((category) => category.id))
}

/** Accept either the stable category id or the visible label shown in the preview. */
function resolveCategory(profile: ScreenshotHistoryProfile, value: unknown): string | undefined {
  const text = checkedText(value, '卡池类型', 32)
  return profile.categories.find((category) => category.id === text || category.label === text)?.id
}

function pageSet(sources: readonly { pageNumber: number | null; pageTotal: number | null }[]): {
  pagesSeen: number[]
  pagesTotal: number | null
  missingPages: number[] | null
  duplicatePages: number[]
  pageSetComplete: boolean | null
} {
  const pageNumbers = sources.map((source) => source.pageNumber)
  const totals = sources.map((source) => source.pageTotal)
  const knownPages = pageNumbers.filter((page): page is number => page !== null)
  const knownTotals = totals.filter((total): total is number => total !== null)
  const pagesSeen = [...new Set(knownPages)].sort((left, right) => left - right)
  const duplicatePages = pagesSeen.filter((page) => knownPages.filter((value) => value === page).length > 1)
  const uniqueTotals = [...new Set(knownTotals)]
  const pagesTotal = uniqueTotals.length === 1 && knownTotals.length === sources.length && sources.length
    ? uniqueTotals[0]
    : null
  const allPageNumbersKnown = knownPages.length === sources.length
  const missingPages = pagesTotal !== null && allPageNumbersKnown
    ? Array.from({ length: pagesTotal }, (_, index) => index + 1).filter((page) => !pagesSeen.includes(page))
    : null
  const complete = missingPages !== null ? missingPages.length === 0 && duplicatePages.length === 0 : null
  return { pagesSeen, pagesTotal, missingPages, duplicatePages, pageSetComplete: complete }
}

function buildPreview(
  profile: ScreenshotHistoryProfile,
  pages: readonly ParsedScreenshotHistoryPage[],
  initialIssues: readonly ScreenshotHistoryIssue[]
): ScreenshotHistoryPreview {
  const sources = pages.map((page) => page.source)
  const rows = pages.flatMap((page) => page.rows)
  const issues = [...initialIssues, ...pages.flatMap((page) => page.issues)]
  const state = pageSet(sources)
  for (const page of state.duplicatePages) {
    const indices = sources.filter((source) => source.pageNumber === page).map((source) => source.sourceIndex + 1)
    issues.push({
      code: 'page-duplicate',
      severity: 'error',
      message: `第 ${page} 页出现了多张不同来源的截图（第 ${indices.join('、')} 张），请只保留一张。`
    })
  }
  const knownTotals = sources
    .map((source) => source.pageTotal)
    .filter((total): total is number => total !== null)
  if (new Set(knownTotals).size > 1) {
    issues.push({
      code: 'page-total-mismatch',
      severity: 'error',
      message: '各页底部总页数不一致，不能安全地合并这些截图。'
    })
  }
  if (state.missingPages?.length) {
    issues.push({
      code: 'page-set-incomplete',
      severity: 'warning',
      message: `选中截图缺少第 ${state.missingPages.join('、')} 页；导入时需确认，且不会计算保底。`
    })
  }
  if (state.pageSetComplete === null) {
    issues.push({
      code: 'page-set-unknown',
      severity: 'warning',
      message: '无法确认页码是否齐全；导入时需确认，且不会计算保底。'
    })
  }
  const canFinalize = !issues.some((issue) => issue.severity === 'error')
  return {
    format: 'kevinlauncher-screenshot-history-preview',
    version: 1,
    batchId: randomUUID(),
    game: profile.game,
    profileId: profile.id,
    sources,
    rows,
    issues,
    completeness: {
      rowsPerPage: profile.rowsPerPage,
      pagesSeen: state.pagesSeen,
      pagesTotal: state.pagesTotal,
      missingPages: state.missingPages,
      duplicatePages: state.duplicatePages,
      pageSetComplete: state.pageSetComplete,
      pityComputable: false,
      pityNote: '截图不含官方保底契约或跨页来源顺序；即使页码齐全也不计算保底。'
    },
    canFinalize,
    requiresAcknowledgement: state.pageSetComplete !== true,
    notes: [
      profile.hint,
      `每页最多 ${profile.rowsPerPage} 行；能确认是最后一页时可少于 ${profile.rowsPerPage} 行。道具名和取得时间来自本机 OCR，数量缺失时需在预览中补齐。`,
      '左栏文字为「集点赠礼」的行是赠礼，不是一抽：不会写入抽卡记录，也不计入抽数；页面完整性仍按截图中的原行数（含赠礼）判断。',
      '5★ 只代表物品稀有度：历史页也可能显示车辆/滑翔翼涂装、时装等非角色奖励；截图不提供物品类别，不能仅凭 5★ 认定 S 角色。',
      '弧盘研募的一次研募包含 10 个弧盘；截图逐行是单件奖励，未提供研募批次，不能把单件算作一次研募。',
      '截图没有服务器掷骰序号；同一秒或相邻行不证明是连续服务器记录，本功能不计算保底。',
      '无法从截图可靠确认的稀有度、卡池、分类和 UID 需由你确认，UID 可以留空。',
      '整页经确认的内容与已导入记录完全相同时不会重复写入；只有部分重叠时会明确提示你先核对，不会静默合并。',
      '缺页、重复页和不同批次的截图不会被当成完整保底区间；本功能不计算保底。'
    ]
  }
}

async function defaultCreateTempDirectory(): Promise<string> {
  return fs.mkdtemp(join(tmpdir(), 'kl-screenshot-history-'))
}

async function defaultRemoveTempDirectory(path: string): Promise<void> {
  await fs.rm(path, { recursive: true, force: true })
}

/**
 * Analyze selected JPG/PNG history pages into preview rows. No records are
 * persisted. The caller must display the preview and obtain confirmation.
 */
export async function analyzeScreenshotHistory(
  input: ScreenshotHistoryAnalyzeInput,
  dependencies: ScreenshotHistoryDependencies = {}
): Promise<ScreenshotHistoryPreview> {
  if (!isRecord(input)) throw new Error('截图导入参数无效')
  const profile = screenshotHistoryProfile(input.game)
  if (!profile) throw new Error('暂时只支持已核实布局的《异环》历史页截图')
  const signal = input.signal
  signal?.throwIfAborted()
  const paths = normalizeScreenshotSelection(input.files)
  const progress = (value: ScreenshotHistoryProgress): void => input.onProgress?.(value)
  progress({ phase: 'validating', completed: 0, total: paths.length })
  const selected = await inspectScreenshotSelection(paths)
  signal?.throwIfAborted()
  const createTempDirectory = dependencies.createTempDirectory ?? defaultCreateTempDirectory
  const removeTempDirectory = dependencies.removeTempDirectory ?? defaultRemoveTempDirectory
  let tempRoot: string | undefined
  try {
    try {
      tempRoot = await createTempDirectory()
    } catch {
      throw new Error('无法创建截图识别的临时目录')
    }
    const pages: ParsedScreenshotHistoryPage[] = []
    const materialized: MaterializedPage[] = []
    const seenHashes = new Map<string, number>()
    const initialIssues: ScreenshotHistoryIssue[] = []
    let actualBytes = 0
    for (let index = 0; index < selected.length; index++) {
      signal?.throwIfAborted()
      const destination = join(tempRoot, `page-${String(index + 1).padStart(3, '0')}.png`)
      const info = await materializeScreenshot(selected[index], destination, signal)
      actualBytes += info.bytes
      if (actualBytes > SCREENSHOT_HISTORY_IMAGE_LIMITS.maxTotalBytes) {
        throw new Error('所选截图合计超过大小上限')
      }
      const duplicateOf = seenHashes.get(info.fingerprint)
      if (duplicateOf !== undefined) {
        initialIssues.push({
          code: 'duplicate-source',
          severity: 'warning',
          sourceIndex: index,
          message: `第 ${index + 1} 张截图与第 ${duplicateOf + 1} 张完全相同，已忽略重复页。`
        })
        continue
      }
      seenHashes.set(info.fingerprint, index)
      const tempPath = join(tempRoot, `page-${String(index + 1).padStart(3, '0')}.${info.mediaType === 'png' ? 'png' : 'jpg'}`)
      if (tempPath !== destination) await fs.rename(destination, tempPath)
      materialized.push({
        sourceIndex: index,
        tempPath,
        fingerprint: info.fingerprint,
        bytes: info.bytes,
        mediaType: info.mediaType,
        width: info.width,
        height: info.height
      })
    }

    for (let index = 0; index < materialized.length; index++) {
      signal?.throwIfAborted()
      const page = materialized[index]
      progress({
        phase: 'ocr',
        completed: index,
        total: materialized.length,
        sourceIndex: page.sourceIndex
      })
      let ocr: ScreenshotHistoryOcrPage
      try {
        ocr = dependencies.ocrFile
          ? await dependencies.ocrFile(page.tempPath, signal)
          : await recognizeScreenshotWithWindowsOcr(page.tempPath, { signal })
      } catch (error) {
        if (signal?.aborted) {
          throw new ScreenshotHistoryOcrError('ocr-cancelled', '已取消截图识别。')
        }
        if (error instanceof ScreenshotHistoryOcrError) {
          throw new ScreenshotHistoryOcrError(
            error.code,
            `第 ${page.sourceIndex + 1} 张截图：${error.message}`,
            { detail: error.detail, languages: error.languages }
          )
        }
        throw new Error(`第 ${page.sourceIndex + 1} 张截图识别失败，请重试`)
      }
      signal?.throwIfAborted()
      if (ocr.width !== page.width || ocr.height !== page.height) {
        throw new Error(`第 ${page.sourceIndex + 1} 张截图的 OCR 尺寸不一致，请重新选择`)
      }
      pages.push(parseScreenshotHistoryPage({
        ocr,
        profile,
        fingerprint: page.fingerprint,
        sourceIndex: page.sourceIndex,
        mediaType: page.mediaType,
        bytes: page.bytes
      }))
    }
    signal?.throwIfAborted()
    const preview = buildPreview(profile, pages, initialIssues)
    progress({ phase: 'done', completed: materialized.length, total: materialized.length })
    return preview
  } catch (error) {
    if (signal?.aborted) throw new Error('已取消截图识别')
    throw error
  } finally {
    if (tempRoot) await removeTempDirectory(tempRoot).catch(() => undefined)
  }
}

function validatePreview(
  preview: ScreenshotHistoryPreview
): { profile: ScreenshotHistoryProfile; rows: ScreenshotHistoryPreviewRow[]; sources: ScreenshotHistorySource[] } {
  if (!isRecord(preview)) throw new Error('截图预览格式无效，请重新识别')
  if (preview.format !== 'kevinlauncher-screenshot-history-preview' || preview.version !== 1) {
    throw new Error('截图预览版本无效，请重新识别')
  }
  const profile = screenshotHistoryProfile(preview.game)
  if (!profile || profile.id !== preview.profileId) throw new Error('截图预览的游戏或布局无效')
  if (!preview.canFinalize) throw new Error('当前截图预览仍有错误，请处理后再确认')
  if (!Array.isArray(preview.sources) || !preview.sources.length ||
      preview.sources.length > SCREENSHOT_HISTORY_IMAGE_LIMITS.maxFiles) {
    throw new Error('截图预览页数无效')
  }
  if (!Array.isArray(preview.rows) || preview.rows.length > preview.sources.length * profile.rowsPerPage) {
    throw new Error('截图预览行数无效')
  }
  const sourceMap = new Map<string, ScreenshotHistorySource>()
  const sourceIndices = new Set<number>()
  for (const raw of preview.sources) {
    if (!isRecord(raw) || typeof raw.fingerprint !== 'string' || !FINGERPRINT.test(raw.fingerprint) ||
        sourceMap.has(raw.fingerprint) || !Number.isSafeInteger(raw.sourceIndex) ||
        raw.sourceIndex < 0 || raw.sourceIndex >= SCREENSHOT_HISTORY_IMAGE_LIMITS.maxFiles ||
        sourceIndices.has(raw.sourceIndex) ||
        raw.mediaType !== 'png' && raw.mediaType !== 'jpeg' ||
        !Number.isSafeInteger(raw.width) || !Number.isSafeInteger(raw.height) ||
        raw.width < SCREENSHOT_HISTORY_IMAGE_LIMITS.minWidth || raw.height < SCREENSHOT_HISTORY_IMAGE_LIMITS.minHeight ||
        raw.width > SCREENSHOT_HISTORY_IMAGE_LIMITS.maxDimension ||
        raw.height > SCREENSHOT_HISTORY_IMAGE_LIMITS.maxDimension ||
        raw.width * raw.height > SCREENSHOT_HISTORY_IMAGE_LIMITS.maxPixels ||
        !Number.isSafeInteger(raw.rowCount) || raw.rowCount < 1 || raw.rowCount > profile.rowsPerPage) {
      throw new Error('截图预览页数据无效')
    }
    const rowCount = raw.rowCount as number
    if (raw.pageNumber !== null && (!Number.isSafeInteger(raw.pageNumber) || raw.pageNumber < 1 || raw.pageNumber > 999)) {
      throw new Error('截图预览页码无效')
    }
    if (raw.pageTotal !== null && (!Number.isSafeInteger(raw.pageTotal) || raw.pageTotal < 1 || raw.pageTotal > 999 ||
        typeof raw.pageNumber === 'number' && raw.pageNumber > raw.pageTotal)) {
      throw new Error('截图预览总页数无效')
    }
    if ((raw.pageNumber === null) !== (raw.pageTotal === null)) throw new Error('截图预览页码与总页数不一致')
    const reliableLastPage = typeof raw.pageNumber === 'number' && typeof raw.pageTotal === 'number' &&
      raw.pageNumber === raw.pageTotal
    if (!reliableLastPage && rowCount !== profile.rowsPerPage) {
      throw new Error('截图预览页数据无效')
    }
    sourceIndices.add(raw.sourceIndex)
    sourceMap.set(raw.fingerprint, raw as unknown as ScreenshotHistorySource)
  }
  const knownPages = new Set<number>()
  for (const source of sourceMap.values()) {
    if (source.pageNumber === null) continue
    if (knownPages.has(source.pageNumber)) throw new Error(`第 ${source.pageNumber} 页有重复截图，请只保留一张`)
    knownPages.add(source.pageNumber)
  }
  const totals = [...sourceMap.values()].map((source) => source.pageTotal).filter((total): total is number => total !== null)
  if (new Set(totals).size > 1) throw new Error('各页总页数不一致，请重新选择完整截图')
  const rows: ScreenshotHistoryPreviewRow[] = []
  const keys = new Set<string>()
  const positions = new Map<string, Set<number>>()
  for (const raw of preview.rows) {
    if (!isRecord(raw) || typeof raw.key !== 'string' || typeof raw.fingerprint !== 'string' ||
        (raw.kind !== 'pull' && raw.kind !== 'gift') ||
        !sourceMap.has(raw.fingerprint) || !Number.isSafeInteger(raw.position) ||
        raw.position < 0 || raw.position >= profile.rowsPerPage || keys.has(raw.key)) {
      throw new Error('截图预览行数据无效')
    }
    const source = sourceMap.get(raw.fingerprint)!
    if (raw.position >= source.rowCount ||
        raw.sourceIndex !== source.sourceIndex || raw.pageNumber !== source.pageNumber ||
        raw.pageTotal !== source.pageTotal || raw.key !== `${raw.fingerprint}:${raw.position}`) {
      throw new Error('截图预览行与来源页不一致')
    }
    const rowPositions = positions.get(raw.fingerprint) ?? new Set<number>()
    if (rowPositions.has(raw.position)) throw new Error('截图预览行位置重复')
    rowPositions.add(raw.position)
    positions.set(raw.fingerprint, rowPositions)
    keys.add(raw.key)
    rows.push(raw as unknown as ScreenshotHistoryPreviewRow)
  }
  let expectedRows = 0
  for (const source of sourceMap.values()) {
    const rowPositions = positions.get(source.fingerprint)
    if (!rowPositions || rowPositions.size !== source.rowCount) {
      throw new Error(`截图 ${source.fingerprint.slice(0, 8)} 的页面行数不完整，请重新识别`)
    }
    for (let index = 0; index < source.rowCount; index++) {
      if (!rowPositions.has(index)) {
        throw new Error(`截图 ${source.fingerprint.slice(0, 8)} 的页面行数不完整，请重新识别`)
      }
    }
    expectedRows += source.rowCount
  }
  if (rows.length !== expectedRows) throw new Error('截图预览行数不完整')
  return { profile, rows, sources: [...sourceMap.values()] }
}

function rowEdit(confirmation: ScreenshotHistoryConfirmation, key: string): ScreenshotHistoryRowEdit | undefined {
  if (confirmation.rows === undefined) return undefined
  if (!isRecord(confirmation.rows)) throw new Error('逐行确认数据无效')
  const edit = confirmation.rows[key]
  if (edit === undefined) return undefined
  if (!isRecord(edit)) throw new Error('逐行确认数据无效')
  return edit
}

/**
 * Turn one confirmed preview batch into GachaRecord values. This function does
 * not write to disk, call IPC or merge another batch: the caller must persist
 * the returned records through the existing gacha store after showing the
 * preview. Rows with the same second/name are intentionally retained. A row
 * whose left column visibly says 集点赠礼 occupies a page slot for completeness
 * but is not a pull, so it produces no record.
 */
export function buildScreenshotHistoryRecords(
  preview: ScreenshotHistoryPreview,
  appId: string,
  confirmation: ScreenshotHistoryConfirmation
): GachaRecord[] {
  const admittedAppId = requireAppId(appId)
  if (!isRecord(confirmation)) throw new Error('截图确认数据无效')
  const { profile, rows, sources } = validatePreview(preview)
  const availableCategories = categories(profile)
  const categoryLabel = profile.categories.map((category) => category.label).join('或')
  let batchCategory: string | undefined
  if (confirmation.category !== undefined) {
    batchCategory = resolveCategory(profile, confirmation.category)
    if (batchCategory === undefined) throw new Error(`请确认卡池类型为${categoryLabel}`)
  }
  const batchPoolName = confirmation.poolName === undefined
    ? undefined
    : checkedText(confirmation.poolName, '卡池名称', MAX_POOL_NAME)
  const batchPoolId = confirmation.poolId === undefined
    ? undefined
    : checkedText(confirmation.poolId, '卡池编号', MAX_POOL_ID)
  const batchUid = checkedUid(confirmation.uid)
  const batchRank = checkedRank(confirmation.rankType, profile.topRank, '卡池')

  const state = pageSet(sources)
  if (state.pageSetComplete !== true && confirmation.acknowledgeIncompletePages !== true) {
    throw new Error('当前截图缺页或页码不完整；请在预览中确认后再导入。缺页记录不会计算保底。')
  }

  const rowsBySource = new Map<string, ScreenshotHistoryPreviewRow[]>()
  for (const row of rows) {
    const list = rowsBySource.get(row.fingerprint) ?? []
    list.push(row)
    rowsBySource.set(row.fingerprint, list)
  }
  const records: GachaRecord[] = []
  const seenRecordIds = new Set<string>()
  for (const source of sources) {
    const pageRows = (rowsBySource.get(source.fingerprint) ?? []).sort((left, right) => left.position - right.position)
    for (const row of pageRows) {
      if (row.kind === 'gift') continue
      const edit = rowEdit(confirmation, row.key)
      const category = edit?.category !== undefined
        ? resolveCategory(profile, edit.category)
        : batchCategory
      if (!category || !availableCategories.has(category)) {
        throw new Error(`请确认第 ${row.position + 1} 行的卡池类型（${categoryLabel}）`)
      }
      const poolName = edit?.poolName !== undefined
        ? checkedText(edit.poolName, '卡池名称', MAX_POOL_NAME)
        : batchPoolName
      if (!poolName) throw new Error(`请填写第 ${row.position + 1} 行所属卡池名称`)
      const suppliedPoolId = edit?.poolId !== undefined
        ? checkedText(edit.poolId, '卡池编号', MAX_POOL_ID)
        : batchPoolId
      const poolId = suppliedPoolId ?? `${profile.game}:screenshot:${createHash('sha256')
        .update(`${category}\u0000${poolName}`).digest('hex').slice(0, 20)}`
      const uid = edit?.uid !== undefined ? checkedUid(edit.uid) : batchUid
      const itemName = edit?.itemName !== undefined
        ? checkedText(edit.itemName, '道具名', MAX_ITEM_NAME)
        : checkedText(row.itemName, '道具名', MAX_ITEM_NAME)
      const time = checkedTime(edit?.time ?? row.time)
      const count = checkedCount(edit?.count !== undefined ? edit.count : row.count)
      const rankType = edit?.rankType !== undefined
        ? checkedRank(edit.rankType, profile.topRank, '记录')
        : batchRank
      const id = `${profile.game}::screenshot:${row.fingerprint}:${row.position}`
      if (seenRecordIds.has(id)) throw new Error('截图预览出现了重复行')
      seenRecordIds.add(id)
      const source = sources.find((candidate) => candidate.fingerprint === row.fingerprint)
      const record: GachaRecord = {
        id,
        appId: admittedAppId,
        game: asGachaGame(profile.game),
        uid,
        gachaType: category,
        poolId,
        bannerName: poolName,
        itemId: '',
        itemName,
        rankType,
        time,
        count,
        sourceExtra: {
          source: 'nte-screenshot-history',
          screenshot_fingerprint: row.fingerprint,
          // Human-readable, 1-based evidence: which selected file, page and row.
          screenshot_source_index: row.sourceIndex + 1,
          ...(row.pageNumber !== null ? { screenshot_page: row.pageNumber } : {}),
          ...(row.pageTotal !== null ? { screenshot_page_total: row.pageTotal } : {}),
          screenshot_row: row.position + 1,
          screenshot_row_kind: 'pull',
          ...(source?.ocrLanguage ? { screenshot_ocr_language: source.ocrLanguage } : {})
        }
      }
      // Deliberately left unset: timestampMs/timezone/seq/gachaId/pityAtPull and
      // any server roll label. The screenshot has no timezone, cross-page
      // source order or original roll identifier, and inventing one would make
      // a false pity calculation possible. The source page/row above is the
      // evidence that the file itself can actually prove.
      records.push(record)
    }
  }
  return records
}

export interface ScreenshotHistoryPageOverlap {
  /** Fingerprint of the newly recognised page that overlaps an existing page. */
  fingerprint: string
  /** Matching rows, counted as a multiset so two same-second identical pulls stay two. */
  matched: number
  total: number
}

export interface ScreenshotHistoryRecordFilter {
  /** Incoming records that are not a whole-page duplicate and may be written. */
  records: GachaRecord[]
  /** Rows skipped because their whole page was already imported. */
  skippedRows: number
  skippedPages: number
  /**
   * Pages that share only some rows with an already imported page. The caller
   * must ask the player to review these; they are never merged silently.
   */
  partialOverlap: ScreenshotHistoryPageOverlap[]
}

interface ScreenshotPageRow {
  position: number
  itemName: string
  time: string
  count: number
  rankType: number
}

interface ScreenshotPageGroup {
  fingerprint: string
  uid: string
  gachaType: string
  poolId: string
  rows: ScreenshotPageRow[]
  records: GachaRecord[]
  order: number
}

function groupScreenshotPages(records: readonly GachaRecord[]): ScreenshotPageGroup[] {
  const groups = new Map<string, ScreenshotPageGroup>()
  records.forEach((record, order) => {
    if (record.game !== 'nte') return
    const id = SCREENSHOT_RECORD_ID.exec(record.id)
    if (!id || id[1] !== record.game) return
    const position = Number(id[3])
    if (!Number.isSafeInteger(position) || position < 0) return
    const uid = typeof record.uid === 'string' ? record.uid : ''
    const gachaType = record.gachaType
    const poolId = typeof record.poolId === 'string' ? record.poolId : ''
    if (!gachaType) return
    const key = JSON.stringify([id[2], uid, gachaType, poolId])
    let group = groups.get(key)
    if (!group) {
      group = {
        fingerprint: id[2],
        uid,
        gachaType,
        poolId,
        rows: [],
        records: [],
        order
      }
      groups.set(key, group)
    }
    // A page has at most one row per position. A malformed duplicate position
    // is ignored rather than turned into a second identical row.
    if (group.rows.some((row) => row.position === position)) return
    const count = typeof record.count === 'number' &&
      Number.isSafeInteger(record.count) && record.count >= 1 ? record.count : 1
    group.rows.push({
      position,
      itemName: record.itemName,
      time: record.time,
      count,
      rankType: Number.isFinite(record.rankType) ? record.rankType : 0
    })
    group.records.push(record)
  })
  const result = [...groups.values()]
  result.sort((left, right) => left.order - right.order)
  for (const group of result) group.rows.sort((left, right) => left.position - right.position)
  return result
}

/** Exact page identity uses the confirmed account, pool, order and every row field. */
function sameScreenshotPage(left: ScreenshotPageGroup, right: ScreenshotPageGroup): boolean {
  if (left.uid !== right.uid || left.gachaType !== right.gachaType || left.poolId !== right.poolId) return false
  if (left.rows.length !== right.rows.length) return false
  return left.rows.every((row, index) => {
    const other = right.rows[index]
    return row.position === other.position &&
      row.itemName === other.itemName &&
      row.time === other.time &&
      row.count === other.count &&
      row.rankType === other.rankType
  })
}

/**
 * Row overlap is a multiset comparison without rarity: it detects the same
 * item/quantity/time on both pages while preserving two same-second identical
 * pulls. Rarity is deliberately excluded here so a corrected rarity is still
 * reported as a page needing review instead of silently discarded.
 */
function screenshotPageOverlap(left: ScreenshotPageGroup, right: ScreenshotPageGroup): number {
  if (left.uid !== right.uid || left.gachaType !== right.gachaType || left.poolId !== right.poolId) return 0
  const remaining = new Map<string, number>()
  for (const row of right.rows) {
    const key = JSON.stringify([row.itemName, row.time, row.count])
    remaining.set(key, (remaining.get(key) ?? 0) + 1)
  }
  let matched = 0
  for (const row of left.rows) {
    const key = JSON.stringify([row.itemName, row.time, row.count])
    const count = remaining.get(key) ?? 0
    if (count <= 0) continue
    matched++
    remaining.set(key, count - 1)
  }
  return matched
}

/**
 * Drop a page only when the complete confirmed ordered page (same game, UID,
 * pool, row positions, item names, quantities and times) is already in the
 * existing store or was accepted earlier in this batch. A page with only a
 * partial row overlap is returned in `partialOverlap` so the caller can show an
 * explicit warning; no partial page is ever dropped or silently merged here.
 */
export function filterScreenshotHistoryRecords(
  incoming: readonly GachaRecord[],
  existing: readonly GachaRecord[]
): ScreenshotHistoryRecordFilter {
  const accepted = groupScreenshotPages(existing)
  const pages = groupScreenshotPages(incoming)
  const records: GachaRecord[] = []
  const partialOverlap: ScreenshotHistoryPageOverlap[] = []
  let skippedRows = 0
  let skippedPages = 0
  for (const page of pages) {
    let exact = false
    let bestOverlap = 0
    for (const known of accepted) {
      if (sameScreenshotPage(page, known)) {
        exact = true
        break
      }
      bestOverlap = Math.max(bestOverlap, screenshotPageOverlap(page, known))
    }
    if (exact) {
      skippedRows += page.rows.length
      skippedPages++
      continue
    }
    if (bestOverlap > 0) {
      partialOverlap.push({
        fingerprint: page.fingerprint,
        matched: bestOverlap,
        total: page.rows.length
      })
    }
    records.push(...page.records)
    accepted.push(page)
  }
  return { records, skippedRows, skippedPages, partialOverlap }
}
