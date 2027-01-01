import { type ReactElement, type ReactNode } from 'react'
import { type KevinHudItemAlign, type KevinHudMetric } from '@shared/kevinHud'
import Collapse from './Collapse'
import ColorPicker from './ColorPicker'
import { NumericField } from './KevinHudRow'
import Segmented from './Segmented'
import Switch from './Switch'
import {
  type HudItemOrientation,
  type HudDescriptionMode,
  type HudItemStylePatch,
  type HudLayoutField,
  type HudItemLayoutStyle,
  type HudSettingsItemStyle,
  type HudStyleColorField,
  type HudMetricStyleField,
  type HudMetricStyleOverride,
  HUD_LAYOUT_FIELDS,
  HUD_ITEM_MIN_WIDTH_RANGE,
  HUD_ITEM_STYLE_GAP_LIMITS,
  HUD_ITEM_ALIGN_OPTIONS,
  HUD_REFERENCE_DESCRIPTION_COLOR,
  HUD_REFERENCE_VALUE_COLOR,
  readHudItemLayout,
  hasHudItemStyleField,
  HUD_ITEM_DESCRIPTION_SIZE_RANGE,
  HUD_ITEM_VALUE_SIZE_RANGE,
  HUD_METRIC_BY_ID,
  type HudColorTarget,
  hudColorTargetKey,
  hudColorTargetPanelId,
  isHudStyleColorOpen
} from './kevinHudSettingsModel'

export function ColorEditorPanel({
  id,
  open,
  label,
  color,
  header,
  panelClassName = '',
  onChange
}: {
  id: string
  open: boolean
  label: string
  color: string
  header: ReactNode
  panelClassName?: string
  onChange: (hex: string) => void
}): ReactElement {
  return (
    <Collapse open={open} header={header}>
      <div
        className={`settings-color-panel${panelClassName ? ` ${panelClassName}` : ''}`}
        id={id}
        role="group"
        aria-label={label}
      >
        {open && <ColorPicker value={color} onChange={onChange} />}
      </div>
    </Collapse>
  )
}

/**
 * One editable colour row. The trigger and the panel header are the same row,
 * so an expanded picker always appears directly under the field it changes.
 * When no override is stored, the effective inherited colour is still shown.
 */
function StyleColorRow({
  target,
  label,
  contextLabel,
  readout,
  color,
  inherit,
  inheritLabel,
  open,
  onToggle,
  onChange,
  onInherit
}: {
  target: HudColorTarget
  label: string
  /** e.g. "统一" or the metric name; keeps peer colour controls distinct. */
  contextLabel: string
  readout: string
  color: string
  inherit: boolean
  inheritLabel: string
  open: boolean
  onToggle: () => void
  onChange: (hex: string) => void
  onInherit: () => void
}): ReactElement {
  const panelId = hudColorTargetPanelId(target)
  const targetKey = hudColorTargetKey(target)
  const accessibleLabel = `${contextLabel}${label}`
  return (
    <ColorEditorPanel
      id={panelId}
      open={open}
      label={`${accessibleLabel}调色板`}
      color={color}
      panelClassName="kh-style-color-panel"
      onChange={onChange}
      header={
        <div className="kh-style-color-row">
          <div className="kh-style-color-main">
            <span className="kh-style-field-label">{label}</span>
            <span className="kh-style-color-readout">{readout}</span>
          </div>
          <div className="kh-style-color-actions">
            <Switch
              checked={inherit}
              label={inheritLabel}
              title={
                inherit
                  ? `取消${inheritLabel}，为这个位置单独选色`
                  : `恢复${inheritLabel}，不再单独选色`
              }
              onChange={(next) => {
                if (next) onInherit()
                else onChange(color)
              }}
            />
            <button
              type="button"
              className="color-trigger"
              title={`选择${accessibleLabel}`}
              aria-label={`选择${accessibleLabel}`}
              aria-expanded={open}
              aria-controls={panelId}
              data-color-target={targetKey}
              data-color-open={open ? 'true' : 'false'}
              onClick={onToggle}
            >
              <span className="kh-color-swatch" style={{ background: color }} />
            </button>
            {!inherit && (
              <button
                type="button"
                className="btn sm ghost"
                title={`恢复${inheritLabel === '跟随统一' ? '统一' : inheritLabel}`}
                onClick={onInherit}
              >
                恢复{inheritLabel === '跟随统一' ? '统一' : inheritLabel}
              </button>
            )}
          </div>
        </div>
      }
    />
  )
}

