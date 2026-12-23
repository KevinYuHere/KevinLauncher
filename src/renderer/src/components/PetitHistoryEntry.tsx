import { useCallback, useRef, useState, type CSSProperties, type ReactElement } from 'react'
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

function previewGrid(): CSSProperties {
  return {
    display: 'grid',
    gridTemplateColumns: '150px minmax(150px, 1.3fr) minmax(150px, 1.3fr) 80px 80px',
    gap: 8,
    alignItems: 'center',
    minWidth: 620
  }
}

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
        className="modal wallpaper-region history-dialog"
        style={{ width: 'min(1080px, 96vw)' }}
        onClick={(event) => event.stopPropagation()}
      >
        <span className="wp-region-layer" aria-hidden="true" />
        <div className="modal-header">
          <div>
            <h2>从图片提取文字（填表辅助）</h2>
            <div className="hint" style={{ marginTop: 4 }}>
              {entry.name} · 本机识别到 {lines.length} 行 · 图片不上传、不截屏、不写入原图，临时副本识别后即清理
            </div>
          </div>
          <button
            className="modal-close"
            type="button"
            aria-label="关闭图片文字填表辅助"
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="hint" style={{ lineHeight: 1.6 }}>
            <strong>来源与边界：</strong>这里只使用你自行选择的个人历史页图片和本机 Windows OCR 读出的文字。
            公开测试客户端曾看到「星海唤舟」窗口有 History/履歴 页签，但正式版个人接口、历史行格式/排序和截屏可读字段都<strong>暂未核实</strong>；
            因此本页不套用固定行格式、不识别图标，也不会把代币、兑换或转换数量自动当成物品或抽数；
            结算页只有图标和转换代币、无法还原出具体记录时，请继续手动填写或补录已有记录。
          </div>
          <div className="hint" style={{ lineHeight: 1.6 }}>
            <strong>只作填表辅助：</strong>从左侧选一行文字（右侧可继续编辑或只选中其中一段），
            再选择现有草稿记录和字段加入待填列表；如需更多目标行，请先关闭本窗口并在表单中点「添加一条」。
            只有点「确认填入草稿」才会修改表单；表单仍需点击「预览并确认」，核对后才会保存。
          </div>

          <div className="history-fields history-ocr-columns">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
              <div className="label">识别到的文字（{lines.length} 行）</div>
              <div
                style={{
                  maxHeight: 300,
                  overflow: 'auto',
                  border: '1px solid var(--line)',
                  borderRadius: 10,
                  padding: 6
                }}
              >
                {lines.map((line) => (
                  <button
                    key={line.line}
                    type="button"
                    className={selectedLine === line.line ? 'btn sm primary' : 'btn sm ghost'}
                    aria-pressed={selectedLine === line.line}
                    style={{
                      display: 'block',
                      width: '100%',
                      height: 'auto',
                      minHeight: 28,
                      padding: '6px 10px',
                      textAlign: 'left',
                      marginBottom: 4,
                      whiteSpace: 'normal',
                      overflowWrap: 'anywhere',
                      lineHeight: 1.5
                    }}
                    onClick={() => selectLine(line)}
                  >
                    <span style={{ opacity: 0.72 }}>{line.line}.</span> {line.text}
                  </button>
                ))}
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
              <div className="field">
                <label className="label" htmlFor="petit-ocr-source">
                  待填文字（可修改，只会使用这段文字）
                </label>
                <textarea
                  ref={sourceRef}
                  id="petit-ocr-source"
                  className="input"
                  rows={3}
                  spellCheck={false}
                  style={{
                    height: 'auto',
                    minHeight: 72,
                    padding: '8px 11px',
                    resize: 'vertical',
                    lineHeight: 1.5,
                    boxSizing: 'border-box'
                  }}
                  value={sourceText}
                  onChange={(event) => {
                    setSourceText(event.target.value)
                    setError('')
                  }}
                />
              </div>
              <div className="hint">
                {timeHint
                  ? `这段文字中有可确认的时间：${timeHint}。`
                  : '这段文字中没有唯一的、到秒的时间；若要填时间，请先改成可读的完整时间。'}
              </div>
              <div className="hint">
                可先用鼠标在「待填文字」中选中一个字段，再点「仅使用选中文字」；不会按空格或版面自动猜测物品、卡池。
              </div>
              <div className="history-fields">
                <div className="field">
                  <label className="label" htmlFor="petit-ocr-row">目标记录</label>
                  <Select
                    id="petit-ocr-row"
                    value={String(rowIndex)}
                    options={rows.map((row, index) => ({ value: String(index), label: shortRowLabel(row, index) }))}
                    onChange={(value) => setRowIndex(Number(value))}
                  />
                </div>
                <div className="field">
                  <label className="label" htmlFor="petit-ocr-field">填入字段</label>
                  <Select
                    id="petit-ocr-field"
                    value={field}
                    options={[{ value: '', label: '请选择字段' },
                      ...OCR_FIELD_ORDER.map((value) => ({ value, label: PETIT_HISTORY_OCR_FIELD_LABELS[value] }))]}
                    onChange={(value) => setField(value as PetitHistoryOcrField | '')}
                  />
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button className="btn sm" type="button" onClick={addStaged}>
                  加入待填列表
                </button>
                <button className="btn sm ghost" type="button" onClick={useSelectedText}>
                  仅使用选中文字
                </button>
              </div>
            </div>
          </div>

          <div>
            <div className="label">本次待填（{staged.length} 项，尚未写入草稿）</div>
            {staged.length === 0 ? (
              <div className="hint">还没有待填项。上面的操作不会改动当前草稿。</div>
            ) : (
              <div style={{ maxHeight: 180, overflow: 'auto' }}>
                <div
                  role="table"
                  aria-label="星布谷地图片文字待填列表"
                  style={{ minWidth: 620 }}
                >
                  <div
                    role="row"
                    className="hint"
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '70px 90px 150px minmax(180px, 1fr) 80px',
                      gap: 8,
                      alignItems: 'center',
                      padding: '3px 0 5px'
                    }}
                  >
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
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '70px 90px 150px minmax(180px, 1fr) 80px',
                        gap: 8,
                        alignItems: 'center',
                        padding: '5px 0',
                        borderTop: '1px solid var(--line)'
                      }}
                    >
                      <span role="cell" className="hint">第 {item.line} 行</span>
                      <span role="cell" className="hint">第 {item.rowIndex + 1} 条</span>
                      <span role="cell">{PETIT_HISTORY_OCR_FIELD_LABELS[item.field]}</span>
                      <span role="cell" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{item.value}</span>
                      <button className="btn sm ghost" type="button" onClick={() => removeStaged(item.key)}>
                        移除
                      </button>
                    </div>
                  ))}
                </div>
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
        className="modal wallpaper-region"
        style={{ width: 'min(960px, 94vw)' }}
        onClick={(event) => event.stopPropagation()}
      >
        <span className="wp-region-layer" aria-hidden="true" />
        <div className="modal-header">
          <div>
            <h2>核对星布谷地手动记录</h2>
            <div className="hint" style={{ marginTop: 4 }}>
              {entry.name} · 共 {rows.length} 条
            </div>
          </div>
          <button
            className="modal-close"
            type="button"
            aria-label="关闭手动记录核对"
            disabled={saving}
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <div className="modal-body">
          <div className="hint" style={{ lineHeight: 1.6 }}>
            <strong>来源：</strong>你在本页按游戏内可见信息填写的记录。不是官方接口同步，也没有读取账号、登录凭证或游戏流量。
          </div>
          <div className="hint" style={{ lineHeight: 1.6 }}>
            <strong>保底：</strong>星布谷地当前没有可核实的保底或卡池共享规则；本次写入和后续统计都不计算、也不推测保底。
          </div>
          <div className="hint">
            UID：{submission.uid || '未记录'} · 类别：{category} · 保存后可在下方记录列表查看
          </div>

          <div style={{ maxHeight: 330, overflow: 'auto' }}>
            <div role="table" aria-label="星布谷地手动记录核对表">
              <div role="row" className="hint" style={{ ...previewGrid(), paddingBottom: 6 }}>
                <span role="columnheader">当地时间</span>
                <span role="columnheader">物品</span>
                <span role="columnheader">祈愿 / 活动</span>
                <span role="columnheader">稀有度</span>
                <span role="columnheader">同秒数量</span>
              </div>
              {rows.map((row, index) => (
                <div
                  role="row"
                  key={`${row.time}:${row.itemName}:${row.poolName}:${index}`}
                  style={{ ...previewGrid(), padding: '7px 0', borderTop: '1px solid var(--line)' }}
                >
                  <span role="cell" className="hint">{row.time}</span>
                  <span role="cell">{row.itemName}</span>
                  <span role="cell">{row.poolName}</span>
                  <span role="cell" className="hint">{displayRarity(row.rarity)}</span>
                  <span role="cell" className="hint">×{row.count ?? 1}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="hint" style={{ lineHeight: 1.6 }}>
            重复确认同一内容和顺序不会新增记录；同一秒内的不同物品会分行保存。
            同秒数量表示该行代表的相同物品重复数，明细显示为 ×N，总记录数按行统计。
            修改 UID、类别、物品、时间、稀有度或数量会被视为另一条记录，不会覆盖已保存记录。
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
      <div style={{ flexBasis: '100%', display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="hint" style={{ lineHeight: 1.6 }}>
          <strong>来源：</strong>以下内容由你按游戏内「星海唤舟」、服饰、奇物或家具等页面可见信息手动填写。
          也可选择你自行保存的个人历史页图片，让 Windows 在本机把可读文字提取出来，再逐项填入现有草稿行。
          启动器不读取登录凭证、不抓取游戏流量，正式版个人历史查询接口尚未核实；确认预览后才会写入当前应用。
        </div>
        <div className="hint" style={{ lineHeight: 1.6 }}>
          <strong>保底：</strong>星布谷地当前没有可核实的保底或卡池共享规则，本页不计算、也不推测保底。
          UID、类别和稀有度都可以留空：UID 和稀有度留空显示为未记录，类别留空显示为未分类，不会自动补造。
        </div>

        <div className="history-fields">
          <div className="field">
            <label className="label" htmlFor="petit-manual-uid">UID（可选，应用到本次全部记录）</label>
            <input
              id="petit-manual-uid"
              className="input"
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={uid}
              placeholder="不填写则保留为未记录 UID"
              onChange={(event) => {
                setUid(event.target.value)
                setNotice(null)
              }}
            />
          </div>
          <div className="field">
            <label className="label" htmlFor="petit-manual-category">类别（可选，应用到本次全部记录）</label>
            <input
              id="petit-manual-category"
              className="input"
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={category}
              placeholder="例如：服饰 / 奇物 / 家具；可留空"
              onChange={(event) => {
                setCategory(event.target.value)
                setNotice(null)
              }}
            />
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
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
          <span className="hint">
            每条记录都必须填写物品、祈愿/活动名称和时间；图片有多行时请先按需添加草稿行。
            图片文字只作为填表辅助，不会自动保存。
          </span>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {rows.map((row, index) => (
            <div
              key={row.key}
              style={{
                borderTop: '1px solid var(--line)',
                padding: '10px 0',
                display: 'flex',
                flexDirection: 'column',
                gap: 8
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span className="hint">第 {index + 1} 条</span>
                <button
                  className="btn sm ghost"
                  type="button"
                  disabled={locked || rows.length === 1}
                  onClick={() => removeRow(row.key)}
                >
                  删除这一条
                </button>
              </div>
              <div className="history-fields">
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
              </div>
              <div className="history-fields">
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

        <div className="hint" style={{ lineHeight: 1.6 }}>
          时间按游戏内显示的当地时间填写，不做时区换算。同秒数量表示该行代表的同一秒内相同物品重复数，
          记录明细会显示为 ×N，总记录数按行统计；留空按 1 计，最多 {PETIT_MANUAL_MAX_COUNT}。
          补录同一秒内的相同物品时，请把该秒已保存的相同行一起带入预览；只提交一行会被当作重试而不新增。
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

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <button className="btn primary" type="button" disabled={locked} onClick={openPreview}>
            预览并确认
          </button>
          <span className="hint">预览不会写入；只有你在预览中确认后才会保存到当前应用。</span>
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
