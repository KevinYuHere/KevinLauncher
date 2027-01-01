import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { app, BrowserWindow, dialog } from 'electron'
import type { GachaRecord } from '@shared/types'
import type {
  EndfieldHistoryFailureCode,
  EndfieldHistoryMode,
  EndfieldHistoryRequest,
  EndfieldHistorySyncFailure,
  EndfieldHistorySyncResult,
  GameHistoryProgress,
  GameHistoryScreenshotAnalysis,
  GameHistoryScreenshotRowEdit,
  GameHistoryScreenshotPreview
} from '@shared/gameHistoryImport'
import { handleIpc } from './access'
import { broadcast, gacha } from './context'
import { AppStore, requireApp } from '../services/appStore'
import { writeFileAtomic } from '../services/atomicFile'
import { openJsonStore } from '../services/jsonStore'
import { log } from '../services/logger'
import { recordIdentity } from '../gacha/gachaIndex'
import {
  ENDFIELD_STATE_ACCOUNTS, ENDFIELD_STATE_VERSION, ENDFIELD_SYNC_DIRECTORY, isEndfieldSyncAppId,
  parseStoredState, type StoredEndfieldAccount, type StoredEndfieldState
} from '../gacha/endfieldSyncState'
import {
  endfieldAccountKey,
  EndfieldHistoryError,
  fetchEndfieldHistory,
  type EndfieldHistoryCheckpoint,
  type EndfieldHistoryResult
} from '../gacha/endfieldHistoryApi'
import {
  analyzeScreenshotHistory,
  buildScreenshotHistoryRecords,
  filterScreenshotHistoryRecords
} from '../gacha/screenshotHistory'
import {
  NTE_SCREENSHOT_HISTORY_PROFILE,
  type ScreenshotHistoryConfirmation,
  type ScreenshotHistoryPreview
} from '../gacha/screenshotHistoryTypes'
import { ScreenshotHistoryOcrError } from '../gacha/screenshotHistoryOcr'
import { analyzePetitHistoryImage } from '../gacha/petitHistoryImage'

/**
 * The two player-facing new-game history paths.
 *
 * Endfield data comes from the official page link the player pasted, but the
 * account identity is the explicit role id + server id the player typed. NTE
 * screenshots are selected through a native dialog opened here and recognised
 * fully offline; their preview is kept only in this process and is written only
 * after the same window confirms it.
 *
 * No token, screenshot path or arbitrary URL is ever returned to the renderer
 * or written to disk. Errors are sanitised before they cross IPC.
 */

const MAX_LINK = 8192
const MAX_UID = 64
const MAX_SERVER = 10
const MAX_BATCH_ID = 128
const UID_PATTERN = /^[0-9A-Za-z_-]+$/
const SERVER_PATTERN = /^\d{1,10}$/
const CONTROL = /[\u0000-\u001f\u007f]/
const SCREENSHOT_BATCH_TTL_MS = 30 * 60 * 1000
const MAX_SCREENSHOT_BATCHES = 8
const SCREENSHOT_FILTERS = [
  { name: '游戏历史截图', extensions: ['png', 'jpg', 'jpeg'] }
]


interface ActiveEndfieldSync {
  controller: AbortController
}

interface ActiveScreenshotAnalysis {
  controller: AbortController
  senderId: number
}

interface PendingScreenshotBatch {
  batchId: string
  ownerId: number
  createdAt: number
  preview: ScreenshotHistoryPreview
}


const endfieldSyncs = new Map<string, ActiveEndfieldSync>()
const screenshotAnalyses = new Map<string, ActiveScreenshotAnalysis>()
const screenshotBatches = new Map<string, PendingScreenshotBatch>()
const screenshotCommits = new Set<string>()
const petitOcrRuns = new Map<string, AbortController>()
export const historyBusy = (id: string) => endfieldSyncs.has(id) || screenshotAnalyses.has(id) ||
  screenshotCommits.has(id) || petitOcrRuns.has(id)

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error
}

function checkedAppId(value: unknown): string {
  if (!isEndfieldSyncAppId(value)) {
    throw new Error('无效的应用编号')
  }
  return value
}

