import type { NewGachaGame } from './newGames'

/**
 * Shared contract for the offline screenshot history preview.
 *
 * The preview is deliberately not a GachaRecord list: unrecognised rarity,
 * UID, pool and category have to be supplied or confirmed by the player before
 * a caller may turn the preview into records. No caller may persist the preview
 * directly.
 */

export interface ScreenshotHistoryCategory {
  id: string
  label: string
}

export interface ScreenshotHistoryProfile {
  id: string
  game: NewGachaGame
  displayName: string
  /**
   * Maximum verified rows per page. A page with a labelled set-point gift still
   * has that row; only a page whose own indicator proves it is the last may
   * have fewer.
   */
  rowsPerPage: number
  /** Highest valid rarity value when the player confirms it. 0 means unknown scale. */
  topRank: number
  categories: readonly ScreenshotHistoryCategory[]
  hint: string
}

export const NTE_SCREENSHOT_HISTORY_PROFILE: ScreenshotHistoryProfile = {
  id: 'nte-history-v1',
  game: 'nte',
  displayName: '异环',
  rowsPerPage: 5,
  topRank: 5,
  categories: [
    { id: 'monopoly', label: '棋盘研募' },
    { id: 'fork', label: '弧盘研募' }
  ],
  hint: '仅识别玩家主动选择的简体中文《异环》历史页 JPG/PNG；每页最多 5 行，能确认是最后一页时可少于 5 行；底部页码，左侧骰子图标不用于推断稀有度。左栏文字「集点赠礼」是赠礼，不计抽数，但页面完整性仍按截图原行数（含赠礼）判断。5★ 不等于 S 角色，弧盘单件也不等于一次研募。'
}

const PROFILES: readonly ScreenshotHistoryProfile[] = [NTE_SCREENSHOT_HISTORY_PROFILE]

export function screenshotHistoryProfile(game: unknown): ScreenshotHistoryProfile | undefined {
  return typeof game === 'string' ? PROFILES.find((profile) => profile.game === game) : undefined
}

export type ScreenshotHistoryIssueCode =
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

export type ScreenshotHistoryIssueSeverity = 'warning' | 'error'

export interface ScreenshotHistoryIssue {
  code: ScreenshotHistoryIssueCode
  severity: ScreenshotHistoryIssueSeverity
  message: string
  /** 0-based position in the user's selected file list. */
  sourceIndex?: number
  /** Stable preview row key (`fingerprint:position`), when the issue is row-specific. */
  rowKey?: string
}

export interface ScreenshotHistorySource {
  /** 0-based position in the user's selected file list. */
  sourceIndex: number
  /** SHA-256 of the exact source bytes; repeated screenshots are recognised by this. */
  fingerprint: string
  mediaType: 'png' | 'jpeg'
  width: number
  height: number
  bytes: number
  pageNumber: number | null
  pageTotal: number | null
  /**
   * Recognized rows on this page, including labelled gift rows: 1–5, with
   * fewer than five only on a reliable last page.
   */
  rowCount: number
  ocrLanguage: string
}

export interface ScreenshotHistoryRowReview {
  itemName: boolean
  count: boolean
  /** The left die is an icon; rarity is never inferred from its colour/shape. */
  rank: true
  /** Screenshot OCR does not contain an account identifier. */
  uid: true
  /** The pool category is not part of the verified OCR fields. */
  category: true
  /** Banner/pool identity cannot be inferred from the verified OCR fields. */
  pool: true
}

export interface ScreenshotHistoryPreviewRow {
  /** Stable idempotence key: `${fingerprint}:${position}`. */
  key: string
  fingerprint: string
  sourceIndex: number
  pageNumber: number | null
  pageTotal: number | null
  /** 0-based row position from top to bottom. Complete pages have five rows; a reliable last page may have 1–5. */
  position: number
  /**
   * `gift` is a row whose left column visibly says 集点赠礼. It occupies a row
   * for page-completeness checks but is not a pull and is never written.
   */
  kind: 'pull' | 'gift'
  itemName: string
  count: number | null
  /** `YYYY-MM-DD HH:MM:SS`, a wall clock with no inferred timezone. */
  time: string
  /** Always 0: no OCR field proves a rarity. */
  rankType: 0
  /** Always empty: never invented. */
  uid: ''
  category: null
  poolName: null
  review: ScreenshotHistoryRowReview
}

export interface ScreenshotHistoryCompleteness {
  rowsPerPage: number
  pagesSeen: number[]
  pagesTotal: number | null
  /** `null` when page numbers/totals were not all readable. */
  missingPages: number[] | null
  duplicatePages: number[]
  /** `null` when completeness cannot be established from the selected pages. */
  pageSetComplete: boolean | null
  /** Screenshot data never proves the official pity contract or cross-page source order. */
  pityComputable: false
  pityNote: string
}

export interface ScreenshotHistoryPreview {
  format: 'kevinlauncher-screenshot-history-preview'
  version: 1
  /** Identifies one analysis run; previews from different batches are never merged. */
  batchId: string
  game: NewGachaGame
  profileId: string
  sources: ScreenshotHistorySource[]
  rows: ScreenshotHistoryPreviewRow[]
  issues: ScreenshotHistoryIssue[]
  completeness: ScreenshotHistoryCompleteness
  /** False when a page is ambiguous or incomplete at row level. */
  canFinalize: boolean
  /** True when missing/unknown pages exist and must be acknowledged explicitly. */
  requiresAcknowledgement: boolean
  notes: string[]
}

export interface ScreenshotHistoryRowEdit {
  itemName?: string
  count?: number | string | null
  /** Must be an exact valid `YYYY-MM-DD HH:MM:SS` wall clock when provided. */
  time?: string
  rankType?: number | string | null
  uid?: string
  category?: string
  poolName?: string
  poolId?: string
}

/**
 * Player confirmation for one preview batch. Batch-level values are defaults;
 * a row edit can override every value. UID may stay empty; it is never guessed.
 */
export interface ScreenshotHistoryConfirmation {
  uid?: string
  category?: string
  poolName?: string
  poolId?: string
  rankType?: number | string | null
  rows?: Readonly<Record<string, ScreenshotHistoryRowEdit>>
  acknowledgeIncompletePages?: boolean
}

export interface ScreenshotHistoryProgress {
  phase: 'validating' | 'ocr' | 'done'
  completed: number
  total: number
  /** 0-based selected-file index while OCR is running. */
  sourceIndex?: number
}
