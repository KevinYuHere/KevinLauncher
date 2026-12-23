import { psDataLiteral, runPowerShell } from '../services/powershell'
import { normalizeScreenshotSelection } from './screenshotHistoryImage'

/**
 * Local Windows.Media.Ocr bridge for the screenshot history importer.
 *
 * Sources used for behaviour only (no code or fixtures copied):
 * - Windows.Media.Ocr is a built-in Windows API; no npm package or downloaded
 *   model is used. The helper runs only when the user starts an import.
 * - wzyboy/nte-dice-analysis@b2c3dde9196684c4fce8f7c8b6a509164f3e72bc
 *   README.md describes the public behaviour: locally recognise complete
 *   Simplified-Chinese NTE history screenshots selected by the player.
 *
 * The PowerShell helper is a data-only argument channel: the path is embedded
 * as a UTF-8 base64 literal, the helper only opens the temporary copy for
 * reading, and its complete reply is validated before use. When zh-Hans drops
 * an isolated bottom `page/total` line, the helper may create a short-lived
 * derived crop in the OS temp directory, upscale it, add a neutral label and
 * run the same local Windows OCR again. The label is discarded and only words
 * inside the original crop are returned; no network model, page count or name
 * is inferred. The derived file is removed in a finally block.
 */

const SENTINEL = 'KLOCR1:'
const MAX_HELPER_LINES = 5000
const MAX_HELPER_WORDS = 50_000
const MAX_HELPER_CHARACTERS = 200_000
const OCR_TIMEOUT_MS = 60_000
const SUPPORT_TIMEOUT_MS = 15_000

export const WINDOWS_OCR_LANGUAGE_GUIDANCE =
  'Windows 未安装简体中文 OCR 语言组件。请打开“设置 → 时间和语言 → 语言和区域”，' +
  '在“中文(简体，中国)”的语言选项里安装“光学字符识别”，完成后重试。' +
  '启动器不会自动下载、安装或更改系统组件。'

export type ScreenshotHistoryOcrFailureCode =
  | 'ocr-unavailable'
  | 'ocr-language-unavailable'
  | 'ocr-failed'
  | 'ocr-timeout'
  | 'ocr-cancelled'
  | 'ocr-response-invalid'

export interface ScreenshotHistoryOcrRect {
  x: number
  y: number
  width: number
  height: number
}

export interface ScreenshotHistoryOcrWord {
  text: string
  rect: ScreenshotHistoryOcrRect
}

export interface ScreenshotHistoryOcrLine {
  text: string
  words: ScreenshotHistoryOcrWord[]
}

export interface ScreenshotHistoryOcrPage {
  language: string
  width: number
  height: number
  lines: ScreenshotHistoryOcrLine[]
}

export interface ScreenshotHistoryOcrSupport {
  available: boolean
  /** The Simplified-Chinese recognizer the helper will use. */
  language: string | null
  installedLanguages: string[]
  message: string
}

export class ScreenshotHistoryOcrError extends Error {
  readonly code: ScreenshotHistoryOcrFailureCode
  readonly detail?: string
  readonly languages: string[]

  constructor(
    code: ScreenshotHistoryOcrFailureCode,
    message: string,
    options: { detail?: string; languages?: string[] } = {}
  ) {
    super(message)
    this.name = 'ScreenshotHistoryOcrError'
    this.code = code
    this.detail = options.detail
    this.languages = options.languages ?? []
  }
}

function helperString(value: unknown, max = 4096): string | undefined {
  if (typeof value !== 'string' || value.length > max) return undefined
  const clean = value
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return clean
}

function helperInteger(value: unknown, maximum: number): number | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > maximum) return undefined
  return value
}

function helperNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function languageTag(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(value)) return undefined
  return value
}