const ITEM_ORIENTATION_OPTIONS: { value: HudItemOrientation; label: string }[] = [
  { value: 'horizontal', label: '水平排列' },
  { value: 'vertical', label: '垂直排列' }
]

const ITEM_DESCRIPTION_OPTIONS: { value: HudDescriptionMode; label: string }[] = [
  { value: 'text', label: '文字' },
  { value: 'icon', label: '图标' }
]

export function formatNumber(value: number, digits = 0): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(digits)
}

function formatHudColor(value: string | null): string {
  return value ? value.toUpperCase() : ''
}

function StyleFieldRow({
  label,
  children
}: {
  label: string
  children: ReactNode
}): ReactElement {
  return (
    <div className="kh-style-field-row">
      <span className="kh-style-field-label">{label}</span>
      <div className="kh-style-field-control">{children}</div>
    </div>
  )
}

/**
 * Short explanation shared by both drawers: 0 keeps natural content width, the
 * gap is a minimum on either axis, and alignments never move one block over the
 * other. Both-centred horizontal items keep the pair together as one group.
 */
const HUD_LAYOUT_HINT =
  '最小宽度 0 表示不预留，数值仍按实际内容撑开；最小间隔在横排和竖排都生效。横排说明和数值都居中时整组居中且不重叠，竖排则各自对齐。'

const HUD_LAYOUT_NUMBER_META = {
  minWidth: {
    label: '子项最小宽度',
    min: HUD_ITEM_MIN_WIDTH_RANGE[0],
    max: HUD_ITEM_MIN_WIDTH_RANGE[1]
  },
  gap: {
    label: '说明与数值最小间隔',
    min: HUD_ITEM_STYLE_GAP_LIMITS[0],
    max: HUD_ITEM_STYLE_GAP_LIMITS[1]
  }
} as const

const HUD_LAYOUT_ALIGN_META = {
  descriptionAlign: { label: '说明对齐' },
  valueAlign: { label: '数值对齐' }
} as const

const EMPTY_HUD_LAYOUT_OVERRIDES: ReadonlySet<HudLayoutField> = new Set()

function formatHudLayoutValue(
  field: HudLayoutField,
  layout: HudItemLayoutStyle
): string {
  if (field === 'minWidth' || field === 'gap') {
    return `${formatNumber(layout[field])} px`
  }
  const alignment = layout[field]
  return HUD_ITEM_ALIGN_OPTIONS.find((option) => option.value === alignment)?.label ?? '左'
}

/**
 * Per-field "follow unified" state for one item. The control itself already
 * shows the effective value, so the note only needs to say where it came from.
 */
function LayoutFollowStatus({
  field,
  fieldLabel,
  base,
  overridden,
  onFollow
}: {
  field: HudLayoutField
  fieldLabel: string
  base: HudItemLayoutStyle
  overridden: boolean
  onFollow: () => void
}): ReactElement {
  return (
    <>
      <span className="kh-style-inherit-note">
        {overridden
          ? '仅此指标'
          : `跟随统一 · ${formatHudLayoutValue(field, base)}`}
      </span>
      {overridden && (
        <button
          type="button"
          className="btn sm ghost"
          title={`恢复统一的${fieldLabel}`}
          onClick={onFollow}
        >
          跟随统一
        </button>
      )}
    </>
  )
}

function HudLayoutNumberField({
  field,
  contextLabel,
  layout,
  base,
  overridden,
  onPatch,
  onFollow
}: {
  field: 'minWidth' | 'gap'
  contextLabel: string
  layout: HudItemLayoutStyle
  base?: HudItemLayoutStyle
  overridden: boolean
  onPatch: (patch: HudItemStylePatch) => void
  onFollow?: () => void
}): ReactElement {
  const meta = HUD_LAYOUT_NUMBER_META[field]
  return (
    <>
      <NumericField
        label={meta.label}
        ariaLabel={`${contextLabel}${meta.label}`}
        unit="px"
        value={layout[field]}
        min={meta.min}
        max={meta.max}
        step={1}
        onChange={(value) =>
          onPatch(field === 'minWidth' ? { minWidth: value } : { gap: value })
        }
      />
      {base && onFollow && (
        <LayoutFollowStatus
          field={field}
          fieldLabel={meta.label}
          base={base}
          overridden={overridden}
          onFollow={onFollow}
        />
      )}
    </>
  )
}

