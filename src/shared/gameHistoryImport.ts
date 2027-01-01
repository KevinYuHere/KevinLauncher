import { PETIT_MANUAL_MAX_COUNT, PETIT_MANUAL_MAX_RARITY, PETIT_MANUAL_MAX_TEXT } from './petitManual'

/**
 * Contract for the new-game history import paths:
 *
 * - Endfield: a user-pasted official in-game history page link, with an
 *   explicit role id + server id, fetched through the official API.
 * - NTE: player-selected in-game history screenshots, recognised fully offline
 *   by Windows OCR and only written after the player confirms the preview.
 * - Petit Planet: the same local OCR only turns a player-selected image into a
 *   list of readable text lines. It is a form-fill helper, not a row parser:
 *   the player maps text to existing draft fields and still confirms the normal
 *   manual-entry preview before anything is stored.
 *
 * This module intentionally has no Node or Electron imports: main, preload and
 * the renderer share these shapes. No API here exposes a token, credential or
 * image path to the renderer.
 */

export type EndfieldHistoryMode = 'incremental' | 'full'

export type EndfieldHistoryFailureCode =
  | 'invalid-input'
  | 'invalid-link'
  | 'invalid-response'
  | 'checkpoint'
  | 'auth'
  | 'rate-limit'
  | 'business'
  | 'http'
  | 'network'
  | 'timeout'
  | 'too-large'
  | 'cancelled'
  | 'busy'
  | 'concurrency'
  | 'internal'

/** The renderer supplies these; both role id and server id are explicit. */
export interface EndfieldHistoryRequest {
  /** Official `https://ef-webview.hypergryph.com/page/gacha_char|gacha_weapon` link. */
  url: string
  /** Current in-game role id, never inferred from the server id. */
  uid: string
  /** Current in-game server id. */
  serverId: string
  mode: EndfieldHistoryMode
}

export interface EndfieldHistoryCategoryCounts {
  character: number
  weapon: number
}

export interface EndfieldHistorySyncSuccess {
  ok: true
  mode: EndfieldHistoryMode
  /** Records newly stored by this run. */
  added: number
  /** Records read from the official API (character + weapon). */
  fetched: EndfieldHistoryCategoryCounts
  /** Total Endfield records for this app after the write, or null if unknown. */
  total: number | null
  /** How many trusted scope checkpoints were applied (incremental only). */
  usedCheckpoints: number
  /** False when records were saved but the next run must fetch in full again. */
  checkpointSaved: boolean
  message: string
}

export interface EndfieldHistorySyncFailure {
  ok: false
  code: EndfieldHistoryFailureCode
  message: string
  retryable: boolean
  /** HTTP status / official business code when one was supplied. */
  status?: number
  businessCode?: number
}

export type EndfieldHistorySyncResult = EndfieldHistorySyncSuccess | EndfieldHistorySyncFailure

/** A category a verified NTE history layout can be assigned to. */
export interface GameHistoryScreenshotCategory {
  id: string
  label: string
}

/**
 * Renderer-facing mirror of the main-process preview. The backend stays the
 * authority; main validates and converts it before the renderer uses it.
 */
export interface GameHistoryScreenshotSource {
  sourceIndex: number
  fingerprint: string
  mediaType: 'png' | 'jpeg'
  width: number
  height: number
  bytes: number
  pageNumber: number | null
  pageTotal: number | null
  rowCount: number
  ocrLanguage: string
}

export interface GameHistoryScreenshotRowReview {
  itemName: boolean
  count: boolean
  rank: true
  uid: true
  category: true
  pool: true
}

export interface GameHistoryScreenshotRow {
  key: string
  fingerprint: string
  sourceIndex: number
  pageNumber: number | null
  pageTotal: number | null
  position: number
  /** A labelled 集点赠礼 row is not a pull and is never written as a record. */
  kind: 'pull' | 'gift'
  itemName: string
  count: number | null
  time: string
  rankType: 0
  uid: ''
  category: null
  poolName: null
  review: GameHistoryScreenshotRowReview
}

export type GameHistoryScreenshotIssueCode =
  | 'duplicate-source'
  | 'page-indicator-missing'
  | 'page-indicator-invalid'
  | 'page-duplicate'
  | 'page-total-mismatch'
  | 'rows-missing'
  | 'rows-extra'
  | 'row-name-missing'
  | 'row-count-missing'
  | 'page-set-incomplete'
  | 'page-set-unknown'