function failureMessage(code: ScreenshotHistoryOcrFailureCode, languages: readonly string[] = []): string {
  if (code === 'ocr-language-unavailable') {
    const installed = languages.length
      ? `已检测到的 OCR 语言：${languages.slice(0, 8).join('、')}。`
      : ''
    return `${WINDOWS_OCR_LANGUAGE_GUIDANCE}${installed}`
  }
  if (code === 'ocr-unavailable') {
    return '当前 Windows 没有可用的 Windows.Media.Ocr 本机识别组件，无法识别截图。'
  }
  if (code === 'ocr-timeout') return 'Windows 本机 OCR 识别超时，请缩小截图或重试。'
  if (code === 'ocr-cancelled') return '已取消截图识别。'
  if (code === 'ocr-response-invalid') return 'Windows OCR 返回了无法读取的结果，请重试。'
  return 'Windows 本机 OCR 识别失败，请重试或更换截图。'
}

interface HelperReply {
  ok?: unknown
  code?: unknown
  message?: unknown
  languages?: unknown
  language?: unknown
  width?: unknown
  height?: unknown
  lines?: unknown
}

function decodeHelperReply(stdout: string): HelperReply {
  let encoded: string | undefined
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed.startsWith(SENTINEL)) encoded = trimmed.slice(SENTINEL.length)
  }
  if (!encoded || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new ScreenshotHistoryOcrError('ocr-response-invalid', failureMessage('ocr-response-invalid'))
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'))
  } catch {
    throw new ScreenshotHistoryOcrError('ocr-response-invalid', failureMessage('ocr-response-invalid'))
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ScreenshotHistoryOcrError('ocr-response-invalid', failureMessage('ocr-response-invalid'))
  }
  return parsed as HelperReply
}

/** Turn a validated helper failure into the user-facing error. */
function helperFailure(reply: HelperReply): never {
  const code = typeof reply.code === 'string' ? reply.code : 'ocr-failed'
  const languages = Array.isArray(reply.languages)
    ? reply.languages.filter((value): value is string => typeof value === 'string').slice(0, 32)
    : []
  const detailed = typeof reply.message === 'string' && reply.message.length <= 500 ? reply.message : undefined
  if (code === 'ocr-language-unavailable') {
    throw new ScreenshotHistoryOcrError(code, failureMessage(code, languages), { detail: detailed, languages })
  }
  const known: ScreenshotHistoryOcrFailureCode[] = [
    'ocr-unavailable', 'ocr-failed', 'ocr-timeout', 'ocr-cancelled', 'ocr-response-invalid'
  ]
  const mapped = known.includes(code as ScreenshotHistoryOcrFailureCode)
    ? code as ScreenshotHistoryOcrFailureCode
    : 'ocr-failed'
  throw new ScreenshotHistoryOcrError(mapped, failureMessage(mapped), { detail: detailed, languages })
}