function checkedText(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string') throw new Error(`${label}无效`)
  const text = value.trim()
  if (!text || text.length > max || CONTROL.test(text)) throw new Error(`${label}无效`)
  return text
}

function checkedUid(value: unknown): string {
  const uid = checkedText(value, '当前角色 ID', MAX_UID)
  if (!UID_PATTERN.test(uid)) throw new Error('当前角色 ID 格式无效')
  return uid
}

function checkedServerId(value: unknown): string {
  const text = checkedText(value, '当前区服 ID', MAX_SERVER)
  const parsed = Number(text)
  if (!SERVER_PATTERN.test(text) || !Number.isSafeInteger(parsed) || parsed < 1 || parsed > 2_147_483_647) {
    throw new Error('当前区服 ID 格式无效')
  }
  return String(parsed)
}

function checkedEndfieldRequest(value: unknown): EndfieldHistoryRequest {
  if (!isRecord(value)) throw new Error('同步参数无效')
  const url = checkedText(value.url, '终末地官方寻访页面链接', MAX_LINK)
  const uid = checkedUid(value.uid)
  const serverId = checkedServerId(value.serverId)
  const mode = value.mode
  if (mode !== 'incremental' && mode !== 'full') throw new Error('请选择增量或完整同步')
  return { url, uid, serverId, mode }
}

async function requireBoundApp(
  appId: unknown,
  expected: 'endfield' | 'nte' | 'petitplanet'
): Promise<{ id: string; name: string }> {
  const id = checkedAppId(appId)
  const entry = requireApp(await AppStore.load(), id)
  const addonId = entry.addonId ? String(entry.addonId) : ''
  if (addonId === 'identityv') throw new Error('第五人格不提供抽卡记录')
  if (addonId !== expected) {
    throw new Error(expected === 'endfield'
      ? '这个应用未绑定《明日方舟：终末地》游戏模块'
      : expected === 'petitplanet'
        ? '这个应用未绑定《星布谷地》游戏模块'
        : '这个应用未绑定《异环》游戏模块')
  }
  return { id: entry.id, name: entry.name }
}

function emitProgress(progress: GameHistoryProgress): void {
  broadcast('gameHistory:progress', progress)
}

function endfieldFailure(
  code: EndfieldHistoryFailureCode,
  message: string,
  retryable: boolean,
  extra: { status?: number; businessCode?: number } = {}
): EndfieldHistorySyncFailure {
  return { ok: false, code, message, retryable, ...extra }
}


/**
 * A digest of the complete per-app record list. Checkpoints are only trusted
 * when it still matches the exact store they were written against, so a clear,
 * import or concurrent write can never turn an old boundary into a false early
 * stop. `gacha.add` writes records first; the sidecar is written only after it
 * succeeds, and a crash between the two leaves the digest stale (full rescan).
 */
function recordsDigest(records: readonly GachaRecord[]): string {
  const keys = records.map(recordIdentity).sort()
  return createHash('sha256').update(keys.join('\n')).digest('hex')
}

function stateFile(appId: string): string {
  return join(app.getPath('userData'), 'gacha', ENDFIELD_SYNC_DIRECTORY, `${appId}.json`)
}


async function readEndfieldState(
  appId: string
): Promise<{ state?: StoredEndfieldState; writable: boolean }> {
  const { data, writable } = await openJsonStore<unknown>(
    stateFile(appId),
    () => undefined,
    `gameHistory:endfield:${appId}`
  )
  return { state: parseStoredState(data, appId), writable }
}

async function writeEndfieldState(appId: string, state: StoredEndfieldState): Promise<boolean> {
  try {
    await writeFileAtomic(stateFile(appId), JSON.stringify(state))
    return true
  } catch (error) {
    log(`gameHistory: could not save Endfield checkpoints for ${appId} (${errorName(error)})`)
    return false
  }
}

