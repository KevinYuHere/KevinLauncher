import { useCallback, useRef, useState, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import type { AppEntry } from '@shared/types'
import {
  applyPetitHistoryOcrAssignments,
  findPetitHistoryTimeCandidate,
  normalizePetitHistoryOcrFieldValue,
  PETIT_HISTORY_OCR_FIELD_LABELS,
  type PetitHistoryOcrAssignment,
  type PetitHistoryOcrField,
  type PetitHistoryOcrLine
} from '@shared/gameHistoryImport'
import {
  PETIT_MANUAL_MAX_COUNT,
  PETIT_MANUAL_MAX_ROWS,
  normalizePetitManualSubmission,
  type PetitManualNormalizedSubmission
} from '@shared/petitManual'
import { failureText } from '../format'
import Select from './Select'
import Icon from './Icon'
import { useDialogFocus } from './useDialogFocus'
import { useOpenOrigin } from './useOpenOrigin'

interface PetitHistoryEntryProps {
  entry: AppEntry
  /** The surrounding gacha page is already busy with a fetch/import. */
  disabled?: boolean
  /** Keeps the page-level import/export/clear controls locked while writing. */
  onBusyChange?: (busy: boolean) => void
  onToast: (message: string) => void
}

interface DraftRow {
  key: string
  itemName: string
  poolName: string
  time: string
  rarity: string
  count: string
}

interface Notice {
  kind: 'success' | 'info' | 'error'
  text: string
}

interface OcrStagedValue {
  key: string
  line: number
  rowIndex: number
  field: PetitHistoryOcrField
  value: string
}

const WALL_CLOCK_HINT = 'YYYY-MM-DD HH:MM:SS'
const OCR_FIELD_ORDER: readonly PetitHistoryOcrField[] = ['itemName', 'poolName', 'time', 'rarity', 'count']

function shortRowLabel(row: DraftRow, index: number): string {
  const parts = [row.itemName.trim(), row.poolName.trim()].filter(Boolean).join(' / ')
  const label = `第 ${index + 1} 条${parts ? ` · ${parts}` : ' · 未填写'}`
  return label.length > 64 ? `${label.slice(0, 63)}…` : label
}

function displayRarity(value: number | undefined): string {
  return value !== undefined && value > 0 ? `${value}★` : '未记录'
}

const PREVIEW_HEADERS = ['当地时间', '物品', '祈愿 / 活动', '稀有度', '同秒数量']


function PetitOcrModal({
  entry,
  lines,
  rows,
  onApply,
  onClose
}: {
  entry: AppEntry
  lines: readonly PetitHistoryOcrLine[]
  rows: readonly DraftRow[]
  onApply: (assignments: readonly PetitHistoryOcrAssignment[]) => { ok: boolean; error?: string }
  onClose: () => void
}): ReactElement {
  const modalRef = useRef<HTMLDivElement>(null)
  useOpenOrigin(modalRef)
  useDialogFocus(modalRef, true, onClose)
  const [selectedLine, setSelectedLine] = useState(lines[0]?.line ?? 1)
  const [sourceText, setSourceText] = useState(lines[0]?.text ?? '')
  const [rowIndex, setRowIndex] = useState(0)
  const [field, setField] = useState<PetitHistoryOcrField | ''>('')
  const [staged, setStaged] = useState<OcrStagedValue[]>([])
  const [error, setError] = useState('')
  const nextKey = useRef(1)
  const sourceRef = useRef<HTMLTextAreaElement>(null)
  const timeHint = findPetitHistoryTimeCandidate(sourceText)

  const selectLine = (line: PetitHistoryOcrLine): void => {
    setSelectedLine(line.line)
    setSourceText(line.text)
    setError('')
  }

  const useSelectedText = (): void => {
    const element = sourceRef.current
    if (!element) return
    const start = element.selectionStart ?? 0
    const end = element.selectionEnd ?? 0
    if (end <= start) {
      setError('请先在「待填文字」中选中要填入的部分。')
      return
    }
    const selected = sourceText.slice(start, end).replace(/\s+/g, ' ').trim()
    if (!selected) {
      setError('选中的文字为空。')
      return
    }
    setSourceText(selected)
    setError('')
  }

  const addStaged = (): void => {
    if (field === '') {
      setError('请选择要填入的字段。')
      return
    }
    if (rows.length === 0 || !Number.isInteger(rowIndex) || rowIndex < 0 || rowIndex >= rows.length) {
      setError('当前没有可填入的草稿行，请关闭本窗口后先添加一条。')
      return
    }
    const normalized = normalizePetitHistoryOcrFieldValue(field, sourceText)
    if (!normalized.ok) {
      setError(normalized.error)
      return
    }
    if (staged.some((item) => item.rowIndex === rowIndex && item.field === field)) {
      setError(
        `第 ${rowIndex + 1} 条的「${PETIT_HISTORY_OCR_FIELD_LABELS[field]}」已在待填列表中；` +
        '请先移除原项或改选其他字段。'
      )
      return
    }
    setStaged((current) => [...current, {
      key: `petit-ocr-${nextKey.current++}`,
      line: selectedLine,
      rowIndex,
      field,
      value: normalized.value
    }])
    setField('')
    setError('')
  }

  const removeStaged = (key: string): void => {
    setStaged((current) => current.filter((item) => item.key !== key))
    setError('')
  }

  const apply = (): void => {
    if (staged.length === 0) return
    const result = onApply(staged.map(({ line, rowIndex: targetRow, field: targetField, value }) => ({
      line,
      rowIndex: targetRow,
      field: targetField,
      text: value
    })))
    if (!result.ok) {
      setError(result.error ?? '无法填入草稿，请检查后重试。')
      return
    }
    setStaged([])
  }

  return createPortal(
    <div className="modal-mask">
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-label="从图片文字填入星布谷地草稿"
        tabIndex={-1}
        className="modal wallpaper-region history-dialog history-reader"
        onClick={(event) => event.stopPropagation()}
      >
        <span className="wp-region-layer" aria-hidden="true" />
        <div className="modal-header">
          <div>
            <h2>从图片提取文字</h2>
            <div className="hint history-caption">
              <span title={entry.name}>{entry.name}</span>
              <span>本机识别 · {lines.length} 行</span>
            </div>
          </div>
          <button
            className="modal-close"
            type="button"
            aria-label="关闭图片文字填表辅助"
            onClick={onClose}
          >
            <Icon name="close" size={20} />
          </button>
        </div>
        <div className="modal-body">
          <div className="history-summary">
            <span className="hint">选一行文字，指定记录与字段，再加入待填列表。确认前不会改动草稿。</span>
            <details>
              <summary>识别范围和隐私</summary>
              <div className="hint">
                只在本机用 Windows 识别你选择的个人历史图片，不上传、不截屏、不改原图。临时副本识别完即清理。
                正式版个人接口、行序和截图格式尚未核实，不会根据图标、代币或兑换数量推测记录。
                缺少可读文字时请手动填写。需要更多目标记录时，请先在表单中点「添加一条」。
              </div>
            </details>
          </div>

          <div className="history-fields history-ocr-columns">
            <div className="history-group">
              <div className="label" id="petit-ocr-lines">识别结果</div>
              <div className="history-lines" role="group" aria-labelledby="petit-ocr-lines">
                {lines.map((line) => (
                  <button
                    key={line.line}
                    type="button"
                    className={selectedLine === line.line ? 'btn sm primary' : 'btn sm ghost'}
                    aria-pressed={selectedLine === line.line}
                    onClick={() => selectLine(line)}
                  >
                    <span>{line.line}</span><span>{line.text}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="history-group">
              <div className="field">
                <label className="label" htmlFor="petit-ocr-source">
                  待填文字（可编辑）
                </label>
                <textarea
                  ref={sourceRef}
                  id="petit-ocr-source"
                  className="input"
                  rows={2}
                  spellCheck={false}
                  value={sourceText}
                  onChange={(event) => {
                    setSourceText(event.target.value)
                    setError('')
                  }}
                />
              </div>
              <div className="hint">
                {timeHint ? `识别到时间　${timeHint}` : field === 'time'
                  ? '请填写一个完整时间，精确到秒。'
                  : '只需其中一段时，选中文字后点「仅使用选中文字」。'}
              </div>
              <div className="history-fields">
                <div className="field">
                  <label className="label" htmlFor="petit-ocr-row">目标记录</label>
                  <Select
                    ariaLabel="目标记录"
                    id="petit-ocr-row"
                    value={String(rowIndex)}
                    options={rows.map((row, index) => ({ value: String(index), label: shortRowLabel(row, index) }))}
                    onChange={(value) => setRowIndex(Number(value))}
                  />
                </div>
                <div className="field">
                  <label className="label" htmlFor="petit-ocr-field">填入字段</label>
                  <Select
                    ariaLabel="填入字段"
                    id="petit-ocr-field"
                    value={field}
                    options={[{ value: '', label: '请选择字段' },
                      ...OCR_FIELD_ORDER.map((value) => ({ value, label: PETIT_HISTORY_OCR_FIELD_LABELS[value] }))]}
                    onChange={(value) => setField(value as PetitHistoryOcrField | '')}
                  />
                </div>
              </div>
              <div className="history-tools">
                <button className="btn sm" type="button" onClick={addStaged}>
                  加入待填列表
                </button>
                <button className="btn sm ghost" type="button" onClick={useSelectedText}>
                  仅使用选中文字
                </button>
              </div>
            </div>
          </div>

          <div className="history-group">
            <div className="label" role="status">本次待填 · {staged.length} 项</div>
            {staged.length === 0 ? (
              <div className="hint">确认填入后，还需在表单中预览并确认，记录才会保存。</div>
            ) : (
              <div className="history-table history-staged" role="table" aria-label="星布谷地图片文字待填列表">
                <div role="row" className="history-head">
                  <span role="columnheader">来源行</span>
                  <span role="columnheader">目标记录</span>
                  <span role="columnheader">填入字段</span>
                  <span role="columnheader">待填值</span>
                  <span role="columnheader">操作</span>
                </div>
                {staged.map((item) => (
                  <div
                    key={item.key}
                    role="row"
                    className="history-record"
                  >
                    <span role="cell" className="hint">第 {item.line} 行</span>
                    <span role="cell" className="hint">第 {item.rowIndex + 1} 条</span>
                    <span role="cell">{PETIT_HISTORY_OCR_FIELD_LABELS[item.field]}</span>
                    <span role="cell" className="history-value">{item.value}</span>
                    <span role="cell">
                      <button className="btn sm ghost" type="button"
                        aria-label={`移除第 ${item.rowIndex + 1} 条的${PETIT_HISTORY_OCR_FIELD_LABELS[item.field]}`}
                        onClick={() => removeStaged(item.key)}>
                        移除
                      </button>
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {error && <div className="error" role="alert" style={{ whiteSpace: 'pre-wrap' }}>{error}</div>}
        </div>
        <div className="modal-footer">
          <button className="btn" type="button" data-dialog-first onClick={onClose}>
            关闭（不改草稿）
          </button>
          <button
            className="btn primary"
            type="button"
            disabled={staged.length === 0}
            onClick={apply}
          >
            {staged.length ? `确认填入草稿 ${staged.length} 项` : '请先加入待填项'}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}

function PreviewModal({
  entry,
  submission,
  saving,
  disabled,
  error,
  onClose,
  onConfirm
}: {
  entry: AppEntry
  submission: PetitManualNormalizedSubmission
  saving: boolean
  disabled: boolean
  error: string
  onClose: () => void
  onConfirm: () => void
}): ReactElement {
  const modalRef = useRef<HTMLDivElement>(null)
  useOpenOrigin(modalRef)
  useDialogFocus(modalRef, true, () => {
    if (!saving) onClose()
  })
  const rows = submission.rows
  const category = rows[0]?.category ?? '未填写'
  const confirmBlocked = saving || disabled

  return createPortal(
    <div className="modal-mask">
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-label="核对星布谷地手动记录"
        tabIndex={-1}
        className="modal wallpaper-region history-dialog history-preview"
        onClick={(event) => event.stopPropagation()}
      >
        <span className="wp-region-layer" aria-hidden="true" />
        <div className="modal-header">
          <div>
            <h2>核对星布谷地手动记录</h2>
            <div className="hint history-caption">
              <span title={entry.name}>{entry.name}</span>
              <span>共 {rows.length} 条</span>
            </div>
          </div>
          <button
            className="modal-close"
            type="button"
            aria-label="关闭手动记录核对"
            disabled={saving}
            onClick={onClose}
          >
            <Icon name="close" size={20} />
          </button>
        </div>
        <div className="modal-body">
          <div className="history-group">
            <div className="history-account">
              <span>UID　<b>{submission.uid || '未记录'}</b></span>
              <span>类别　<b>{category}</b></span>
            </div>
            <div className="hint">
              这些记录来自你填写的表单。启动器未读取登录凭证或游戏流量。保底和卡池共享规则尚未核实，本次和后续统计均不计算保底。
            </div>
          </div>
          <div className="history-table history-proof" role="table" aria-label="星布谷地手动记录核对表">
            <div role="row" className="history-head">
              {PREVIEW_HEADERS.map(label => <span role="columnheader" key={label}>{label}</span>)}
            </div>
            {rows.map((row, index) => (
              <div
                role="row"
                key={`${row.time}:${row.itemName}:${row.poolName}:${index}`}
                className="history-record"
              >
                <span role="cell" data-column={PREVIEW_HEADERS[0]} className="hint">{row.time}</span>
                <span role="cell" data-column={PREVIEW_HEADERS[1]}>{row.itemName}</span>
                <span role="cell" data-column={PREVIEW_HEADERS[2]}>{row.poolName}</span>
                <span role="cell" data-column={PREVIEW_HEADERS[3]} className="hint">{displayRarity(row.rarity)}</span>
                <span role="cell" data-column={PREVIEW_HEADERS[4]} className="hint">×{row.count ?? 1}</span>
              </div>
            ))}
          </div>

          <div className="hint">
            同秒同物品的数量显示为 ×N，记录总数按行统计。不同物品分行保存。
            内容和顺序完全相同的记录不会重复添加。修改 UID、类别、物品、时间、稀有度或数量会新增一条，已保存的记录会保留。
          </div>

          {error && (
            <div className="error" role="alert" style={{ whiteSpace: 'pre-wrap' }}>
              {error}
            </div>
          )}
        </div>
        <div className="modal-footer">
          <button
            className="btn"
            type="button"
            data-dialog-first
            disabled={saving}
            onClick={onClose}
          >
            返回修改
          </button>
          <button className="btn primary" type="button" disabled={confirmBlocked} onClick={onConfirm}>
            {saving ? '正在保存…' : disabled ? '页面正忙' : `确认写入 ${rows.length} 条`}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}

/**
 * Normal-user entry for Petit Planet history.
 *
 * Public closed-beta material (fixed sources below) shows a History/履歴 tab
 * in the 星海唤舟 window; the live personal API, row format/order and
 * screenshot-readable field set remain unverified:
 * - https://assets.st-note.com/img/1790045351-pdNRkYBg2SrIji5cUa1XQLt9.png
 * - https://petitplanetguide.net/images/articles/free-pulls-emiiary/petit-planet-galactic-dreamseeker-starsea-call-rates.webp
 *
 * The optional image helper therefore only shows local OCR text from the
 * player's own image and lets them explicitly map lines to existing draft
 * fields. It has no layout parser, icon recognition or currency conversion.
 * Nothing is prefilled or saved by the screenshot step: the normal review
 * dialog and the narrow IPC revalidation still gate the write.
 */
export default function PetitHistoryEntry({
  entry,
  disabled = false,
  onBusyChange,
  onToast
}: PetitHistoryEntryProps): ReactElement | null {
  const nextKey = useRef(1)
  const blankRow = useCallback((): DraftRow => ({
    key: `petit-row-${nextKey.current++}`,
    itemName: '',
    poolName: '',
    time: '',
    rarity: '',
    count: '1'
  }), [])
  const [rows, setRows] = useState<DraftRow[]>(() => [blankRow()])
  const [uid, setUid] = useState('')
  const [category, setCategory] = useState('')
  const [saving, setSaving] = useState(false)
  const [pending, setPending] = useState<PetitManualNormalizedSubmission | null>(null)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [formError, setFormError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [notice, setNotice] = useState<Notice | null>(null)
  const [ocrBusy, setOcrBusy] = useState(false)
  const ocrBusyRef = useRef(false)
  const [ocrLines, setOcrLines] = useState<PetitHistoryOcrLine[] | null>(null)
  const [ocrOpen, setOcrOpen] = useState(false)
  const [imageError, setImageError] = useState('')
  const locked = disabled || saving || ocrBusy

  const setRow = useCallback((key: string, patch: Partial<DraftRow>): void => {
    setRows((current) => current.map((row) => row.key === key ? { ...row, ...patch } : row))
    setFormError('')
    setNotice(null)
  }, [])

  const addRow = (): void => {
    if (rows.length >= PETIT_MANUAL_MAX_ROWS) {
      setFormError(`一次最多录入 ${PETIT_MANUAL_MAX_ROWS} 条，请分批保存。`)
      return
    }
    setRows((current) => [...current, blankRow()])
    setFormError('')
    setNotice(null)
  }

  const removeRow = (key: string): void => {
    setRows((current) => current.length <= 1 ? current : current.filter((row) => row.key !== key))
    setFormError('')
    setNotice(null)
  }

  const resetForm = (): void => {
    setRows([blankRow()])
    setUid('')
    setCategory('')
    setFormError('')
    setSaveError('')
    setNotice(null)
    setPending(null)
    setPreviewOpen(false)
    setOcrLines(null)
    setOcrOpen(false)
    setImageError('')
  }

  const extractFromImage = async (): Promise<void> => {
    if (disabled || saving || ocrBusyRef.current) return
    ocrBusyRef.current = true
    setImageError('')
    setOcrBusy(true)
    try {
      const result = await window.api.gameHistoryPetitOcr(entry.id)
      if (!result) {
        setNotice({ kind: 'info', text: '已取消选择图片；当前草稿没有改变。' })
        return
      }
      setOcrLines(result.lines)
      setOcrOpen(true)
      setNotice({
        kind: 'info',
        text: `已在本机识别 ${result.lines.length} 行文字；尚未写入，请核对后填入草稿。`
      })
    } catch (error) {
      setImageError(failureText(error, '本机图片文字识别失败。当前草稿没有改变，请重试或继续手动填写。'))
    } finally {
      ocrBusyRef.current = false
      setOcrBusy(false)
    }
  }

  const applyOcr = (
    assignments: readonly PetitHistoryOcrAssignment[]
  ): { ok: boolean; error?: string } => {
    const result = applyPetitHistoryOcrAssignments(rows, assignments)
    if (!result.ok) return { ok: false, error: result.error }
    setRows(result.rows)
    setFormError('')
    setImageError('')
    setOcrOpen(false)
    setOcrLines(null)
    setNotice({
      kind: 'info',
      text: `已把 ${result.applied} 项图片文字填入草稿（尚未保存）。请核对后点「预览并确认」；字段仍可手动修改。`
    })
    return { ok: true }
  }

  const openPreview = (): void => {
    const result = normalizePetitManualSubmission({
      uid,
      rows: rows.map((row) => ({
        itemName: row.itemName,
        poolName: row.poolName,
        time: row.time,
        ...(category.trim() ? { category } : {}),
        rarity: row.rarity.trim() === '' ? null : row.rarity.trim(),
        count: row.count.trim() === '' ? null : row.count.trim()
      }))
    })
    if (!result.ok) {
      setFormError(result.error)
      setPending(null)
      return
    }
    setFormError('')
    setSaveError('')
    setPending(result.value)
    setPreviewOpen(true)
  }

  const save = async (): Promise<void> => {
    if (!pending || saving || disabled) return
    setSaving(true)
    onBusyChange?.(true)
    setSaveError('')
    try {
      const result = await window.api.gachaSavePetitManual(entry.id, {
        uid: pending.uid,
        rows: pending.rows
      })
      setPreviewOpen(false)
      setPending(null)
      setRows([blankRow()])
      setFormError('')
      setImageError('')
      setNotice({
        kind: result.added > 0 ? 'success' : 'info',
        text: result.message
      })
      onToast(result.message)
    } catch (error) {
      setSaveError(failureText(error, '保存手动记录失败。请检查填写内容后重试。'))
    } finally {
      setSaving(false)
      onBusyChange?.(false)
    }
  }

  if (entry.addonId !== 'petitplanet') return null

  return (
    <>
      <div className="draw-form history-import">
        <div className="history-summary">
          <div className="hint">按游戏内记录填写，也可以从个人历史页图片中提取文字。仅本机识别，预览并确认后才保存。</div>
          <details>
            <summary>记录来源和保底</summary>
            <div className="hint">
              可填写「星海唤舟」、服饰、奇物或家具等页面的可见信息。正式版个人查询接口尚未核实，启动器不会读取登录凭证或抓取游戏流量。
              当前未核实保底和卡池共享规则，不推算保底。UID 和稀有度留空时显示为未记录，类别留空时显示为未分类。
            </div>
          </details>
        </div>

        <div className="history-fields">
          <div className="field">
            <label className="label" htmlFor="petit-manual-uid">UID（本批可选）</label>
            <input
              id="petit-manual-uid"
              className="input"
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={uid}
              placeholder="留空则不记录"
              onChange={(event) => {
                setUid(event.target.value)
                setNotice(null)
              }}
            />
          </div>
          <div className="field">
            <label className="label" htmlFor="petit-manual-category">类别（本批可选）</label>
            <input
              id="petit-manual-category"
              className="input"
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={category}
              placeholder="服饰 / 奇物 / 家具"
              onChange={(event) => {
                setCategory(event.target.value)
                setNotice(null)
              }}
            />
          </div>
        </div>

        <div className="history-tools">
          <button className="btn sm" type="button" disabled={locked} onClick={addRow}>
            添加一条
          </button>
          <button
            className="btn sm"
            type="button"
            disabled={locked}
            aria-busy={ocrBusy}
            onClick={() => void extractFromImage()}
          >
            {ocrBusy ? '正在本机识别…' : '从图片提取文字…'}
          </button>
          <button className="btn sm ghost" type="button" disabled={locked} onClick={resetForm}>
            清空表单
          </button>
        </div>
        <div className="hint">每条记录需填写物品、祈愿或活动名称、当地时间。要从图片填入多条，请先添加对应条数的草稿。</div>

        <div className="history-drafts">
          {rows.map((row, index) => (
            <div key={row.key} className="history-draft" role="group" aria-label={`第 ${index + 1} 条草稿`}>
              <div className="history-tools">
                <b>第 {index + 1} 条</b>
                <button
                  className="btn sm ghost"
                  type="button"
                  disabled={locked || rows.length === 1}
                  aria-label={`删除第 ${index + 1} 条`}
                  onClick={() => removeRow(row.key)}
                >
                  删除这一条
                </button>
              </div>
              <div className="history-fields history-edit">
                <div className="field">
                  <label className="label" htmlFor={`petit-item-${row.key}`}>
                    物品名称 <span className="req">*</span>
                  </label>
                  <input
                    id={`petit-item-${row.key}`}
                    className="input"
                    type="text"
                    value={row.itemName}
                    placeholder="游戏内显示的名称"
                    aria-label={`第 ${index + 1} 条物品名称`}
                    onChange={(event) => setRow(row.key, { itemName: event.target.value })}
                  />
                </div>
                <div className="field">
                  <label className="label" htmlFor={`petit-pool-${row.key}`}>
                    祈愿 / 活动名称 <span className="req">*</span>
                  </label>
                  <input
                    id={`petit-pool-${row.key}`}
                    className="input"
                    type="text"
                    value={row.poolName}
                    placeholder="例如：星海唤舟"
                    aria-label={`第 ${index + 1} 条祈愿或活动名称`}
                    onChange={(event) => setRow(row.key, { poolName: event.target.value })}
                  />
                </div>
                <div className="field">
                  <label className="label" htmlFor={`petit-time-${row.key}`}>
                    当地时间 <span className="req">*</span>
                  </label>
                  <input
                    id={`petit-time-${row.key}`}
                    className="input"
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    value={row.time}
                    placeholder={WALL_CLOCK_HINT}
                    aria-label={`第 ${index + 1} 条当地时间`}
                    onChange={(event) => setRow(row.key, { time: event.target.value })}
                  />
                </div>
                <div className="field">
                  <label className="label" htmlFor={`petit-rarity-${row.key}`}>稀有度（可选）</label>
                  <input
                    id={`petit-rarity-${row.key}`}
                    className="input"
                    type="text"
                    inputMode="numeric"
                    value={row.rarity}
                    placeholder="留空 = 未记录"
                    aria-label={`第 ${index + 1} 条稀有度，可留空`}
                    onChange={(event) => setRow(row.key, { rarity: event.target.value })}
                  />
                </div>
                <div className="field">
                  <label className="label" htmlFor={`petit-count-${row.key}`}>同秒数量（可选）</label>
                  <input
                    id={`petit-count-${row.key}`}
                    className="input"
                    type="text"
                    inputMode="numeric"
                    value={row.count}
                    placeholder="1"
                    aria-label={`第 ${index + 1} 条同秒数量`}
                    onChange={(event) => setRow(row.key, { count: event.target.value })}
                  />
                </div>
              </div>
            </div>
          ))}
        </div>

        <div className="hint">
          时间按游戏内当地时间填写，不转换时区。同秒相同物品的数量留空按 1 计，最多 {PETIT_MANUAL_MAX_COUNT}。
          明细显示为 ×N，总记录数按行统计。补录同秒同物品请连同已存的相同行一起预览，单独提交一行会视为重试。
        </div>

        {formError && <div className="error" role="alert">{formError}</div>}
        {imageError && (
          <div className="error" role="alert" style={{ whiteSpace: 'pre-wrap' }}>{imageError}</div>
        )}
        {notice && (
          <div
            className={notice.kind === 'error' ? 'error' : 'hint'}
            role={notice.kind === 'error' ? 'alert' : 'status'}
          >
            {notice.text}
          </div>
        )}

        <div className="history-tools">
          <button className="btn primary" type="button" disabled={locked} onClick={openPreview}>
            预览并确认
          </button>
          <span className="hint">在下一步核对后保存到当前应用。</span>
        </div>
      </div>

      {ocrOpen && ocrLines && (
        <PetitOcrModal
          entry={entry}
          lines={ocrLines}
          rows={rows}
          onApply={applyOcr}
          onClose={() => {
            setOcrOpen(false)
            setOcrLines(null)
          }}
        />
      )}

      {previewOpen && pending && (
        <PreviewModal
          entry={entry}
          submission={pending}
          saving={saving}
          disabled={disabled}
          error={saveError}
          onClose={() => {
            if (!saving) {
              setPreviewOpen(false)
              setPending(null)
              setSaveError('')
            }
          }}
          onConfirm={() => void save()}
        />
      )}
    </>
  )
}
