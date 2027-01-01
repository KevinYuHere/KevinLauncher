import type { ThemeParamValue } from '@shared/themePack'
import { isExtensionMetricId } from '@shared/moduleMetrics'
import {
  DEFAULT_KEVIN_HUD,
  DEFAULT_KEVIN_HUD_ITEM_STYLE,
  KEVIN_HUD_ITEM_STYLE_LIMITS,
  canonicalKevinHudMetric,
  normalizeKevinHudMetrics as sanitizeHudMetrics,
  normalizeKevinHudConfig,
  patchHudSkin,
  type KevinHudBaseConfig,
  type KevinHudConfig,
  type KevinHudItemAlign,
  type KevinHudItemDescription,
  type KevinHudItemOrientation,
  type KevinHudItemStyle,
  type KevinHudItemStyleOverride,
  type KevinHudItemStyles,
  type KevinHudMetric
} from '@shared/kevinHud'
import {
  KEVIN_HUD_MAX_ALLOWED_HEIGHT,
  KEVIN_HUD_MAX_ALLOWED_WIDTH,
  KEVIN_HUD_MAX_CONTENT_PADDING,
  KEVIN_HUD_MAX_ITEM_GAP,
  KEVIN_HUD_MIN_ALLOWED_HEIGHT,
  KEVIN_HUD_MIN_ALLOWED_WIDTH
} from '@shared/kevinHudSizing'

export type HudItemOrientation = KevinHudItemOrientation
export type HudDescriptionMode = KevinHudItemDescription
export type HudItemStylePatch = Partial<KevinHudItemStyle>

/** The four item-layout fields that can be overridden per metric. */
export type HudLayoutField = 'minWidth' | 'gap' | 'descriptionAlign' | 'valueAlign'
export type HudItemLayoutStyle = Pick<KevinHudItemStyle, HudLayoutField>

/**
 * Settings-facing names for the shared HUD contract. The shared store owns
 * persistence and defaults; these aliases keep the editor readably typed while
 * old saved HUDs that predate a field are still accepted by normalization.
 */
export type HudSettingsConfig = KevinHudConfig

export type HudSettingsItemStyle = KevinHudItemStyle

export type HudStyleColorField = 'descriptionColor' | 'valueColor'
export type HudMetricStyleField = HudLayoutField | HudStyleColorField

/** The only per-metric overrides the editor exposes. */
export type HudMetricStyleOverride = KevinHudItemStyleOverride

type HudRecord = Record<string, unknown>

export interface HudMetricInfo {
  id: KevinHudMetric
  label: string
  desc: string
  /** Settings hint describing what the reserved item width covers. */
  reserve: string
}

const HUD_DEFAULT_FOREGROUND_OPACITY = 1
const HUD_HEX_COLOR = /^#[\da-f]{6}$/i
const HUD_STYLE_COLOR_FIELDS: readonly HudStyleColorField[] = [
  'descriptionColor',
  'valueColor'
]

const HUD_ITEM_ALIGNS: readonly KevinHudItemAlign[] = ['left', 'center', 'right']
export const HUD_LAYOUT_FIELDS: readonly HudLayoutField[] = [
  'minWidth',
  'gap',
  'descriptionAlign',
  'valueAlign'
]
export const HUD_ITEM_MIN_WIDTH_RANGE = KEVIN_HUD_ITEM_STYLE_LIMITS.minWidth
export const HUD_ITEM_STYLE_GAP_LIMITS = KEVIN_HUD_ITEM_STYLE_LIMITS.gap

/** Different label sets would make the same saved alignment read differently. */
export const HUD_ITEM_ALIGN_OPTIONS: readonly {
  value: KevinHudItemAlign
  label: string
}[] = [
  { value: 'left', label: '左' },
  { value: 'center', label: '中' },
  { value: 'right', label: '右' }
]

/** Upper bound mirrors the shared per-item `minWidth` contract. */
export const HUD_ITEM_MIN_WIDTH_MAX = HUD_ITEM_MIN_WIDTH_RANGE[1]

/** Quiet light-white the reference HUD uses for the small descriptor. */
export const HUD_REFERENCE_DESCRIPTION_COLOR = '#D8D6D3'
/** The reference value colour; automatic values stay white. */
export const HUD_REFERENCE_VALUE_COLOR = '#FFFFFF'

const isHudRecord = (value: unknown): value is HudRecord =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

export function isHudHexColor(value: unknown): value is string {
  return typeof value === 'string' && HUD_HEX_COLOR.test(value.trim())
}

