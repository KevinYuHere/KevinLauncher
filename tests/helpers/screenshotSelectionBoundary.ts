import { tmpdir } from 'node:os'
import { extname, isAbsolute, normalize, sep } from 'node:path'

/**
 * Test-only boundary for the production screenshot selection validator.
 *
 * Production deliberately accepts only ordinary Windows drive-letter paths
 * because both the picker and the OCR bridge are Windows-only. The screenshot
 * importer tests still create real fixture files with fs.mkdtemp(tmpdir()) and
 * must run the real copy/OCR flow on POSIX CI hosts. This adapter keeps the
 * untouched production validator on Windows and, only on other hosts, accepts
 * real absolute paths below the operating system's temporary directory.
 *
 * Every other shape is delegated to the production validator, so relative
 * paths, UNC/device paths, wrong extensions, duplicates, control characters
 * and oversized batches keep being rejected by the same checks. Host paths
 * outside the temporary root are also delegated and rejected, which keeps the
 * exception narrow to ordinary test fixtures rather than any POSIX path.
 */

const ALLOWED_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png'])
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/
const MAX_PATH_LENGTH = 32_767

type NormalizeScreenshotSelection = (files: unknown) => string[]

interface ScreenshotSelectionBoundaryContract {
  normalizeScreenshotSelection: NormalizeScreenshotSelection
  SCREENSHOT_HISTORY_IMAGE_LIMITS: { maxFiles: number }
}

const HOST_TEMP_ROOT = normalize(tmpdir())
const HOST_TEMP_PREFIX = HOST_TEMP_ROOT.endsWith(sep) ? HOST_TEMP_ROOT : `${HOST_TEMP_ROOT}${sep}`

function isInsideHostTempRoot(value: string): boolean {
  if (!isAbsolute(value)) return false
  const path = normalize(value)
  return path === HOST_TEMP_ROOT || path.startsWith(HOST_TEMP_PREFIX)
}

function invalidSelection(message: string): never {
  throw new Error(`截图选择无效：${message}`)
}

function normalizeHostTemporarySelection(files: readonly unknown[], maxFiles: number): string[] {
  if (files.length === 0) invalidSelection('请至少选择一张 JPG 或 PNG 截图')
  if (files.length > maxFiles) invalidSelection(`一次最多选择 ${maxFiles} 张截图`)
  const result: string[] = []
  const seen = new Set<string>()
  files.forEach((raw, index) => {
    if (typeof raw !== 'string' || !raw || raw.length > MAX_PATH_LENGTH || CONTROL_CHARACTERS.test(raw)) {
      invalidSelection(`第 ${index + 1} 张截图的路径无效`)
    }
    if (!isInsideHostTempRoot(raw)) invalidSelection(`第 ${index + 1} 张截图必须是本机绝对路径`)
    const path = normalize(raw)
    if (path === HOST_TEMP_ROOT || path.endsWith(sep)) {
      invalidSelection(`第 ${index + 1} 张截图的路径无效`)
    }
    const extension = extname(path).toLowerCase()
    if (!ALLOWED_EXTENSIONS.has(extension)) {
      invalidSelection(`第 ${index + 1} 个文件不是 JPG 或 PNG 图片`)
    }
    const key = path.toLowerCase()
    if (seen.has(key)) invalidSelection('同一张截图被选择了多次')
    seen.add(key)
    result.push(path)
  })
  return result
}

/** Return the production module shape with only the selection validator adapted. */
export function createScreenshotSelectionBoundary<T extends ScreenshotSelectionBoundaryContract>(actual: T): T {
  if (process.platform === 'win32') return actual
  const normalizeScreenshotSelection: NormalizeScreenshotSelection = (files) => {
    if (!Array.isArray(files)) return actual.normalizeScreenshotSelection(files)
    const allHostTemporaryPaths = files.length > 0 && files.every(
      (file) => typeof file === 'string' && isInsideHostTempRoot(file)
    )
    if (!allHostTemporaryPaths) return actual.normalizeScreenshotSelection(files)
    return normalizeHostTemporarySelection(files, actual.SCREENSHOT_HISTORY_IMAGE_LIMITS.maxFiles)
  }
  return { ...actual, normalizeScreenshotSelection }
}
