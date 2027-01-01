import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactElement
} from 'react'
import { createPortal } from 'react-dom'
import type { AppEntry } from '@shared/types'
import type {
  EndfieldHistoryMode,
  EndfieldHistorySyncFailure,
  EndfieldHistorySyncResult,
  GameHistoryProgress,
  GameHistoryScreenshotAnalysis,
  GameHistoryScreenshotConfirmation,
  GameHistoryScreenshotRowEdit
} from '@shared/gameHistoryImport'
import { failureText } from '../format'
import Select from './Select'
import Icon from './Icon'
import Checkbox from './Checkbox'
import { useDialogFocus } from './useDialogFocus'
import { useOpenOrigin } from './useOpenOrigin'

/**
 * The normal-user entry points for the two new-game history backends:
 *
 * - Endfield: paste the official in-game link, type the current role id and
 *   server id, then run an incremental (trusted checkpoint) or full sync.
 * - NTE: pick one or more history screenshots through the native dialog, wait
 *   for local Windows OCR, then review and correct every pull row before
 *   writing. Rows explicitly labelled 集点赠礼 stay visible for page
 *   completeness but are never written as pulls.
 *
 * The component never receives a screenshot path, a token or a raw API result;
 * it displays only the bounded contract in `@shared/gameHistoryImport`.
 */
interface NewGameHistoryActionsProps {
  entry: AppEntry
  /** The surrounding gacha page is already busy with its legacy file actions. */
  disabled?: boolean
  /** Locks the rest of the gacha page while a network read or local OCR is active. */
  onBusyChange?: (busy: boolean) => void
  onToast: (message: string) => void
}

type NoticeKind = 'success' | 'error' | 'info'

interface Notice {
  kind: NoticeKind
  text: string
}

type BusyKind = 'endfield' | 'screenshot' | 'commit'

export interface DraftBatch {
  uid: string
  category: string
  poolName: string
  rankType: string
  acknowledge: boolean
}

export interface DraftRow {
  key: string
  sourceIndex: number
  pageNumber: number | null
  pageTotal: number | null
  position: number
  kind: 'pull' | 'gift'
  itemName: string
  count: string
  time: string
  rankType: string
  /** The player changed this row's rarity, so a batch default must not replace it. */
  rankTouched: boolean
  uid: string
  category: string
  poolName: string
}

export interface PreviewDraft {
  batch: DraftBatch
  rows: DraftRow[]
}

const WALL_CLOCK = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/
const UID_PATTERN = /^[a-zA-Z0-9_-]{0,128}$/
const COUNT_PATTERN = /^[1-9]\d{0,3}$/
const RANK_OPTIONS = [
  { value: '0', label: '未确认' },
  { value: '1', label: '1★' },
  { value: '2', label: '2★' },
  { value: '3', label: '3★' },
  { value: '4', label: '4★' },
  { value: '5', label: '5★' }
]

const REVIEW_HEADERS = ['来源 / 页', '取得时间', '道具名', '数量', '星级', '卡池类型', '卡池名称', 'UID（可留空）']

/** Use the same fallback for the visible selection and the submitted value. */
function effectiveRank(row: DraftRow, batch: DraftBatch): string {
  return row.rankTouched ? row.rankType : (batch.rankType !== '' ? batch.rankType : row.rankType) || '0'
}

function endfieldFailureText(result: EndfieldHistorySyncFailure): string {
  if (result.code === 'rate-limit') return `官方接口限流：${result.message}`
  if (result.code === 'auth' || result.code === 'invalid-link') return `链接或授权无效：${result.message}`
  if (result.code === 'cancelled') return '已取消同步。'
  if (result.code === 'busy') return result.message
  return result.message
}

function progressText(progress: GameHistoryProgress | null, elapsed: number): string {
  if (!progress) return elapsed > 0 ? `正在处理…已用时 ${elapsed} 秒` : '正在处理…'
  if (progress.source === 'screenshot') {
    if (progress.phase === 'validating') return progress.message ?? '正在检查截图格式…'
    if (progress.phase === 'ocr') {
      const current = progress.total > 0 ? `第 ${Math.min(progress.completed + 1, progress.total)} / ${progress.total} 张` : ''
      return `Windows 本机 OCR 识别中${current ? `：${current}` : ''}…`
    }
    if (progress.phase === 'saving') return progress.message ?? '正在保存已确认的记录…'
    return progress.message ?? '处理完成'
  }
  if (progress.phase === 'done') return progress.message ?? '同步完成'
  return `${progress.message ?? '正在读取官方寻访记录…'}${elapsed > 0 ? `（已用时 ${elapsed} 秒）` : ''}`
}

