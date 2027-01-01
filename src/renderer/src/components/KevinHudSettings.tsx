import { DEFAULT_HUD_SKIN_ID } from '@shared/themePack'
import { activeDataModules, extensionMetricId } from '@shared/moduleMetrics'
import { effectiveThemeParameterValue, nativeThemeParameters } from '@shared/themeParameters'
import {
  applyHudSkinChoice,
  hudSkinChoices,
  hudSkinExtensions,
  hudSkinSelection,
  hudSkinVariantParameters
} from '@shared/hudSkinExtensions'
import { classicCatalog, effectiveClassicMaterial } from '@shared/classicAppearance'
import { useModuleData } from '../theme/moduleRuntime'
import { useThemeLibrary } from '../theme/packRuntime'
import ThemeParameterSettings from './ThemeParameterSettings'
import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react'
import {
  patchHudSkin,
  resolveHudSkinConfig,
  normalizeKevinHudItemStyle,
  type KevinHudAnchor,
  type KevinHudBackgroundMode,
  type KevinHudDirection,
  type KevinHudItemStyle,
  type KevinHudMetric,
  type KevinHudMonitor,
  type KevinHudPositionMode
} from '@shared/kevinHud'
import { normalizeKevinHudGradient } from '@shared/kevinHudBackground'
import {
  measureKevinHudItemWidth,
  measureKevinHudMinContentHeight,
  measureKevinHudValueWidth,
  resolveKevinHudContentPadding,
  resolveKevinHudItemGap,
  resolveKevinHudWidthBounds
} from '@shared/kevinHudSizing'
import type { GlassMaterial } from '@shared/types'
import Checkbox from './Checkbox'
import Collapse from './Collapse'
import HudRow, { clampHudNumber, NumericField, RangeRow } from './KevinHudRow'
import Icon from './Icon'
import KevinHudCopySettings from './KevinHudCopySettings'
import KevinHudGradientEditor from './KevinHudGradientEditor'
import Segmented from './Segmented'
import Select from './Select'
import Sortable from './Sortable'
import SortableGrip from './SortableGrip'
import Switch from './Switch'
import {
  type HudItemStylePatch,
  type HudSettingsConfig,
  type HudSettingsItemStyle,
  type HudStyleColorField,
  type HudMetricStyleField,
  type HudMetricStyleOverride,
  type HudMetricInfo,
  sanitizeHudMetricStyleOverride,
  sanitizeHudItemStyles,
  getHudMetricStyleOverride,
  clearHudMetricStyleField,
  HUD_WIDTH_MIN,
  HUD_WIDTH_MAX,
  HUD_HEIGHT_MIN,
  HUD_HEIGHT_MAX,
  DEFAULT_HUD_ITEM_STYLE,
  HUD_ITEM_GAP_RANGE,
  HUD_CONTENT_PADDING_RANGE,
  clearHudMetricItemStyle,
  HUD_METRIC_BY_ID,
  type HudColorField,
  COLOR_EDITOR_IDS,
  type HudColorTarget,
  sameHudColorTarget,
  setHudMetricEnabled,
  reorderHudMetrics,
  normalizeHudHotkey,
  resolveActiveColorField,
  resetHudConfig,
  type KevinHudSettingsProps,
  patchHudDraft
} from './kevinHudSettingsModel'
import {
  ColorEditorPanel,
  formatNumber,
  UnifiedItemStyleEditor,
  MetricStyleEditor
} from './KevinHudStyleEditor'
import { useHudDraft } from './useHudDraft'
import { useDraftInput } from './useDraftInput'
import '../assets/kevin-hud-settings.css'

export * from './kevinHudSettingsModel'
export { HUD_LIVE_SYNC_INTERVAL_MS, resolveHudLiveDispatch, type HudLiveDispatchDecision } from './useHudPreview'

const DIRECTION_OPTIONS: { value: KevinHudDirection; label: string }[] = [
  { value: 'center', label: '居中' },
  { value: 'left', label: '左侧' },
  { value: 'right', label: '右侧' },
  { value: 'top', label: '上方' },
  { value: 'bottom', label: '下方' }
]

const POSITION_OPTIONS: { value: KevinHudPositionMode; label: string }[] = [
  { value: 'preset', label: '顶部居中' },
  { value: 'custom', label: '手动位置' }
]

const ANCHOR_OPTIONS: { value: KevinHudAnchor; label: string }[] = [
  { value: 'left', label: '左' },
  { value: 'center', label: '中' },
  { value: 'right', label: '右' }
]

const BACKGROUND_OPTIONS: { value: KevinHudBackgroundMode; label: string }[] = [
  { value: 'solid', label: '纯色' },
  { value: 'gradient', label: '渐变色' },
  { value: 'app', label: '应用外观' },
  { value: 'custom', label: '自定义' }
]

const MONITOR_OPTIONS: { value: KevinHudMonitor; label: string }[] = [
  { value: 'primary', label: '主显示器' },
  { value: 'game', label: '游戏所在屏' }
]

type HudOverflowMode = 'grow' | 'scroll'

/**
 * The persisted boolean is kept for compatibility: `autoWidth` means grow the
 * HUD from the configured minimum width, while `false` means keep that width
 * fixed and scroll the single metric row inside it.
 */
const OVERFLOW_OPTIONS: { value: HudOverflowMode; label: string }[] = [
  { value: 'grow', label: '加宽 HUD' },
  { value: 'scroll', label: '横向滚动' }
]

const MATERIAL_OPTIONS: { value: GlassMaterial; label: string }[] = [
  { value: 'blur', label: '毛玻璃' },
  { value: 'mica', label: '云母' },
  { value: 'liquid', label: '液态' },
  { value: 'shine', label: '高光' }
]

const SAMPLE_SECONDS = [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5]

const LABELS: Record<KevinHudBackgroundMode, { name: string; desc: string; color: string }> = {
  solid: {
    name: '纯色',
    desc: '使用下面选择的纯色底；纯色不叠加材质',
    color: '背景颜色'
  },
  gradient: {
    name: '渐变色',
    desc: '用多个色标过渡；渐变不使用纯色底色和材质',
    color: '背景颜色（渐变色使用渐变色标）'
  },
  app: {
    name: '应用外观',
    desc: '沿用这个应用现在的主题与玻璃效果',
    color: '背景颜色（应用外观下不生效）'
  },
  custom: {
    name: '自定义',
    desc: '自己选择底色，可再叠一层所选材质',
    color: '背景颜色'
  }
}

export { clampHudNumber } from './KevinHudRow'