export function isHudItemAlign(value: unknown): value is KevinHudItemAlign {
  return typeof value === 'string' &&
    (HUD_ITEM_ALIGNS as readonly string[]).includes(value)
}

const normalizeHudMinWidth = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.min(HUD_ITEM_MIN_WIDTH_RANGE[1], Math.max(HUD_ITEM_MIN_WIDTH_RANGE[0], value))
    : undefined

const normalizeHudItemGap = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.min(
        HUD_ITEM_STYLE_GAP_LIMITS[1],
        Math.max(HUD_ITEM_STYLE_GAP_LIMITS[0], value)
      )
    : undefined

/**
 * Read the four layout defaults/effective values from any style snapshot.
 *
 * `minWidth: 0` means "no extra width": the content's measured width still
 * applies. `gap` is the minimum descriptor/value distance in both orientations;
 * alignment only distributes space inside a wider slot and never moves one
 * block over the other.
 */
export function readHudItemLayout(value: unknown): HudItemLayoutStyle {
  const source = isHudRecord(value) ? value : {}
  return {
    minWidth:
      normalizeHudMinWidth(source.minWidth) ??
      DEFAULT_KEVIN_HUD_ITEM_STYLE.minWidth,
    gap: normalizeHudItemGap(source.gap) ?? DEFAULT_KEVIN_HUD_ITEM_STYLE.gap,
    descriptionAlign: isHudItemAlign(source.descriptionAlign)
      ? source.descriptionAlign
      : DEFAULT_KEVIN_HUD_ITEM_STYLE.descriptionAlign,
    valueAlign: isHudItemAlign(source.valueAlign)
      ? source.valueAlign
      : DEFAULT_KEVIN_HUD_ITEM_STYLE.valueAlign
  }
}

/** True when a saved per-item override actually owns this layout field. */
export function hasHudItemStyleField(
  value: unknown,
  field: HudLayoutField
): boolean {
  if (!isHudRecord(value) || !Object.hasOwn(value, field)) return false
  switch (field) {
    case 'minWidth':
      return normalizeHudMinWidth(value[field]) !== undefined
    case 'gap':
      return normalizeHudItemGap(value[field]) !== undefined
    case 'descriptionAlign':
    case 'valueAlign':
      return isHudItemAlign(value[field])
    default:
      return false
  }
}

/** Foreground opacity; historical whole-HUD configs migrate through the shared normalizer. */
export function normalizeHudForegroundOpacity(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return HUD_DEFAULT_FOREGROUND_OPACITY
  }
  return Math.min(1, Math.max(0, value))
}

/**
 * Read only the persistence fields the per-item editor is allowed to own.
 *
 * Older Beta builds saved a per-item orientation, size or weight. Those fields
 * are deliberately ignored instead of being copied into the new unified style;
 * valid layout/colour overrides survive.
 */
export function sanitizeHudMetricStyleOverride(
  value: unknown,
  fallback?: unknown
): HudMetricStyleOverride {
  const primary = isHudRecord(value) ? value : {}
  const secondary = isHudRecord(fallback) ? fallback : {}
  const result: HudMetricStyleOverride = {}

  const minWidth = normalizeHudMinWidth(primary.minWidth ?? secondary.minWidth)
  if (minWidth !== undefined) result.minWidth = minWidth
  const gap = normalizeHudItemGap(primary.gap ?? secondary.gap)
  if (gap !== undefined) result.gap = gap
  for (const field of ['descriptionAlign', 'valueAlign'] as const) {
    const alignment = primary[field] ?? secondary[field]
    if (isHudItemAlign(alignment)) result[field] = alignment
  }
  for (const field of HUD_STYLE_COLOR_FIELDS) {
    const explicit = primary[field]
    if (explicit === null) continue
    if (isHudHexColor(explicit)) {
      result[field] = explicit.trim()
      continue
    }
    const inherited = secondary[field]
    if (isHudHexColor(inherited)) result[field] = inherited.trim()
  }
  return result
}

/** Keep sparse allowed overrides for every selected/legacy metric. */
export function sanitizeHudItemStyles(
  value: unknown,
  fallback?: unknown
): KevinHudItemStyles {
  const primary = isHudRecord(value) ? value : {}
  const secondary = isHudRecord(fallback) ? fallback : {}
  const metrics = new Set<string>([...Object.keys(secondary), ...Object.keys(primary)])
  const result: KevinHudItemStyles = {}
  for (const metric of metrics) {
    if (!HUD_METRIC_BY_ID.has(metric as KevinHudMetric) && !isExtensionMetricId(metric)) continue
    const override = sanitizeHudMetricStyleOverride(primary[metric], secondary[metric])
    if (Object.keys(override).length > 0) {
      result[metric as KevinHudMetric] = override
    }
  }
  return result
}