async function fetchEndfieldWithCheckpointFallback(
  appId: string,
  request: EndfieldHistoryRequest,
  checkpoints: readonly EndfieldHistoryCheckpoint[],
  signal: AbortSignal
): Promise<{ result: EndfieldHistoryResult; mode: EndfieldHistoryMode; usedCheckpoints: number }> {
  try {
    const result = await fetchEndfieldHistory({
      appId,
      url: request.url,
      mode: request.mode,
      uid: request.uid,
      serverId: request.serverId,
      ...(checkpoints.length ? { checkpoints } : {}),
      signal
    })
    return { result, mode: request.mode, usedCheckpoints: checkpoints.length }
  } catch (error) {
    if (!signal.aborted && request.mode === 'incremental' && checkpoints.length > 0 &&
        error instanceof EndfieldHistoryError && error.code === 'checkpoint') {
      // A sidecar that survived a partial cleanup is never trusted twice. The
      // official service has not been queried yet, so a full fetch is safe.
      log(`gameHistory: ignored invalid Endfield checkpoint for ${appId}`)
      emitProgress({
        appId,
        source: 'endfield',
        phase: 'fetching',
        message: '本地检查点无效，正在改为完整读取…'
      })
      const result = await fetchEndfieldHistory({
        appId,
        url: request.url,
        mode: 'full',
        uid: request.uid,
        serverId: request.serverId,
        signal
      })
      return { result, mode: 'full', usedCheckpoints: 0 }
    }
    throw error
  }
}