function HudLayoutAlignField({
  field,
  contextLabel,
  layout,
  base,
  overridden,
  onPatch,
  onFollow
}: {
  field: 'descriptionAlign' | 'valueAlign'
  contextLabel: string
  layout: HudItemLayoutStyle
  base?: HudItemLayoutStyle
  overridden: boolean
  onPatch: (patch: HudItemStylePatch) => void
  onFollow?: () => void
}): ReactElement {
  const meta = HUD_LAYOUT_ALIGN_META[field]
  return (
    <StyleFieldRow label={meta.label}>
      <Segmented
        value={layout[field]}
        options={[...HUD_ITEM_ALIGN_OPTIONS]}
        title={`${contextLabel}${meta.label}`}
        onChange={(value) =>
          onPatch(
            field === 'descriptionAlign'
              ? { descriptionAlign: value as KevinHudItemAlign }
              : { valueAlign: value as KevinHudItemAlign }
          )
        }
      />
      {base && onFollow && (
        <LayoutFollowStatus
          field={field}
          fieldLabel={meta.label}
          base={base}
          overridden={overridden}
          onFollow={onFollow}
        />
      )}
    </StyleFieldRow>
  )
}

/**
 * The one layout editor used by both the unified drawer and every item drawer.
 * The unified instance seeds the defaults; an item instance shows the effective
 * value and can restore any of the four fields independently.
 */
function HudLayoutFields({
  contextLabel,
  layout,
  base,
  overridden = EMPTY_HUD_LAYOUT_OVERRIDES,
  onPatch,
  onFollow
}: {
  contextLabel: string
  layout: HudItemLayoutStyle
  base?: HudItemLayoutStyle
  overridden?: ReadonlySet<HudLayoutField>
  onPatch: (patch: HudItemStylePatch) => void
  onFollow?: (field: HudLayoutField) => void
}): ReactElement {
  const numberField = (field: 'minWidth' | 'gap'): ReactElement => (
    <HudLayoutNumberField
      field={field}
      contextLabel={contextLabel}
      layout={layout}
      base={base}
      overridden={overridden.has(field)}
      onPatch={onPatch}
      onFollow={onFollow ? () => onFollow(field) : undefined}
    />
  )
  const alignField = (
    field: 'descriptionAlign' | 'valueAlign'
  ): ReactElement => (
    <HudLayoutAlignField
      field={field}
      contextLabel={contextLabel}
      layout={layout}
      base={base}
      overridden={overridden.has(field)}
      onPatch={onPatch}
      onFollow={onFollow ? () => onFollow(field) : undefined}
    />
  )

  return (
    <>
      {base ? (
        <>
          <div className="kh-metric-style-gap">{numberField('minWidth')}</div>
          <div className="kh-metric-style-gap">{numberField('gap')}</div>
        </>
      ) : (
        <div className="kh-style-grid">
          {numberField('minWidth')}
          {numberField('gap')}
        </div>
      )}
      {alignField('descriptionAlign')}
      {alignField('valueAlign')}
      <div className="kh-style-inherit-note">{HUD_LAYOUT_HINT}</div>
    </>
  )
}

function defaultStyleColorTarget(field: HudStyleColorField): HudColorTarget {
  return { kind: 'defaultStyle', field }
}

function metricStyleColorTarget(
  metric: KevinHudMetric,
  field: HudStyleColorField
): HudColorTarget {
  return { kind: 'metricStyle', metric, field }
}

function styleColorReadout(
  field: HudStyleColorField,
  value: string | null
): string {
  if (value) return `自定义 · ${formatHudColor(value)}`
  return field === 'descriptionColor' ? '自动 · 浅白' : '自动 · 白色'
}

/**
 * The one unified editor for every value item: orientation, description form,
 * type sizes/weights and the shared colours. A selected item never duplicates
 * these controls; it can only add the small overrides in `MetricStyleEditor`.
 */