/** Validate the helper's successful OCR JSON before it reaches the row parser. */
export function parseWindowsOcrPage(reply: HelperReply): ScreenshotHistoryOcrPage {
  const width = helperInteger(reply.width, 100_000)
  const height = helperInteger(reply.height, 100_000)
  const language = languageTag(reply.language)
  if (!width || !height || !language || !Array.isArray(reply.lines)) {
    throw new ScreenshotHistoryOcrError('ocr-response-invalid', failureMessage('ocr-response-invalid'))
  }
  if (reply.lines.length > MAX_HELPER_LINES) {
    throw new ScreenshotHistoryOcrError('ocr-response-invalid', failureMessage('ocr-response-invalid'))
  }
  const lines: ScreenshotHistoryOcrLine[] = []
  let words = 0
  let characters = 0
  for (const rawLine of reply.lines) {
    if (!rawLine || typeof rawLine !== 'object' || Array.isArray(rawLine)) {
      throw new ScreenshotHistoryOcrError('ocr-response-invalid', failureMessage('ocr-response-invalid'))
    }
    const line = rawLine as Record<string, unknown>
    if (!Array.isArray(line.words) || line.words.length > 256) {
      throw new ScreenshotHistoryOcrError('ocr-response-invalid', failureMessage('ocr-response-invalid'))
    }
    const parsedWords: ScreenshotHistoryOcrWord[] = []
    for (const rawWord of line.words) {
      if (!rawWord || typeof rawWord !== 'object' || Array.isArray(rawWord)) {
        throw new ScreenshotHistoryOcrError('ocr-response-invalid', failureMessage('ocr-response-invalid'))
      }
      const word = rawWord as Record<string, unknown>
      const text = helperString(word.text, 1024)
      const x = helperNumber(word.x)
      const y = helperNumber(word.y)
      const wordWidth = helperNumber(word.width)
      const wordHeight = helperNumber(word.height)
      if (text === undefined || x === undefined || y === undefined || wordWidth === undefined || wordHeight === undefined ||
          x < -64 || y < -64 || x > width + 64 || y > height + 64 ||
          wordWidth < 0 || wordHeight < 0 || wordWidth > width * 2 || wordHeight > height * 2) {
        throw new ScreenshotHistoryOcrError('ocr-response-invalid', failureMessage('ocr-response-invalid'))
      }
      const left = Math.max(0, Math.min(width, x))
      const top = Math.max(0, Math.min(height, y))
      const right = Math.max(left, Math.min(width, x + wordWidth))
      const bottom = Math.max(top, Math.min(height, y + wordHeight))
      if (!text || right <= left || bottom <= top) continue
      words++
      characters += text.length
      if (words > MAX_HELPER_WORDS || characters > MAX_HELPER_CHARACTERS) {
        throw new ScreenshotHistoryOcrError('ocr-response-invalid', failureMessage('ocr-response-invalid'))
      }
      parsedWords.push({
        text,
        rect: { x: left, y: top, width: right - left, height: bottom - top }
      })
    }
    const lineText = helperString(line.text, 4096) ||
      parsedWords.map((word) => word.text).join(' ')
    if (!lineText || !parsedWords.length) continue
    characters += lineText.length
    if (characters > MAX_HELPER_CHARACTERS) {
      throw new ScreenshotHistoryOcrError('ocr-response-invalid', failureMessage('ocr-response-invalid'))
    }
    lines.push({ text: lineText, words: parsedWords })
  }
  return { language, width, height, lines }
}

export function parseWindowsOcrHelperOutput(stdout: string): ScreenshotHistoryOcrPage {
  const reply = decodeHelperReply(stdout)
  if (reply.ok !== true) helperFailure(reply)
  return parseWindowsOcrPage(reply)
}

export function parseWindowsOcrSupportOutput(stdout: string): ScreenshotHistoryOcrSupport {
  const reply = decodeHelperReply(stdout)
  if (reply.ok !== true) {
    const code = typeof reply.code === 'string' ? reply.code : 'ocr-failed'
    if (code === 'ocr-unavailable' || code === 'ocr-language-unavailable') {
      const languages = Array.isArray(reply.languages)
        ? reply.languages.filter((value): value is string => typeof value === 'string').slice(0, 32)
        : []
      return {
        available: false,
        language: null,
        installedLanguages: languages,
        message: failureMessage('ocr-language-unavailable', languages)
      }
    }
    return {
      available: false,
      language: null,
      installedLanguages: [],
      message: '无法检查 Windows OCR 组件，请重试。'
    }
  }
  const languages = Array.isArray(reply.languages)
    ? reply.languages.filter((value): value is string => typeof value === 'string').slice(0, 32)
    : []
  const language = languageTag(reply.language) ?? null
  return {
    available: Boolean(language) && languages.includes(language!),
    language,
    installedLanguages: languages,
    message: language
      ? `本机 Windows OCR 使用 ${language}。`
      : failureMessage('ocr-language-unavailable', languages)
  }
}