export interface GameHistoryScreenshotIssue {
  code: GameHistoryScreenshotIssueCode
  severity: 'warning' | 'error'
  message: string
  sourceIndex?: number
  rowKey?: string
}

export interface GameHistoryScreenshotCompleteness {
  rowsPerPage: number
  pagesSeen: number[]
  pagesTotal: number | null
  missingPages: number[] | null
  duplicatePages: number[]
  pageSetComplete: boolean | null
  pityComputable: false
  pityNote: string
}

export interface GameHistoryScreenshotPreview {
  format: 'kevinlauncher-screenshot-history-preview'
  version: 1
  /** One analysis run; previews from different batches must never be merged. */
  batchId: string
  game: 'petitplanet' | 'endfield' | 'nte'
  profileId: string
  sources: GameHistoryScreenshotSource[]
  rows: GameHistoryScreenshotRow[]
  issues: GameHistoryScreenshotIssue[]
  completeness: GameHistoryScreenshotCompleteness
  /** False while a page still has an error that the player cannot bypass. */
  canFinalize: boolean
  /** True when missing/unknown pages must be acknowledged before writing. */
  requiresAcknowledgement: boolean
  notes: string[]
}

export interface GameHistoryScreenshotAnalysis {
  preview: GameHistoryScreenshotPreview
  /** Categories of the verified layout used for this preview. */
  categories: GameHistoryScreenshotCategory[]
}

export interface GameHistoryScreenshotRowEdit {
  itemName?: string
  count?: number | string | null
  time?: string
  rankType?: number | string | null
  uid?: string
  category?: string
  poolName?: string
  poolId?: string
}

/** Explicit player confirmation for exactly one preview batch. */
export interface GameHistoryScreenshotConfirmation {
  uid?: string
  category?: string
  poolName?: string
  poolId?: string
  rankType?: number | string | null
  rows?: Record<string, GameHistoryScreenshotRowEdit>
  acknowledgeIncompletePages?: boolean
}

export interface GameHistoryScreenshotCommitResult {
  /** Rows newly stored; repeated files/batches add zero because ids are stable. */
  added: number
  /** Total NTE records for this app after the write, or null if unknown. */
  total: number | null
  /** Confirmed pull rows represented by the preview; labelled gift rows are excluded. */
  rows: number
  message: string
}

interface GameHistoryProgressBase {
  appId: string
}

export type GameHistoryProgress =
  | (GameHistoryProgressBase & {
      source: 'endfield'
      phase: 'validating' | 'fetching' | 'saving' | 'done'
      /** User-facing stage hint; never contains a token or the pasted link. */
      message?: string
    })
  | (GameHistoryProgressBase & {
      source: 'screenshot'
      phase: 'validating' | 'ocr' | 'saving' | 'done'
      completed: number
      total: number
      sourceIndex?: number
      message?: string
    })

export const PETIT_HISTORY_OCR_MAX_LINES = 300
export const PETIT_HISTORY_OCR_MAX_LINE_LENGTH = 512
export const PETIT_HISTORY_OCR_MAX_CHARACTERS = 30_000

export type PetitHistoryOcrField = 'itemName' | 'poolName' | 'time' | 'rarity' | 'count'

export const PETIT_HISTORY_OCR_FIELD_LABELS: Record<PetitHistoryOcrField, string> = {
  itemName: '物品名称',
  poolName: '祈愿 / 活动名称',
  time: '当地时间',
  rarity: '稀有度',
  count: '同秒数量'
}

/** One text line as returned by the local OCR. No coordinates or layout are implied. */
export interface PetitHistoryOcrLine {
  /** 1-based position in the returned readable-line list. */
  line: number
  text: string
}

/**
 * Text extracted from one player-selected image. The image itself, its path,
 * dimensions and any account field are deliberately absent.
 */
export interface PetitHistoryOcrResult {
  language: string
  lines: PetitHistoryOcrLine[]
}

/** One explicitly chosen source line and the existing draft field it should fill. */
export interface PetitHistoryOcrAssignment {
  /** Source line number from `PetitHistoryOcrResult.lines`. */
  line: number
  /** 0-based index into the existing draft rows. No row is ever created here. */
  rowIndex: number
  field: PetitHistoryOcrField
  /** Readable text the player selected; other word positions are ignored. */
  text: string
}

/** The five editable strings of one existing Petit manual draft row. */
export interface PetitHistoryOcrFillRow {
  itemName: string
  poolName: string
  time: string
  rarity: string
  count: string
}