async function syncEndfield(
  appId: string,
  request: EndfieldHistoryRequest,
  signal: AbortSignal
): Promise<EndfieldHistorySyncResult> {
  const key = endfieldAccountKey(request.uid, request.serverId)
  const before = await gacha.list(appId)
  signal.throwIfAborted()
  const beforeDigest = recordsDigest(before)
  const beforeIds = new Set(before.map(recordIdentity))

  let previous: { state?: StoredEndfieldState; writable: boolean } = { writable: false }
  try {
    previous = await readEndfieldState(appId)
  } catch (error) {
    log(`gameHistory: could not read Endfield checkpoints for ${appId} (${errorName(error)})`)
  }
  const usable = previous.state !== undefined &&
    previous.state.recordsDigest === beforeDigest &&
    previous.state.recordsCount === before.length
  const checkpoints = request.mode === 'incremental' && usable
    ? previous.state?.accounts.find((account) => account.accountKey === key)?.checkpoints ?? []
    : []

  emitProgress({
    appId,
    source: 'endfield',
    phase: 'validating',
    message: '正在校验官方寻访链接、角色与区服…'
  })

  let fetched: { result: EndfieldHistoryResult; mode: EndfieldHistoryMode; usedCheckpoints: number }
  try {
    emitProgress({
      appId,
      source: 'endfield',
      phase: 'fetching',
      message: request.mode === 'full'
        ? '正在完整读取干员寻访与武库申领记录…'
        : checkpoints.length
          ? '正在按可信检查点读取新增记录…'
          : '尚无可信检查点，正在完整读取干员寻访与武库申领记录…'
    })
    fetched = await fetchEndfieldWithCheckpointFallback(appId, request, checkpoints, signal)
  } catch (error) {
    if (signal.aborted) {
      return endfieldFailure('cancelled', '已取消终末地寻访记录同步', false)
    }
    if (error instanceof EndfieldHistoryError) {
      return endfieldFailure(
        error.code,
        error.message,
        error.retryable || error.code === 'rate-limit' || error.code === 'network' || error.code === 'timeout',
        {
          ...(error.status !== undefined ? { status: error.status } : {}),
          ...(error.businessCode !== undefined ? { businessCode: error.businessCode } : {})
        }
      )
    }
    log(`gameHistory: Endfield fetch failed for ${appId} (${errorName(error)})`)
    return endfieldFailure('internal', '同步终末地寻访记录失败，请稍后重试', true)
  }

  if (signal.aborted) return endfieldFailure('cancelled', '已取消终末地寻访记录同步', false)

  // The app binding may have changed while pages were loading. Never write to
  // an application that is no longer bound to Endfield.
  await requireBoundApp(appId, 'endfield')
  if (signal.aborted) return endfieldFailure('cancelled', '已取消终末地寻访记录同步', false)

  const current = await gacha.list(appId)
  const currentIds = new Set(current.map(recordIdentity))
  if ([...beforeIds].some((id) => !currentIds.has(id))) {
    return endfieldFailure(
      'concurrency',
      '同步期间抽卡记录已被清空或修改，本次未写入；请重新同步',
      true
    )
  }

  emitProgress({ appId, source: 'endfield', phase: 'saving', message: '正在保存记录与可信检查点…' })
  let added: number
  try {
    added = await gacha.add(appId, fetched.result.records, { online: true, account: key })
  } catch (error) {
    log(`gameHistory: Endfield save failed for ${appId} (${errorName(error)})`)
    throw new Error('保存终末地寻访记录失败；现有记录未被清空')
  }

  const fetchedCounts = { character: 0, weapon: 0 }
  for (const record of fetched.result.records) {
    if (record.gachaType === 'character') fetchedCounts.character++
    else if (record.gachaType === 'weapon') fetchedCounts.weapon++
  }

  let total: number | null = null
  let checkpointSaved = false
  let checkpointProblem: 'changed' | 'unverified' | null = null
  try {
    const after = await gacha.list(appId)
    total = after.filter((record) => record.game === 'endfield').length
    const afterIds = new Set(after.map(recordIdentity))
    const lostBefore = [...beforeIds].some((id) => !afterIds.has(id))
    // `added` is the exact count increase from the store. If a clear ran while
    // the records were being saved, fewer records remain and the checkpoints
    // must not be written: the next run has to rescan in full.
    const consistent = !lostBefore && after.length >= before.length + added &&
      fetched.result.records.every(record => afterIds.has(recordIdentity(record)))
    if (!consistent) checkpointProblem = 'changed'
    if (consistent) {
      const accounts: StoredEndfieldAccount[] = []
      if (usable && previous.state && !lostBefore) {
        for (const account of previous.state.accounts) {
          if (account.accountKey !== key) accounts.push(account)
        }
      }
      accounts.push({
        accountKey: key,
        uid: request.uid,
        serverId: request.serverId,
        savedAt: Date.now(),
        checkpoints: fetched.result.checkpoints
      })
      checkpointSaved = previous.writable && await writeEndfieldState(appId, {
        version: ENDFIELD_STATE_VERSION,
        game: 'endfield',
        appId,
        recordsDigest: recordsDigest(after),
        recordsCount: after.length,
        accounts: accounts.slice(-ENDFIELD_STATE_ACCOUNTS)
      })
    }
  } catch (error) {
    log(`gameHistory: could not finish Endfield sidecar for ${appId} (${errorName(error)})`)
    checkpointProblem = 'unverified'
  }

  const checkpointNote = fetched.mode === 'full'
    ? '已重新读取全部可用历史'
    : fetched.usedCheckpoints
      ? `已使用 ${fetched.usedCheckpoints} 个可信检查点`
      : '尚无可信检查点，本次完整读取'
  const storageNote = checkpointProblem === 'changed'
    ? '，同步期间记录发生变化，检查点未保存；建议重新完整同步'
    : checkpointProblem === 'unverified'
      ? '，无法确认检查点状态，未保存；下次将完整读取'
      : checkpointSaved
        ? '，检查点已保存'
        : '，检查点未保存，下次将完整读取'
  const totalNote = total === null ? '' : `，共 ${total} 条`
  broadcast('gacha:changed', appId)
  emitProgress({ appId, source: 'endfield', phase: 'done', message: '同步完成' })
  log(`gameHistory: endfield +${added} (fetched ${fetched.result.records.length}, ${fetched.mode}, checkpoints ${checkpointSaved ? 'saved' : 'not saved'})`)

  return {
    ok: true,
    mode: fetched.mode,
    added,
    fetched: fetchedCounts,
    total,
    usedCheckpoints: fetched.usedCheckpoints,
    checkpointSaved,
    message: `同步完成：新增 ${added} 条${totalNote}；干员 ${fetchedCounts.character} 条、武库 ${fetchedCounts.weapon} 条本次读取；${checkpointNote}${storageNote}`
  }
}