/** Preserve the editor's sparse item overrides after normalizing the common profile. */
export function normalizeHudSettings(value: unknown): HudSettingsConfig {
  const normalized = normalizeKevinHudConfig(value)
  return {
    ...normalized,
    itemStyles: sanitizeHudItemStyles(normalized.itemStyles)
  }
}

/** A metric's allowed override from a possibly older saved HUD. */
export function getHudMetricStyleOverride(
  itemStyles: unknown,
  metric: KevinHudMetric
): HudMetricStyleOverride {
  if (!isHudRecord(itemStyles)) return {}
  return sanitizeHudMetricStyleOverride(itemStyles[metric])
}

/** Clear one allowed override, removing the metric entirely when it is empty. */
export function clearHudMetricStyleField(
  itemStyles: KevinHudItemStyles | undefined,
  metric: KevinHudMetric,
  field: HudMetricStyleField
): KevinHudItemStyles {
  const next = { ...(itemStyles ?? {}) }
  const current = next[metric]
  if (!current) return next
  const copy = { ...current } as Record<string, unknown>
  delete copy[field]
  if (Object.keys(copy).length === 0) delete next[metric]
  else next[metric] = copy as Partial<KevinHudItemStyle>
  return next
}

/** One saved app offered by the copy-settings picker. */
export interface HudCopySource {
  id: string
  name: string
  config: HudSettingsConfig
}

export interface HudCopySourceApp {
  id: string
  name: string
  kevinHud?: unknown
}

/**
 * Candidate builder for the copy picker. It excludes the app being edited,
 * ignores duplicate/malformed entries, and normalizes each source snapshot so
 * the caller never shares mutable objects with the application list.
 */
export function buildHudCopySources(
  apps: readonly HudCopySourceApp[],
  currentAppId: string
): HudCopySource[] {
  const seen = new Set<string>([currentAppId])
  const sources: HudCopySource[] = []
  for (const app of apps) {
    if (!app || typeof app.id !== 'string' || !app.id.trim()) continue
    if (seen.has(app.id)) continue
    seen.add(app.id)
    const name =
      typeof app.name === 'string' && app.name.trim() ? app.name.trim() : '未命名应用'
    sources.push({
      id: app.id,
      name,
      config: normalizeHudSettings(app.kevinHud ?? {})
    })
  }
  return sources
}

/** Deep, independent normalized copy of a source HUD for the current app. */
export function cloneHudSettingsForCopy(value: unknown): HudSettingsConfig {
  return normalizeHudSettings(value)
}

export interface HudCopyPlan {
  config: HudSettingsConfig
  /** A newer revision that supersedes any queued debounce. */
  revision: number
  /** Copy always uses the immediate save path. */
  immediate: true
}

/**
 * Plan a copy as an immediate, newer save. The component clears the pending
 * debounce slot for the target app before flushing this plan, so an older
 * slider update can never land after the copied settings.
 */
export function planHudCopyApply(
  source: unknown,
  currentRevision: number
): HudCopyPlan {
  return {
    config: cloneHudSettingsForCopy(source),
    revision: currentRevision + 1,
    immediate: true
  }
}

/**
 * UI bounds mirror the shared config guard. The shared normalizer remains the
 * only writer, so these values only shape the controls and never redefine the
 * persisted contract.
 */
export const HUD_WIDTH_MIN = KEVIN_HUD_MIN_ALLOWED_WIDTH
export const HUD_WIDTH_MAX = KEVIN_HUD_MAX_ALLOWED_WIDTH
export const HUD_HEIGHT_MIN = KEVIN_HUD_MIN_ALLOWED_HEIGHT
export const HUD_HEIGHT_MAX = KEVIN_HUD_MAX_ALLOWED_HEIGHT
export const HUD_ITEM_GAP_MAX = KEVIN_HUD_MAX_ITEM_GAP
export const HUD_CONTENT_PADDING_MAX = KEVIN_HUD_MAX_CONTENT_PADDING
export const DEFAULT_HUD_ITEM_STYLE = DEFAULT_KEVIN_HUD_ITEM_STYLE

export const HUD_ITEM_GAP_RANGE = [0, HUD_ITEM_GAP_MAX] as const
export const HUD_CONTENT_PADDING_RANGE = [0, HUD_CONTENT_PADDING_MAX] as const
export const HUD_ITEM_DESCRIPTION_SIZE_RANGE = KEVIN_HUD_ITEM_STYLE_LIMITS.descriptionSize
export const HUD_ITEM_VALUE_SIZE_RANGE = KEVIN_HUD_ITEM_STYLE_LIMITS.valueSize