export type PetitHistoryOcrFieldValue =
  | { ok: true; value: string }
  | { ok: false; error: string }

const PETIT_OCR_CONTROL = /[\u0000-\u001f\u007f]/
const PETIT_OCR_TIME =
  /(?:^|[^\d])(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?\s*[T ]\s*(\d{1,2})\s*:\s*(\d{1,2})\s*:\s*(\d{1,2})(?!\d)/g

function isPetitHistoryOcrField(value: unknown): value is PetitHistoryOcrField {
  return typeof value === 'string' && Object.hasOwn(PETIT_HISTORY_OCR_FIELD_LABELS, value)
}

/**
 * Return the canonical local wall clock when the readable text contains exactly
 * one complete date+time with seconds. A minute-only value returns null: seconds
 * are never invented. No timezone conversion is performed.
 */
export function findPetitHistoryTimeCandidate(text: unknown): string | null {
  if (typeof text !== 'string') return null
  const normalized = text.normalize('NFKC')
  PETIT_OCR_TIME.lastIndex = 0
  const matches = [...normalized.matchAll(PETIT_OCR_TIME)]
  if (matches.length !== 1) return null
  const match = matches[0]
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6])
  if (month < 1 || month > 12 || day < 1 || day > 31 ||
      hour > 23 || minute > 59 || second > 59) return null
  const instant = new Date(Date.UTC(year, month - 1, day, hour, minute, second))
  if (instant.getUTCFullYear() !== year || instant.getUTCMonth() !== month - 1 ||
      instant.getUTCDate() !== day || instant.getUTCHours() !== hour ||
      instant.getUTCMinutes() !== minute || instant.getUTCSeconds() !== second) return null
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')} ` +
    `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`
}

function petitFieldValue(field: unknown, text: unknown): PetitHistoryOcrFieldValue {
  if (!isPetitHistoryOcrField(field)) {
    return { ok: false, error: '填入字段无效。' }
  }
  if (typeof text !== 'string') return { ok: false, error: '待填文字无效。' }
  const trimmed = text.trim()
  if (!trimmed) return { ok: false, error: '待填文字不能为空。' }
  if (trimmed.length > PETIT_HISTORY_OCR_MAX_LINE_LENGTH || PETIT_OCR_CONTROL.test(trimmed)) {
    return { ok: false, error: `待填文字需为不超过 ${PETIT_HISTORY_OCR_MAX_LINE_LENGTH} 个字符的单行文字。` }
  }
  if (field === 'itemName' || field === 'poolName') {
    if (trimmed.length > PETIT_MANUAL_MAX_TEXT) {
      return { ok: false, error: `${PETIT_HISTORY_OCR_FIELD_LABELS[field]}需为不超过 ${PETIT_MANUAL_MAX_TEXT} 个字符的单行文字。` }
    }
    return { ok: true, value: trimmed }
  }
  if (field === 'time') {
    const time = findPetitHistoryTimeCandidate(trimmed)
    if (!time) {
      return {
        ok: false,
        error: '这段文字中没有唯一的、到秒的时间（例如 2026-12-04 12:00:00）；请手动填写时间，缺失的秒不会被推测。'
      }
    }
    return { ok: true, value: time }
  }
  if (field === 'rarity') {
    const match = /^\s*(\d+)\s*[★☆]?\s*$/.exec(trimmed)
    if (!match) return { ok: false, error: `稀有度需为 0–${PETIT_MANUAL_MAX_RARITY} 的整数文字。` }
    const rarity = Number(match[1])
    if (!Number.isSafeInteger(rarity) || rarity < 0 || rarity > PETIT_MANUAL_MAX_RARITY) {
      return { ok: false, error: `稀有度需为 0–${PETIT_MANUAL_MAX_RARITY} 的整数文字。` }
    }
    return { ok: true, value: String(rarity) }
  }
  const match = /^\s*(\d+)\s*$/.exec(trimmed)
  if (!match) return { ok: false, error: `同秒数量需为 1–${PETIT_MANUAL_MAX_COUNT} 的整数文字。` }
  const count = Number(match[1])
  if (!Number.isSafeInteger(count) || count < 1 || count > PETIT_MANUAL_MAX_COUNT) {
    return { ok: false, error: `同秒数量需为 1–${PETIT_MANUAL_MAX_COUNT} 的整数文字。` }
  }
  return { ok: true, value: String(count) }
}

/** Validate and canonicalise one explicitly mapped source value. */
export function normalizePetitHistoryOcrFieldValue(
  field: unknown,
  text: unknown
): PetitHistoryOcrFieldValue {
  return petitFieldValue(field, text)
}