const OCR_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$sentinel = 'KLOCR1:'
function Reply([object]$value) {
  $json = $value | ConvertTo-Json -Depth 10 -Compress
  $encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json))
  [Console]::Out.WriteLine($sentinel + $encoded)
}
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  Add-Type -AssemblyName System.Drawing
  $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
  $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
  $null = [Windows.Storage.Streams.IRandomAccessStream, Windows.Storage, ContentType=WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType=WindowsRuntime]
  $null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType=WindowsRuntime]
  $null = [Windows.Globalization.Language, Windows.Foundation, ContentType=WindowsRuntime]
  $asyncOperationName = 'IAsyncOperation' + [char]0x60 + '1'
  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq $asyncOperationName
  })[0]
  if (-not $asTask) { throw 'AsTask helper unavailable' }
  $tags = @([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | ForEach-Object { [string]$_.LanguageTag })
  $tag = $null
  foreach ($candidate in @('zh-Hans-CN', 'zh-CN', 'zh-Hans')) {
    if ($tags -contains $candidate) { $tag = $candidate; break }
  }
  if (-not $tag) { $tag = $tags | Where-Object { $_ -like 'zh-Hans*' } | Select-Object -First 1 }
  if (-not $tag) {
    Reply ([ordered]@{ ok = $false; code = 'ocr-language-unavailable'; message = 'No Simplified Chinese OCR language'; languages = $tags })
    exit 0
  }
  $language = [Windows.Globalization.Language]::new($tag)
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language)
  if (-not $engine) {
    Reply ([ordered]@{ ok = $false; code = 'ocr-language-unavailable'; message = 'OCR engine unavailable'; languages = $tags })
    exit 0
  }
  function Await-Op($operation, [Type]$resultType) {
    $task = $asTask.MakeGenericMethod($resultType).Invoke($null, @($operation))
    $task.Wait()
    return $task.Result
  }
  function Read-Ocr([string]$filePath) {
    $file = Await-Op ([Windows.Storage.StorageFile]::GetFileFromPathAsync($filePath)) ([Windows.Storage.StorageFile])
    $stream = Await-Op ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    $decoder = Await-Op ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Await-Op ($decoder.GetSoftwareBitmapAsync(
      [Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8,
      [Windows.Graphics.Imaging.BitmapAlphaMode]::Premultiplied
    )) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $result = Await-Op ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    return [pscustomobject]@{ result = $result; width = [int]$decoder.PixelWidth; height = [int]$decoder.PixelHeight }
  }
  function Test-PageLine([string]$text) {
    return $text -match '^\s*(?:\u9875\u7801\s*:?\s*)?(?:\u7b2c\s*)?(\d{1,3})\s*\u9875?\s*[/\uFF0F]\s*(?:\u5171\s*)?(\d{1,3})\s*\u9875?\s*$'
  }
  # zh-Hans drops isolated short numeric lines. When the bottom page indicator
  # was not returned, crop each text-sized bright group below the last word,
  # upscale it and add a neutral "页码" label so Windows OCR keeps the line.
  # Only words inside the original crop are returned; the label is discarded.
  function Find-PageIndicator([int]$width, [int]$height, [double]$maxBottom, [string]$sourcePath) {
    $bandTop = [Math]::Max([int]($height * 0.7), [int]($maxBottom + 8))
    if ($bandTop -ge $height - 8) { return $null }
    $left = [Math]::Max(0, [int]($width * 0.12))
    $right = [Math]::Min($width, [int]($width * 0.88))
    if ($right - $left -lt 16) { return $null }
    $bitmap = [System.Drawing.Bitmap]::new($sourcePath)
    $temporaryPath = $null
    try {
      $corners = @(
        $bitmap.GetPixel($left, $bandTop),
        $bitmap.GetPixel([Math]::Min($width - 1, $right - 1), $bandTop),
        $bitmap.GetPixel($left, $height - 1),
        $bitmap.GetPixel([Math]::Min($width - 1, $right - 1), $height - 1)
      )
      $luminances = @($corners | ForEach-Object { 0.299 * $_.R + 0.587 * $_.G + 0.114 * $_.B } | Sort-Object)
      $backgroundLuminance = ($luminances[1] + $luminances[2]) / 2
      $background = $corners | Sort-Object { [Math]::Abs((0.299 * $_.R + 0.587 * $_.G + 0.114 * $_.B) - $backgroundLuminance) } | Select-Object -First 1
      $step = [Math]::Max(2, [int]($width / 1600))
      $gap = [Math]::Max(16, [int]($width * 0.02))
      $groups = New-Object System.Collections.ArrayList
      $current = $null
      $lastX = -100000
      for ($x = $left; $x -lt $right; $x += $step) {
        $minY = $height
        $maxY = -1
        for ($y = $bandTop; $y -lt $height; $y += $step) {
          $pixel = $bitmap.GetPixel($x, $y)
          $luminance = 0.299 * $pixel.R + 0.587 * $pixel.G + 0.114 * $pixel.B
          if ([Math]::Abs($luminance - $backgroundLuminance) -gt 55) {
            if ($y -lt $minY) { $minY = $y }
            if ($y -gt $maxY) { $maxY = $y }
          }
        }
        if ($maxY -ge 0) {
          if ($null -ne $current -and $x -le $lastX + $gap) {
            $current.right = $x
            if ($minY -lt $current.top) { $current.top = $minY }
            if ($maxY -gt $current.bottom) { $current.bottom = $maxY }
          } else {
            $current = [pscustomobject]@{ left = $x; right = $x; top = $minY; bottom = $maxY }
            [void]$groups.Add($current)
          }
          $lastX = $x
        }
      }
      $minimumWidth = [Math]::Max(10, [int]($width * 0.006))
      $minimumHeight = [Math]::Max(8, [int]($height * 0.008))
      $candidates = @($groups | Where-Object {
        ($_.right - $_.left) -ge $minimumWidth -and
        ($_.bottom - $_.top) -ge $minimumHeight -and
        (($_.left + $_.right) / 2) -ge ($width * 0.2) -and
        (($_.left + $_.right) / 2) -le ($width * 0.8)
      } | Sort-Object -Property @{ Expression = { $_.bottom }; Descending = $true }, @{ Expression = { [Math]::Abs((($_.left + $_.right) / 2) - ($width / 2)) }; Ascending = $true } | Select-Object -First 6)
      $ocrMaximum = [Windows.Media.Ocr.OcrEngine]::MaxImageDimension
      $label = [string]([char]0x9875) + [string]([char]0x7801)
      $probeFont = [System.Drawing.Font]::new('Microsoft YaHei UI', 46, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
      $probeBitmap = [System.Drawing.Bitmap]::new(1, 1)
      $probeGraphics = [System.Drawing.Graphics]::FromImage($probeBitmap)
      $probeSize = $probeGraphics.MeasureString($label, $probeFont)
      $probeGraphics.Dispose()
      $probeBitmap.Dispose()
      $probeFont.Dispose()
      foreach ($group in $candidates) {
        $pad = [Math]::Max(10, [int]($width * 0.012))
        $cropLeft = [Math]::Max(0, $group.left - $pad)
        $cropTop = [Math]::Max(0, $group.top - $pad)
        $cropRight = [Math]::Min($width, $group.right + $pad)
        $cropBottom = [Math]::Min($height, $group.bottom + $pad)
        $cropWidth = $cropRight - $cropLeft
        $cropHeight = $cropBottom - $cropTop
        if ($cropWidth -lt 8 -or $cropHeight -lt 8) { continue }
        if ($cropWidth -gt $width * 0.35 -or $cropHeight -gt $height * 0.25) { continue }
        $scale = 2
        if ($cropWidth * $scale + $probeSize.Width * $scale + 30 -gt $ocrMaximum) { $scale = 1 }
        $labelWidth = $probeSize.Width * $scale
        $labelHeight = $probeSize.Height * $scale
        $canvasWidth = [int]($cropWidth * $scale + $labelWidth + 30)
        $canvasHeight = [Math]::Max([int]($cropHeight * $scale + 20), [int]$labelHeight + 20)
        if ($canvasWidth -gt $ocrMaximum -or $canvasHeight -gt $ocrMaximum) { continue }
        $font = [System.Drawing.Font]::new('Microsoft YaHei UI', 46 * $scale, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
        $canvas = [System.Drawing.Bitmap]::new($canvasWidth, $canvasHeight)
        try {
          $graphics = [System.Drawing.Graphics]::FromImage($canvas)
          try {
            $graphics.Clear([System.Drawing.Color]::FromArgb($background.R, $background.G, $background.B))
            $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
            $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
            $graphics.DrawImage($bitmap, [System.Drawing.Rectangle]::new(10, 10, $cropWidth * $scale, $cropHeight * $scale), [System.Drawing.Rectangle]::new($cropLeft, $cropTop, $cropWidth, $cropHeight), [System.Drawing.GraphicsUnit]::Pixel)
            $brush = if ($backgroundLuminance -lt 128) { [System.Drawing.Brushes]::White } else { [System.Drawing.Brushes]::Black }
            $graphics.DrawString($label, $font, $brush, $cropWidth * $scale + 20, ($canvasHeight - $labelHeight) / 2)
          } finally {
            $graphics.Dispose()
          }
          $temporaryPath = [IO.Path]::Combine([IO.Path]::GetTempPath(), 'kl-ocr-page-' + [Guid]::NewGuid().ToString('N') + '.png')
          $canvas.Save($temporaryPath, [System.Drawing.Imaging.ImageFormat]::Png)
          $cropResult = (Read-Ocr $temporaryPath).result
          foreach ($line in $cropResult.Lines) {
            $pageWords = New-Object System.Collections.ArrayList
            foreach ($word in $line.Words) {
              $rect = $word.BoundingRect
              $insideCrop = $rect.X -ge 10 -and $rect.Y -ge 10 -and
                ($rect.X + $rect.Width) -le (10 + $cropWidth * $scale) -and
                ($rect.Y + $rect.Height) -le (10 + $cropHeight * $scale)
              if (-not $insideCrop) { continue }
              $wordText = [string]$word.Text
              if ($wordText -notmatch '^[0-9/\uFF0F]+$') { continue }
              [void]$pageWords.Add([ordered]@{
                text = $wordText
                x = (($rect.X - 10) / $scale) + $cropLeft
                y = (($rect.Y - 10) / $scale) + $cropTop
                width = $rect.Width / $scale
                height = $rect.Height / $scale
              })
            }
            if ($pageWords.Count -lt 1) { continue }
            $joined = ($pageWords | ForEach-Object { $_.text }) -join ''
            if ($joined -match '^\d{1,3}[/\uFF0F]\d{1,3}$') {
              return [ordered]@{ text = $joined; words = $pageWords }
            }
          }
        } finally {
          $canvas.Dispose()
          $font.Dispose()
          if ($temporaryPath) {
            Remove-Item -LiteralPath $temporaryPath -Force -ErrorAction SilentlyContinue
            $temporaryPath = $null
          }
        }
      }
    } finally {
      $bitmap.Dispose()
    }
    return $null
  }
  $path = __KL_PATH__
  $ocrPage = Read-Ocr $path
  $result = $ocrPage.result
  $imageWidth = $ocrPage.width
  $imageHeight = $ocrPage.height
  $lines = New-Object System.Collections.ArrayList
  $totalCharacters = 0
  $totalWords = 0
  $maxBottom = 0.0
  $pageLinePresent = $false
  foreach ($line in $result.Lines) {
    $words = New-Object System.Collections.ArrayList
    foreach ($word in $line.Words) {
      $rect = $word.BoundingRect
      [void]$words.Add([ordered]@{
        text = [string]$word.Text
        x = [double]$rect.X
        y = [double]$rect.Y
        width = [double]$rect.Width
        height = [double]$rect.Height
      })
      $totalWords++
      $bottom = [double]$rect.Y + [double]$rect.Height
      if ($bottom -gt $maxBottom) { $maxBottom = $bottom }
    }
    $lineText = [string]$line.Text
    $totalCharacters += $lineText.Length
    if ($lines.Count -ge 5000 -or $totalWords -gt 50000 -or $totalCharacters -gt 200000) {
      Reply ([ordered]@{ ok = $false; code = 'ocr-failed'; message = 'OCR result exceeds local limits' })
      exit 0
    }
    if (-not $pageLinePresent -and (Test-PageLine $lineText)) {
      foreach ($word in $line.Words) {
        $rect = $word.BoundingRect
        if (([double]$rect.Y + [double]$rect.Height) -gt $imageHeight * 0.55) {
          $pageLinePresent = $true
          break
        }
      }
    }
    [void]$lines.Add([ordered]@{ text = $lineText; words = $words })
  }
  if (-not $pageLinePresent) {
    try {
      $recovered = Find-PageIndicator $imageWidth $imageHeight $maxBottom $path
      if ($null -ne $recovered) { [void]$lines.Add($recovered) }
    } catch {
      # Page recovery is best-effort; keep the validated initial OCR result.
    }
  }
  Reply ([ordered]@{
    ok = $true
    language = $tag
    width = $imageWidth
    height = $imageHeight
    lines = $lines
  })
} catch {
  Reply ([ordered]@{ ok = $false; code = 'ocr-failed'; message = [string]$_.Exception.Message })
}
`

const SUPPORT_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$sentinel = 'KLOCR1:'
function Reply([object]$value) {
  $json = $value | ConvertTo-Json -Depth 6 -Compress
  $encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json))
  [Console]::Out.WriteLine($sentinel + $encoded)
}
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
  $tags = @([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | ForEach-Object { [string]$_.LanguageTag })
  $tag = $null
  foreach ($candidate in @('zh-Hans-CN', 'zh-CN', 'zh-Hans')) {
    if ($tags -contains $candidate) { $tag = $candidate; break }
  }
  if (-not $tag) { $tag = $tags | Where-Object { $_ -like 'zh-Hans*' } | Select-Object -First 1 }
  if (-not $tag) {
    Reply ([ordered]@{ ok = $false; code = 'ocr-language-unavailable'; message = 'No Simplified Chinese OCR language'; languages = $tags })
  } else {
    Reply ([ordered]@{ ok = $true; language = $tag; languages = $tags })
  }
} catch {
  Reply ([ordered]@{ ok = $false; code = 'ocr-unavailable'; message = [string]$_.Exception.Message })
}
`

function commandScript(script: string, path?: string): string {
  if (!path) return script
  return script.replace('__KL_PATH__', psDataLiteral(path))
}

/** Check support without downloading or installing anything. */
export async function getWindowsScreenshotOcrSupport(signal?: AbortSignal): Promise<ScreenshotHistoryOcrSupport> {
  if (process.platform !== 'win32') {
    return {
      available: false,
      language: null,
      installedLanguages: [],
      message: 'Windows.Media.Ocr 只在本机 Windows 上可用。'
    }
  }
  try {
    const stdout = await runPowerShell(SUPPORT_SCRIPT, {
      systemOnly: true,
      signal,
      timeout: SUPPORT_TIMEOUT_MS,
      maxBuffer: 1024 * 1024
    })
    return parseWindowsOcrSupportOutput(stdout)
  } catch (error) {
    if (signal?.aborted) throw error
    return {
      available: false,
      language: null,
      installedLanguages: [],
      message: '无法检查 Windows OCR 组件，请重试。'
    }
  }
}

/**
 * Run Windows.Media.Ocr on one already-materialized screenshot copy.
 * This function never reads the screen, clipboard, game process, account data,
 * network, or the original file path supplied by the user.
 */
export async function recognizeScreenshotWithWindowsOcr(
  filePath: string,
  options: { signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<ScreenshotHistoryOcrPage> {
  if (process.platform !== 'win32') {
    throw new ScreenshotHistoryOcrError('ocr-unavailable', failureMessage('ocr-unavailable'))
  }
  normalizeScreenshotSelection([filePath])
  const timeoutMs = options.timeoutMs ?? OCR_TIMEOUT_MS
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 10 * 60_000) {
    throw new Error('OCR 超时设置无效')
  }
  const timeout = AbortSignal.timeout(timeoutMs)
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
  try {
    const stdout = await runPowerShell(commandScript(OCR_SCRIPT, filePath), {
      systemOnly: true,
      signal,
      timeout: timeoutMs + 1000,
      maxBuffer: 8 * 1024 * 1024
    })
    return parseWindowsOcrHelperOutput(stdout)
  } catch (error) {
    if (error instanceof ScreenshotHistoryOcrError) throw error
    if (options.signal?.aborted) {
      throw new ScreenshotHistoryOcrError('ocr-cancelled', failureMessage('ocr-cancelled'), {
        detail: error instanceof Error ? error.message : undefined
      })
    }
    if (timeout.aborted) {
      throw new ScreenshotHistoryOcrError('ocr-timeout', failureMessage('ocr-timeout'), {
        detail: error instanceof Error ? error.message : undefined
      })
    }
    throw new ScreenshotHistoryOcrError('ocr-failed', failureMessage('ocr-failed'), {
      detail: error instanceof Error ? error.message : undefined
    })
  }
}