function screenshotProgressPercent(progress: GameHistoryProgress | null): number | null {
  if (!progress || progress.source !== 'screenshot' || progress.total <= 0) return null
  return Math.max(0, Math.min(100, Math.round((progress.completed / progress.total) * 100)))
}

export function createDraft(analysis: GameHistoryScreenshotAnalysis): PreviewDraft {
  const batch: DraftBatch = {
    uid: '',
    category: '',
    poolName: '',
    rankType: '0',
    acknowledge: false
  }
  const rows: DraftRow[] = analysis.preview.rows.map((row) => ({
    key: row.key,
    sourceIndex: row.sourceIndex,
    pageNumber: row.pageNumber,
    pageTotal: row.pageTotal,
    position: row.position,
    kind: row.kind,
    itemName: row.itemName,
    count: row.count === null ? '' : String(row.count),
    time: row.time,
    rankType: String(row.rankType ?? 0),
    rankTouched: false,
    uid: row.uid ?? '',
    category: row.category ?? '',
    poolName: row.poolName ?? ''
  }))
  return { batch, rows }
}

function categoryLabel(
  categories: readonly { id: string; label: string }[],
  value: string
): string {
  return categories.find((category) => category.id === value)?.label ?? value
}

/** Validate and turn the visible table into the bounded confirmation payload. */
export function buildConfirmation(
  analysis: GameHistoryScreenshotAnalysis,
  draft: PreviewDraft
): { confirmation?: GameHistoryScreenshotConfirmation; error?: string } {
  const preview = analysis.preview
  const categoryIds = new Set(analysis.categories.map((category) => category.id))
  if (!preview.canFinalize) return { error: '当前预览还有错误，请处理后再确认。' }
  if (preview.requiresAcknowledgement && !draft.batch.acknowledge) {
    return { error: '当前截图缺页或页码不完整，请先勾选确认后再写入。' }
  }
  const pullRows = draft.rows.filter((row) => row.kind === 'pull')
  if (pullRows.length === 0) {
    return { error: '没有可写入的抽卡记录：「集点赠礼」不是一抽，不计抽数。' }
  }
  const batchUid = draft.batch.uid.trim()
  if (!UID_PATTERN.test(batchUid)) return { error: '批次 UID 格式无效；可直接留空，不会自动补造。' }
  if (draft.batch.category && !categoryIds.has(draft.batch.category)) {
    return { error: '批次卡池类型无效，请重新选择。' }
  }
  const batchPool = draft.batch.poolName.trim()
  if (batchPool.length > 200) return { error: '批次卡池名称过长。' }
  const batchRank = Number(draft.batch.rankType || 0)
  if (!Number.isInteger(batchRank) || batchRank < 0 || batchRank > 5) {
    return { error: '批次星级需在 0–5 之间；0 表示未确认。' }
  }

  const rows: Record<string, GameHistoryScreenshotRowEdit> = {}
  for (const row of pullRows) {
    const itemName = row.itemName.trim()
    if (!itemName) return { error: `第 ${row.position + 1} 行缺少道具名，请按截图填写。` }
    if (itemName.length > 256) return { error: `第 ${row.position + 1} 行道具名过长。` }
    const time = row.time.trim()
    if (!WALL_CLOCK.test(time)) return { error: `第 ${row.position + 1} 行时间需为 YYYY-MM-DD HH:MM:SS。` }
    const count = row.count.trim()
    if (!COUNT_PATTERN.test(count)) {
      return { error: `第 ${row.position + 1} 行数量需为 1–9999 的整数。` }
    }
    const category = row.category || draft.batch.category
    if (!category || !categoryIds.has(category)) {
      return { error: `第 ${row.position + 1} 行请选择棋盘研募或弧盘研募。` }
    }
    const poolName = row.poolName.trim() || batchPool
    if (!poolName) return { error: `第 ${row.position + 1} 行请填写所属卡池名称。` }
    if (poolName.length > 200) return { error: `第 ${row.position + 1} 行卡池名称过长。` }
    const rank = Number(effectiveRank(row, draft.batch))
    if (!Number.isInteger(rank) || rank < 0 || rank > 5) {
      return { error: `第 ${row.position + 1} 行星级需在 0–5 之间；0 表示未确认。` }
    }
    const uid = row.uid.trim() || batchUid
    if (!UID_PATTERN.test(uid)) {
      return { error: `第 ${row.position + 1} 行 UID 格式无效；可留空，不会自动补造。` }
    }
    rows[row.key] = {
      itemName,
      time,
      count: Number(count),
      rankType: rank,
      uid,
      category,
      poolName
    }
  }

  return {
    confirmation: {
      uid: batchUid,
      ...(draft.batch.category ? { category: draft.batch.category } : {}),
      ...(batchPool ? { poolName: batchPool } : {}),
      rankType: batchRank,
      rows,
      acknowledgeIncompletePages: preview.requiresAcknowledgement ? draft.batch.acknowledge : true
    }
  }
}