/** Built-in global defaults, also used by reset and per-item "follow" copy. */
export const HUD_ITEM_LAYOUT_DEFAULTS: HudItemLayoutStyle = {
  minWidth: DEFAULT_HUD_ITEM_STYLE.minWidth,
  gap: DEFAULT_HUD_ITEM_STYLE.gap,
  descriptionAlign: DEFAULT_HUD_ITEM_STYLE.descriptionAlign,
  valueAlign: DEFAULT_HUD_ITEM_STYLE.valueAlign
}

/** Remove one metric override without touching the shared global default. */
export function clearHudMetricItemStyle(
  itemStyles: KevinHudItemStyles | undefined,
  metric: KevinHudMetric
): KevinHudItemStyles {
  const next = { ...(itemStyles ?? {}) }
  delete next[metric]
  return next
}

/**
 * Labels are intentionally kept in the renderer: the shared module owns the
 * metric ids and ordering contract, while the Chinese UI copy belongs here.
 */
export const HUD_METRIC_INFO: readonly HudMetricInfo[] = [
  {
    id: 'appName',
    label: '应用图标与名称',
    desc: '图标在说明位置，名称在数值位置；名称太长时会在 HUD 里滚动，不会被裁掉',
    reserve: '说明固定为真实应用图标（没有图标时用现有回退），数值固定为实际应用名称'
  },
  {
    id: 'sessionTime',
    label: '本次时长',
    desc: '本次启动后的运行时长',
    reserve: '最长会话时长'
  },
  {
    id: 'totalTime',
    label: '累计时长',
    desc: '该应用的累计使用时长',
    reserve: '最长累计时长'
  },
  {
    id: 'fps',
    label: 'FPS',
    desc: '帧率；不可用时显示 --',
    reserve: '最大帧率'
  },
  {
    id: 'gpu',
    label: 'GPU',
    desc: '显卡占用 / 温度；不可用时显示 --',
    reserve: '占用与温度'
  },
  {
    id: 'cpu',
    label: 'CPU',
    desc: '处理器占用；不可用时显示 --',
    reserve: '最大占用'
  },
  {
    id: 'memory',
    label: '内存',
    desc: '内存占用；不可用时显示 --',
    reserve: '已用 / 总量 / 百分比'
  },
  {
    id: 'download',
    label: '下载速度',
    desc: '网络下载速率；不可用时显示 --',
    reserve: '最大下载速率'
  },
  {
    id: 'upload',
    label: '上传速度',
    desc: '网络上传速率；不可用时显示 --',
    reserve: '最大上传速率'
  },
  {
    id: 'clock',
    label: '时钟',
    desc: '当前系统时间',
    reserve: '当前系统时间'
  }
]

export const HUD_METRIC_BY_ID = new Map<KevinHudMetric, HudMetricInfo>(
  HUD_METRIC_INFO.map((metric) => [metric.id, metric])
)

export type HudColorField = 'background' | 'border' | 'text' | 'icon'

/** One stable panel id per colour trigger; only the active field is expanded. */
export const COLOR_EDITOR_IDS: Record<HudColorField, string> = {
  border: 'kevin-hud-border-color-editor',
  background: 'kevin-hud-background-color-editor',
  text: 'kevin-hud-text-color-editor',
  icon: 'kevin-hud-icon-color-editor'
}

/**
 * The settings page can show several colour panels (background, text, the
 * shared style and every selected item). A single target object makes exactly
 * one of them the expanded instance, including when two metrics use the same
 * field name.
 */
export type HudColorTarget =
  | { kind: 'config'; field: HudColorField }
  | { kind: 'defaultStyle'; field: HudStyleColorField }
  | { kind: 'metricStyle'; metric: KevinHudMetric; field: HudStyleColorField }

export function hudColorTargetKey(target: HudColorTarget): string {
  if (target.kind === 'config') return `config-${target.field}`
  if (target.kind === 'defaultStyle') return `default-${target.field}`
  return `metric-${target.metric}-${target.field}`
}

export function hudColorTargetPanelId(target: HudColorTarget): string {
  if (target.kind === 'config') return COLOR_EDITOR_IDS[target.field]
  return `kevin-hud-style-color-${hudColorTargetKey(target)}`
}

export function sameHudColorTarget(
  left: HudColorTarget | null,
  right: HudColorTarget | null
): boolean {
  return !!left && !!right && hudColorTargetKey(left) === hudColorTargetKey(right)
}