/**
 * Pause the two decorative header animations when the launcher window is not
 * visible or focused. Initial SSR markup is paused, so rendering the settings
 * cannot start an animation before the page is actually on screen.
 */
function useHudHeaderMotion(): boolean {
  const [active, setActive] = useState(false)

  useEffect(() => {
    let mounted = true
    const sync = (): void => {
      if (!mounted) return
      setActive(!document.hidden && document.hasFocus())
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    window.addEventListener('focus', sync)
    window.addEventListener('blur', sync)
    window.addEventListener('pageshow', sync)
    return () => {
      mounted = false
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('focus', sync)
      window.removeEventListener('blur', sync)
      window.removeEventListener('pageshow', sync)
    }
  }, [])

  return active
}

function ToggleRow({
  name,
  desc,
  checked,
  disabled,
  label,
  title,
  onChange
}: {
  name: string
  desc: string
  checked: boolean
  disabled?: boolean
  label: string
  title?: string
  onChange: (checked: boolean) => void
}): ReactElement {
  return (
    <HudRow
      name={name}
      desc={desc}
      action={
        <Switch
          checked={checked}
          disabled={disabled}
          label={label}
          title={title ?? name}
          onChange={onChange}
        />
      }
    />
  )
}

function HotkeyRow({
  value,
  onCommit
}: {
  value: string | null
  onCommit: (hotkey: string | null) => void
}): ReactElement {
  const [text, setText] = useState(value ?? '')

  useEffect(() => setText(value ?? ''), [value])

  const { field } = useDraftInput(action => {
    if (action === 'cancel') {
      setText(value ?? '')
      return
    }
    const next = normalizeHudHotkey(text)
    setText(next ?? '')
    if (next !== value) onCommit(next)
  })

  return (
    <HudRow
      name="全局快捷键"
      desc="留空表示不注册；每个应用各自独立，不会影响其他应用"
      action={
        <div className="kh-hotkey">
          <input
            className="input"
            value={text}
            placeholder="例如：Ctrl+Shift+H（可留空）"
            spellCheck={false}
            aria-label="KEVIN HUD 全局快捷键"
            onChange={(event) => setText(event.target.value)}
            {...field}
          />
          {text && (
            <button
              type="button"
              className="btn sm ghost"
              title="清除快捷键（留空即不注册）"
              onMouseDown={event => event.preventDefault()}
              onClick={() => {
                setText('')
                if (value !== null) onCommit(null)
              }}
            >
              清除
            </button>
          )}
        </div>
      }
    />
  )
}

/**
 * Per-app KEVIN HUD editor inside 模块管理. It is deliberately NOT a home
 * module: there is no draggable card entry, only this independent switch and
 * expandable form.
 *
 * Saves are coalesced per app, then pushed through one serial queue with the
 * app id captured when the change was made. Leaving the page flushes the latest
 * draft, so switching apps cannot write one app's values into another.
 */
export default function KevinHudSettings(props: KevinHudSettingsProps): ReactElement {
  const { appId, appName, nativeBrand, appParams, config } = props
  const [open, setOpen] = useState(false)
  const {
    savedDraft, draftRef, persistDraft, saveState, saveError, copy,
    previewOn, previewBusy, previewError, startPreview, endPreview
  } = useHudDraft(props, open)
  const library = useThemeLibrary(), modules = useModuleData()
  const extensions = useMemo(() => library && modules ? hudSkinExtensions(library, modules) : [], [library, modules])
  const inheritedParams = useMemo(() => library
    ? nativeThemeParameters(library.packs, library.choice.params, nativeBrand, appParams)
    : {}, [library, nativeBrand, appParams])
  const selection = useMemo(() => hudSkinSelection(savedDraft, extensions, inheritedParams), [savedDraft, extensions, inheritedParams])
  const skinChoices = useMemo(() => hudSkinChoices(extensions), [extensions])
  const skinOptions = useMemo(() => {
    const current = selection.choice
    return selection.unavailable || current.value.endsWith('#current')
      ? [current, ...skinChoices.filter(option => option.value !== current.value)]
      : skinChoices
  }, [selection, skinChoices])
  const selectedSkin = selection.unavailable ? undefined
    : extensions.find(skin => skin.pack.manifest.id === selection.choice.packId)
  const skinId = selectedSkin?.pack.manifest.id ?? DEFAULT_HUD_SKIN_ID
  const builtInAppearance = !selectedSkin
  const nativeGroups = selectedSkin?.pack.hud?.standardControls ?? []
  const editBackground = builtInAppearance || nativeGroups.includes('background')
  const editBorder = builtInAppearance || nativeGroups.includes('border')
  const editRadius = builtInAppearance || nativeGroups.includes('radius')
  const variantParameters = useMemo(
    () => selectedSkin ? hudSkinVariantParameters(selectedSkin.extension) : new Set<string>(),
    [selectedSkin]
  )
  const draft = useMemo(() => resolveHudSkinConfig(savedDraft, skinId), [savedDraft, skinId])
  const [colorTarget, setColorTarget] = useState<HudColorTarget | null>(null)
  const [defaultStyleOpen, setDefaultStyleOpen] = useState(false)
  const [styleMetric, setStyleMetric] = useState<KevinHudMetric | null>(null)
  const headerMotion = useHudHeaderMotion()

  const [textFallback, setTextFallback] = useState(
    config.textColor === 'auto' ? '#FFFFFF' : config.textColor
  )
  const [iconFallback, setIconFallback] = useState(config.iconColor ?? '#FFFFFF')

  const updateConfig = useCallback((patch: Partial<HudSettingsConfig>) => {
    persistDraft(patchHudDraft(draftRef.current, patch, skinId, !!library))
  }, [draftRef, library, skinId, persistDraft])

  const resetDrawers = useCallback(() => {
    setColorTarget(null)
    setDefaultStyleOpen(false)
    setStyleMetric(null)
  }, [])
  useEffect(resetDrawers, [appId, resetDrawers])
  useEffect(() => {
    if (!open) resetDrawers()
  }, [open, resetDrawers])

  // A removed metric cannot keep a stale style drawer open in the list.
  useEffect(() => {
    if (styleMetric === null) return
    if (!draft.metrics.includes(styleMetric)) {
      setStyleMetric(null)
    }
  }, [draft.metrics, styleMetric])

  const backgroundIsApp = draft.backgroundMode === 'app'
  const backgroundIsGradient = draft.backgroundMode === 'gradient'
  const materialEditable = draft.backgroundMode === 'custom'
  const materialDesc = backgroundIsApp
    ? '应用外观会直接使用这个应用现在的玻璃效果'
    : backgroundIsGradient
      ? '渐变色背景不叠加材质；想用玻璃效果请选「自定义」'
      : draft.backgroundMode === 'solid'
        ? '纯色背景不叠加材质；想用玻璃效果请选「自定义」'
        : '给自定义背景叠一层玻璃质感'
  const textIsAuto = draft.textColor === 'auto'
  const iconIsOriginal = draft.iconColor === null
  const radiusMax = Math.max(0, Math.floor(draft.height / 2))

  // A panel whose row became disabled / automatic is hidden in the same render;
  // the effect below clears the stored field so switching back cannot reopen it.
  const activeColorField =
    colorTarget?.kind === 'config'
      ? resolveActiveColorField(colorTarget.field, {
          backgroundIsApp,
          backgroundIsGradient,
          textIsAuto,
          iconIsOriginal
        })
      : null

  // Close an editor that became inapplicable through another control, or whose
  // owning style drawer is no longer open. The explicit check avoids mounting a
  // hidden ColorPicker in a collapsed drawer.
  useEffect(() => {
    if (colorTarget === null) return
    if (colorTarget.kind === 'config') {
      if (activeColorField === null) setColorTarget(null)
      return
    }
    if (colorTarget.kind === 'defaultStyle' && !defaultStyleOpen) {
      setColorTarget(null)
      return
    }
    if (
      colorTarget.kind === 'metricStyle' &&
      (styleMetric !== colorTarget.metric || !draft.metrics.includes(colorTarget.metric))
    ) {
      setColorTarget(null)
    }
  }, [activeColorField, colorTarget, defaultStyleOpen, draft.metrics, styleMetric])

  const widthBounds = resolveKevinHudWidthBounds(draft)
  const maxWidth = widthBounds.maxWidth
  const itemGap = resolveKevinHudItemGap(draft)
  const contentPadding = resolveKevinHudContentPadding(draft)
  // Sizing must follow the new contract: only the allowed per-item overrides are
  // applied, while legacy beta layout fields are ignored.
  const sizingConfig = {
    ...draft,
    itemStyles: sanitizeHudItemStyles(draft.itemStyles)
  }
  const minContentHeight = measureKevinHudMinContentHeight(sizingConfig)
  const heightBelowMinimum = minContentHeight > draft.height
  const defaultItemStyle: HudSettingsItemStyle = {
    ...(normalizeKevinHudItemStyle(draft.itemStyle) as HudSettingsItemStyle),
    descriptionColor:
      (draft.itemStyle as HudSettingsItemStyle).descriptionColor ?? null,
    valueColor: (draft.itemStyle as HudSettingsItemStyle).valueColor ?? null
  }

  const setOverflowMode = (mode: HudOverflowMode): void => {
    if (mode === 'grow') {
      const rememberedMax = draft.maxWidth > draft.width ? draft.maxWidth : maxWidth
      const nextMax =
        rememberedMax > draft.width
          ? Math.min(HUD_WIDTH_MAX, rememberedMax)
          : Math.min(HUD_WIDTH_MAX, Math.max(960, draft.width + 320))
      updateConfig({ autoWidth: true, maxWidth: nextMax })
      return
    }
    updateConfig({ autoWidth: false, maxWidth: draft.width })
  }

  const setWidthValue = (value: number): void => {
    const width = clampHudNumber(value, HUD_WIDTH_MIN, HUD_WIDTH_MAX, draft.width)
    updateConfig({
      width,
      maxWidth: draft.autoWidth ? Math.max(width, maxWidth) : width
    })
  }

  const setMaxWidthValue = (value: number): void => {
    const nextMaxWidth = clampHudNumber(value, draft.width, HUD_WIDTH_MAX, maxWidth)
    updateConfig({
      maxWidth: nextMaxWidth,
      autoWidth: nextMaxWidth > draft.width
    })
  }

  const raiseHeightToMinimum = (): void => {
    updateConfig(
      {
        height: minContentHeight,
        radius: Math.min(draft.radius, Math.floor(minContentHeight / 2))
      }
    )
  }

  const toggleColorTarget = (target: HudColorTarget): void => {
    setColorTarget((current) => (sameHudColorTarget(current, target) ? null : target))
  }

  const toggleDefaultStyle = (): void => {
    setColorTarget(null)
    setStyleMetric(null)
    setDefaultStyleOpen((value) => !value)
  }

  const toggleMetricStyle = (metric: KevinHudMetric): void => {
    setColorTarget(null)
    setDefaultStyleOpen(false)
    setStyleMetric((current) => (current === metric ? null : metric))
  }

  const setDefaultItemStyle = (patch: HudItemStylePatch): void => {
    updateConfig({
      itemStyle: {
        ...defaultItemStyle,
        ...patch
      } as KevinHudItemStyle
    })
  }

  const setDefaultItemColor = (
    field: HudStyleColorField,
    value: string | null
  ): void => {
    updateConfig({
      itemStyle: {
        ...defaultItemStyle,
        [field]: value
      } as KevinHudItemStyle
    })
  }

  const setMetricItemStyle = (
    metric: KevinHudMetric,
    patch: HudMetricStyleOverride
  ): void => {
    const currentStyles = sanitizeHudItemStyles(resolveHudSkinConfig(draftRef.current,skinId).itemStyles)
    const current = getHudMetricStyleOverride(currentStyles, metric)
    const nextOverride = sanitizeHudMetricStyleOverride({ ...current, ...patch })
    const nextStyles = { ...currentStyles }
    if (Object.keys(nextOverride).length > 0) {
      nextStyles[metric] = nextOverride
    } else {
      delete nextStyles[metric]
    }
    updateConfig({ itemStyles: nextStyles })
  }

  const clearMetricStyleField = (
    metric: KevinHudMetric,
    field: HudMetricStyleField
  ): void => {
    updateConfig(
      {
        itemStyles: clearHudMetricStyleField(
          resolveHudSkinConfig(draftRef.current,skinId).itemStyles,
          metric,
          field
        )
      }
    )
  }

  const resetDefaultItemStyle = (): void => {
    const base = normalizeKevinHudItemStyle(DEFAULT_HUD_ITEM_STYLE) as HudSettingsItemStyle
    updateConfig(
      {
        itemStyle: {
          ...base,
          descriptionColor: null,
          valueColor: null
        } as KevinHudItemStyle
      }
    )
  }

  const resetMetricItemStyle = (metric: KevinHudMetric): void => {
    updateConfig(
      { itemStyles: clearHudMetricItemStyle(resolveHudSkinConfig(draftRef.current,skinId).itemStyles, metric) }
    )
  }

  const resetDefaults = (): void => {
    if (!builtInAppearance) {
      const skinSettings={...draftRef.current.skinSettings}
      delete skinSettings[skinId]
      persistDraft({...draftRef.current,skinSettings})
      return
    }
    const next = resetHudConfig()
    setColorTarget(null)
    setDefaultStyleOpen(false)
    setStyleMetric(null)
    copy.reset()
    setTextFallback('#FFFFFF')
    setIconFallback('#FFFFFF')
    updateConfig(next)
  }

  const applyCopySource = (): void => {
    const applied = copy.apply()
    if (!applied) return
    setTextFallback(applied.textColor === 'auto' ? '#FFFFFF' : applied.textColor)
    setIconFallback(applied.iconColor ?? '#FFFFFF')
  }

  const metricOptions = useMemo(()=>{
    const options = new Map(HUD_METRIC_BY_ID)
    if (library && modules) for (const {def,pack} of activeDataModules(library,modules).values()) {
      for (const metric of def.hudMetrics ?? []) {
        const id = extensionMetricId(pack.manifest.id,def.id,metric.id)
        options.set(id,{id,label:metric.label,desc:pack.manifest.name+' · '+def.name,reserve:'扩展指标'})
      }
    }
    return options
  },[library,modules])
  const selectedMetrics = useMemo(
    () => draft.metrics.map(id=>metricOptions.get(id)).filter((metric):metric is HudMetricInfo=>!!metric),
    [draft.metrics,metricOptions]
  )
  const availableMetrics = [...metricOptions.values()].filter((metric) => !draft.metrics.includes(metric.id))
  const sampleOptions = useMemo(() => {
    const values = [...SAMPLE_SECONDS]
    if (!values.includes(draft.sampleSeconds)) values.push(draft.sampleSeconds)
    values.sort((a, b) => a - b)
    return values.map((seconds) => ({
      value: String(seconds),
      label:
        seconds === 0.5 || seconds === 1 || seconds === 2
          ? `${formatNumber(seconds, 1)} 秒（常用）`
          : `${formatNumber(seconds, 1)} 秒`
    }))
  }, [draft.sampleSeconds])

  const setFieldColor = (field: HudColorField, hex: string): void => {
    switch (field) {
      case 'background':
        updateConfig({ backgroundColor: hex })
        break
      case 'border':
        updateConfig({ borderColor: hex })
        break
      case 'text':
        setTextFallback(hex)
        updateConfig({ textColor: hex })
        break
      case 'icon':
        setIconFallback(hex)
        updateConfig({ iconColor: hex })
        break
    }
  }

  const statusText = previewError
    ? `预览失败：${previewError}`
    : saveError
      ? `保存失败：${saveError}`
      : previewBusy
        ? '正在打开预览…'
        : previewOn && saveState === 'saving'
          ? '预览中 · 保存中…'
          : previewOn
            ? '预览中 · 修改会实时同步'
            : saveState === 'saving'
              ? '保存中…'
              : saveState === 'saved'
                ? '已保存'
                : saveState === 'error'
                  ? '保存失败'
                  : '修改会自动保存'
  const statusError = !!previewError || !!saveError

  return (
    <div className="settings kh-card">
      <Collapse
        open={open}
        header={
          <div className="kh-head" data-kh-anim={headerMotion ? 'on' : 'off'}>
            <div className="kh-head-main">
              <span className="kh-mark" aria-hidden="true">
                <span className="kh-mark-text">HUD</span>
                <span className="kh-mark-scan" />
              </span>
              <div className="kh-head-copy">
                <div className="kh-head-title">
                  <span className="kh-wordmark">KEVIN HUD</span>
                  <span className="kh-fresh">全新功能</span>
                </div>
                <div className="kh-head-sub">
                  {appName} · 在游戏里随时查看帧率、内存和运行状态
                </div>
              </div>
            </div>
            <div className="kh-head-right">
              <div className="module-controls kh-head-actions">
                <Switch
                  checked={draft.enabled}
                  label="启用"
                  title="为该应用启用 KEVIN HUD"
                  onChange={(enabled) => updateConfig({ enabled })}
                />
                <button
                  type="button"
                  className={`btn sm ghost module-caret${open ? ' open' : ''}`}
                  title={open ? '收起 KEVIN HUD 设置' : '展开 KEVIN HUD 设置'}
                  aria-expanded={open}
                  aria-controls="kevin-hud-settings-form"
                  onClick={() => setOpen((value) => !value)}
                >
                  <Icon name="chevronDown" size={16} />
                </button>
              </div>
            </div>
          </div>
        }
      >
        <div className="kh-form" id="kevin-hud-settings-form" role="group" aria-label="KEVIN HUD 设置">
          <div className="kh-notice" role="note">
            <span>游戏打开后，HUD 会浮在游戏画面上，显示你勾选的信息。</span>
            <span>如果看不到，请把游戏切换为窗口化或无边框；独占全屏能否显示由游戏决定。读不到的项目会显示「--」，也可以按快捷键隐藏或显示。</span>
          </div>
          <KevinHudCopySettings
            appName={appName}
            state={copy.state}
            actions={{
              onToggle: () => {
                setColorTarget(null)
                copy.toggle()
              },
              onSelect: copy.select,
              onReload: copy.reload,
              onApply: applyCopySource
            }}
          />
          <HudRow
            name="HUD 皮肤"
            desc={selection.unavailable
              ? '原皮肤已停用或移除，当前按默认外观显示；重新启用扩展后可继续使用。'
              : '默认外观和已启用扩展贡献的皮肤都在这里选择；下方只显示当前皮肤的参数。'}
            action={
              <Select
                ariaLabel="HUD 皮肤"
                value={selection.choice.value}
                options={skinOptions.map(option => ({ value: option.value, label: option.label }))}
                onChange={(value) => {
                  const choice = skinOptions.find(option => option.value === value)
                  if (!choice) return
                  persistDraft(applyHudSkinChoice(draftRef.current, choice))
                }}
              />
            }
          />
          {selectedSkin && selectedSkin.extension.settings && (
            <div data-hud-skin-parameters={selectedSkin.pack.manifest.id}>
              <ThemeParameterSettings
                pack={selectedSkin.pack}
                scope={selectedSkin.extension.settings.parameters}
                values={savedDraft.skinSettings?.[selectedSkin.pack.manifest.id]?.params ?? {}}
                inherited={Object.fromEntries(selectedSkin.pack.parameters.filter(p => p.scope === 'hud')
                  .map(p => [p.id, effectiveThemeParameterValue(selectedSkin.pack, p, inheritedParams)]))}
                exclude={variantParameters}
                onChange={async (patch) => {
                  persistDraft(patchHudSkin(draftRef.current, selectedSkin.pack.manifest.id, {}, patch))
                }}
              />
            </div>
          )}
          <div className="settings-group-title">显示与位置</div>
          <ToggleRow
            name="常驻显示"
            desc="进入游戏后一直显示，不会自动收起"
            checked={draft.alwaysVisible}
            label="常驻"
            onChange={(alwaysVisible) => updateConfig({ alwaysVisible })}
          />
          <RangeRow
            name="短时显示时长"
            desc="没有开启常驻时，HUD 停留多久后自动消失"
            value={draft.displaySeconds}
            min={3}
            max={10}
            step={1}
            display={(value) => `${formatNumber(value)} 秒`}
            onChange={(displaySeconds) => updateConfig({ displaySeconds })}
          />
          <HudRow
            name="刷新间隔"
            desc="信息更新的快慢；1 秒适合大多数游戏"
            action={
              <Select
                ariaLabel="HUD 刷新间隔"
                value={String(draft.sampleSeconds)}
                options={sampleOptions}
                onChange={(value) => updateConfig({ sampleSeconds: Number(value) })}
              />
            }
          />
          {builtInAppearance && <HudRow
            name="进出场方向"
            desc="HUD 出现和收起时从哪个方向滑入"
            action={
              <Select
                ariaLabel="HUD 进出场方向"
                value={draft.direction}
                options={DIRECTION_OPTIONS.map((option) => ({
                  value: option.value,
                  label: option.label
                }))}
                onChange={(value) => updateConfig({ direction: value as KevinHudDirection })}
              />
            }
          />}
          <HudRow
            name="位置"
            desc={
              draft.positionMode === 'preset'
                ? '屏幕顶部居中，默认留出一小段距离'
                : '用下方的锚点和百分比手动摆放；切换回预设不会丢失这些数值'
            }
            action={
              <Segmented
                value={draft.positionMode}
                options={POSITION_OPTIONS.map((option) => ({
                  value: option.value,
                  label: option.label
                }))}
                onChange={(value) =>
                  updateConfig({ positionMode: value as KevinHudPositionMode })
                }
              />
            }
          />
          {draft.positionMode === 'custom' && (
            <>
              <HudRow
                name="屏幕锚点"
                desc="水平位置的参照点；位置越界时会自动回到屏幕内"
                action={
                  <Segmented
                    value={draft.anchor}
                    options={ANCHOR_OPTIONS.map((option) => ({
                      value: option.value,
                      label: option.label
                    }))}
                    onChange={(value) => updateConfig({ anchor: value as KevinHudAnchor })}
                  />
                }
              />
              <RangeRow
                name="水平位置"
                desc="屏幕宽度的百分比；和上面的锚点一起决定位置"
                value={draft.x}
                min={0}
                max={100}
                step={1}
                display={(value) => `${formatNumber(value)} %`}
                onChange={(x) => updateConfig({ x })}
              />
              <RangeRow
                name="垂直位置"
                desc="屏幕高度的百分比；默认靠近屏幕顶部"
                value={draft.y}
                min={0}
                max={100}
                step={1}
                display={(value) => `${formatNumber(value)} %`}
                onChange={(y) => updateConfig({ y })}
              />
            </>
          )}
          <HudRow
            name="显示器"
            desc="主显示器固定在主屏；游戏所在屏会跟着游戏窗口走"
            action={
              <Select
                ariaLabel="HUD 显示器"
                value={draft.monitor}
                options={MONITOR_OPTIONS.map((option) => ({
                  value: option.value,
                  label: option.label
                }))}
                onChange={(value) => updateConfig({ monitor: value as KevinHudMonitor })}
              />
            }
          />
          {builtInAppearance && <>
          <HudRow
            name="内容放不下时"
            desc={
              draft.autoWidth
                ? '信息保持一行；放不下时自动加宽，到了最大宽度再在 HUD 里横向滚动'
                : '信息保持一行；宽度固定，放不下时在 HUD 里横向滚动'
            }
            action={
              <Segmented
                value={draft.autoWidth ? 'grow' : 'scroll'}
                options={OVERFLOW_OPTIONS.map((option) => ({
                  value: option.value,
                  label: option.label
                }))}
                title="内容放不下时的处理方式"
                onChange={(value) => setOverflowMode(value as HudOverflowMode)}
              />
            }
          />
          <HudRow
            name="尺寸"
            desc={
              draft.autoWidth
                ? '宽度是最小宽度，信息多了会自动加宽；高度同时用于开场标题和常驻信息。到最大宽度后改为横向滚动'
                : '宽度固定；信息多了在 HUD 里横向滚动。高度同时用于开场标题和常驻信息'
            }
            action={
              <div className="kh-pair">
                <NumericField
                  label={draft.autoWidth ? '最小宽度' : '宽'}
                  unit="px"
                  value={draft.width}
                  min={HUD_WIDTH_MIN}
                  max={HUD_WIDTH_MAX}
                  step={2}
                  onChange={setWidthValue}
                />
                <NumericField
                  label="最大宽度"
                  unit="px"
                  value={maxWidth}
                  min={draft.width}
                  max={HUD_WIDTH_MAX}
                  step={2}
                  disabled={!draft.autoWidth}
                  onChange={setMaxWidthValue}
                />
                <NumericField
                  label="高度"
                  unit="px"
                  value={draft.height}
                  min={HUD_HEIGHT_MIN}
                  max={HUD_HEIGHT_MAX}
                  step={1}
                  onChange={(height) =>
                    updateConfig({
                      height,
                      radius: Math.min(draft.radius, Math.floor(height / 2))
                    })
                  }
                />
              </div>
            }
          />
          <div className={`kh-size-note${heightBelowMinimum ? ' warn' : ''}`}>
            <span>
              高度是设置的下限（{HUD_HEIGHT_MIN}–{HUD_HEIGHT_MAX} px），当前排列至少需要{' '}
              {minContentHeight} px。字体或排列需要更多空间时，HUD 会自动增高，不会裁掉数字。
              {heightBelowMinimum ? ' 当前内容需要的高度比已保存值更高。' : ''}
            </span>
            {heightBelowMinimum && (
              <button type="button" className="btn sm ghost" onClick={raiseHeightToMinimum}>
                把保存高度改为 {minContentHeight} px
              </button>
            )}
          </div>
          <RangeRow
            name="指标最小间距"
            desc="相邻信息之间至少留出的空隙；空间不足时在 HUD 里滚动"
            value={itemGap}
            min={HUD_ITEM_GAP_RANGE[0]}
            max={HUD_ITEM_GAP_RANGE[1]}
            step={1}
            display={(value) => `${formatNumber(value)} px`}
            onChange={(itemGap) => updateConfig({ itemGap })}
          />
          <RangeRow
            name="内容内边距"
            desc="信息和 HUD 边缘之间的留白"
            value={contentPadding.horizontal}
            min={HUD_CONTENT_PADDING_RANGE[0]}
            max={HUD_CONTENT_PADDING_RANGE[1]}
            step={1}
            display={(value) => `${formatNumber(value)} px`}
            onChange={(nextPadding) => updateConfig({ contentPadding: nextPadding })}
          />

          <div className="settings-group-title">动效</div>
          <RangeRow
            name="回弹幅度"
            desc="进场时的过冲 / 回弹强度"
            value={draft.bounce}
            min={0}
            max={0.5}
            step={0.005}
            display={(value) => value.toFixed(3)}
            onChange={(bounce) => updateConfig({ bounce })}
          />
          <RangeRow
            name="波纹强度"
            desc="公告与状态变化时的波纹反馈"
            value={draft.ripple}
            min={0}
            max={2}
            step={0.01}
            display={(value) => value.toFixed(2)}
            onChange={(ripple) => updateConfig({ ripple })}
          />

          </>}
          {(editBackground || editBorder || editRadius) && <div className="settings-group-title">外观</div>}
          {editBackground && <>
          <HudRow
            name="背景模式"
            desc={LABELS[draft.backgroundMode].desc}
            action={
              <Segmented
                value={draft.backgroundMode}
                options={BACKGROUND_OPTIONS.map((option) => ({
                  value: option.value,
                  label: option.label
                }))}
                onChange={(value) => {
                  if (value === 'app' || value === 'gradient') {
                    setColorTarget((current) =>
                      current?.kind === 'config' && current.field === 'background'
                        ? null
                        : current
                    )
                  }
                  updateConfig({ backgroundMode: value as KevinHudBackgroundMode })
                }}
              />
            }
          />
          <HudRow
            name="材质"
            desc={materialDesc}
            action={
              <Select
                ariaLabel="HUD 材质"
                value={effectiveClassicMaterial(draft.material, library)}
                disabled={!materialEditable}
                options={[...MATERIAL_OPTIONS, ...(classicCatalog(library)?.materials ?? []).map(m => ({value: m.id, label: m.label}))]}
                onChange={(value) => updateConfig({ material: value as GlassMaterial })}
              />
            }
          />
          </>}
          {editRadius && <RangeRow
            name="圆角"
            desc={`0 为直角；当前高度的一半（${radiusMax} px）为全胶囊`}
            value={draft.radius}
            min={0}
            max={radiusMax}
            step={1}
            display={(value) => `${formatNumber(value)} px`}
            onChange={(radius) => updateConfig({ radius })}
          />}
          {editBorder && <>
          <RangeRow
            name="边框宽度"
            desc="0 表示无描边"
            value={draft.borderWidth}
            min={0}
            max={6}
            step={1}
            display={(value) => `${formatNumber(value)} px`}
            onChange={(borderWidth) => updateConfig({ borderWidth })}
          />
          {/* Each colour trigger is its own collapse header so its field row
              stays visible above the picker; only one field is active. */}
          <ColorEditorPanel
            id={COLOR_EDITOR_IDS.border}
            open={activeColorField === 'border'}
            label="边框颜色"
            color={draft.borderColor}
            onChange={(hex) => setFieldColor('border', hex)}
            header={
              <HudRow
                name="边框颜色"
                desc="边框宽度大于 0 时生效"
                action={
                  <button
                    type="button"
                    className="color-trigger"
                    title="选择边框颜色"
                    aria-label="选择边框颜色"
                    aria-expanded={activeColorField === 'border'}
                    aria-controls={COLOR_EDITOR_IDS.border}
                    onClick={() =>
                      toggleColorTarget({ kind: 'config', field: 'border' })
                    }
                  >
                    <span className="kh-color-swatch" style={{ background: draft.borderColor }} />
                  </button>
                }
              />
            }
          />
          </>}
          {editBackground && <>
          {!backgroundIsGradient && (
            <ColorEditorPanel
              id={COLOR_EDITOR_IDS.background}
              open={activeColorField === 'background'}
              label={LABELS[draft.backgroundMode].color}
              color={draft.backgroundColor}
              onChange={(hex) => setFieldColor('background', hex)}
              header={
                <HudRow
                  name={backgroundIsApp ? '背景颜色（应用外观）' : '背景颜色'}
                  desc={
                    backgroundIsApp
                      ? '应用外观会忽略自定义底色；切换为纯色或自定义后可编辑'
                      : 'HUD 的纯色底色；透明度在下面单独设置'
                  }
                  action={
                    <button
                      type="button"
                      className="color-trigger"
                      title={backgroundIsApp ? '应用外观下不生效' : '选择背景颜色'}
                      aria-label="选择背景颜色"
                      aria-expanded={activeColorField === 'background'}
                      aria-controls={COLOR_EDITOR_IDS.background}
                      disabled={backgroundIsApp}
                      onClick={() =>
                        toggleColorTarget({ kind: 'config', field: 'background' })
                      }
                    >
                      <span
                        className="kh-color-swatch"
                        style={{ background: draft.backgroundColor }}
                      />
                    </button>
                  }
                />
              }
            />
          )}
          {backgroundIsGradient && (
            <div className="kh-gradient-field" data-kevin-hud-gradient="true">
              <KevinHudGradientEditor
                value={draft.gradient}
                onChange={(gradient) =>
                  updateConfig({ gradient: normalizeKevinHudGradient(gradient) })
                }
              />
            </div>
          )}
          <RangeRow
            name="背景不透明度"
            desc="0% 完全透明，100% 为实色；只影响背景，文字、图标和边框不变。"
            value={draft.backgroundOpacity}
            min={0}
            max={1}
            step={0.01}
            display={(value) => `${Math.round(value * 100)} %`}
            onChange={(backgroundOpacity) => updateConfig({ backgroundOpacity })}
          />
          </>}
          {editBorder && <RangeRow
            name="文字、图标和边框不透明度"
            desc="0% 完全透明，100% 为实色；只影响文字、图标和边框，背景不变。"
            value={draft.foregroundOpacity}
            min={0}
            max={1}
            step={0.01}
            display={(value) => `${Math.round(value * 100)} %`}
            onChange={(foregroundOpacity) => updateConfig({ foregroundOpacity })}
          />}
          {builtInAppearance && <>
          <ColorEditorPanel
            id={COLOR_EDITOR_IDS.text}
            open={activeColorField === 'text'}
            label="文字颜色"
            color={draft.textColor === 'auto' ? textFallback : draft.textColor}
            onChange={(hex) => setFieldColor('text', hex)}
            header={
              <HudRow
                name="文字颜色"
                desc={textIsAuto ? '自动按背景深浅选择黑 / 白' : '自己指定文字颜色'}
                action={
                  <>
                    <Switch
                      checked={textIsAuto}
                      label="自动"
                      title="按背景明暗自动选择黑 / 白文字"
                      onChange={(auto) => {
                        if (auto) {
                          setColorTarget((current) =>
                            current?.kind === 'config' && current.field === 'text'
                              ? null
                              : current
                          )
                          updateConfig({ textColor: 'auto' })
                        } else {
                          updateConfig({ textColor: textFallback })
                        }
                      }}
                    />
                    {!textIsAuto && (
                      <button
                        type="button"
                        className="color-trigger"
                        title="选择文字颜色"
                        aria-label="选择文字颜色"
                        aria-expanded={activeColorField === 'text'}
                        aria-controls={COLOR_EDITOR_IDS.text}
                        onClick={() => toggleColorTarget({ kind: 'config', field: 'text' })}
                      >
                        <span
                          className="kh-color-swatch"
                          style={{ background: textIsAuto ? '#FFFFFF' : draft.textColor }}
                        />
                      </button>
                    )}
                  </>
                }
              />
            }
          />
          <RangeRow
            name="字体缩放"
            desc="整体放大或缩小 HUD 里的文字"
            value={draft.fontScale}
            min={0.8}
            max={1.25}
            step={0.01}
            display={(value) => `${value.toFixed(2)} ×`}
            onChange={(fontScale) => updateConfig({ fontScale })}
          />
          <ColorEditorPanel
            id={COLOR_EDITOR_IDS.icon}
            open={activeColorField === 'icon'}
            label="图标颜色"
            color={draft.iconColor ?? iconFallback}
            onChange={(hex) => setFieldColor('icon', hex)}
            header={
              <HudRow
                name="图标颜色"
                desc={iconIsOriginal ? '保留应用图标的原始颜色' : '给应用图标换成指定颜色'}
                action={
                  <>
                    <Switch
                      checked={iconIsOriginal}
                      label="原色"
                      title="保留应用图标原始颜色"
                      onChange={(original) => {
                        if (original) {
                          setColorTarget((current) =>
                            current?.kind === 'config' && current.field === 'icon'
                              ? null
                              : current
                          )
                          updateConfig({ iconColor: null })
                        } else {
                          updateConfig({ iconColor: iconFallback })
                        }
                      }}
                    />
                    {!iconIsOriginal && (
                      <button
                        type="button"
                        className="color-trigger"
                        title="选择图标颜色"
                        aria-label="选择图标颜色"
                        aria-expanded={activeColorField === 'icon'}
                        aria-controls={COLOR_EDITOR_IDS.icon}
                        onClick={() => toggleColorTarget({ kind: 'config', field: 'icon' })}
                      >
                        <span
                          className="kh-color-swatch"
                          style={{ background: draft.iconColor ?? '#FFFFFF' }}
                        />
                      </button>
                    )}
                  </>
                }
              />
            }
          />

          <div className="settings-group-title">布局与行为</div>
          <HudRow
            name="文字偏移"
            desc="微调开场标题中应用名称的位置（px）"
            action={
              <div className="kh-pair">
                <NumericField
                  label="X"
                  unit="px"
                  value={draft.textOffsetX}
                  min={-200}
                  max={200}
                  onChange={(textOffsetX) => updateConfig({ textOffsetX })}
                />
                <NumericField
                  label="Y"
                  unit="px"
                  value={draft.textOffsetY}
                  min={-200}
                  max={200}
                  onChange={(textOffsetY) => updateConfig({ textOffsetY })}
                />
              </div>
            }
          />
          <HudRow
            name="图标偏移"
            desc="微调开场标题中图标相对名称的位置（px）"
            action={
              <div className="kh-pair">
                <NumericField
                  label="X"
                  unit="px"
                  value={draft.iconOffsetX}
                  min={-200}
                  max={200}
                  onChange={(iconOffsetX) => updateConfig({ iconOffsetX })}
                />
                <NumericField
                  label="Y"
                  unit="px"
                  value={draft.iconOffsetY}
                  min={-200}
                  max={200}
                  onChange={(iconOffsetY) => updateConfig({ iconOffsetY })}
                />
              </div>
            }
          />
          </>}
          <ToggleRow
            name="吸入启动器"
            desc={
              draft.absorbLauncher
                ? '启动应用时收起启动器，只留游戏画面上的 HUD；退出后可按下一项恢复窗口'
                : '启动应用后保留启动器窗口，不收起；HUD 仍会显示，也没有需要恢复的窗口'
            }
            checked={draft.absorbLauncher}
            label="吸入"
            onChange={(absorbLauncher) => updateConfig({ absorbLauncher })}
          />
          <ToggleRow
            name="退出后恢复启动器"
            desc={
              draft.absorbLauncher
                ? 'HUD 关闭或游戏退出后，把收起的启动器窗口找回来；启动器「启动应用后」为「无操作」时，游戏退出会始终自动恢复'
                : '已关闭「吸入启动器」，启动器会留在窗口，无需恢复'
            }
            checked={draft.restoreLauncher}
            disabled={!draft.absorbLauncher}
            label="恢复"
            onChange={(restoreLauncher) => updateConfig({ restoreLauncher })}
          />
          <HotkeyRow value={draft.hotkey} onCommit={(hotkey) => updateConfig({ hotkey })} />

          <div className="settings-group-title">指标</div>
          <div className="kh-metrics-note">
            勾选想在游戏里看到的信息。开场标题始终显示应用图标和名称；下面选中的信息保持一行，
            放不下时按上面的「内容放不下时」处理。拖动左侧握把可以排序，聚焦后也能用 Alt+↑ / ↓ 移动。
          </div>
          <div className="kh-style-default">
            {builtInAppearance && <Collapse
              open={defaultStyleOpen}
              header={
                <div className="kh-style-default-head">
                  <div className="kh-metric-main">
                    <div className="kh-metric-name">统一指标样式</div>
                    <div className="kh-metric-desc">
                      {defaultItemStyle.description === 'icon' ? '图标说明' : '文字说明'}
                      {' · '}
                      {defaultItemStyle.orientation === 'vertical' ? '上下排列' : '左右排列'}
                      {' · '}
                      数值 {formatNumber(defaultItemStyle.valueSize, 1)} px
                      {' · '}
                      所有指标共用
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn sm ghost"
                    aria-expanded={defaultStyleOpen}
                    aria-controls="kevin-hud-style-default"
                    title={defaultStyleOpen ? '收起统一指标样式' : '展开统一指标样式'}
                    onClick={toggleDefaultStyle}
                  >
                    {defaultStyleOpen ? '收起统一设置' : '调整统一样式'}
                  </button>
                </div>
              }
            >
              <div className="kh-style-drawer" id="kevin-hud-style-default">
                <div className="kh-drawer-title">
                  统一指标样式<span>所有指标默认都使用这里</span>
                </div>
                <UnifiedItemStyleEditor
                  metricLabel="统一"
                  itemStyle={defaultItemStyle}
                  activeColor={defaultStyleOpen ? colorTarget : null}
                  onToggleColor={toggleColorTarget}
                  onChange={setDefaultItemStyle}
                  onChangeColor={setDefaultItemColor}
                  onReset={resetDefaultItemStyle}
                />
              </div>
            </Collapse>}
          </div>
          {selectedMetrics.length === 0 ? (
            <div className="settings-empty">未选择任何指标；HUD 仍会显示背景。</div>
          ) : (
            <div className="kh-metric-list">
              <Sortable
                items={selectedMetrics}
                getKey={(metric) => metric.id}
                onReorder={(ids) =>
                  updateConfig({ metrics: reorderHudMetrics(draftRef.current.metrics, ids) })
                }
                renderItem={(metric, _index, handle) => {
                  const override = getHudMetricStyleOverride(draft.itemStyles, metric.id)
                  const hasOverride = Object.keys(override).length > 0
                  const styleOpen = builtInAppearance && styleMetric === metric.id
                  const row = (
                    <div className="kh-metric-row">
                      <SortableGrip
                        handle={handle}
                        label="拖动排序；Alt+↑ / ↓ 也可移动"
                      />
                      <div className="kh-metric-main">
                        <div className="kh-metric-name">
                          {metric.label}
                          {hasOverride && <span className="kh-style-badge custom">已覆盖</span>}
                        </div>
                        <div className="kh-metric-desc">{metric.desc}</div>
                      </div>
                      {builtInAppearance && <button
                        type="button"
                        className="btn sm ghost kh-metric-style-toggle"
                        aria-expanded={styleOpen}
                        aria-controls={`kevin-hud-style-${metric.id}`}
                        title={styleOpen ? `收起${metric.label}样式` : `调整${metric.label}样式`}
                        onClick={() => toggleMetricStyle(metric.id)}
                      >
                        {styleOpen ? '收起样式' : '调整样式'}
                        <Icon name="chevronDown" size={14} />
                      </button>}
                      <Checkbox
                        checked
                        label="显示"
                        title={`取消显示${metric.label}`}
                        onChange={(enabled) =>
                          updateConfig({
                            metrics: setHudMetricEnabled(
                              draftRef.current.metrics,
                              metric.id,
                              enabled
                            )
                          })
                        }
                      />
                    </div>
                  )

                  const itemStyle: HudSettingsItemStyle = {
                    ...defaultItemStyle,
                    ...override
                  }
                  const reservedWidth = measureKevinHudItemWidth(sizingConfig, metric.id, {
                    appName
                  })
                  const valueReserveWidth = measureKevinHudValueWidth(
                    sizingConfig,
                    metric.id,
                    { appName }
                  )
                  return (
                    <div className="kh-metric-stack">
                      <Collapse open={styleOpen} header={row}>
                        <div
                          className="kh-style-drawer kh-metric-style-drawer"
                          id={`kevin-hud-style-${metric.id}`}
                          data-metric-style={metric.id}
                        >
                          <div className="kh-drawer-title">
                            「{metric.label}」样式
                            <span>{hasOverride ? '已单独调整' : '跟随统一指标样式'}</span>
                          </div>
                          <MetricStyleEditor
                            metric={metric.id}
                            metricLabel={metric.label}
                            itemStyle={itemStyle}
                            baseStyle={defaultItemStyle}
                            override={override}
                            activeColor={styleOpen ? colorTarget : null}
                            reservedWidth={reservedWidth}
                            valueReserveWidth={valueReserveWidth}
                            onToggleColor={toggleColorTarget}
                            onChange={(patch) => setMetricItemStyle(metric.id, patch)}
                            onClearField={(field) => clearMetricStyleField(metric.id, field)}
                            onReset={() => resetMetricItemStyle(metric.id)}
                          />
                        </div>
                      </Collapse>
                    </div>
                  )
                }}
              />
            </div>
          )}
          {availableMetrics.length > 0 && (
            <>
              <div className="check-group-title">可添加</div>
              <div className="kh-metric-available">
                {availableMetrics.map((metric) => (
                  <Checkbox
                    key={metric.id}
                    checked={false}
                    label={metric.label}
                    title={metric.desc}
                    onChange={() =>
                      updateConfig({
                        metrics: setHudMetricEnabled(draftRef.current.metrics, metric.id, true)
                      })
                    }
                  />
                ))}
              </div>
            </>
          )}

          <div className="kh-footer">
            <button
              type="button"
              className={`btn sm${previewOn ? ' primary' : ''}`}
              aria-pressed={previewOn}
              disabled={previewBusy}
              onClick={() => {
                if (previewOn) endPreview()
                else void startPreview()
              }}
            >
              {previewBusy ? '正在打开预览…' : previewOn ? '结束预览' : '预览 HUD'}
            </button>
            <button type="button" className="btn sm ghost" onClick={resetDefaults}>
              {builtInAppearance ? '重置为默认' : '重置皮肤参数'}
            </button>
            <span
              className={`kh-status${statusError ? ' error' : previewOn ? ' live' : ''}`}
              role="status"
              aria-live="polite"
            >
              {previewOn && !statusError && <span className="kh-live-dot" aria-hidden="true" />}
              {statusText}
            </span>
          </div>
        </div>
      </Collapse>
    </div>
  )
}