function StatusNotice({ notice }: { notice: Notice | null }): ReactElement | null {
  if (!notice) return null
  return (
    <div
      role={notice.kind === 'error' ? 'alert' : 'status'}
      className={notice.kind === 'error' ? 'error' : 'hint'}
      style={{ flexBasis: '100%', lineHeight: 1.6, whiteSpace: 'pre-wrap' }}
    >
      {notice.text}
    </div>
  )
}

function ScreenshotPreviewModal({
  analysis,
  submitting,
  error,
  onClose,
  onConfirm
}: {
  analysis: GameHistoryScreenshotAnalysis
  submitting: boolean
  error: string
  onClose: () => void
  onConfirm: (confirmation: GameHistoryScreenshotConfirmation) => void
}): ReactElement {
  const preview = analysis.preview
  const [draft, setDraft] = useState<PreviewDraft>(() => createDraft(analysis))
  const [localError, setLocalError] = useState('')
  const modalRef = useRef<HTMLDivElement>(null)
  useOpenOrigin(modalRef)
  useDialogFocus(modalRef, true, () => {
    if (!submitting) onClose()
  })

  const setBatch = (patch: Partial<DraftBatch>): void => {
    setDraft((current) => ({ ...current, batch: { ...current.batch, ...patch } }))
    setLocalError('')
  }
  const setRow = (key: string, patch: Partial<DraftRow>): void => {
    setDraft((current) => ({
      ...current,
      rows: current.rows.map((row) => row.key === key ? { ...row, ...patch } : row)
    }))
    setLocalError('')
  }
  const applyBatch = (): void => {
    setDraft((current) => ({
      ...current,
      rows: current.rows.map((row) => row.kind === 'gift' ? row : ({
        ...row,
        ...(current.batch.category ? { category: current.batch.category } : {}),
        ...(current.batch.poolName.trim() ? { poolName: current.batch.poolName } : {}),
        ...(current.batch.uid.trim() ? { uid: current.batch.uid } : {}),
        ...(current.batch.rankType !== '' ? { rankType: current.batch.rankType, rankTouched: true } : {})
      }))
    }))
    setLocalError('')
  }
  const submit = (): void => {
    const result = buildConfirmation(analysis, draft)
    if (!result.confirmation) {
      setLocalError(result.error ?? '请检查表格后再确认。')
      return
    }
    setLocalError('')
    onConfirm(result.confirmation)
  }

  const missingPages = preview.completeness.missingPages
  const issues = preview.issues
  const giftRows = draft.rows.filter((row) => row.kind === 'gift')
  const pullRows = draft.rows.filter((row) => row.kind === 'pull')
  const submitHint = submitting ? '正在写入…'
    : !pullRows.length ? '没有可写入的抽卡记录'
    : !preview.canFinalize ? '请先处理截图问题'
    : preview.requiresAcknowledgement && !draft.batch.acknowledge ? '请先确认页码'
    : null
  const pageLabel = (row: DraftRow): string => {
    const source = `第 ${row.sourceIndex + 1} 张`
    if (row.pageNumber === null) return `${source} · 页码不明`
    const total = row.pageTotal === null ? '' : ` / ${row.pageTotal}`
    return `${source} · P${row.pageNumber}${total}`
  }
  return createPortal(
    <div className="modal-mask">
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-label="核对异环历史截图"
        tabIndex={-1}
        className="modal wallpaper-region history-dialog history-screenshot"
        onClick={(event) => event.stopPropagation()}
      >
        <span className="wp-region-layer" aria-hidden="true" />
        <div className="modal-header">
          <div>
            <h2>核对异环历史截图</h2>
            <div className="hint">
              {preview.sources.length} 张截图 · {preview.rows.length} 行
              {giftRows.length > 0 && ` · ${giftRows.length} 行赠礼`}
              {' · '}拟写入 {pullRows.length} 条
            </div>
          </div>
          <button
            className="modal-close"
            type="button"
            aria-label="关闭截图核对"
            disabled={submitting}
            onClick={onClose}
          >
            <Icon name="close" size={20} />
          </button>
        </div>
        <div className="modal-body">
          <div className="history-summary">
            <div className="hint">
              已识别页码　{preview.completeness.pagesSeen.length ? preview.completeness.pagesSeen.join('、') : '未识别'}
              {preview.completeness.pagesTotal ? ` / ${preview.completeness.pagesTotal}` : ''}
            </div>
            <details>
              <summary>截图如何计数</summary>
              <div className="hint">
                每页最多 5 行，能确认是最后一页时可少于 5 行。页数完整性按原行数判断，包含集点赠礼。
                左栏为骰子图标的行各计一次，同秒同名的多次抽取分行保存。左栏为「集点赠礼」的行不计抽数，也不会写入记录。
              </div>
            </details>
          </div>

          {(preview.issues.length > 0 || missingPages?.length || preview.requiresAcknowledgement) && (
            <div
              role="alert"
              className="history-notice"
            >
              {issues.map((issue, index) => (
                <div
                  key={`${issue.code}-${issue.sourceIndex ?? 'batch'}-${issue.rowKey ?? index}`}
                  className={issue.severity === 'error' ? 'error' : 'hint'}
                >
                  {issue.message}
                </div>
              ))}
              {missingPages !== null && missingPages.length > 0 && (
                <div className="hint">缺少第 {missingPages.join('、')} 页，写入后不计算保底。</div>
              )}
              {preview.requiresAcknowledgement && (
                <Checkbox
                  checked={draft.batch.acknowledge}
                  onChange={(acknowledge) => setBatch({ acknowledge })}
                  label="我已确认缺页或页码不可读，仍按当前截图写入（不计算保底）"
                />
              )}
            </div>
          )}

          <div className="history-group">
            <div className="hint">请按游戏内信息填写，启动器不会从截图推测 UID、卡池或星级。可批量应用，再逐行修改。</div>
            <div className="history-fields history-batch">
              <div className="field">
                <label className="label" htmlFor="nte-batch-uid">批次 UID（可留空）</label>
                <input
                  id="nte-batch-uid"
                  className="input"
                  value={draft.batch.uid}
                  placeholder="留空则不记录"
                  aria-label="批次 UID，可留空"
                  onChange={(event) => setBatch({ uid: event.target.value })}
                />
              </div>
              <div className="field">
                <label className="label" htmlFor="nte-batch-category">批次卡池类型</label>
                <Select
                  ariaLabel="批次卡池类型"
                  id="nte-batch-category"
                  value={draft.batch.category}
                  options={[
                    { value: '', label: '逐行设置' },
                    ...analysis.categories.map((category) => ({ value: category.id, label: category.label }))
                  ]}
                  onChange={(category) => setBatch({ category })}
                  placeholder="请选择"
                />
              </div>
              <div className="field">
                <label className="label" htmlFor="nte-batch-pool">批次卡池名称</label>
                <input
                  className="input"
                  id="nte-batch-pool"
                  value={draft.batch.poolName}
                  placeholder="游戏内显示的卡池名"
                  aria-label="批次卡池名称"
                  onChange={(event) => setBatch({ poolName: event.target.value })}
                />
              </div>
              <div className="field">
                <label className="label" htmlFor="nte-batch-rank">批次星级</label>
                <Select
                  ariaLabel="批次星级"
                  id="nte-batch-rank"
                  value={draft.batch.rankType}
                  options={RANK_OPTIONS}
                  onChange={(rankType) => setBatch({ rankType })}
                />
              </div>
              <button className="btn" type="button" onClick={applyBatch}>
                应用到全部行
              </button>
            </div>
          </div>

          <div className="history-table history-pulls" role="table" aria-label="异环历史截图核对表">
            <div role="row" className="history-head">
              {REVIEW_HEADERS.map(label => <span role="columnheader" key={label}>{label}</span>)}
            </div>
            {draft.rows.map((row) => {
              if (row.kind === 'gift') {
                return (
                  <div
                    role="row"
                    key={row.key}
                    className="history-record history-gift"
                  >
                    <span role="cell" className="history-origin" title={`第 ${row.position + 1} 行`}>
                      {pageLabel(row)}
                      <b>第 {row.position + 1} 行</b>
                    </span>
                    <span role="cell" className="hint">{row.time}</span>
                    <span role="cell" className="history-reward">
                      <b>集点赠礼</b>{row.count && <span className="hint">×{row.count}</span>}
                    </span>
                    <span role="cell" className="hint">不计抽数，不写入记录</span>
                  </div>
                )
              }
              const rowCategoryOptions = [
                { value: '', label: draft.batch.category ? `使用批次（${categoryLabel(analysis.categories, draft.batch.category)}）` : '使用批次' },
                ...analysis.categories.map((category) => ({ value: category.id, label: category.label }))
              ]
              return (
                <div
                  role="row"
                  key={row.key}
                  className="history-record"
                >
                  <span role="cell" className="history-origin" title={`第 ${row.position + 1} 行`}>
                    {pageLabel(row)}
                    <b>第 {row.position + 1} 行</b>
                  </span>
                  <span role="cell" data-column={REVIEW_HEADERS[1]}>
                    <input
                      className="input"
                      value={row.time}
                      aria-invalid={!WALL_CLOCK.test(row.time.trim())}
                      aria-label={`第 ${row.position + 1} 行取得时间`}
                      onChange={(event) => setRow(row.key, { time: event.target.value })}
                    />
                  </span>
                  <span role="cell" data-column={REVIEW_HEADERS[2]}>
                    <input
                      className="input"
                      value={row.itemName}
                      aria-label={`第 ${row.position + 1} 行道具名`}
                      aria-invalid={!row.itemName.trim()}
                      placeholder={!row.itemName.trim() ? 'OCR 未识别，请填写' : undefined}
                      onChange={(event) => setRow(row.key, { itemName: event.target.value })}
                    />
                  </span>
                  <span role="cell" data-column={REVIEW_HEADERS[3]}>
                    <input
                      className="input"
                      value={row.count}
                      inputMode="numeric"
                      aria-label={`第 ${row.position + 1} 行数量`}
                      aria-invalid={!COUNT_PATTERN.test(row.count)}
                      placeholder={!COUNT_PATTERN.test(row.count) ? '请填写' : undefined}
                      onChange={(event) => setRow(row.key, { count: event.target.value })}
                    />
                  </span>
                  <span role="cell" data-column={REVIEW_HEADERS[4]}>
                    <Select
                      value={effectiveRank(row, draft.batch)}
                      ariaLabel={`第 ${row.position + 1} 行星级`}
                      options={RANK_OPTIONS}
                      onChange={(rankType) => setRow(row.key, { rankType, rankTouched: true })}
                    />
                  </span>
                  <span role="cell" data-column={REVIEW_HEADERS[5]}>
                    <Select
                      value={row.category}
                      ariaLabel={`第 ${row.position + 1} 行卡池类型`}
                      options={rowCategoryOptions}
                      onChange={(category) => setRow(row.key, { category })}
                    />
                  </span>
                  <span role="cell" data-column={REVIEW_HEADERS[6]}>
                    <input
                      className="input"
                      value={row.poolName}
                      aria-label={`第 ${row.position + 1} 行卡池名称`}
                      placeholder={draft.batch.poolName || '请填写卡池名称'}
                      onChange={(event) => setRow(row.key, { poolName: event.target.value })}
                    />
                  </span>
                  <span role="cell" data-column={REVIEW_HEADERS[7]}>
                    <input
                      className="input"
                      value={row.uid}
                      aria-invalid={!UID_PATTERN.test(row.uid.trim())}
                      aria-label={`第 ${row.position + 1} 行 UID，可留空`}
                      placeholder={draft.batch.uid || '留空'}
                      onChange={(event) => setRow(row.key, { uid: event.target.value })}
                    />
                  </span>
                </div>
              )
            })}
          </div>

          <div className="hint">
            {preview.completeness.pityNote}
            {preview.notes.map((note) => <div key={note}>{note}</div>)}
          </div>

          {(localError || error) && (
            <div className="error" role="alert" style={{ whiteSpace: 'pre-wrap' }}>
              {localError || error}
            </div>
          )}
        </div>
        <div className="modal-footer">
          <button className="btn" type="button" data-dialog-first disabled={submitting} onClick={onClose}>
            取消
          </button>
          <button
            className="btn primary"
            type="button"
            disabled={submitHint !== null}
            onClick={submit}
          >
            {submitHint ?? `确认写入 ${pullRows.length} 条`}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}

export default function NewGameHistoryActions({
  entry,
  disabled = false,
  onBusyChange,
  onToast
}: NewGameHistoryActionsProps): ReactElement | null {
  const game = entry.addonId === 'endfield' || entry.addonId === 'nte' ? entry.addonId : null
  const [busy, setBusy] = useState<BusyKind | null>(null)
  const busyRef = useRef<BusyKind | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [progress, setProgress] = useState<GameHistoryProgress | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const startedAt = useRef(0)
  const [cancelRequested, setCancelRequested] = useState(false)

  const [url, setUrl] = useState('')
  const [uid, setUid] = useState('')
  const [serverId, setServerId] = useState('')
  const [endfieldResult, setEndfieldResult] = useState<EndfieldHistorySyncResult | null>(null)

  const [analysis, setAnalysis] = useState<GameHistoryScreenshotAnalysis | null>(null)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [commitError, setCommitError] = useState('')

  const locked = disabled || busy !== null
  const startBusy = useCallback((kind: BusyKind): void => {
    busyRef.current = kind
    setBusy(kind)
    onBusyChange?.(true)
    setCancelRequested(false)
    startedAt.current = Date.now()
    setElapsed(0)
    setProgress(null)
  }, [onBusyChange])
  const endBusy = useCallback((): void => {
    busyRef.current = null
    setBusy(null)
    onBusyChange?.(false)
    setProgress(null)
  }, [onBusyChange])

  useEffect(() => {
    return window.api.onGameHistoryProgress((next) => {
      if (next.appId !== entry.id || next.source !== game) return
      setProgress(next)
    })
  }, [entry.id, game])

  useEffect(() => {
    if (!busy) return
    const timer = window.setInterval(() => {
      setElapsed(Math.max(0, Math.floor((Date.now() - startedAt.current) / 1000)))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [busy])

  // Leaving the page must not leave a hidden OCR or network operation running.
  useEffect(() => {
    return () => {
      if (busyRef.current === 'endfield') {
        void window.api.gameHistoryEndfieldCancel(entry.id).catch(() => undefined)
      } else if (busyRef.current === 'screenshot') {
        void window.api.gameHistoryScreenshotCancel(entry.id).catch(() => undefined)
      }
      if (busyRef.current !== null) onBusyChange?.(false)
    }
  }, [entry.id, onBusyChange])

  if (!game) return null

  const runEndfield = async (mode: EndfieldHistoryMode): Promise<void> => {
    if (locked) return
    const trimmedUrl = url.trim()
    const trimmedUid = uid.trim()
    const trimmedServer = serverId.trim()
    if (!trimmedUrl) {
      setNotice({ kind: 'error', text: '请先粘贴终末地官方寻访记录页面链接。' })
      return
    }
    if (!trimmedUid) {
      setNotice({ kind: 'error', text: '请填写当前角色 ID；不会从链接、区服或其他账号猜测。' })
      return
    }
    if (!trimmedServer) {
      setNotice({ kind: 'error', text: '请填写当前区服 ID；不会把区服当成角色 ID。' })
      return
    }
    setNotice(null)
    setEndfieldResult(null)
    startBusy('endfield')
    try {
      const result = await window.api.gameHistoryEndfieldSync(entry.id, {
        url: trimmedUrl,
        uid: trimmedUid,
        serverId: trimmedServer,
        mode
      })
      setEndfieldResult(result)
      if (result.ok) {
        // The pasted link carries a temporary authorization parameter. It stays
        // only for this attempt and is cleared once the read has finished.
        setUrl('')
        const text = `${result.message}；授权链接已从本页清除`
        setNotice({ kind: 'success', text })
        onToast(result.message)
      } else {
        const text = endfieldFailureText(result)
        setNotice({ kind: result.code === 'cancelled' ? 'info' : 'error', text })
        if (result.code !== 'cancelled') onToast(text)
      }
    } catch (error) {
      const text = failureText(error, '同步终末地寻访记录失败。请确认链接、角色和区服后重试。')
      setNotice({ kind: 'error', text })
      onToast(text)
    } finally {
      endBusy()
    }
  }

  const cancelEndfield = async (): Promise<void> => {
    if (endfieldResult || cancelRequested) return
    setCancelRequested(true)
    try {
      const cancelled = await window.api.gameHistoryEndfieldCancel(entry.id)
      if (!cancelled) setNotice({ kind: 'info', text: '同步已经结束，无需取消。' })
    } catch (error) {
      setNotice({ kind: 'error', text: failureText(error, '取消同步失败。请稍候。') })
    }
  }

  const analyzeScreenshots = async (): Promise<void> => {
    if (locked) return
    setNotice(null)
    setCommitError('')
    startBusy('screenshot')
    try {
      const next = await window.api.gameHistoryScreenshotAnalyze(entry.id)
      if (!next) {
        setNotice({ kind: 'info', text: '已取消选择截图，没有写入任何记录。' })
        return
      }
      setAnalysis(next)
      setPreviewOpen(true)
    } catch (error) {
      const text = failureText(
        error,
        '截图识别失败。请选择《异环》游戏内历史页的 JPG/PNG 截图，并确认 Windows 已安装简体中文 OCR 语言组件。'
      )
      setNotice({ kind: 'error', text })
      onToast(text)
    } finally {
      endBusy()
    }
  }

  const cancelScreenshots = async (): Promise<void> => {
    if (cancelRequested) return
    setCancelRequested(true)
    try {
      const cancelled = await window.api.gameHistoryScreenshotCancel(entry.id)
      if (!cancelled) setNotice({ kind: 'info', text: '截图识别已经结束，无需取消。' })
    } catch (error) {
      setNotice({ kind: 'error', text: failureText(error, '取消截图识别失败。请稍候。') })
    }
  }

  const confirmScreenshots = async (confirmation: GameHistoryScreenshotConfirmation): Promise<void> => {
    if (!analysis || locked) return
    setCommitError('')
    startBusy('commit')
    try {
      const result = await window.api.gameHistoryScreenshotCommit(
        entry.id,
        analysis.preview.batchId,
        confirmation
      )
      setPreviewOpen(false)
      setAnalysis(null)
      setNotice({ kind: 'success', text: result.message })
      onToast(result.message)
    } catch (error) {
      setCommitError(failureText(error, '保存截图记录失败。请检查表格后重试。'))
    } finally {
      endBusy()
    }
  }

  const percent = screenshotProgressPercent(progress)

  return (
    <>
      {game === 'endfield' ? (
        <div className="draw-form history-import">
          <div className="hint">
            在游戏内打开「寻访记录」，复制官方页面链接。干员寻访和武库申领一起读取，分开计数。
            临时授权仅用于本次读取，不写日志、不保存。
          </div>
          <div className="history-fields history-endfield">
            <div className="field history-wide">
              <label className="label" htmlFor="ef-url">官方寻访页面链接</label>
              <input
                className="input"
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={url}
                placeholder="粘贴干员寻访或武库申领链接"
                id="ef-url"
                aria-label="终末地官方寻访页面链接"
                onChange={(event) => setUrl(event.target.value)}
              />
            </div>
            <div className="field">
              <label className="label" htmlFor="ef-role">当前角色 ID <span className="req">*</span></label>
              <input
                className="input"
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={uid}
                placeholder="查看游戏内个人资料"
                id="ef-role"
                aria-label="当前终末地角色 ID"
                onChange={(event) => setUid(event.target.value)}
              />
            </div>
            <div className="field">
              <label className="label" htmlFor="ef-server">当前区服 ID <span className="req">*</span></label>
              <input
                className="input"
                type="text"
                inputMode="numeric"
                autoComplete="off"
                value={serverId}
                placeholder="例如 1"
                id="ef-server"
                aria-label="当前终末地区服 ID"
                onChange={(event) => setServerId(event.target.value)}
              />
            </div>
          </div>
          <div className="history-tools">
            <button
              className="btn primary"
              type="button"
              disabled={locked}
              onClick={() => void runEndfield('incremental')}
            >
              {busy === 'endfield' ? '同步中…' : '正常同步'}
            </button>
            <button
              className="btn"
              type="button"
              disabled={locked}
              onClick={() => void runEndfield('full')}
              title="忽略可信检查点，从官方可用历史的最早一页重新读取"
            >
              重新完整同步
            </button>
            {busy === 'endfield' && (
              <button
                className="btn ghost"
                type="button"
                disabled={cancelRequested}
                onClick={() => void cancelEndfield()}
              >
                {cancelRequested ? '正在取消…' : '取消同步'}
              </button>
            )}
          </div>
          <div className="hint">
            正常同步会读到上次的可信检查点。首次同步、检查点不可用或选择「重新完整同步」时，会读取全部可用历史。
            同步成功后保存检查点，遇到限流请稍后重试。
          </div>
          {busy === 'endfield' && (
            <div className="hint" role="status" aria-live="polite">{progressText(progress, elapsed)}</div>
          )}
          {endfieldResult?.ok && (
            <div className="hint" role="status">
              本次新增 {endfieldResult.added} 条；干员 {endfieldResult.fetched.character} 条、武库 {endfieldResult.fetched.weapon} 条
              {endfieldResult.total !== null ? `；当前共 ${endfieldResult.total} 条` : ''}；
              {endfieldResult.checkpointSaved ? '可信检查点已保存' : '检查点未保存，下次将完整读取'}
            </div>
          )}
          <StatusNotice notice={notice} />
        </div>
      ) : (
        <div className="draw-form history-import">
          <div className="hint">
            选择一张或多张游戏内历史页截图，支持 JPG 和 PNG。请保留底部页码，每页最多 5 行。
            图片只在本机识别，你核对并确认后才写入。集点赠礼用于检查页数，不计抽数，也不会写入记录。
          </div>
          <div className="history-tools">
            <button
              className="btn primary"
              type="button"
              disabled={locked}
              onClick={() => void analyzeScreenshots()}
            >
              {busy === 'screenshot' ? '正在识别…' : '选择历史截图并识别'}
            </button>
            {busy === 'screenshot' && (
              <button
                className="btn ghost"
                type="button"
                disabled={cancelRequested}
                onClick={() => void cancelScreenshots()}
              >
                {cancelRequested ? '正在取消…' : '取消识别'}
              </button>
            )}
            {analysis && !busy && (
              <button className="btn" type="button" onClick={() => setPreviewOpen(true)}>
                重新核对上次识别
              </button>
            )}
          </div>
          <div className="hint">
            需要 Windows 已安装简体中文 OCR 语言组件；启动器不会自动下载、安装或更改系统组件。
            同一张截图重复选择会按文件内容识别一次；已导入的原文件或整页内容完全相同的重截页不会重复写入。
            如果只有部分页面内容与已导入记录重叠，会明确提示你先核对，不会静默合并。
          </div>
          {busy === 'screenshot' || busy === 'commit' ? (
            <div role="status" aria-live="polite" className="hint">
              {progressText(progress, elapsed)}
              {percent !== null && (
                <div
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={percent}
                  aria-label="截图识别进度"
                  className="progress"
                >
                  <div className="progress-fill" style={{ width: `${percent}%` }} />
                </div>
              )}
            </div>
          ) : null}
          <StatusNotice notice={notice} />
        </div>
      )}
      {analysis && previewOpen && (
        <ScreenshotPreviewModal
          key={analysis.preview.batchId}
          analysis={analysis}
          submitting={busy === 'commit'}
          error={commitError}
          onClose={() => {
            if (busy === 'commit') return
            setPreviewOpen(false)
            setCommitError('')
          }}
          onConfirm={(confirmation) => void confirmScreenshots(confirmation)}
        />
      )}
    </>
  )
}