export function isHudStyleColorOpen(
  active: HudColorTarget | null,
  kind: 'defaultStyle' | 'metricStyle',
  metric: KevinHudMetric | null,
  field: HudStyleColorField
): boolean {
  if (!active || active.kind !== kind) return false
  if (kind === 'metricStyle' && active.kind === 'metricStyle') {
    return active.metric === metric && active.field === field
  }
  return active.field === field
}

export { sanitizeHudMetrics }

/** Add a metric at the end of the list, or remove it if disabled. */
export function setHudMetricEnabled(
  metrics: readonly unknown[],
  metric: KevinHudMetric,
  enabled: boolean
): KevinHudMetric[] {
  const current = sanitizeHudMetrics(metrics)
  if (enabled) return current.includes(metric) ? current : [...current, metric]
  return current.filter((id) => id !== metric)
}

/** Re-apply a dragged/keyboard order; ids that disappeared are dropped safely. */
export function reorderHudMetrics(metrics: readonly unknown[], ids: readonly string[]): KevinHudMetric[] {
  const current = sanitizeHudMetrics(metrics)
  const known = new Set(current)
  const ordered: KevinHudMetric[] = []
  for (const value of ids) {
    const id = canonicalKevinHudMetric(value)
    if (!id || !known.has(id)) continue
    known.delete(id)
    ordered.push(id)
  }
  for (const id of current) {
    if (!known.has(id)) continue
    known.delete(id)
    ordered.push(id)
  }
  return ordered
}

/** Trim a user-entered accelerator; empty means "not bound". */
export function normalizeHudHotkey(value: string | null | undefined): string | null {
  const hotkey = (value ?? '').trim()
  return hotkey ? hotkey : null
}

/**
 * A colour editor is only visible while its row is still editable. This is
 * derived during render, so switching to app / auto / original cannot leave a
 * stale panel expanded for a frame before an effect runs.
 */
export function resolveActiveColorField(
  field: HudColorField | null,
  {
    backgroundIsApp,
    backgroundIsGradient = false,
    textIsAuto,
    iconIsOriginal
  }: {
    backgroundIsApp: boolean
    backgroundIsGradient?: boolean
    textIsAuto: boolean
    iconIsOriginal: boolean
  }
): HudColorField | null {
  if (field === 'background' && (backgroundIsApp || backgroundIsGradient)) return null
  if (field === 'text' && textIsAuto) return null
  if (field === 'icon' && iconIsOriginal) return null
  return field
}

/** Fresh, normalized defaults for the reset action (it is always saved). */
export function resetHudConfig(): HudSettingsConfig {
  return normalizeHudSettings(DEFAULT_KEVIN_HUD)
}

export function errorText(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message
  if (typeof error === 'string' && error.trim()) return error
  return fallback
}

export interface KevinHudSettingsProps {
  updatedAt?: string
  appId: string
  appName: string
  nativeBrand?: string | null
  appParams?: Record<string, ThemeParamValue>
  config: KevinHudConfig
  /** Persist one complete config. The editor serializes calls per component. */
  onSave: (appId: string, config: KevinHudConfig) => Promise<unknown>
  /** Open / refresh the live overlay preview. */
  onPreview: (appId: string, config: KevinHudConfig) => Promise<unknown>
  /** Close the live overlay preview. */
  onDismissPreview: () => Promise<unknown>
  /**
   * Refresh an already bound HUD or preview without reopening it. Optional so
   * existing callers/tests keep working; without it the editor falls back to
   * onPreview and only updates while a preview is open.
   */
  onUpdateLive?: (appId: string, config: KevinHudConfig) => Promise<unknown>
}

// Sampling, shortcuts and the game window relationship belong to the app, not a skin.
const APP_FIELDS = new Set([
  'enabled', 'alwaysVisible', 'metrics', 'sampleSeconds', 'displaySeconds', 'hotkey',
  'monitor', 'absorbLauncher', 'restoreLauncher'
])

export function patchHudDraft(
  current: HudSettingsConfig,
  patch: Partial<HudSettingsConfig>,
  skinId: string,
  hasLibrary: boolean
): HudSettingsConfig {
  if (!hasLibrary && !current.skin && !current.skinSettings) return { ...current, ...patch }
  const base = { ...current }
  const visual: Partial<KevinHudBaseConfig> = {}
  for (const [key, value] of Object.entries(patch)) {
    if (APP_FIELDS.has(key)) Object.assign(base, { [key]: value })
    else if (key !== 'skin' && key !== 'skinSettings') Object.assign(visual, { [key]: value })
  }
  return Object.keys(visual).length ? patchHudSkin(base, skinId, visual) : base
}