export function UnifiedItemStyleEditor({
  metricLabel,
  itemStyle,
  activeColor,
  onToggleColor,
  onChange,
  onChangeColor,
  onReset
}: {
  metricLabel: string
  itemStyle: HudSettingsItemStyle
  activeColor: HudColorTarget | null
  onToggleColor: (target: HudColorTarget) => void
  onChange: (patch: HudItemStylePatch) => void
  onChangeColor: (field: HudStyleColorField, value: string | null) => void
  onReset: () => void
}): ReactElement {
  const descriptionFallback =
    itemStyle.descriptionColor ?? HUD_REFERENCE_DESCRIPTION_COLOR
  const valueFallback = itemStyle.valueColor ?? HUD_REFERENCE_VALUE_COLOR
  const layout = readHudItemLayout(itemStyle)

  return (
    <div className="kh-style-editor">
      <div className="kh-style-intro">
        <div>
          排列、说明形式、字号、粗细和颜色由所有指标共用；下面的最小宽度、最小间隔和对齐先作为默认值，单个指标可以覆盖后再恢复跟随。
        </div>
      </div>

      <div className="kh-style-controls">
        <StyleFieldRow label="排列">
          <Segmented
            value={itemStyle.orientation}
            options={ITEM_ORIENTATION_OPTIONS}
            title={`${metricLabel}排列方向`}
            onChange={(value) => onChange({ orientation: value as HudItemOrientation })}
          />
        </StyleFieldRow>

        <StyleFieldRow label="说明形式">
          <Segmented
            value={itemStyle.description}
            options={ITEM_DESCRIPTION_OPTIONS}
            title={`${metricLabel}说明形式`}
            onChange={(value) => onChange({ description: value as HudDescriptionMode })}
          />
        </StyleFieldRow>

        <div className="kh-style-grid">
          <NumericField
            label="说明字号"
            ariaLabel={`${metricLabel}说明字号`}
            unit="px"
            value={itemStyle.descriptionSize}
            min={HUD_ITEM_DESCRIPTION_SIZE_RANGE[0]}
            max={HUD_ITEM_DESCRIPTION_SIZE_RANGE[1]}
            step={0.5}
            onChange={(descriptionSize) => onChange({ descriptionSize })}
          />
          <NumericField
            label="数值字号"
            ariaLabel={`${metricLabel}数值字号`}
            unit="px"
            value={itemStyle.valueSize}
            min={HUD_ITEM_VALUE_SIZE_RANGE[0]}
            max={HUD_ITEM_VALUE_SIZE_RANGE[1]}
            step={0.5}
            onChange={(valueSize) => onChange({ valueSize })}
          />
        </div>

        <HudLayoutFields
          contextLabel={metricLabel}
          layout={layout}
          onPatch={onChange}
        />

        <div className="kh-style-toggles">
          <Switch
            checked={itemStyle.descriptionBold}
            label="说明加粗"
            title={`${metricLabel}说明是否加粗`}
            onChange={(descriptionBold) => onChange({ descriptionBold })}
          />
          <Switch
            checked={itemStyle.valueBold}
            label="数值加粗"
            title={`${metricLabel}数值是否加粗`}
            onChange={(valueBold) => onChange({ valueBold })}
          />
        </div>

        <StyleColorRow
          target={defaultStyleColorTarget('descriptionColor')}
          label="说明颜色"
          contextLabel="统一"
          readout={styleColorReadout('descriptionColor', itemStyle.descriptionColor)}
          color={descriptionFallback}
          inherit={itemStyle.descriptionColor === null}
          inheritLabel="自动"
          open={isHudStyleColorOpen(activeColor, 'defaultStyle', null, 'descriptionColor')}
          onToggle={() => onToggleColor(defaultStyleColorTarget('descriptionColor'))}
          onChange={(hex) => onChangeColor('descriptionColor', hex)}
          onInherit={() => onChangeColor('descriptionColor', null)}
        />
        <StyleColorRow
          target={defaultStyleColorTarget('valueColor')}
          label="数值颜色"
          contextLabel="统一"
          readout={styleColorReadout('valueColor', itemStyle.valueColor)}
          color={valueFallback}
          inherit={itemStyle.valueColor === null}
          inheritLabel="自动"
          open={isHudStyleColorOpen(activeColor, 'defaultStyle', null, 'valueColor')}
          onToggle={() => onToggleColor(defaultStyleColorTarget('valueColor'))}
          onChange={(hex) => onChangeColor('valueColor', hex)}
          onInherit={() => onChangeColor('valueColor', null)}
        />
      </div>

      <div className="kh-style-foot">
        <span>
          这些设置会应用到所有指标；字号还会跟随上方的整体字体倍率，单个指标可覆盖布局和颜色。
        </span>
        <button
          type="button"
          className="btn sm ghost"
          title="把统一指标样式恢复为内置值"
          onClick={onReset}
        >
          恢复默认样式
        </button>
      </div>
    </div>
  )
}

/**
 * The compact drawer for one settled item. The four layout fields and the two
 * colours are the only per-item overrides; legacy sizes/weights are ignored
 * rather than copied into the new unified style.
 */