/**
 * Apply reviewed OCR text mappings to existing draft rows only.
 *
 * The operation is all-or-nothing: a bad or duplicate mapping returns an error
 * and leaves every row untouched. It never creates rows, derives values from
 * icons, converts a currency counter into an item/pull, or writes to storage.
 * The returned array is a new one; objects that already carry a row key keep it.
 */
export function applyPetitHistoryOcrAssignments<T extends PetitHistoryOcrFillRow>(
  rows: readonly T[],
  assignments: readonly PetitHistoryOcrAssignment[]
): { ok: true; rows: T[]; applied: number } | { ok: false; error: string } {
  if (!Array.isArray(rows) || rows.length === 0) return { ok: false, error: '当前没有可填入的草稿行。' }
  if (!Array.isArray(assignments) || assignments.length === 0) {
    return { ok: false, error: '请先选择要填入的字段。' }
  }
  if (assignments.length > Math.min(PETIT_HISTORY_OCR_MAX_LINES, rows.length * 5)) {
    return { ok: false, error: '本次填入项过多，请分批核对。' }
  }
  const next = rows.map((row) => ({ ...row }))
  const used = new Set<string>()
  for (const [index, raw] of assignments.entries()) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: `第 ${index + 1} 个填入项无效。` }
    }
    const rowIndex = raw.rowIndex
    if (!Number.isSafeInteger(rowIndex) || rowIndex < 0 || rowIndex >= next.length) {
      return { ok: false, error: `第 ${index + 1} 个填入项的目标记录无效。` }
    }
    const field = raw.field
    if (!isPetitHistoryOcrField(field)) {
      return { ok: false, error: `第 ${index + 1} 个填入项的字段无效。` }
    }
    if (!Number.isSafeInteger(raw.line) || raw.line < 1 || raw.line > PETIT_HISTORY_OCR_MAX_LINES) {
      return { ok: false, error: `第 ${index + 1} 个填入项缺少有效的文字行号。` }
    }
    const key = `${rowIndex}:${field}`
    if (used.has(key)) {
      return {
        ok: false,
        error: `第 ${rowIndex + 1} 条的「${PETIT_HISTORY_OCR_FIELD_LABELS[field]}」` +
          '在本次填入中重复出现，请只保留一项。'
      }
    }
    const normalized = petitFieldValue(field, raw.text)
    if (!normalized.ok) {
      return { ok: false, error: `第 ${rowIndex + 1} 条：${normalized.error}` }
    }
    used.add(key)
    const target = next[rowIndex] as Record<string, unknown>
    target[field] = normalized.value
  }
  return { ok: true, rows: next, applied: assignments.length }
}

export interface GameHistoryImportApi {
  /**
   * Fetch the official Endfield character and weapon history for one explicit
   * role + server. A user-visible failure result carries the retry/rate-limit
   * category instead of relying on an Electron error string.
   */
  gameHistoryEndfieldSync(appId: string, request: EndfieldHistoryRequest): Promise<EndfieldHistorySyncResult>
  /** Abort the current Endfield sync. Returns false when none is running. */
  gameHistoryEndfieldCancel(appId: string): Promise<boolean>
  /**
   * Open the main-process native image picker, then recognise the selected
   * screenshots locally. Returns null when the picker was cancelled. Nothing is
   * persisted here.
   */
  gameHistoryScreenshotAnalyze(appId: string): Promise<GameHistoryScreenshotAnalysis | null>
  /** Abort the current screenshot recognition. Returns false when none is running. */
  gameHistoryScreenshotCancel(appId: string): Promise<boolean>
  /**
   * Persist one confirmed preview batch. The main process holds the preview and
   * only writes the rows the player reviewed.
   */
  gameHistoryScreenshotCommit(
    appId: string,
    batchId: string,
    confirmation: GameHistoryScreenshotConfirmation
  ): Promise<GameHistoryScreenshotCommitResult>
  /**
   * Open the native picker for one player-owned Petit Planet history image and
   * return only the locally recognised text lines. Returns null when the picker
   * was cancelled. The image is never uploaded or persisted, and no record is
   * written here; the player must map the text and confirm the normal preview.
   */
  gameHistoryPetitOcr(appId: string): Promise<PetitHistoryOcrResult | null>
  /** Live stage/OCR progress for the other history paths. */
  onGameHistoryProgress(callback: (progress: GameHistoryProgress) => void): () => void
}