function pruneScreenshotBatches(now = Date.now(), reserve = 0): void {
  for (const [appId, batch] of screenshotBatches) {
    if (now - batch.createdAt > SCREENSHOT_BATCH_TTL_MS) screenshotBatches.delete(appId)
  }
  while (screenshotBatches.size > Math.max(0, MAX_SCREENSHOT_BATCHES - reserve)) {
    const oldest = screenshotBatches.keys().next().value as string | undefined
    if (oldest === undefined) break
    screenshotBatches.delete(oldest)
  }
}

function checkedOptionalText(value: unknown, label: string, max: number): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new Error(`${label}无效`)
  const text = value.trim()
  if (!text) return undefined
  if (text.length > max || CONTROL.test(text)) throw new Error(`${label}无效`)
  return text
}

function checkedOptionalUid(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new Error('UID 格式无效')
  const uid = value.trim()
  if (!uid) return undefined
  if (uid.length > 128 || !/^[a-zA-Z0-9_-]+$/.test(uid)) throw new Error('UID 格式无效，可留空')
  return uid
}

function checkedScalar(value: unknown, label: string, maxChars: number): number | string | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const text = value.trim()
    if (text.length > maxChars || CONTROL.test(text)) throw new Error(`${label}无效`)
    return text
  }
  throw new Error(`${label}无效`)
}

function checkedOptionalBoolean(value: unknown, label: string): boolean | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') throw new Error(`${label}无效`)
  return value
}

function sanitizeRowEdit(value: unknown): GameHistoryScreenshotRowEdit | undefined {
  if (!isRecord(value)) throw new Error('逐行确认数据无效')
  const edit: GameHistoryScreenshotRowEdit = {}
  if (value.itemName !== undefined) {
    const text = checkedText(value.itemName, '道具名', 256)
    edit.itemName = text
  }
  if (value.count !== undefined) edit.count = checkedScalar(value.count, '数量', 16)
  if (value.time !== undefined) edit.time = checkedText(value.time, '取得时间', 32)
  if (value.rankType !== undefined) edit.rankType = checkedScalar(value.rankType, '稀有度', 8)
  if (value.uid !== undefined) edit.uid = checkedOptionalUid(value.uid) ?? ''
  if (value.category !== undefined) {
    const text = checkedOptionalText(value.category, '卡池类型', 32)
    if (text !== undefined) edit.category = text
  }
  if (value.poolName !== undefined) {
    const text = checkedOptionalText(value.poolName, '卡池名称', 200)
    if (text !== undefined) edit.poolName = text
  }
  if (value.poolId !== undefined) {
    const text = checkedOptionalText(value.poolId, '卡池编号', 200)
    if (text !== undefined) edit.poolId = text
  }
  return Object.keys(edit).length ? edit : undefined
}

/**
 * Only the preview's own stable row keys may be edited. Unknown keys and
 * inherited properties are ignored, and every value is bounded before the
 * backend performs its authoritative validation.
 */
function sanitizeConfirmation(
  preview: ScreenshotHistoryPreview,
  raw: unknown
): ScreenshotHistoryConfirmation {
  if (!isRecord(raw)) throw new Error('截图确认数据无效')
  const confirmation: ScreenshotHistoryConfirmation = {}
  if (raw.uid !== undefined) confirmation.uid = checkedOptionalUid(raw.uid) ?? ''
  if (raw.category !== undefined) {
    const category = checkedOptionalText(raw.category, '卡池类型', 32)
    if (category !== undefined) confirmation.category = category
  }
  if (raw.poolName !== undefined) {
    const poolName = checkedOptionalText(raw.poolName, '卡池名称', 200)
    if (poolName !== undefined) confirmation.poolName = poolName
  }
  if (raw.poolId !== undefined) {
    const poolId = checkedOptionalText(raw.poolId, '卡池编号', 200)
    if (poolId !== undefined) confirmation.poolId = poolId
  }
  if (raw.rankType !== undefined) confirmation.rankType = checkedScalar(raw.rankType, '稀有度', 8)
  if (raw.acknowledgeIncompletePages !== undefined) {
    confirmation.acknowledgeIncompletePages = checkedOptionalBoolean(
      raw.acknowledgeIncompletePages,
      '缺页确认'
    )
  }
  if (raw.rows !== undefined) {
    if (!isRecord(raw.rows)) throw new Error('逐行确认数据无效')
    const edits: Record<string, GameHistoryScreenshotRowEdit> = {}
    for (const row of preview.rows) {
      if (!Object.hasOwn(raw.rows, row.key)) continue
      const edit = sanitizeRowEdit(raw.rows[row.key])
      if (edit) edits[row.key] = edit
    }
    confirmation.rows = edits
  }
  return confirmation
}

