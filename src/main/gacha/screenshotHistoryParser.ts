import { gachaWallTime } from './gachaTime'
import type { ScreenshotHistoryOcrPage, ScreenshotHistoryOcrWord } from './screenshotHistoryOcr'
import type {
  ScreenshotHistoryIssue,
  ScreenshotHistoryPreviewRow,
  ScreenshotHistoryProfile,
  ScreenshotHistorySource
} from './screenshotHistoryTypes'

/**
 * Pure row parser for one verified NTE history page.
 *
 * The verified screenshot fields are: up to five rows per page (fewer only on a
 * page whose own indicator proves it is the last), item name, quantity,
 * second-level obtain time, a die icon on the left, and a bottom page
 * indicator. The die is an icon, so rarity is always left unknown; the pool,
 * category and UID are also not inferred. Duplicate rows with the same second
 * and name are kept because their row positions differ.
 */

const PAGE_LINE = /^(?:页码\s*:?\s*)?(?:第\s*)?(\d{1,3})\s*页?\s*[/／]\s*(?:共\s*)?(\d{1,3})\s*页?$/
const DATE_SEPARATOR = '[-\\u2010\\u2011\\u2012\\u2013\\u2014\\u2015\\u4e00_~/ .\\u00b7\\u2022\\u30fb\\uff65]'
const TIME_PATTERN = new RegExp(
  `(?<!\\d)(20\\d{2})\\s*(?:${DATE_SEPARATOR}|年)?\\s*(\\d{1,2})\\s*(?:${DATE_SEPARATOR}|月)?\\s*` +
  `(\\d{1,2})\\s*(?:日)?\\s*(\\d{1,2})\\s*:\\s*(\\d{1,2})\\s*:\\s*(\\d{1,2})(?!\\d)`,
  'g'
)
const DATE_ONLY_PATTERN = new RegExp(
  `^\\s*(20\\d{2})\\s*(?:${DATE_SEPARATOR}|年)?\\s*(\\d{1,2})\\s*(?:${DATE_SEPARATOR}|月)?\\s*` +
  `(\\d{1,2})\\s*(?:日)?\\s*$`
)
const CLOCK_ONLY_PATTERN = /^\s*(\d{1,2})\s*:\s*(\d{1,2})\s*:\s*(\d{1,2})\s*$/
const COUNT_SIGN_PATTERN = /[×xX*✕✖╳]\s*([1-9]\d{0,3})(?:\s*个)?/
const COUNT_LABEL_PATTERN = /数量\s*:?\s*([1-9]\d{0,3})/
const COUNT_STRIP_PATTERN = /(?:[×xX*✕✖╳]\s*[1-9]\d{0,3}(?:\s*个)?|数量\s*:?\s*[1-9]\d{0,3})/g
const STANDALONE_COUNT = /^([1-9]\d{0,3})\s*个?$/
const NAME_PUNCTUATION = /^[·•・'’]+$/
const CJK = /[\u3400-\u9fff\uf900-\ufaff]/
const LATIN = /[a-z]/i
const LABELS = new Set([
  '物品', '道具', '名称', '获得', '获取', '获得时间', '获取时间', '时间', '数量',
  '页码', '全部', '筛选', '排序', '历史记录', '抽卡记录', '获取记录', '卡池',
  '概率', '详情', '上一页', '下一页', '翻页', '第一页', '最后一页', '新', 'NEW', 'UP',
  '棋盘研募', '弧盘研募',
  // The verified layout has a die icon on the left and a set-point gift
  // heading; neither is an item or a pull row.
  '骰子', '集点', '集点赠礼'
])
const GIFT_LABEL = /集\s*点\s*赠\s*礼/
const CONTROL_OR_BIDI = /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g

interface Box {
  left: number
  top: number
  right: number
  bottom: number
}

interface WorkingLine {
  text: string
  words: ScreenshotHistoryOcrWord[]
  box: Box
  centerY: number
  index: number
}

interface TimeCandidate {
  time: string
  centerY: number
  left: number
}

export interface ParsedScreenshotHistoryPage {
  source: ScreenshotHistorySource
  rows: ScreenshotHistoryPreviewRow[]
  issues: ScreenshotHistoryIssue[]
}

function clean(value: string): string {
  return value
    .normalize('NFKC')
    .replace(CONTROL_OR_BIDI, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function boxOf(words: readonly ScreenshotHistoryOcrWord[]): Box {
  let left = Number.POSITIVE_INFINITY
  let top = Number.POSITIVE_INFINITY
  let right = 0
  let bottom = 0
  for (const word of words) {
    left = Math.min(left, word.rect.x)
    top = Math.min(top, word.rect.y)
    right = Math.max(right, word.rect.x + word.rect.width)
    bottom = Math.max(bottom, word.rect.y + word.rect.height)
  }
  return { left, top, right, bottom }
}

function centerX(word: ScreenshotHistoryOcrWord): number {
  return word.rect.x + word.rect.width / 2
}

function centerY(word: ScreenshotHistoryOcrWord): number {
  return word.rect.y + word.rect.height / 2
}

function median(values: readonly number[]): number {
  if (!values.length) return 0
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function canonicalTime(
  yearText: string,
  monthText: string,
  dayText: string,
  hourText: string,
  minuteText: string,
  secondText: string
): string | undefined {
  const year = Number(yearText)
  const month = Number(monthText)
  const day = Number(dayText)
  const hour = Number(hourText)
  const minute = Number(minuteText)
  const second = Number(secondText)
  if (!Number.isInteger(year) || year < 2000 || year > 2099 ||
      !Number.isInteger(month) || month < 1 || month > 12 ||
      !Number.isInteger(day) || day < 1 || day > 31 ||
      !Number.isInteger(hour) || hour < 0 || hour > 23 ||
      !Number.isInteger(minute) || minute < 0 || minute > 59 ||
      !Number.isInteger(second) || second < 0 || second > 59) return undefined
  const value = `${year}-${pad(month)}-${pad(day)} ${pad(hour)}:${pad(minute)}:${pad(second)}`
  return gachaWallTime(value) === undefined ? undefined : value
}

function timeLeftFromWords(line: WorkingLine, time: string, sourceText: string): number | undefined {
  const expectedDigits = sourceText.replace(/\D/g, '') || time.replace(/\D/g, '')
  const tokens = [...line.words].sort((left, right) => left.rect.x - right.rect.x)
  const selected: ScreenshotHistoryOcrWord[] = []
  let digits = ''
  for (let index = tokens.length - 1; index >= 0; index--) {
    const token = tokens[index]
    // Date/time glyphs only. A quantity token such as `×1` stops the suffix so
    // its digit is never mistaken for the start of the timestamp.
    if (!/^[0-9:\-—–_/.年月日一 ·•・･]+$/.test(token.text)) break
    selected.unshift(token)
    digits = token.text.replace(/\D/g, '') + digits
    if (digits.length < expectedDigits.length) continue
    if (!digits.endsWith(expectedDigits) || !selected.length) return undefined
    const firstDigits = selected[0].text.replace(/\D/g, '')
    const extra = Math.max(0, digits.length - expectedDigits.length)
    if (extra > 0 && firstDigits.length) {
      return selected[0].rect.x + selected[0].rect.width * (extra / firstDigits.length)
    }
    return selected[0].rect.x
  }
  return undefined
}

function fullTimeMatches(line: WorkingLine): TimeCandidate[] {
  const result: TimeCandidate[] = []
  TIME_PATTERN.lastIndex = 0
  for (const match of line.text.matchAll(TIME_PATTERN)) {
    if (!match[0] || match.index === undefined) continue
    const time = canonicalTime(match[1], match[2], match[3], match[4], match[5], match[6])
    if (!time) continue
    const fraction = Math.min(1, Math.max(0, match.index / Math.max(1, line.text.length)))
    result.push({
      time,
      centerY: (line.box.top + line.box.bottom) / 2,
      left: timeLeftFromWords(line, time, match[0]) ??
        (line.box.left + (line.box.right - line.box.left) * fraction)
    })
  }
  return result
}

function dateOnlyParts(text: string): { year: string; month: string; day: string } | undefined {
  const match = DATE_ONLY_PATTERN.exec(text)
  if (!match) return undefined
  return { year: match[1], month: match[2], day: match[3] }
}

function clockOnlyParts(text: string): { hour: string; minute: string; second: string } | undefined {
  const match = CLOCK_ONLY_PATTERN.exec(text)
  if (!match) return undefined
  return { hour: match[1], minute: match[2], second: match[3] }
}

/** Recover a date line and a clock line that Windows OCR split vertically. */
function splitTimeMatches(lines: readonly WorkingLine[]): TimeCandidate[] {
  const result: TimeCandidate[] = []
  const dates = lines.map((line) => ({ line, date: dateOnlyParts(line.text) })).filter((entry) => entry.date)
  const clocks = lines.map((line) => ({ line, clock: clockOnlyParts(line.text) })).filter((entry) => entry.clock)
  for (const { line: dateLine, date } of dates) {
    if (!date) continue
    let best: { line: WorkingLine; clock: { hour: string; minute: string; second: string }; distance: number } | undefined
    for (const { line: clockLine, clock } of clocks) {
      if (!clock) continue
      const distance = Math.abs(clockLine.centerY - dateLine.centerY)
      const maximum = Math.max(dateLine.box.bottom - dateLine.box.top, clockLine.box.bottom - clockLine.box.top) * 2.5
      if (distance > maximum) continue
      if (best && distance >= best.distance) continue
      best = { line: clockLine, clock, distance }
    }
    if (!best) continue
    const time = canonicalTime(date.year, date.month, date.day, best.clock.hour, best.clock.minute, best.clock.second)
    if (!time) continue
    result.push({
      time,
      centerY: (dateLine.centerY + best.line.centerY) / 2,
      left: Math.min(dateLine.box.left, best.line.box.left)
    })
  }
  return result
}

function extractTimes(lines: readonly WorkingLine[]): TimeCandidate[] {
  const full = lines.flatMap(fullTimeMatches)
  const split = splitTimeMatches(lines)
  const seen = new Set<string>()
  const combined = [...full, ...split].sort((left, right) => left.centerY - right.centerY || left.left - right.left)
  return combined.filter((candidate) => {
    const key = `${candidate.time}:${Math.round(candidate.centerY)}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function pageIndicator(
  lines: readonly WorkingLine[],
  imageHeight: number,
  sourceIndex: number,
  issues: ScreenshotHistoryIssue[]
): { pageNumber: number | null; pageTotal: number | null; lineIndex: number | null } {
  const candidates: { page: number; total: number; line: WorkingLine }[] = []
  for (const line of lines) {
    const match = PAGE_LINE.exec(line.text)
    if (!match) continue
    if (line.centerY < imageHeight * 0.55) continue
    const page = Number(match[1])
    const total = Number(match[2])
    if (page < 1 || total < 1 || total > 999 || page > total) {
      issues.push({
        code: 'page-indicator-invalid',
        severity: 'error',
        sourceIndex,
        message: '底部页码无法识别，请选择页码清晰的历史页截图'
      })
      return { pageNumber: null, pageTotal: null, lineIndex: line.index }
    }
    candidates.push({ page, total, line })
  }
  candidates.sort((left, right) => right.line.centerY - left.line.centerY)
  if (!candidates.length) {
    issues.push({
      code: 'page-indicator-missing',
      severity: 'warning',
      sourceIndex,
      message: '未识别到底部页码；无法判断缺少哪些页面，导入前需确认。'
    })
    return { pageNumber: null, pageTotal: null, lineIndex: null }
  }
  const best = candidates[0]
  if (candidates.some((candidate) =>
    candidate.page !== best.page || candidate.total !== best.total)) {
    issues.push({
      code: 'page-indicator-invalid',
      severity: 'error',
      sourceIndex,
      message: '识别到多个不一致的页码，请只选择完整、清晰的单页截图'
    })
    return { pageNumber: null, pageTotal: null, lineIndex: null }
  }
  return { pageNumber: best.page, pageTotal: best.total, lineIndex: best.line.index }
}

function labelText(value: string): string {
  return value.replace(/^[\s:：·•,，。;；\-—]+|[\s:：·•,，。;；\-—]+$/g, '')
}

function isLabel(value: string, extra: ReadonlySet<string>): boolean {
  const label = labelText(value)
  return LABELS.has(label) || extra.has(label)
}

function nameLike(value: string, extra: ReadonlySet<string>): boolean {
  if (!value || value.length > 80 || isLabel(value, extra)) return false
  const letters = (value.match(/[a-z]/gi) ?? []).length
  return CJK.test(value) || letters >= 2
}

function stripCount(value: string): string {
  return value.replace(COUNT_STRIP_PATTERN, ' ').replace(/\s+/g, ' ').trim()
}

function joinWords(words: readonly ScreenshotHistoryOcrWord[]): string {
  let result = ''
  for (const word of words) {
    const text = word.text.trim()
    if (!text) continue
    if (!result) {
      result = text
      continue
    }
    const separator = /[a-z0-9]$/i.test(result) && /^[a-z0-9]/i.test(text) ? ' ' : ''
    result += separator + text
  }
  return labelText(result)
}

/**
 * A gift row is proved only by the explicit left-column text. A die icon is
 * not text and stays a pull; OCR may split 集点赠礼 across words, so compare
 * the joined left-column text after removing separators.
 */
function hasGiftLabel(words: readonly ScreenshotHistoryOcrWord[]): boolean {
  return GIFT_LABEL.test(joinWords(words).replace(/[\s·•・･]/g, ''))
}

function groupNameWords(words: readonly ScreenshotHistoryOcrWord[], extraLabels: ReadonlySet<string>): {
  name: string
  count: number | null
} {
  const explicit = new Set<number>()
  const standalone: { value: number; x: number }[] = []
  const candidates: ScreenshotHistoryOcrWord[] = []
  const sorted = [...words].sort((left, right) => centerY(left) - centerY(right) || centerX(left) - centerX(right))
  sorted.forEach((word, index) => {
    const text = word.text
    const sign = COUNT_SIGN_PATTERN.exec(text)
    if (sign) explicit.add(Number(sign[1]))
    const labelled = COUNT_LABEL_PATTERN.exec(text)
    if (labelled) explicit.add(Number(labelled[1]))
    if (sign || labelled) return
    if (text === '×' || text === 'x' || text === 'X' || text === '*' || text === '✕' || text === '✖' || text === '╳') {
      const next = sorted[index + 1]?.text
      if (next && STANDALONE_COUNT.test(next)) explicit.add(Number(next))
      return
    }
    const standaloneValue = STANDALONE_COUNT.exec(text)
    if (standaloneValue) standalone.push({ value: Number(standaloneValue[1]), x: centerX(word) })
    const nameText = stripCount(text)
    if (!nameLike(nameText, extraLabels) && !NAME_PUNCTUATION.test(nameText)) return
    candidates.push({ ...word, text: nameText })
  })
  const groups: ScreenshotHistoryOcrWord[][] = []
  const heights = candidates.map((word) => word.rect.height).filter((height) => height > 0)
  const threshold = Math.max(6, median(heights) * 0.75)
  for (const word of candidates) {
    const group = groups.find((items) => Math.abs(centerY(items[0]) - centerY(word)) <= threshold)
    if (group) group.push(word)
    else groups.push([word])
  }
  for (const group of groups) group.sort((left, right) => centerX(left) - centerX(right))
  let best = ''
  let bestScore = Number.NEGATIVE_INFINITY
  let bestRight = Number.NEGATIVE_INFINITY
  for (const group of groups) {
    const name = joinWords(group)
      .replace(/^(?:获得|获取|物品|道具|名称)\s*:?\s*/, '')
      .replace(/^[\s:：·•,，。;；\-—]+|[\s:：·•,，。;；\-—]+$/g, '')
    if (!name || name.length > 80 || isLabel(name, extraLabels)) continue
    if (!nameLike(name, extraLabels)) continue
    const cjk = (name.match(CJK) ?? []).length
    const latin = (name.match(LATIN) ?? []).length
    const score = cjk * 4 + latin * 2 + Math.min(name.length, 20)
    if (score > bestScore) {
      best = name
      bestScore = score
      bestRight = Math.max(...group.map((word) => word.rect.x + word.rect.width))
    }
  }
  let count: number | null = null
  if (explicit.size === 1) {
    count = [...explicit][0]
  } else if (!explicit.size) {
    const values = new Set(standalone
      .filter((candidate) => candidate.x >= bestRight - 2)
      .map((candidate) => candidate.value))
    if (values.size === 1) count = [...values][0]
  }
  return { name: best, count }
}

export function parseScreenshotHistoryPage(input: {
  ocr: ScreenshotHistoryOcrPage
  profile: ScreenshotHistoryProfile
  fingerprint: string
  sourceIndex: number
  mediaType?: 'png' | 'jpeg'
  bytes?: number
}): ParsedScreenshotHistoryPage {
  const { ocr, profile, fingerprint, sourceIndex } = input
  if (!/^[a-f0-9]{64}$/.test(fingerprint)) throw new Error('截图页指纹无效')
  const issues: ScreenshotHistoryIssue[] = []
  const lines: WorkingLine[] = ocr.lines.map((line, index) => {
    const words = line.words
      .map((word) => ({ ...word, text: clean(word.text) }))
      .filter((word) => word.text.length > 0)
    const box = boxOf(words)
    return {
      text: clean(line.text) || words.map((word) => word.text).join(' '),
      words,
      box,
      centerY: (box.top + box.bottom) / 2,
      index
    }
  }).filter((line) => line.words.length > 0 && line.text.length > 0)

  const page = pageIndicator(lines, ocr.height, sourceIndex, issues)
  const usableLines = lines.filter((line) => line.index !== page.lineIndex)
  const allTimes = extractTimes(usableLines)
  const times = allTimes.slice(0, profile.rowsPerPage)
  // A page whose own indicator proves it is the last page may legitimately
  // contain fewer entries. Without that proof the five-row layout is required.
  const reliableLastPage = page.pageNumber !== null && page.pageTotal !== null &&
    page.pageNumber === page.pageTotal
  if (times.length < (reliableLastPage ? 1 : profile.rowsPerPage)) {
    issues.push({
      code: 'rows-missing',
      severity: 'error',
      sourceIndex,
      message: reliableLastPage
        ? '本页标记为最后一页，但没有识别到任何记录；请选择完整、无遮挡的截图。'
        : `本页应有 ${profile.rowsPerPage} 行（含集点赠礼行），实际只识别到 ${times.length} 行；请选择完整、无遮挡的截图。`
    })
  }
  if (allTimes.length > profile.rowsPerPage) {
    issues.push({
      code: 'rows-extra',
      severity: 'error',
      sourceIndex,
      message: `本页识别到超过 ${profile.rowsPerPage} 个时间，页面可能不完整或包含重复区域。`
    })
  }

  const spacingValues: number[] = []
  for (let index = 1; index < times.length; index++) {
    const gap = times[index].centerY - times[index - 1].centerY
    if (gap > 0) spacingValues.push(gap)
  }
  const spacing = spacingValues.length ? median(spacingValues) : ocr.height / (profile.rowsPerPage + 2)
  const band = Math.max(24, Math.min(ocr.height * 0.14, spacing * 0.44))
  const extraLabels = new Set(profile.categories.map((category) => category.label))
  const rows: ScreenshotHistoryPreviewRow[] = []
  times.forEach((time, position) => {
    const words: ScreenshotHistoryOcrWord[] = []
    for (const line of usableLines) {
      for (const word of line.words) {
        if (centerX(word) >= time.left - 2) continue
        if (Math.abs(centerY(word) - time.centerY) > band) continue
        const nearest = times.reduce((best, candidate, index) =>
          Math.abs(candidate.centerY - centerY(word)) < Math.abs(times[best].centerY - centerY(word)) ? index : best, 0)
        if (nearest !== position && times[nearest].centerY !== time.centerY) continue
        words.push(word)
      }
    }
    const parsed = groupNameWords(words, extraLabels)
    const kind = hasGiftLabel(words) ? 'gift' : 'pull'
    const key = `${fingerprint}:${position}`
    const review = {
      itemName: kind === 'gift' ? false : !parsed.name,
      count: kind === 'gift' ? false : parsed.count === null,
      rank: true as const,
      uid: true as const,
      category: true as const,
      pool: true as const
    }
    if (kind === 'pull' && !parsed.name) {
      issues.push({
        code: 'row-name-missing',
        severity: 'warning',
        sourceIndex,
        rowKey: key,
        message: `第 ${position + 1} 行未识别到道具名，请在预览中补充。`
      })
    }
    if (kind === 'pull' && parsed.count === null) {
      issues.push({
        code: 'row-count-missing',
        severity: 'warning',
        sourceIndex,
        rowKey: key,
        message: `第 ${position + 1} 行未识别到数量，请在预览中确认。`
      })
    }
    rows.push({
      key,
      fingerprint,
      sourceIndex,
      pageNumber: page.pageNumber,
      pageTotal: page.pageTotal,
      position,
      kind,
      // The label itself is not an item name. A gift row keeps its screenshot
      // quantity only for display; it is never converted into pull rows.
      itemName: kind === 'gift' ? '' : parsed.name,
      count: parsed.count,
      time: time.time,
      rankType: 0,
      uid: '',
      category: null,
      poolName: null,
      review
    })
  })

  return {
    source: {
      sourceIndex,
      fingerprint,
      mediaType: input.mediaType ?? 'png',
      width: ocr.width,
      height: ocr.height,
      bytes: input.bytes ?? 0,
      pageNumber: page.pageNumber,
      pageTotal: page.pageTotal,
      rowCount: rows.length,
      ocrLanguage: ocr.language
    },
    rows,
    issues
  }
}