export function MetricStyleEditor({
  metric,
  metricLabel,
  itemStyle,
  baseStyle,
  override,
  activeColor,
  reservedWidth,
  valueReserveWidth,
  onToggleColor,
  onChange,
  onClearField,
  onReset
}: {
  metric: KevinHudMetric
  metricLabel: string
  itemStyle: HudSettingsItemStyle
  baseStyle: HudSettingsItemStyle
  override: HudMetricStyleOverride
  activeColor: HudColorTarget | null
  reservedWidth: number
  valueReserveWidth: number
  onToggleColor: (target: HudColorTarget) => void
  onChange: (patch: HudMetricStyleOverride) => void
  onClearField: (field: HudMetricStyleField) => void
  onReset: () => void
}): ReactElement {
  const metricInfo = HUD_METRIC_BY_ID.get(metric)
  const hasOverride = Object.keys(override).length > 0
  const layout = readHudItemLayout(itemStyle)
  const baseLayout = readHudItemLayout(baseStyle)
  const overriddenLayout = new Set(
    HUD_LAYOUT_FIELDS.filter((field) => hasHudItemStyleField(override, field))
  )

  return (
    <div className="kh-style-editor">
      <div className="kh-style-intro">
        <div>
          <span className={`kh-style-badge${hasOverride ? ' custom' : ''}`}>
            {hasOverride ? '已单独调整' : '跟随统一'}
          </span>
          {' '}
          {metric === 'appName'
            ? '说明固定为真实应用图标（没有图标时用现有回退），数值固定为实际应用名称；排列、字号和粗细跟随统一设置，这里可单独调整这一项的宽度、间隔、对齐和颜色。'
            : '说明和数值的字体、粗细与排列跟随统一设置；这里可单独调整这一项的宽度、间隔、对齐和颜色。'}
        </div>
      </div>
      <div className="kh-style-reserve">
        {`${metricInfo?.reserve ?? '按这一类信息最宽的样子留出空间'} · 单项约 ${reservedWidth} px${
          valueReserveWidth > 0 ? `，右侧数值约 ${valueReserveWidth} px` : ''
        }。宽度会自动留足，刷新时不会左右跳动。`}
      </div>

      <HudLayoutFields
        contextLabel={metricLabel}
        layout={layout}
        base={baseLayout}
        overridden={overriddenLayout}
        onPatch={onChange}
        onFollow={onClearField}
      />

      <StyleColorRow
        target={metricStyleColorTarget(metric, 'descriptionColor')}
        label="说明颜色"
        contextLabel={metricLabel}
        readout={
          override.descriptionColor
            ? `自定义 · ${formatHudColor(override.descriptionColor)}`
            : baseStyle.descriptionColor
              ? `跟随统一 · ${formatHudColor(baseStyle.descriptionColor)}`
              : '跟随统一 · 自动（浅白）'
        }
        color={
          override.descriptionColor ??
          baseStyle.descriptionColor ??
          HUD_REFERENCE_DESCRIPTION_COLOR
        }
        inherit={override.descriptionColor === undefined}
        inheritLabel="跟随统一"
        open={isHudStyleColorOpen(activeColor, 'metricStyle', metric, 'descriptionColor')}
        onToggle={() =>
          onToggleColor(metricStyleColorTarget(metric, 'descriptionColor'))
        }
        onChange={(hex) => onChange({ descriptionColor: hex })}
        onInherit={() => onClearField('descriptionColor')}
      />
      <StyleColorRow
        target={metricStyleColorTarget(metric, 'valueColor')}
        label="数值颜色"
        contextLabel={metricLabel}
        readout={
          override.valueColor
            ? `自定义 · ${formatHudColor(override.valueColor)}`
            : baseStyle.valueColor
              ? `跟随统一 · ${formatHudColor(baseStyle.valueColor)}`
              : '跟随统一 · 自动（白色）'
        }
        color={
          override.valueColor ??
          baseStyle.valueColor ??
          HUD_REFERENCE_VALUE_COLOR
        }
        inherit={override.valueColor === undefined}
        inheritLabel="跟随统一"
        open={isHudStyleColorOpen(activeColor, 'metricStyle', metric, 'valueColor')}
        onToggle={() => onToggleColor(metricStyleColorTarget(metric, 'valueColor'))}
        onChange={(hex) => onChange({ valueColor: hex })}
        onInherit={() => onClearField('valueColor')}
      />

      <div className="kh-style-foot">
        <span>只影响「{metricLabel}」；其他指标继续使用统一样式。</span>
        <button
          type="button"
          className="btn sm ghost"
          disabled={!hasOverride}
          title={hasOverride ? '移除这个指标的颜色和布局调整' : '这个指标当前全部跟随统一'}
          onClick={onReset}
        >
          清除此指标覆盖
        </button>
      </div>
    </div>
  )
}