function checkedBatchId(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > MAX_BATCH_ID || CONTROL.test(value)) {
    throw new Error('截图识别批次无效，请重新选择截图')
  }
  return value
}

export function registerGameHistoryImportIpc(): void {
  handleIpc('gameHistory:endfield:sync', async (_event, rawAppId: unknown, rawRequest: unknown) => {
    const entry = await requireBoundApp(rawAppId, 'endfield')
    const request = checkedEndfieldRequest(rawRequest)
    if (endfieldSyncs.has(entry.id)) {
      return endfieldFailure('busy', '这个应用正在同步终末地寻访记录，请稍候', true)
    }
    const active: ActiveEndfieldSync = { controller: new AbortController() }
    endfieldSyncs.set(entry.id, active)
    try {
      return await syncEndfield(entry.id, request, active.controller.signal)
    } finally {
      if (endfieldSyncs.get(entry.id) === active) endfieldSyncs.delete(entry.id)
    }
  })

  handleIpc('gameHistory:endfield:cancel', async (_event, rawAppId: unknown) => {
    const appId = checkedAppId(rawAppId)
    const active = endfieldSyncs.get(appId)
    if (active) {
      if (active.controller.signal.aborted) return false
      active.controller.abort(new Error('已取消终末地寻访记录同步'))
      return true
    }
    await requireBoundApp(appId, 'endfield')
    return false
  })

  handleIpc('gameHistory:petit:ocr', async (event, rawAppId: unknown) => {
    const entry = await requireBoundApp(rawAppId, 'petitplanet')
    if (petitOcrRuns.has(entry.id)) throw new Error('这个应用正在识别图片文字，请稍候')
    const controller = new AbortController()
    petitOcrRuns.set(entry.id, controller)
    const sender = event.sender
    const onDestroyed = (): void => controller.abort(new Error('窗口已关闭'))
    if (typeof sender?.once === 'function') sender.once('destroyed', onDestroyed)
    try {
      const parent = BrowserWindow.fromWebContents(sender)
      const options = {
        title: '选择星布谷地个人历史页图片',
        buttonLabel: '本机识别文字',
        properties: ['openFile'] as const,
        filters: [{ name: 'JPG / PNG 图片', extensions: ['png', 'jpg', 'jpeg'] }]
      }
      let selected
      try {
        selected = parent
          ? await dialog.showOpenDialog(parent, { ...options, properties: [...options.properties] })
          : await dialog.showOpenDialog({ ...options, properties: [...options.properties] })
      } catch {
        throw new Error('无法打开图片选择窗口，请重试')
      }
      if (selected.canceled || selected.filePaths.length === 0) return null
      if (controller.signal.aborted) throw new Error('已取消图片文字识别')

      const result = await analyzePetitHistoryImage({
        file: selected.filePaths[0],
        signal: controller.signal
      })
      if (controller.signal.aborted) throw new Error('已取消图片文字识别')
      // The app binding may have changed while OCR ran. Never return text for
      // an application that is no longer bound to Petit Planet.
      await requireBoundApp(entry.id, 'petitplanet')
      log(`gameHistory: petitplanet image text lines=${result.lines.length}`)
      return result
    } catch (error) {
      if (controller.signal.aborted) throw new Error('已取消图片文字识别')
      if (error instanceof ScreenshotHistoryOcrError) throw new Error(error.message)
      throw error
    } finally {
      if (typeof sender?.removeListener === 'function') sender.removeListener('destroyed', onDestroyed)
      if (petitOcrRuns.get(entry.id) === controller) petitOcrRuns.delete(entry.id)
    }
  })

  handleIpc('gameHistory:screenshot:analyze', async (event, rawAppId: unknown) => {
    const entry = await requireBoundApp(rawAppId, 'nte')
    if (screenshotAnalyses.has(entry.id)) throw new Error('这个应用正在识别截图，请稍候')
    const active: ActiveScreenshotAnalysis = {
      controller: new AbortController(),
      senderId: event.sender.id
    }
    screenshotAnalyses.set(entry.id, active)
    try {
      emitProgress({
        appId: entry.id,
        source: 'screenshot',
        phase: 'validating',
        completed: 0,
        total: 0,
        message: '请选择《异环》游戏内历史页截图（JPG/PNG）…'
      })
      const parent = BrowserWindow.fromWebContents(event.sender)
      const options = {
        title: '选择《异环》游戏内历史截图',
        buttonLabel: '开始本机识别',
        properties: ['openFile', 'multiSelections'] as const,
        filters: SCREENSHOT_FILTERS
      }
      let selected
      try {
        selected = parent
          ? await dialog.showOpenDialog(parent, { ...options, properties: [...options.properties] })
          : await dialog.showOpenDialog({ ...options, properties: [...options.properties] })
      } catch {
        throw new Error('无法打开截图选择窗口，请重试')
      }
      if (selected.canceled || selected.filePaths.length === 0) return null
      if (active.controller.signal.aborted) throw new Error('已取消截图识别')

      const preview = await analyzeScreenshotHistory({
        game: 'nte',
        files: selected.filePaths,
        signal: active.controller.signal,
        onProgress: (progress) => emitProgress({
          appId: entry.id,
          source: 'screenshot',
          phase: progress.phase,
          completed: progress.completed,
          total: progress.total,
          ...(progress.sourceIndex !== undefined ? { sourceIndex: progress.sourceIndex } : {})
        })
      })
      if (active.controller.signal.aborted) throw new Error('已取消截图识别')
      await requireBoundApp(entry.id, 'nte')

      pruneScreenshotBatches(Date.now(), 1)
      const batch = {
        batchId: preview.batchId,
        ownerId: event.sender.id,
        createdAt: Date.now(),
        preview
      }
      screenshotBatches.delete(entry.id)
      screenshotBatches.set(entry.id, batch)
      return {
        preview: preview as unknown as GameHistoryScreenshotPreview,
        categories: NTE_SCREENSHOT_HISTORY_PROFILE.categories.map(({ id, label }) => ({ id, label }))
      } satisfies GameHistoryScreenshotAnalysis
    } catch (error) {
      if (active.controller.signal.aborted) throw new Error('已取消截图识别')
      if (error instanceof ScreenshotHistoryOcrError) throw new Error(error.message)
      throw error
    } finally {
      if (screenshotAnalyses.get(entry.id) === active) screenshotAnalyses.delete(entry.id)
    }
  })

  handleIpc('gameHistory:screenshot:cancel', async (_event, rawAppId: unknown) => {
    const appId = checkedAppId(rawAppId)
    const active = screenshotAnalyses.get(appId)
    if (active) {
      if (active.controller.signal.aborted) return false
      active.controller.abort(new Error('已取消截图识别'))
      return true
    }
    await requireBoundApp(appId, 'nte')
    return false
  })

  handleIpc('gameHistory:screenshot:commit', async (
    event,
    rawAppId: unknown,
    rawBatchId: unknown,
    rawConfirmation: unknown
  ) => {
    const entry = await requireBoundApp(rawAppId, 'nte')
    const appId = entry.id
    const batchId = checkedBatchId(rawBatchId)
    const batch = screenshotBatches.get(appId)
    if (!batch) throw new Error('截图识别结果已失效，请重新选择截图并识别')
    if (batch.ownerId !== event.sender.id) throw new Error('当前窗口不能提交这个截图识别结果')
    if (batch.batchId !== batchId) throw new Error('截图识别批次已过期，请重新选择截图并识别')
    if (Date.now() - batch.createdAt > SCREENSHOT_BATCH_TTL_MS) {
      screenshotBatches.delete(appId)
      throw new Error('截图识别结果已过期，请重新选择截图并识别')
    }
    if (screenshotCommits.has(appId)) throw new Error('正在保存截图识别结果，请稍候')

    if (!batch.preview.canFinalize) {
      throw new Error('截图预览仍有错误，请修正后重新识别')
    }
    const confirmation = sanitizeConfirmation(batch.preview, rawConfirmation)
    if (batch.preview.requiresAcknowledgement && confirmation.acknowledgeIncompletePages !== true) {
      throw new Error('当前截图缺页或页码不完整，请先在预览中明确确认')
    }

    screenshotCommits.add(appId)
    try {
      const pullRows = batch.preview.rows.filter((row) => row.kind !== 'gift').length
      emitProgress({
        appId,
        source: 'screenshot',
        phase: 'saving',
        completed: 0,
        total: pullRows,
        message: '正在保存已确认的抽卡条目…'
      })
      const records = buildScreenshotHistoryRecords(batch.preview, appId, confirmation)
      if (records.length === 0) {
        throw new Error('当前截图没有可写入的抽卡记录（「集点赠礼」不计抽数）。')
      }
      await requireBoundApp(appId, 'nte')
      let existing
      try {
        existing = await gacha.list(appId)
      } catch (error) {
        log(`gameHistory: could not list NTE records for ${appId} (${errorName(error)})`)
        throw new Error('无法读取现有抽卡记录，本次未写入；现有记录未被清空')
      }
      const filtered = filterScreenshotHistoryRecords(records, existing)
      if (filtered.partialOverlap.length > 0) {
        const pages = filtered.partialOverlap.map((overlap) => {
          const source = batch.preview.sources.find((entry) => entry.fingerprint === overlap.fingerprint)
          const page = source?.pageNumber !== null && source?.pageNumber !== undefined
            ? `第 ${source.pageNumber} 页`
            : `第 ${(source?.sourceIndex ?? 0) + 1} 张截图`
          return `${page}（${overlap.matched}/${overlap.total} 条相同）`
        })
        throw new Error(
          `检测到${pages.join('、')}与已导入记录部分重叠，无法确认是否为同一页；` +
          '为避免重复或误合并，本次未写入。请核对截图和已导入记录后重新选择。'
        )
      }
      let added = 0
      if (filtered.records.length > 0) {
        try {
          added = await gacha.add(appId, filtered.records)
        } catch (error) {
          log(`gameHistory: NTE screenshot save failed for ${appId} (${errorName(error)})`)
          throw new Error('保存异环截图记录失败；现有记录未被清空')
        }
      }
      if (screenshotBatches.get(appId) === batch) screenshotBatches.delete(appId)
      let total: number | null = null
      try {
        total = await gacha.count(appId, 'nte')
      } catch (error) {
        log(`gameHistory: could not count NTE records for ${appId} (${errorName(error)})`)
      }
      broadcast('gacha:changed', appId)
      emitProgress({
        appId,
        source: 'screenshot',
        phase: 'done',
        completed: pullRows,
        total: pullRows,
        message: '截图记录已保存'
      })
      log(
        `gameHistory: nte screenshots +${added} (rows ${records.length}, ` +
        `skipped ${filtered.skippedRows}/${filtered.skippedPages} page(s), sources ${batch.preview.sources.length})`
      )
      const totalNote = total === null ? '' : `，共 ${total} 条`
      const skippedNote = filtered.skippedRows > 0
        ? `；已跳过 ${filtered.skippedRows} 条与已导入或本批前页整页内容相同的记录`
        : ''
      return {
        added,
        total,
        rows: records.length,
        message: added > 0
          ? `截图记录已写入：新增 ${added} 条${totalNote}${skippedNote}`
          : filtered.skippedRows > 0
            ? `没有新增记录：${filtered.skippedRows} 条与已导入或本批前页整页内容完全相同，未重复写入${totalNote}`
            : `没有新增记录：确认的 ${records.length} 条均已存在（相同截图或批次不会重复写入）${totalNote}`
      }
    } finally {
      screenshotCommits.delete(appId)
    }
  })
}
